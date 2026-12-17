//! Drives real OpenSSH servers. Needs Docker, so it only runs on request:
//!
//!   docker build -t shoal-sshd tests/sshd
//!   docker run -d --rm --init --name shoal-sshd -p 127.0.0.1:2201-2204:2201-2204 shoal-sshd
//!   docker cp shoal-sshd:/keys target/sshd-keys
//!   cargo test --test sshd -- --ignored
//!   docker stop shoal-sshd

use shoal_lib::{
    hostkeys::HostKeys,
    secrets::Secrets,
    ssh::{passphrase_key, run, run_script, Answer, Ctx, Event, Flow, Input, Prompt, Prompts},
    store::Server,
};
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender},
    time::timeout,
};

struct Rig {
    dir: tempfile::TempDir,
    prompts: Arc<Prompts>,
    secrets: Arc<Secrets>,
}

struct Session {
    events: UnboundedReceiver<Event>,
    input: UnboundedSender<Input>,
    flow: Arc<Flow>,
    prompts: Arc<Prompts>,
    task: tokio::task::JoinHandle<()>,
    asked: Vec<String>,
    notices: String,
}

fn server(port: u16, key: &str) -> Server {
    Server {
        host: "127.0.0.1".into(),
        port,
        user: "tester".into(),
        key_path: if key.is_empty() { String::new() } else { format!("target/sshd-keys/{key}") },
        ..Default::default()
    }
}

impl Rig {
    fn new() -> Self {
        Rig {
            dir: tempfile::tempdir().unwrap(),
            prompts: Arc::default(),
            secrets: Arc::new(Secrets::in_memory()),
        }
    }

    fn known_hosts(&self) -> std::path::PathBuf {
        self.dir.path().join("known_hosts")
    }

    fn open(&self, server: Server) -> Session {
        self.start(|ctx, rx| run(server, ctx, (100, 30), rx))
    }

    fn start<F>(&self, job: impl FnOnce(Ctx, UnboundedReceiver<Input>) -> F) -> Session
    where
        F: std::future::Future<Output = ()> + Send + 'static,
    {
        let (tx, events) = unbounded_channel();
        let (input, rx) = unbounded_channel();
        let flow = Arc::new(Flow::default());
        let ctx = Ctx {
            emit: Arc::new(move |e| drop(tx.send(e))),
            prompts: self.prompts.clone(),
            secrets: self.secrets.clone(),
            host_keys: HostKeys { own: self.known_hosts(), system: None },
            flow: flow.clone(),
        };
        Session {
            events,
            input,
            flow,
            prompts: self.prompts.clone(),
            task: tokio::spawn(job(ctx, rx)),
            asked: vec![],
            notices: String::new(),
        }
    }
}

impl Session {
    async fn next(&mut self) -> Event {
        timeout(Duration::from_secs(60), self.events.recv()).await.expect("timed out").expect("ended")
    }

    /// Answers questions until the shell opens, or returns why it did not.
    async fn until_open(&mut self, reply: impl Fn(&Prompt, usize) -> Option<&'static str>) -> Result<(), String> {
        loop {
            match self.next().await {
                Event::Connected => return Ok(()),
                Event::Closed { message, .. } => return Err(message),
                Event::Notice { text } => self.notices += &text,
                Event::Prompt { id, prompt } => {
                    let n = self.asked.iter().filter(|t| **t == prompt.title).count();
                    self.asked.push(prompt.title.clone());
                    let answer = reply(&prompt, n)
                        .map(|v| Answer { values: vec![v.into()], remember: false });
                    self.prompts.answer(id, answer);
                }
                Event::Data(_) => {}
            }
        }
    }

    fn type_in(&self, s: &str) {
        self.input.send(Input::Data(s.as_bytes().to_vec())).unwrap();
    }

    async fn read_until(&mut self, needle: &str) -> String {
        let mut seen = String::new();
        while !seen.contains(needle) {
            if let Event::Data(d) = self.next().await {
                self.flow.ack(d.len());
                seen += &String::from_utf8_lossy(&d);
            }
        }
        seen
    }
}

fn right(p: &Prompt, _: usize) -> Option<&'static str> {
    Some(match p.title.as_str() {
        "Unlock key" => "hunter2",
        "Password" => "secret",
        _ => "",
    })
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the Docker test server"]
async fn every_key_format_signs_in_and_the_passphrase_is_asked_once() {
    for (key, encrypted) in
        [("plain.ppk", false), ("v3.ppk", true), ("v2.ppk", true), ("rsa", false), ("ed25519", true)]
    {
        let rig = Rig::new();
        let mut a = rig.open(server(2201, key));
        a.until_open(right).await.unwrap_or_else(|e| panic!("{key}: {e} {}", a.notices));
        let expected: &[&str] = if encrypted { &["New server", "Unlock key"] } else { &["New server"] };
        assert_eq!(a.asked, expected, "{key}");
        // A second tab to the same server, while the first is still open.
        let mut b = rig.open(server(2201, key));
        b.until_open(right).await.unwrap();
        assert!(b.asked.is_empty(), "{key}: {:?}", b.asked);
        a.type_in("X=one; echo got-$X\r");
        b.type_in("echo got-${X:-unset}\r");
        a.read_until("got-one").await;
        b.read_until("got-unset").await;
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the Docker test server"]
async fn size_resize_and_clean_exit() {
    let rig = Rig::new();
    let mut s = rig.open(server(2201, "plain.ppk"));
    s.until_open(right).await.unwrap();
    s.type_in("stty size\r");
    s.read_until("30 100").await;
    s.input.send(Input::Resize(77, 22)).unwrap();
    s.type_in("stty size\r");
    s.read_until("22 77").await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    s.type_in("exit 3\r");
    loop {
        if let Event::Closed { clean, message } = s.next().await {
            assert!(clean, "{message}");
            break;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the Docker test server"]
async fn passwords_retry_then_are_reused() {
    for port in [2201, 2204] {
        let rig = Rig::new();
        let wrong_first =
            |p: &Prompt, n: usize| if p.title == "Password" && n == 0 { Some("nope") } else { right(p, n) };
        let mut a = rig.open(server(port, ""));
        a.until_open(wrong_first).await.unwrap();
        assert_eq!(a.asked, ["New server", "Password", "Password"]);
        let mut b = rig.open(server(port, ""));
        b.until_open(right).await.unwrap();
        assert!(b.asked.is_empty());
        let mut c = rig.open(Server { user: "nobody-here".into(), ..server(port, "") });
        assert!(c.until_open(|_, _| Some("bad")).await.is_err());
        assert_eq!(c.asked, ["Password"; 3]);
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the Docker test server"]
async fn key_then_password_and_legacy_server() {
    let rig = Rig::new();
    let mut s = rig.open(server(2202, "v3.ppk"));
    s.until_open(right).await.unwrap();
    assert_eq!(s.asked, ["New server", "Unlock key", "Password"]);
    let mut old = rig.open(server(2203, "v3.ppk"));
    old.until_open(right).await.unwrap_or_else(|e| panic!("{e} {}", old.notices));
    old.type_in("echo legacy-$((40+2))\r");
    old.read_until("legacy-42").await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the Docker test server"]
async fn host_key_refusal_and_change() {
    let rig = Rig::new();
    let mut s = rig.open(server(2201, "plain.ppk"));
    assert!(s.until_open(|_, _| None).await.unwrap_err().contains("not accepted"));
    assert!(!rig.known_hosts().exists());

    let other = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJdD7y3aLq454yWBdwLWbieU1ebz9/cu7/QEXn9OIeZJ";
    std::fs::write(rig.known_hosts(), format!("[127.0.0.1]:2201 {other}\n")).unwrap();
    let mut s = rig.open(server(2201, "plain.ppk"));
    assert!(s.until_open(|_, _| None).await.is_err());
    assert_eq!(s.asked, ["The server's key has changed"]);
    let mut s = rig.open(server(2201, "plain.ppk"));
    s.until_open(right).await.unwrap();
    let mut s = rig.open(server(2201, "plain.ppk"));
    s.until_open(right).await.unwrap();
    assert!(s.asked.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the Docker test server"]
async fn missing_key_falls_back_to_password_and_dead_ports_explain() {
    let rig = Rig::new();
    let mut s = rig.open(server(2201, "gone.ppk"));
    s.until_open(right).await.unwrap();
    assert_eq!(s.asked, ["New server", "Password"]);
    assert!(s.notices.contains("gone.ppk"));
    let mut s = rig.open(server(1, ""));
    assert!(s.until_open(right).await.unwrap_err().contains("Could not reach 127.0.0.1:1"));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the Docker test server"]
async fn slow_screen_holds_output_back_and_ctrl_c_still_works() {
    let rig = Rig::new();
    let mut s = rig.open(server(2201, "plain.ppk"));
    s.until_open(right).await.unwrap();
    s.type_in("yes 0123456789\r");
    // Nothing is acknowledged, so the flood has to stop by itself.
    let mut held = 0;
    while let Ok(Some(e)) = timeout(Duration::from_secs(2), s.events.recv()).await {
        if let Event::Data(d) = e {
            held += d.len();
        }
    }
    assert!((1_000_000..1_200_000).contains(&held), "{held}");
    s.type_in("\x03");
    s.flow.ack(held);
    s.type_in("echo still-$((1+1))-here\r");
    s.read_until("still-2-here").await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the Docker test server"]
async fn closing_a_tab_ends_the_session_on_the_server() {
    let rig = Rig::new();
    let mut a = rig.open(server(2201, "plain.ppk"));
    a.until_open(right).await.unwrap();
    let mut b = rig.open(server(2201, "plain.ppk"));
    b.until_open(right).await.unwrap();
    // The sum keeps the echoed command from looking like its own output.
    b.type_in("echo pid=$$-$((1+1))\r");
    let seen = b.read_until("-2\r\n").await;
    let pid = seen.split("pid=").last().unwrap().split('-').next().unwrap().to_string();
    assert!(pid.parse::<u32>().is_ok(), "{seen}");
    let check = format!("[ -d /proc/{pid} ] && echo is-$((1+1)) || echo gone-$((1+1))\r");
    a.type_in(&check);
    a.read_until("is-2").await;
    b.task.abort();
    tokio::time::sleep(Duration::from_secs(1)).await;
    a.type_in(&check);
    a.read_until("gone-2").await;
}

impl Rig {
    fn script(&self, server: Server, script: &str) -> Session {
        self.start(|ctx, rx| run_script(server, ctx, script.into(), rx))
    }
}

impl Session {
    /// Collects a script's output until it ends: (output, message, succeeded).
    async fn finish(&mut self) -> (String, String, bool) {
        let mut seen = String::new();
        loop {
            match self.next().await {
                Event::Data(d) => {
                    self.flow.ack(d.len());
                    seen += &String::from_utf8_lossy(&d);
                }
                Event::Closed { message, clean } => return (seen, message, clean),
                _ => {}
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the Docker test server"]
async fn scripts_report_output_and_exit_code() {
    let rig = Rig::new();
    let mut s = rig.script(server(2201, "plain.ppk"), "for i in 1 2; do\n  echo line-$i\ndone\necho oops >&2\nexit 3");
    s.until_open(right).await.unwrap();
    let (out, message, clean) = s.finish().await;
    assert!(out.contains("line-1\nline-2\n") && out.contains("oops"), "{out}");
    assert_eq!((message.as_str(), clean), ("Exit code 3", false));

    // `cat` would wait for ever if its input stayed open. The output is larger than what
    // may wait undrawn, so this also covers holding it back.
    let mut s = rig.script(server(2201, "plain.ppk"), "cat; head -c 3000000 /dev/zero | tr '\\0' x");
    s.until_open(right).await.unwrap();
    let (out, message, clean) = s.finish().await;
    assert_eq!((out.len(), message.as_str(), clean), (3_000_000, "Done", true));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the Docker test server"]
async fn stopping_a_script_ends_it_on_the_server() {
    let rig = Rig::new();
    let mut s = rig.script(server(2201, "plain.ppk"), "echo up; exec sleep 98765");
    s.until_open(right).await.unwrap();
    s.read_until("up").await;
    s.input.send(Input::Stop).unwrap();
    assert_eq!(s.finish().await.1, "Stopped");
    tokio::time::sleep(Duration::from_secs(1)).await;
    let mut s = rig.script(server(2201, "plain.ppk"), "ps ax -o args | grep -c '^sleep 9876[5]'");
    s.until_open(right).await.unwrap();
    assert_eq!(s.finish().await.0.trim(), "0");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the Docker test server"]
async fn connections_sharing_a_key_ask_for_its_passphrase_once() {
    let rig = Rig::new();
    let mut first = rig.script(server(2201, "v3.ppk"), "true");
    first.until_open(right).await.unwrap();
    rig.secrets.forget(&passphrase_key(&server(2201, "v3.ppk").key_path));
    let mut runs = tokio::task::JoinSet::new();
    for _ in 0..5 {
        let mut s = rig.script(server(2201, "v3.ppk"), "echo hi");
        runs.spawn(async move {
            s.until_open(right).await.unwrap();
            assert_eq!(s.finish().await.0, "hi\n");
            s.asked.len()
        });
    }
    assert_eq!(runs.join_all().await.into_iter().sum::<usize>(), 1);
}
