//! The saved server list: one JSON file, written atomically.

use serde::{Deserialize, Serialize};
use std::{fs, io, path::PathBuf};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Server {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub user: String,
    /// Path to a private key (.ppk, OpenSSH or PEM). Empty means agent or password.
    pub key_path: String,
    pub group: String,
}

impl Server {
    fn same_target(&self, o: &Server) -> bool {
        self.name == o.name && self.host == o.host && self.port == o.port && self.user == o.user
    }
}

pub struct Store {
    path: PathBuf,
    servers: Vec<Server>,
}

impl Store {
    /// A file that cannot be parsed is moved aside, never overwritten.
    pub fn open(path: PathBuf) -> io::Result<Self> {
        let servers = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(list) => list,
                Err(_) => {
                    fs::rename(&path, path.with_extension("json.corrupt"))?;
                    Vec::new()
                }
            },
            Err(e) if e.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e),
        };
        Ok(Self { path, servers })
    }

    pub fn list(&self) -> Vec<Server> {
        self.servers.clone()
    }

    pub fn get(&self, id: &str) -> Option<Server> {
        self.servers.iter().find(|s| s.id == id).cloned()
    }

    /// Adds the server, or replaces the one with the same id.
    pub fn upsert(&mut self, mut server: Server) -> io::Result<()> {
        let mut next = self.servers.clone();
        if server.id.is_empty() {
            server.id = new_id();
        }
        match next.iter_mut().find(|s| s.id == server.id) {
            Some(slot) => *slot = server,
            None => next.push(server),
        }
        self.commit(next)
    }

    pub fn remove(&mut self, id: &str) -> io::Result<()> {
        let next = self.servers.iter().filter(|s| s.id != id).cloned().collect();
        self.commit(next)
    }

    /// Adds servers that are not already saved. Returns (added, skipped).
    pub fn import(&mut self, incoming: Vec<Server>) -> io::Result<(usize, usize)> {
        let mut next = self.servers.clone();
        let total = incoming.len();
        for mut s in incoming {
            if !next.iter().any(|e| e.same_target(&s)) {
                s.id = new_id();
                next.push(s);
            }
        }
        let added = next.len() - self.servers.len();
        self.commit(next)?;
        Ok((added, total - added))
    }

    /// Points servers whose key file is missing at a file of the same name in `folder`.
    /// This is how keys saved as `C:\keys\prod.ppk` are found again on a Mac.
    pub fn relink_keys(&mut self, folder: &std::path::Path) -> io::Result<usize> {
        let mut next = self.servers.clone();
        let mut fixed = 0;
        for s in next.iter_mut().filter(|s| s.key_missing()) {
            let name = s.key_path.rsplit(['/', '\\']).next().unwrap_or_default();
            let candidate = folder.join(name);
            if !name.is_empty() && candidate.is_file() {
                s.key_path = candidate.to_string_lossy().into_owned();
                fixed += 1;
            }
        }
        self.commit(next)?;
        Ok(fixed)
    }

    pub fn missing_keys(&self) -> usize {
        self.servers.iter().filter(|s| s.key_missing()).count()
    }

    fn commit(&mut self, next: Vec<Server>) -> io::Result<()> {
        if let Some(dir) = self.path.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = self.path.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(&next)?)?;
        fs::rename(&tmp, &self.path)?;
        self.servers = next;
        Ok(())
    }
}

impl Server {
    pub fn key_missing(&self) -> bool {
        !self.key_path.is_empty() && !expand_home(&self.key_path).is_file()
    }
}

pub fn expand_home(path: &str) -> PathBuf {
    match (path.strip_prefix("~/"), dirs::home_dir()) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => PathBuf::from(path),
    }
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server(name: &str, key: &str) -> Server {
        Server {
            name: name.into(),
            host: "h".into(),
            port: 22,
            key_path: key.into(),
            ..Default::default()
        }
    }

    #[test]
    fn importing_twice_adds_nothing_and_survives_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("servers.json");
        let mut s = Store::open(path.clone()).unwrap();
        assert_eq!(s.import(vec![server("a", ""), server("b", "")]).unwrap(), (2, 0));
        assert_eq!(s.import(vec![server("a", ""), server("c", "")]).unwrap(), (1, 1));
        assert_eq!(Store::open(path).unwrap().list(), s.list());
    }

    #[test]
    fn corrupt_file_is_kept_aside() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("servers.json");
        fs::write(&path, "{oops").unwrap();
        assert!(Store::open(path.clone()).unwrap().list().is_empty());
        assert_eq!(fs::read_to_string(path.with_extension("json.corrupt")).unwrap(), "{oops");
    }

    #[test]
    fn windows_key_paths_relink_by_file_name() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("prod.ppk"), "x").unwrap();
        let mut s = Store::open(dir.path().join("servers.json")).unwrap();
        s.import(vec![server("a", r"Z:\nope\prod.ppk"), server("b", r"Z:\nope\other.ppk")]).unwrap();
        assert_eq!(s.missing_keys(), 2);
        assert_eq!(s.relink_keys(dir.path()).unwrap(), 1);
        assert_eq!(s.missing_keys(), 1);
    }
}
