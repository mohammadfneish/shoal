pub mod hostkeys;
pub mod putty;
pub mod secrets;
pub mod snippets;
pub mod ssh;
pub mod store;
pub mod update;

use hostkeys::HostKeys;
use serde::Serialize;
use snippets::{Snippet, Snippets};
use ssh::{Answer, Ctx, Event, Flow, Input, Prompts};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use store::{Category, Data, Server, Store};
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    AppHandle, Manager, State,
};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};

struct Live {
    input: UnboundedSender<Input>,
    flow: Arc<Flow>,
    task: tauri::async_runtime::JoinHandle<()>,
}

struct App {
    store: Mutex<Store>,
    snippets: Mutex<Snippets>,
    secrets: Arc<secrets::Secrets>,
    prompts: Arc<Prompts>,
    host_keys: HostKeys,
    live: Mutex<HashMap<String, Live>>,
    /// The release the last check found. Only this one can be installed, so the page cannot
    /// make Shoal download and run anything else.
    found: Mutex<Option<update::Update>>,
}

type Result<T> = std::result::Result<T, String>;

fn text(e: impl ToString) -> String {
    e.to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Library {
    #[serde(flatten)]
    data: Data,
    missing_keys: usize,
}

#[derive(Serialize)]
struct Imported {
    added: usize,
    skipped: usize,
}

#[tauri::command(async)]
fn library(app: State<App>) -> Library {
    let store = app.store.lock().unwrap();
    Library { data: store.data().clone(), missing_keys: store.missing_keys() }
}

#[tauri::command(async)]
fn save_server(app: State<App>, server: Server) -> Result<()> {
    app.store.lock().unwrap().save_server(server).map_err(text)
}

#[tauri::command(async)]
fn delete_servers(app: State<App>, ids: Vec<String>) -> Result<()> {
    app.store.lock().unwrap().delete_servers(&ids).map_err(text)
}

#[tauri::command(async)]
fn move_servers(app: State<App>, ids: Vec<String>, category: String, before: Option<String>) -> Result<()> {
    app.store.lock().unwrap().move_servers(&ids, &category, before.as_deref()).map_err(text)
}

#[tauri::command(async)]
fn save_category(app: State<App>, category: Category) -> Result<String> {
    app.store.lock().unwrap().save_category(category).map_err(text)
}

#[tauri::command(async)]
fn delete_category(app: State<App>, id: String) -> Result<()> {
    app.store.lock().unwrap().delete_category(&id).map_err(text)
}

#[tauri::command(async)]
fn move_category(app: State<App>, id: String, parent: String, before: Option<String>) -> Result<()> {
    app.store.lock().unwrap().move_category(&id, &parent, before.as_deref()).map_err(text)
}

#[tauri::command(async)]
fn arrange(app: State<App>, ids: Vec<String>) -> Result<()> {
    app.store.lock().unwrap().arrange(&ids).map_err(text)
}

#[tauri::command(async)]
fn forget_secrets(app: State<App>, server: Server) {
    app.secrets.forget(&ssh::password_key(&server.user, &server.host, server.port));
    if !server.key_path.is_empty() {
        app.secrets.forget(&ssh::passphrase_key(&server.key_path));
    }
}

#[tauri::command(async)]
fn count_putty_sessions() -> usize {
    putty::local_sessions().len()
}

/// Imports from a .reg file, or from PuTTY on this computer when no path is given.
#[tauri::command(async)]
fn import_putty(app: State<App>, path: Option<PathBuf>) -> Result<Imported> {
    let found = match path {
        Some(p) => putty::reg_file_sessions(&std::fs::read(p).map_err(text)?),
        None => putty::local_sessions(),
    };
    if found.is_empty() {
        return Err("No PuTTY SSH sessions found there".into());
    }
    let (added, skipped) = app.store.lock().unwrap().import(found).map_err(text)?;
    Ok(Imported { added, skipped })
}

#[tauri::command(async)]
fn relink_keys(app: State<App>, folder: PathBuf) -> Result<usize> {
    app.store.lock().unwrap().relink_keys(&folder).map_err(text)
}

#[tauri::command(async)]
fn snippets(app: State<App>) -> Result<Option<Vec<Snippet>>> {
    app.snippets.lock().unwrap().load().map_err(text)
}

#[tauri::command(async)]
fn save_snippets(app: State<App>, all: Vec<Snippet>) -> Result<()> {
    app.snippets.lock().unwrap().save(&all).map_err(text)
}

impl App {
    /// Saved servers are looked up, so that the latest details are used. One without
    /// an id was typed into the quick connect box and is used as it is.
    fn resolve(&self, server: Server) -> Result<Server> {
        if server.id.is_empty() {
            return Ok(server);
        }
        self.store.lock().unwrap().get(&server.id).ok_or("This server was deleted".into())
    }

    fn start<F>(&self, session: String, events: Channel<InvokeResponseBody>, job: impl FnOnce(Ctx, UnboundedReceiver<Input>) -> F)
    where
        F: std::future::Future<Output = ()> + Send + 'static,
    {
        let flow = Arc::new(Flow::default());
        let (input, rx) = unbounded_channel();
        let task = tauri::async_runtime::spawn(job(self.ctx(flow.clone(), events), rx));
        let old = self.live.lock().unwrap().insert(session, Live { input, flow, task });
        if let Some(old) = old {
            old.task.abort();
        }
    }

    fn ctx(&self, flow: Arc<Flow>, events: Channel<InvokeResponseBody>) -> Ctx {
        Ctx {
            // One channel for both kinds keeps output and status in order.
            emit: Arc::new(move |event| {
                let body = match event {
                    Event::Data(bytes) => InvokeResponseBody::Raw(bytes),
                    other => InvokeResponseBody::Json(serde_json::to_string(&other).unwrap_or_default()),
                };
                let _ = events.send(body);
            }),
            prompts: self.prompts.clone(),
            secrets: self.secrets.clone(),
            host_keys: self.host_keys.clone(),
            flow,
        }
    }
}

#[tauri::command]
fn connect(
    app: State<App>,
    session: String,
    server: Server,
    cols: u32,
    rows: u32,
    events: Channel<InvokeResponseBody>,
) -> Result<()> {
    let server = app.resolve(server)?;
    app.start(session, events, |ctx, input| ssh::run(server, ctx, (cols, rows), input));
    Ok(())
}

#[tauri::command]
fn run_script(
    app: State<App>,
    session: String,
    server: Server,
    script: String,
    events: Channel<InvokeResponseBody>,
) -> Result<()> {
    let server = app.resolve(server)?;
    app.start(session, events, |ctx, input| ssh::run_script(server, ctx, script, input));
    Ok(())
}

#[tauri::command]
fn stop_script(app: State<App>, session: String) {
    if let Some(s) = app.live.lock().unwrap().get(&session) {
        let _ = s.input.send(Input::Stop);
    }
}

#[tauri::command]
fn send_input(app: State<App>, session: String, data: Vec<u8>) {
    if let Some(s) = app.live.lock().unwrap().get(&session) {
        let _ = s.input.send(Input::Data(data));
    }
}

#[tauri::command]
fn resize(app: State<App>, session: String, cols: u32, rows: u32) {
    if let Some(s) = app.live.lock().unwrap().get(&session) {
        let _ = s.input.send(Input::Resize(cols, rows));
    }
}

#[tauri::command]
fn ack(app: State<App>, session: String, bytes: usize) {
    if let Some(s) = app.live.lock().unwrap().get(&session) {
        s.flow.ack(bytes);
    }
}

#[tauri::command]
fn disconnect(app: State<App>, session: String) {
    if let Some(s) = app.live.lock().unwrap().remove(&session) {
        s.task.abort();
    }
}

#[tauri::command]
fn answer_prompt(app: State<App>, id: u64, answer: Option<Answer>) {
    app.prompts.answer(id, answer);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInfo {
    version: String,
    channel: update::Channel,
    /// Windows and a Linux AppImage replace the app and restart it; otherwise the download opens.
    installs_in_place: bool,
}

#[tauri::command]
fn update_info(app: AppHandle) -> UpdateInfo {
    UpdateInfo {
        version: app.package_info().version.to_string(),
        channel: update::channel(),
        installs_in_place: update::installs_in_place(),
    }
}

#[tauri::command(async)]
fn check_update(app: AppHandle, state: State<App>) -> Result<Option<update::Update>> {
    let version = app.package_info().version.to_string();
    let found = match update::channel() {
        update::Channel::Store => None,
        _ if update::is_dev_version(&version) => None,
        _ => update::check(&version)?,
    };
    *state.found.lock().unwrap() = found.clone();
    Ok(found)
}

/// Downloads and starts the release the last check found. On Windows Shoal then quits and the
/// installer starts it again.
#[tauri::command(async)]
fn install_update(app: AppHandle, state: State<App>, progress: Channel<(u64, u64)>) -> Result<()> {
    match update::channel() {
        update::Channel::Store => return Err("This copy is updated by the store.".into()),
        update::Channel::Dev if update::installs_in_place() => {
            return Err("A development build does not install updates.".into())
        }
        _ => {}
    }
    let found = state.found.lock().unwrap().clone().ok_or("Check for updates first.")?;
    update::install(&found, |got, total| {
        let _ = progress.send((got, total));
    })?;
    if update::installs_in_place() {
        app.exit(0);
    }
    Ok(())
}

/// The stock macOS menu binds Cmd+W to "close window", which would drop every
/// session at once, and a Quit that skips the "sessions are open" question.
#[cfg(target_os = "macos")]
fn mac_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{AboutMetadata, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    let quit = MenuItemBuilder::with_id("quit", "Quit Shoal").accelerator("Cmd+Q").build(app)?;
    let mut main = SubmenuBuilder::new(app, "Shoal").about(Some(AboutMetadata::default()));
    if update::channel() != update::Channel::Store {
        main = main.text("check-updates", "Check for Updates…");
    }
    let main = main
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().fullscreen().build()?;
    MenuBuilder::new(app).items(&[&main, &edit, &window]).build()
}

pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init());

    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac_menu).on_menu_event(|app, event| {
        if event.id() == "quit" {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.close();
            }
        } else if event.id() == "check-updates" {
            use tauri::Emitter;
            let _ = app.emit("check-updates", ());
        }
    });

    builder
        .setup(|app| {
            let dir = app.path().app_config_dir()?;
            let mut store = Store::open(dir.join("servers.json"))?;
            // The Mac App Store version is sandboxed: a key file the user picked is readable
            // only until Shoal quits, so Shoal keeps its own copy.
            if std::env::var_os("APP_SANDBOX_CONTAINER_ID").is_some() {
                store.keep_keys_in(dir.join("keys"));
            }
            app.manage(App {
                store: Mutex::new(store),
                snippets: Mutex::new(Snippets::new(dir.join("snippets.json"))),
                secrets: Arc::default(),
                prompts: Arc::default(),
                host_keys: HostKeys {
                    own: dir.join("known_hosts"),
                    system: dirs::home_dir().map(|h| h.join(".ssh/known_hosts")),
                },
                live: Mutex::default(),
                found: Mutex::default(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            library,
            save_server,
            delete_servers,
            move_servers,
            save_category,
            delete_category,
            move_category,
            arrange,
            forget_secrets,
            count_putty_sessions,
            import_putty,
            relink_keys,
            snippets,
            save_snippets,
            connect,
            run_script,
            stop_script,
            send_input,
            resize,
            ack,
            disconnect,
            answer_prompt,
            update_info,
            check_update,
            install_update
        ])
        .run(tauri::generate_context!())
        .expect("could not start Shoal");
}
