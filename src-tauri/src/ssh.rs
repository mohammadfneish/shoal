//! One SSH connection: connect, verify the host, sign in, run a shell.
//! Knows nothing about the UI; it talks through `Event`s and `Prompts`.

use crate::{
    hostkeys::{HostKeys, Trust},
    secrets::Secrets,
    store::{expand_home, Server},
};
use russh::{
    cipher, client,
    client::{AuthResult, Handle, KeyboardInteractiveAuthResponse as Kbd},
    kex,
    keys::{
        self,
        agent::{client::AgentClient, AgentIdentity},
        HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKey, PublicKeyOrCertificate,
    },
    mac, ChannelMsg, MethodKind, MethodSet, Preferred, Sig,
};
use serde::{Deserialize, Serialize};
use std::{
    borrow::Cow,
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::{
    net::TcpStream,
    sync::{mpsc::UnboundedReceiver, oneshot, Notify},
    time::{sleep, timeout},
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_TRIES: usize = 3;
/// Stop reading from the server while this much output waits to be drawn.
const MAX_UNDRAWN: i64 = 1024 * 1024;

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    #[serde(skip)]
    Data(Vec<u8>),
    /// A line from Shoal itself, or the server's login banner.
    Notice { text: String },
    Connected,
    Prompt { id: u64, prompt: Prompt },
    /// `clean` means the remote shell ended normally, or the script succeeded.
    Closed { message: String, clean: bool },
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prompt {
    pub title: String,
    pub message: String,
    pub detail: String,
    pub fields: Vec<Field>,
    pub can_remember: bool,
    pub danger: bool,
    pub action: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Field {
    pub label: String,
    pub secret: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Answer {
    pub values: Vec<String>,
    pub remember: bool,
}

/// Questions waiting for the user. Dropping the sender counts as "cancel".
#[derive(Default)]
pub struct Prompts {
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Answer>>>,
}

impl Prompts {
    pub fn answer(&self, id: u64, answer: Option<Answer>) {
        let sender = self.waiting.lock().unwrap().remove(&id);
        if let (Some(tx), Some(a)) = (sender, answer) {
            let _ = tx.send(a);
        }
    }
}

/// Counts output that was sent to the UI but not drawn yet.
#[derive(Default)]
pub struct Flow {
    undrawn: AtomicI64,
    drained: Notify,
}

impl Flow {
    pub fn ack(&self, n: usize) {
        self.undrawn.fetch_sub(n as i64, Ordering::SeqCst);
        self.drained.notify_one();
    }

    async fn wait_for_room(&self) {
        while self.undrawn.load(Ordering::SeqCst) > MAX_UNDRAWN {
            self.drained.notified().await;
        }
    }
}

pub enum Input {
    Data(Vec<u8>),
    Resize(u32, u32),
    /// Ends a script early. Shells end by closing their tab.
    Stop,
}

#[derive(Clone)]
pub struct Ctx {
    pub emit: Arc<dyn Fn(Event) + Send + Sync>,
    pub prompts: Arc<Prompts>,
    pub secrets: Arc<Secrets>,
    pub host_keys: HostKeys,
    pub flow: Arc<Flow>,
}

impl Ctx {
    fn notice(&self, text: impl Into<String>) {
        (self.emit)(Event::Notice { text: text.into() });
    }

    async fn ask(&self, prompt: Prompt) -> Option<Answer> {
        let id = self.prompts.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.prompts.waiting.lock().unwrap().insert(id, tx);
        (self.emit)(Event::Prompt { id, prompt });
        rx.await.ok()
    }

    async fn ask_secret(&self, prompt: Prompt) -> Result<Answer, String> {
        self.ask(prompt).await.ok_or_else(|| "Sign-in cancelled".to_string())
    }

    /// The keychain may block on a system dialog, so it stays off the async threads.
    async fn saved(&self, key: &str) -> Option<String> {
        let (secrets, key) = (self.secrets.clone(), key.to_string());
        tokio::task::spawn_blocking(move || secrets.get(&key)).await.ok().flatten()
    }

    async fn save(&self, secret: Pending) {
        let secrets = self.secrets.clone();
        let result = tokio::task::spawn_blocking(move || {
            secrets.put(&secret.key, &secret.value, secret.remember)
        })
        .await;
        if let Ok(Err(e)) = result {
            self.notice(format!("Could not save to the system keychain: {e}"));
        }
    }

    async fn forget(&self, key: &str) {
        let (secrets, key) = (self.secrets.clone(), key.to_string());
        let _ = tokio::task::spawn_blocking(move || secrets.forget(&key)).await;
    }
}

/// A typed secret that is stored only once it has been proven right.
struct Pending {
    key: String,
    value: String,
    remember: bool,
}

pub fn password_key(user: &str, host: &str, port: u16) -> String {
    format!("password:{user}@{host}:{port}")
}

pub fn passphrase_key(key_path: &str) -> String {
    format!("passphrase:{key_path}")
}

struct Client {
    ctx: Ctx,
    host: String,
    port: u16,
    /// The server has shown its key, so the handshake timeout no longer applies.
    reached: Arc<AtomicBool>,
    rejected: Arc<AtomicBool>,
}

impl client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(&mut self, shown: &PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        self.reached.store(true, Ordering::SeqCst);
        // Certificates are never requested, so the server has no reason to send one.
        let PublicKeyOrCertificate::PublicKey { key, .. } = shown else {
            return Ok(false);
        };
        let target = format!("{}:{}", self.host, self.port);
        let prompt = match self.ctx.host_keys.check(&self.host, self.port, key) {
            Trust::Known => return Ok(true),
            Trust::New => Prompt {
                title: "New server".into(),
                message: format!(
                    "This is the first connection to {target}. Check that the fingerprint matches the server before you continue."
                ),
                action: "Trust and connect".into(),
                ..Default::default()
            },
            Trust::Changed => Prompt {
                title: "The server's key has changed".into(),
                message: format!(
                    "{target} is presenting a different key from the one on record. Either the server was reinstalled, or someone is intercepting this connection. Continue only if you know why it changed."
                ),
                danger: true,
                action: "Replace key and connect".into(),
                ..Default::default()
            },
        };
        let prompt = Prompt {
            detail: format!("{}\n{}", key.algorithm(), key.fingerprint(HashAlg::Sha256)),
            ..prompt
        };
        if self.ctx.ask(prompt).await.is_none() {
            self.rejected.store(true, Ordering::SeqCst);
            return Ok(false);
        }
        if let Err(e) = self.ctx.host_keys.trust(&self.host, self.port, key) {
            self.ctx.notice(format!("Could not record the server's key: {e}"));
        }
        Ok(true)
    }

    async fn auth_banner(&mut self, banner: &str, _: &mut client::Session) -> Result<(), Self::Error> {
        self.ctx.notice(banner.trim_end());
        Ok(())
    }
}

/// Runs the whole connection and reports how it ended.
pub async fn run(server: Server, ctx: Ctx, size: (u32, u32), input: UnboundedReceiver<Input>) {
    let (message, clean) = match session(&server, &ctx, size, input).await {
        Ok(end) => end,
        Err(message) => (message, false),
    };
    (ctx.emit)(Event::Closed { message, clean });
}

async fn session(
    server: &Server,
    ctx: &Ctx,
    size: (u32, u32),
    mut input: UnboundedReceiver<Input>,
) -> Result<(String, bool), String> {
    let mut handle = connect(server, ctx).await?;
    sign_in(&mut handle, server, ctx).await?;

    let failed = |e: russh::Error| format!("Could not open a shell: {e}");
    let channel = handle.channel_open_session().await.map_err(failed)?;
    channel
        .request_pty(false, "xterm-256color", size.0, size.1, 0, 0, &[])
        .await
        .map_err(failed)?;
    channel.request_shell(true).await.map_err(failed)?;
    (ctx.emit)(Event::Connected);
    let started = Instant::now();

    // Input runs on its own so that Ctrl+C gets through while output is held back.
    let (mut output, writer) = channel.split();
    let send_input = async {
        while let Some(msg) = input.recv().await {
            let sent = match msg {
                Input::Data(d) => writer.data_bytes(d).await,
                Input::Resize(cols, rows) => writer.window_change(cols, rows, 0, 0).await,
                Input::Stop => break,
            };
            if sent.is_err() {
                break;
            }
        }
        std::future::pending::<()>().await
    };
    let read_output = async {
        let mut exited = false;
        loop {
            ctx.flow.wait_for_room().await;
            match output.wait().await {
                Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. }) => {
                    ctx.flow.undrawn.fetch_add(data.len() as i64, Ordering::SeqCst);
                    (ctx.emit)(Event::Data(data.to_vec()));
                }
                Some(ChannelMsg::Failure) => return Err("The server refused to start a shell".into()),
                Some(ChannelMsg::ExitStatus { .. } | ChannelMsg::ExitSignal { .. }) => exited = true,
                Some(ChannelMsg::Close) | None => break,
                Some(_) => {}
            }
        }
        Ok::<_, String>(exited)
    };
    let exited = tokio::select! {
        r = read_output => r?,
        _ = send_input => unreachable!(),
    };
    if !exited {
        return Ok(("Connection lost".into(), false));
    }
    let _ = timeout(
        Duration::from_secs(2),
        handle.disconnect(russh::Disconnect::ByApplication, "", "en"),
    )
    .await;
    // A shell that ends at once probably printed why, so it is not treated as a normal exit.
    Ok(("Session ended".into(), started.elapsed() > Duration::from_secs(2)))
}

/// Runs one script without a terminal and reports its output and how it ended.
pub async fn run_script(server: Server, ctx: Ctx, script: String, input: UnboundedReceiver<Input>) {
    let (message, clean) = match execute(&server, &ctx, script, input).await {
        Ok(end) => end,
        Err(message) => (message, false),
    };
    (ctx.emit)(Event::Closed { message, clean });
}

async fn execute(
    server: &Server,
    ctx: &Ctx,
    script: String,
    mut input: UnboundedReceiver<Input>,
) -> Result<(String, bool), String> {
    let signed_in = async {
        let mut handle = connect(server, ctx).await?;
        sign_in(&mut handle, server, ctx).await?;
        Ok::<_, String>(handle)
    };
    let handle = tokio::select! {
        r = signed_in => r?,
        _ = stopped(&mut input) => return Err("Stopped".into()),
    };

    let failed = |e: russh::Error| format!("Could not run the script: {e}");
    let channel = handle.channel_open_session().await.map_err(failed)?;
    channel.exec(true, script).await.map_err(failed)?;
    // Nobody is there to type, so a command that reads input gets its end at once.
    channel.eof().await.map_err(failed)?;
    (ctx.emit)(Event::Connected);

    let (mut output, writer) = channel.split();
    let read_output = async {
        let mut end = None;
        loop {
            ctx.flow.wait_for_room().await;
            match output.wait().await {
                Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. }) => {
                    ctx.flow.undrawn.fetch_add(data.len() as i64, Ordering::SeqCst);
                    (ctx.emit)(Event::Data(data.to_vec()));
                }
                Some(ChannelMsg::Failure) => return Err("The server refused to run the script".into()),
                Some(ChannelMsg::ExitStatus { exit_status: 0 }) => end = Some(("Done".into(), true)),
                Some(ChannelMsg::ExitStatus { exit_status }) => {
                    end = Some((format!("Exit code {exit_status}"), false));
                }
                Some(ChannelMsg::ExitSignal { signal_name, .. }) => {
                    end = Some((format!("Ended by signal {signal_name:?}"), false));
                }
                Some(ChannelMsg::Close) | None => break,
                Some(_) => {}
            }
        }
        Ok(end.unwrap_or_else(|| ("Connection lost".into(), false)))
    };
    let end = tokio::select! {
        r = read_output => r,
        _ = stopped(&mut input) => {
            // Closing alone would leave a silent command running on the server.
            let _ = writer.signal(Sig::TERM).await;
            let _ = writer.close().await;
            Err("Stopped".into())
        }
    };
    let _ = timeout(
        Duration::from_secs(2),
        handle.disconnect(russh::Disconnect::ByApplication, "", "en"),
    )
    .await;
    end
}

async fn stopped(input: &mut UnboundedReceiver<Input>) {
    while let Some(msg) = input.recv().await {
        if matches!(msg, Input::Stop) {
            return;
        }
    }
}

async fn connect(server: &Server, ctx: &Ctx) -> Result<Handle<Client>, String> {
    let target = format!("{}:{}", server.host, server.port);
    let socket = timeout(CONNECT_TIMEOUT, TcpStream::connect((server.host.as_str(), server.port)))
        .await
        .map_err(|_| format!("{target} did not answer within {} seconds", CONNECT_TIMEOUT.as_secs()))?
        .map_err(|e| format!("Could not reach {target}: {e}"))?;
    let _ = socket.set_nodelay(true);

    let (reached, rejected) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
    let client = Client {
        ctx: ctx.clone(),
        host: server.host.clone(),
        port: server.port,
        reached: reached.clone(),
        rejected: rejected.clone(),
    };
    let config = client::Config {
        preferred: algorithms(&ctx.host_keys.for_host(&server.host, server.port)),
        keepalive_interval: Some(Duration::from_secs(30)),
        ..Default::default()
    };
    let handshake = client::connect_stream(Arc::new(config), socket, client);
    // No time limit once the user may be looking at the host key question.
    let stalled = async {
        sleep(CONNECT_TIMEOUT).await;
        while reached.load(Ordering::SeqCst) {
            sleep(Duration::from_secs(3600)).await;
        }
    };
    tokio::select! {
        r = handshake => r.map_err(|e| {
            if rejected.load(Ordering::SeqCst) {
                "Cancelled: the server's key was not accepted".into()
            } else {
                format!("Could not set up a secure connection to {target}: {e}")
            }
        }),
        _ = stalled => Err(format!("{target} accepted the connection but is not responding as an SSH server")),
    }
}

/// russh's defaults, plus older algorithms last so that old servers still work.
/// Key types already on record for the host come first, as in OpenSSH, so that a
/// server with several keys is not mistaken for one whose key changed.
fn algorithms(recorded: &[PublicKey]) -> Preferred {
    fn extend<T: Clone>(base: &[T], extra: &[T]) -> Cow<'static, [T]> {
        Cow::Owned(base.iter().chain(extra).cloned().collect())
    }
    let base = Preferred::DEFAULT;
    let is_recorded = |a: &keys::Algorithm| {
        recorded.iter().any(|k| k.algorithm() == *a || (k.algorithm().is_rsa() && a.clone().is_rsa()))
    };
    let (mut key, rest): (Vec<_>, Vec<_>) = base.key.iter().cloned().partition(is_recorded);
    key.extend(rest);
    Preferred {
        kex: extend(
            &base.kex,
            &[
                kex::ECDH_SHA2_NISTP256,
                kex::ECDH_SHA2_NISTP384,
                kex::ECDH_SHA2_NISTP521,
                kex::DH_G14_SHA1,
            ],
        ),
        cipher: extend(&base.cipher, &[cipher::AES_128_GCM, cipher::AES_256_CBC, cipher::AES_128_CBC]),
        mac: extend(&base.mac, &[mac::HMAC_SHA1_ETM, mac::HMAC_SHA1]),
        key: Cow::Owned(key),
        ..base
    }
}

/// Tries what the server allows: the configured key, or an agent, then passwords.
/// Servers may ask for several in a row (for example a key and then a code).
async fn sign_in(handle: &mut Handle<Client>, server: &Server, ctx: &Ctx) -> Result<(), String> {
    let mut user = server.user.clone();
    if user.is_empty() {
        let prompt = Prompt {
            title: "Log in".into(),
            message: format!("User name for {}", server.host),
            fields: vec![Field { label: "User name".into(), secret: false }],
            action: "Continue".into(),
            ..Default::default()
        };
        user = ctx.ask_secret(prompt).await?.values.into_iter().next().unwrap_or_default();
    }
    let mut auth = Auth {
        handle,
        ctx,
        server,
        password_key: password_key(&user, &server.host, server.port),
        user,
        pending: Vec::new(),
        use_saved: true,
        failures: 0,
    };
    let mut result = auth.handle.authenticate_none(auth.user.clone()).await.map_err(lost)?;
    let (mut keys_left, mut kbd_works) = (true, true);
    loop {
        let AuthResult::Failure { remaining_methods: allowed, .. } = &result else {
            for p in std::mem::take(&mut auth.pending) {
                ctx.save(p).await;
            }
            return Ok(());
        };
        if allowed.is_empty() || auth.handle.is_closed() {
            return Err("The server closed the connection during sign-in".into());
        }
        let can = |m: MethodKind| allowed.contains(&m);
        result = if keys_left && can(MethodKind::PublicKey) {
            keys_left = false;
            match auth.public_key().await? {
                Some(r) => r,
                None => continue,
            }
        } else if auth.failures >= MAX_TRIES {
            return Err("Sign-in failed".into());
        } else if kbd_works && can(MethodKind::KeyboardInteractive) {
            let (r, asked) = auth.keyboard_interactive().await?;
            kbd_works = asked;
            r
        } else if can(MethodKind::Password) {
            auth.password().await?
        } else {
            return Err(format!("{} refused the sign-in. It accepts: {}", server.host, names(allowed)));
        };
    }
}

fn names(methods: &MethodSet) -> String {
    methods.iter().map(<&str>::from).collect::<Vec<_>>().join(", ")
}

fn lost(e: russh::Error) -> String {
    format!("Connection lost during sign-in: {e}")
}

struct Auth<'a> {
    handle: &'a mut Handle<Client>,
    ctx: &'a Ctx,
    server: &'a Server,
    user: String,
    password_key: String,
    pending: Vec<Pending>,
    /// Offer the saved password once, then ask.
    use_saved: bool,
    failures: usize,
}

impl Auth<'_> {
    /// None when there was no key to offer.
    async fn public_key(&mut self) -> Result<Option<AuthResult>, String> {
        let path = self.server.key_path.clone();
        if path.is_empty() {
            return self.agent(None).await;
        }
        let file = expand_home(&path);
        let text = match tokio::fs::read(&file).await {
            Ok(b) => String::from_utf8_lossy(&b).into_owned(),
            Err(e) => {
                self.ctx.notice(format!("Could not read the key file {}: {e}", file.display()));
                return Ok(None);
            }
        };
        // An agent that already holds this key saves the user from typing the passphrase.
        if is_encrypted(&text) && self.ctx.saved(&passphrase_key(&path)).await.is_none() {
            if let Some(public) = public_half(&text, &file) {
                if let Some(r) = self.agent(Some(public)).await? {
                    if !refused(&r) {
                        return Ok(Some(r));
                    }
                }
            }
        }
        let Some(key) = self.unlock(&path, text).await? else {
            return Ok(None);
        };
        let key = Arc::new(key);
        let mut last = None;
        for hash in self.rsa_hashes(key.algorithm().is_rsa()).await? {
            let r = self
                .handle
                .authenticate_publickey(self.user.clone(), PrivateKeyWithHashAlg::new(key.clone(), hash))
                .await
                .map_err(lost)?;
            let stop = !refused(&r);
            last = Some(r);
            if stop {
                return Ok(last);
            }
        }
        self.ctx.notice("The server refused the key");
        Ok(last)
    }

    /// Servers that do not say which RSA signatures they take get both kinds.
    async fn rsa_hashes(&self, rsa: bool) -> Result<Vec<Option<HashAlg>>, String> {
        if !rsa {
            return Ok(vec![None]);
        }
        Ok(match self.handle.best_supported_rsa_hash().await.map_err(lost)? {
            Some(hash) => vec![hash],
            None => vec![Some(HashAlg::Sha256), None],
        })
    }

    async fn unlock(&mut self, path: &str, text: String) -> Result<Option<PrivateKey>, String> {
        let store_key = passphrase_key(path);
        let name = path.rsplit(['/', '\\']).next().unwrap_or(path).to_string();
        if !is_encrypted(&text) {
            return match decode(text, None).await {
                Ok(k) => Ok(Some(k)),
                Err(e) => {
                    self.ctx.notice(format!("Could not use the key {name}: {e}"));
                    Ok(None)
                }
            };
        }
        let turn = self.ctx.secrets.turn(&store_key);
        let _turn = loop {
            if let Some(saved) = self.ctx.saved(&store_key).await {
                if let Ok(k) = decode(text.clone(), Some(saved.clone())).await {
                    return Ok(Some(k));
                }
                // Unless another connection has put the right one there meanwhile.
                if self.ctx.saved(&store_key).await == Some(saved) {
                    self.ctx.forget(&store_key).await;
                }
            }
            let held = match turn.try_lock() {
                Ok(t) => t,
                Err(_) => {
                    self.ctx.notice(format!("Waiting for {name} to be unlocked for another server…"));
                    turn.lock().await
                }
            };
            // Answered while this one waited: use that, without holding up the others.
            if self.ctx.saved(&store_key).await.is_none() {
                break held;
            }
        };
        for attempt in 0..MAX_TRIES {
            let answer = self
                .ctx
                .ask_secret(Prompt {
                    title: "Unlock key".into(),
                    message: if attempt == 0 {
                        format!("{name} is protected by a passphrase.")
                    } else {
                        format!("That passphrase did not unlock {name}. Try again.")
                    },
                    fields: vec![Field { label: "Passphrase".into(), secret: true }],
                    can_remember: true,
                    action: "Unlock".into(),
                    ..Default::default()
                })
                .await?;
            let value = answer.values.into_iter().next().unwrap_or_default();
            if let Ok(k) = decode(text.clone(), Some(value.clone())).await {
                // Decoding proves the passphrase, whatever the server says next.
                self.ctx.save(Pending { key: store_key, value, remember: answer.remember }).await;
                return Ok(Some(k));
            }
        }
        Err(format!("Could not unlock {name}"))
    }

    async fn agent(&mut self, only: Option<PublicKey>) -> Result<Option<AuthResult>, String> {
        let mut last = None;
        for mut agent in agents().await {
            let Ok(Ok(ids)) = timeout(Duration::from_secs(5), agent.request_identities()).await else {
                continue;
            };
            let keys = ids.into_iter().filter_map(|id| match id {
                AgentIdentity::PublicKey { key, .. } => Some(key),
                _ => None,
            });
            let wanted: Vec<_> = keys
                .filter(|k| only.as_ref().is_none_or(|o| o.key_data() == k.key_data()))
                // Servers give up after about six attempts; leave room for a password.
                .take(4)
                .collect();
            for key in wanted {
                for hash in self.rsa_hashes(key.algorithm().is_rsa()).await? {
                    let attempt = self
                        .handle
                        .authenticate_publickey_with(self.user.clone(), key.clone(), hash, &mut agent)
                        .await;
                    if let Ok(r) = attempt {
                        let stop = !refused(&r);
                        last = Some(r);
                        if stop {
                            return Ok(last);
                        }
                    }
                }
            }
        }
        Ok(last)
    }

    async fn saved_password(&mut self) -> Option<String> {
        if !std::mem::take(&mut self.use_saved) {
            return None;
        }
        self.ctx.saved(&self.password_key).await
    }

    async fn note_failure(&mut self, used_saved: bool) {
        self.pending.retain(|p| p.key != self.password_key);
        if used_saved {
            self.ctx.forget(&self.password_key).await;
        } else {
            self.failures += 1;
        }
    }

    async fn ask_password(&mut self) -> Result<String, String> {
        let who = format!("{}@{}", self.user, self.server.host);
        let prompt = Prompt {
            title: "Password".into(),
            message: if self.failures == 0 { who } else { format!("Access denied for {who}. Try again.") },
            fields: vec![Field { label: "Password".into(), secret: true }],
            can_remember: true,
            action: "Log in".into(),
            ..Default::default()
        };
        let a = self.ctx.ask_secret(prompt).await?;
        let value = a.values.into_iter().next().unwrap_or_default();
        self.pending.push(Pending {
            key: self.password_key.clone(),
            value: value.clone(),
            remember: a.remember,
        });
        Ok(value)
    }

    async fn password(&mut self) -> Result<AuthResult, String> {
        let saved = self.saved_password().await;
        let used_saved = saved.is_some();
        let value = match saved {
            Some(v) => v,
            None => self.ask_password().await?,
        };
        let r = self.handle.authenticate_password(self.user.clone(), value).await.map_err(lost)?;
        if refused(&r) {
            self.note_failure(used_saved).await;
        }
        Ok(r)
    }

    /// The flag is false when the server failed the method without asking anything.
    async fn keyboard_interactive(&mut self) -> Result<(AuthResult, bool), String> {
        let (mut asked, mut used_saved) = (false, false);
        let mut reply = self
            .handle
            .authenticate_keyboard_interactive_start(self.user.clone(), None)
            .await
            .map_err(lost)?;
        loop {
            let responses = match reply {
                Kbd::Success => return Ok((AuthResult::Success, true)),
                Kbd::Failure { remaining_methods, partial_success } => {
                    if asked && !partial_success {
                        self.note_failure(used_saved).await;
                    }
                    return Ok((AuthResult::Failure { remaining_methods, partial_success }, asked));
                }
                Kbd::InfoRequest { prompts, .. } if prompts.is_empty() => Vec::new(),
                Kbd::InfoRequest { prompts, .. }
                    if prompts.len() == 1 && !prompts[0].echo && is_password(&prompts[0].prompt) =>
                {
                    asked = true;
                    vec![match self.saved_password().await {
                        Some(v) => {
                            used_saved = true;
                            v
                        }
                        None => self.ask_password().await?,
                    }]
                }
                Kbd::InfoRequest { name, instructions, prompts } => {
                    asked = true;
                    let count = prompts.len();
                    let prompt = Prompt {
                        title: if name.is_empty() { "Sign-in".into() } else { name },
                        message: if instructions.is_empty() {
                            format!("{}@{}", self.user, self.server.host)
                        } else {
                            instructions
                        },
                        fields: prompts
                            .into_iter()
                            .map(|p| Field {
                                label: p.prompt.trim().trim_end_matches(':').into(),
                                secret: !p.echo,
                            })
                            .collect(),
                        action: "Continue".into(),
                        ..Default::default()
                    };
                    let mut values = self.ctx.ask_secret(prompt).await?.values;
                    values.resize(count, String::new());
                    values
                }
            };
            reply = self
                .handle
                .authenticate_keyboard_interactive_respond(responses)
                .await
                .map_err(lost)?;
        }
    }
}

/// Partial success means the key was fine and the server wants something more.
fn refused(r: &AuthResult) -> bool {
    matches!(r, AuthResult::Failure { partial_success: false, .. })
}

/// The account password, as opposed to a one-time code or a forced password change.
fn is_password(prompt: &str) -> bool {
    let p = prompt.to_lowercase();
    let other = ["one-time", "one time", "otp", "new ", "current", "code"];
    p.contains("password") && !other.iter().any(|w| p.contains(w))
}

fn is_encrypted(text: &str) -> bool {
    if text.trim_start().starts_with("PuTTY-User-Key-File-") {
        return text.lines().any(|l| l.strip_prefix("Encryption:").is_some_and(|v| v.trim() != "none"));
    }
    text.contains("ENCRYPTED")
        || matches!(keys::decode_secret_key(text, None), Err(keys::Error::KeyIsEncrypted))
}

/// Deriving a key from a passphrase is slow on purpose.
async fn decode(text: String, passphrase: Option<String>) -> Result<PrivateKey, String> {
    tokio::task::spawn_blocking(move || {
        keys::decode_secret_key(&text, passphrase.as_deref()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The public key, readable without the passphrase: inside a .ppk, or in a .pub beside it.
fn public_half(text: &str, file: &std::path::Path) -> Option<PublicKey> {
    let mut lines = text.lines();
    if let Some(count) = lines.find_map(|l| l.strip_prefix("Public-Lines:")) {
        let blob: String = lines.take(count.trim().parse().ok()?).collect();
        return keys::parse_public_key_base64(&blob).ok();
    }
    let mut pub_file = file.as_os_str().to_owned();
    pub_file.push(".pub");
    keys::load_public_key(pub_file).ok()
}

type Agent = AgentClient<Box<dyn keys::agent::client::AgentStream + Send + Unpin>>;

#[cfg(windows)]
async fn agents() -> Vec<Agent> {
    let mut found = Vec::new();
    if let Ok(a) = AgentClient::connect_pageant().await {
        found.push(a.dynamic());
    }
    let pipe = AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent");
    if let Ok(Ok(a)) = timeout(Duration::from_secs(2), pipe).await {
        found.push(a.dynamic());
    }
    found
}

#[cfg(unix)]
async fn agents() -> Vec<Agent> {
    AgentClient::connect_env().await.map(|a| a.dynamic()).into_iter().collect()
}
