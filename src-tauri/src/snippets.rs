//! Saved commands, in a file of their own beside `servers.json`.

use crate::store::{read_json, write_json};
use serde::{Deserialize, Serialize};
use std::{io, path::PathBuf};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Snippet {
    pub id: String,
    pub name: String,
    pub command: String,
}

pub struct Snippets {
    path: PathBuf,
}

impl Snippets {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// None until something was saved, which is when the predefined ones apply.
    pub fn load(&self) -> io::Result<Option<Vec<Snippet>>> {
        read_json(&self.path)
    }

    pub fn save(&self, all: &[Snippet]) -> io::Result<()> {
        write_json(&self.path, &all)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_list_and_tells_empty_from_never_saved() {
        let dir = tempfile::tempdir().unwrap();
        let s = Snippets::new(dir.path().join("new/snippets.json"));
        assert_eq!(s.load().unwrap(), None);
        let list = vec![Snippet { id: "1".into(), name: "Disk".into(), command: "df -h\ndu -sh".into() }];
        s.save(&list).unwrap();
        assert_eq!(s.load().unwrap(), Some(list));
        s.save(&[]).unwrap();
        assert_eq!(s.load().unwrap(), Some(vec![]));
    }

    #[test]
    fn a_damaged_file_is_moved_aside() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("snippets.json");
        std::fs::write(&path, "{oops").unwrap();
        assert_eq!(Snippets::new(path).load().unwrap(), None);
        assert_eq!(std::fs::read(dir.path().join("snippets.json.corrupt")).unwrap(), b"{oops");
    }
}
