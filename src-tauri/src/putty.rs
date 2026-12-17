//! Reads saved PuTTY sessions from the Windows registry, an exported .reg file,
//! or the per-session files that PuTTY for macOS and Linux keeps.

use crate::store::Server;
use std::{collections::HashMap, fs, path::PathBuf};

type Values = HashMap<String, String>;

const SESSIONS_KEY: &str = r"\software\simontatham\putty\sessions\";

/// Sessions saved by PuTTY on this computer.
pub fn local_sessions() -> Vec<Server> {
    let mut found = registry_sessions();
    for dir in unix_dirs() {
        found.extend(dir_sessions(&dir));
    }
    sorted(found)
}

pub fn reg_file_sessions(bytes: &[u8]) -> Vec<Server> {
    sorted(parse_reg(&decode_text(bytes)))
}

fn sorted(mut v: Vec<Server>) -> Vec<Server> {
    v.sort_by_key(|s| s.name.to_lowercase());
    v
}

#[cfg(windows)]
fn registry_sessions() -> Vec<Server> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let Ok(root) =
        RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\SimonTatham\PuTTY\Sessions")
    else {
        return Vec::new();
    };
    root.enum_keys()
        .flatten()
        .filter_map(|name| {
            let key = root.open_subkey(&name).ok()?;
            let mut v = Values::new();
            for field in ["HostName", "UserName", "PublicKeyFile", "Protocol"] {
                if let Ok(s) = key.get_value::<String, _>(field) {
                    v.insert(field.into(), s);
                }
            }
            if let Ok(port) = key.get_value::<u32, _>("PortNumber") {
                v.insert("PortNumber".into(), port.to_string());
            }
            to_server(&name, &v)
        })
        .collect()
}

#[cfg(not(windows))]
fn registry_sessions() -> Vec<Server> {
    Vec::new()
}

fn unix_dirs() -> Vec<PathBuf> {
    if cfg!(windows) {
        return Vec::new();
    }
    let home = dirs::home_dir().unwrap_or_default();
    vec![home.join(".putty/sessions"), home.join(".config/putty/sessions")]
}

fn dir_sessions(dir: &std::path::Path) -> Vec<Server> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|e| {
            let text = decode_text(&fs::read(e.path()).ok()?);
            let values = text
                .lines()
                .filter_map(|l| l.split_once('='))
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect();
            to_server(&e.file_name().to_string_lossy(), &values)
        })
        .collect()
}

fn parse_reg(text: &str) -> Vec<Server> {
    let mut out = Vec::new();
    let mut current: Option<(String, Values)> = None;
    let mut flush = |c: Option<(String, Values)>| {
        if let Some((name, values)) = c {
            out.extend(to_server(&name, &values));
        }
    };
    for line in text.lines().map(str::trim) {
        if let Some(path) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            flush(current.take());
            // ASCII lowering keeps byte offsets, so the index is valid in `path`.
            current = path
                .to_ascii_lowercase()
                .find(SESSIONS_KEY)
                .map(|i| (path[i + SESSIONS_KEY.len()..].to_string(), Values::new()));
        } else if let (Some((_, values)), Some((k, v))) = (current.as_mut(), line.split_once("\"=")) {
            let key = k.trim_start_matches('"').to_string();
            if let Some(hex) = v.strip_prefix("dword:") {
                if let Ok(n) = u32::from_str_radix(hex, 16) {
                    values.insert(key, n.to_string());
                }
            } else if let Some(s) = v.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
                values.insert(key, unescape_reg(s));
            }
        }
    }
    flush(current);
    out
}

fn unescape_reg(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        out.push(if c == '\\' { chars.next().unwrap_or('\\') } else { c });
    }
    out
}

/// None for anything that is not a usable SSH session (templates, serial, telnet).
fn to_server(raw_name: &str, v: &Values) -> Option<Server> {
    let get = |k: &str| v.get(k).map(|s| s.trim()).unwrap_or_default();
    let protocol = get("Protocol");
    if !protocol.is_empty() && protocol != "ssh" {
        return None;
    }
    // PuTTY lets people save "user@host" in the host field.
    let (user, host) = match get("HostName").rsplit_once('@') {
        Some((u, h)) => (u, h),
        None => (get("UserName"), get("HostName")),
    };
    if host.is_empty() {
        return None;
    }
    Some(Server {
        id: String::new(),
        name: unmunge(raw_name),
        host: host.into(),
        port: get("PortNumber").parse().ok().filter(|p| *p != 0).unwrap_or(22),
        user: user.into(),
        key_path: get("PublicKeyFile").into(),
        group: String::new(),
    })
}

/// PuTTY stores awkward characters in session names as %XX.
fn unmunge(name: &str) -> String {
    let b = name.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = (b[i] == b'%')
            .then(|| b.get(i + 1..i + 3))
            .flatten()
            .and_then(|h| std::str::from_utf8(h).ok())
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match hex {
            Some(c) => {
                out.push(c);
                i += 3;
            }
            None => {
                out.push(b[i]);
                i += 1;
            }
        }
    }
    utf8_or_latin1(&out)
}

/// regedit writes UTF-16 with a BOM; "Win9x/NT4" exports and Unix files are bytes.
fn decode_text(bytes: &[u8]) -> String {
    match bytes {
        [0xFF, 0xFE, rest @ ..] => {
            let units: Vec<u16> =
                rest.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            String::from_utf16_lossy(&units)
        }
        [0xEF, 0xBB, 0xBF, rest @ ..] => utf8_or_latin1(rest),
        _ => utf8_or_latin1(bytes),
    }
}

fn utf8_or_latin1(b: &[u8]) -> String {
    String::from_utf8(b.to_vec()).unwrap_or_else(|_| b.iter().map(|&c| c as char).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const REG: &str = r#"Windows Registry Editor Version 5.00

[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY]

[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Default%20Settings]
"HostName"=""
"Protocol"="ssh"

[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\My%20Prod%20%231]
"HostName"="deploy@10.0.0.5"
"Protocol"="ssh"
"PortNumber"=dword:00000899
"PublicKeyFile"="C:\\keys\\prod.ppk"
"UserName"="ignored"

[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\router]
"HostName"="10.0.0.1"
"Protocol"="telnet"

[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\SshHostKeys]
"rsa2@22:10.0.0.5"="0x10001,0xabc"
"#;

    fn check(list: &[Server]) {
        assert_eq!(list.len(), 1);
        let s = &list[0];
        assert_eq!((s.name.as_str(), s.host.as_str(), s.port), ("My Prod #1", "10.0.0.5", 2201));
        assert_eq!((s.user.as_str(), s.key_path.as_str()), ("deploy", r"C:\keys\prod.ppk"));
    }

    #[test]
    fn reg_file_utf16_and_utf8() {
        check(&reg_file_sessions(REG.as_bytes()));
        let mut utf16 = vec![0xFF, 0xFE];
        utf16.extend(REG.replace('\n', "\r\n").encode_utf16().flat_map(u16::to_le_bytes));
        check(&reg_file_sessions(&utf16));
    }

    #[test]
    fn unix_session_files() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("web%201"),
            "Protocol=ssh\nHostName=web.example\nUserName=root\nPortNumber=22\nPublicKeyFile=/k/a.ppk\n",
        )
        .unwrap();
        let list = dir_sessions(dir.path());
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].name.as_str(), list[0].user.as_str()), ("web 1", "root"));
    }

    #[test]
    fn odd_names() {
        assert_eq!(unmunge("100%"), "100%");
        assert_eq!(unmunge("caf%E9"), "café");
        assert_eq!(unmunge("caf%C3%A9"), "café");
    }
}
