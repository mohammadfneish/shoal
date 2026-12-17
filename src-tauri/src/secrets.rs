//! Passwords and key passphrases. Kept in memory until the app quits, and in the
//! system keychain (Windows Credential Manager, macOS Keychain) only on request.

use std::{collections::HashMap, sync::Mutex};

const SERVICE: &str = "Shoal";

#[derive(Default)]
pub struct Secrets {
    memory: Mutex<HashMap<String, String>>,
    memory_only: bool,
}

impl Secrets {
    /// Never touches the keychain. For tests.
    pub fn in_memory() -> Self {
        Self { memory_only: true, ..Default::default() }
    }

    fn entry(&self, key: &str) -> Option<keyring::Entry> {
        (!self.memory_only).then(|| keyring::Entry::new(SERVICE, key).ok()).flatten()
    }

    pub fn get(&self, key: &str) -> Option<String> {
        if let Some(v) = self.memory.lock().unwrap().get(key) {
            return Some(v.clone());
        }
        self.entry(key)?.get_password().ok()
    }

    pub fn put(&self, key: &str, value: &str, remember: bool) -> Result<(), String> {
        self.memory.lock().unwrap().insert(key.into(), value.into());
        match self.entry(key) {
            Some(e) if remember => e.set_password(value).map_err(|e| e.to_string()),
            _ => Ok(()),
        }
    }

    pub fn forget(&self, key: &str) {
        self.memory.lock().unwrap().remove(key);
        if let Some(e) = self.entry(key) {
            let _ = e.delete_credential();
        }
    }
}
