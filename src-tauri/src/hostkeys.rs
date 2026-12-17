//! Host key trust. Shoal keeps its own known_hosts file and also honours
//! ~/.ssh/known_hosts, which it never modifies.

use russh::keys::{known_hosts, PublicKey};
use std::{fs, io, path::PathBuf, sync::Mutex};

/// Several tabs may trust hosts at the same moment.
static WRITE: Mutex<()> = Mutex::new(());

#[derive(Debug, PartialEq)]
pub enum Trust {
    Known,
    New,
    Changed,
}

#[derive(Clone)]
pub struct HostKeys {
    pub own: PathBuf,
    pub system: Option<PathBuf>,
}

impl HostKeys {
    fn recorded(&self, path: &PathBuf, host: &str, port: u16) -> Vec<PublicKey> {
        known_hosts::known_host_keys_path(host, port, path)
            .map(|v| v.into_iter().map(|(_, k)| k).collect())
            .unwrap_or_default()
    }

    /// Keys on record for a host. Shoal's own record wins over the system one.
    pub fn for_host(&self, host: &str, port: u16) -> Vec<PublicKey> {
        let own = self.recorded(&self.own, host, port);
        match &self.system {
            Some(path) if own.is_empty() => self.recorded(path, host, port),
            _ => own,
        }
    }

    pub fn check(&self, host: &str, port: u16, key: &PublicKey) -> Trust {
        let recorded = self.for_host(host, port);
        if recorded.iter().any(|k| k.key_data() == key.key_data()) {
            Trust::Known
        } else if recorded.is_empty() {
            Trust::New
        } else {
            Trust::Changed
        }
    }

    /// Records `key` as the only key for this host in Shoal's own file.
    pub fn trust(&self, host: &str, port: u16, key: &PublicKey) -> io::Result<()> {
        let _guard = WRITE.lock().unwrap();
        let id = if port == 22 { host.to_string() } else { format!("[{host}]:{port}") };
        let old = fs::read_to_string(&self.own).unwrap_or_default();
        let mut text: String = old
            .lines()
            .filter(|l| !l.trim().is_empty() && l.split(' ').next() != Some(id.as_str()))
            .map(|l| format!("{l}\n"))
            .collect();
        let line = key.to_openssh().map_err(|e| io::Error::other(e.to_string()))?;
        text.push_str(&format!("{id} {line}\n"));
        if let Some(dir) = self.own.parent() {
            fs::create_dir_all(dir)?;
        }
        fs::write(&self.own, text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh::keys::parse_public_key_base64;

    #[test]
    fn new_known_changed_replaced() {
        let a = parse_public_key_base64("AAAAC3NzaC1lZDI1NTE5AAAAIJdD7y3aLq454yWBdwLWbieU1ebz9/cu7/QEXn9OIeZJ").unwrap();
        let b = parse_public_key_base64("AAAAC3NzaC1lZDI1NTE5AAAAILIG2T/B0l0gaqj3puu510tu9N1OkQ4znY3LYuEm5zCF").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let keys = HostKeys { own: dir.path().join("known_hosts"), system: None };
        for port in [22, 2222] {
            assert_eq!(keys.check("h", port, &a), Trust::New);
            keys.trust("h", port, &a).unwrap();
            assert_eq!(keys.check("h", port, &a), Trust::Known);
            assert_eq!(keys.check("h", port, &b), Trust::Changed);
            keys.trust("h", port, &b).unwrap();
            assert_eq!(keys.check("h", port, &b), Trust::Known);
            assert_eq!(keys.check("h", port, &a), Trust::Changed);
        }
    }
}
