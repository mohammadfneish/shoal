//! Saved servers and their category tree: one JSON file, written atomically.
//! The order of both lists is the order shown on screen.

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
};

/// Always present and cannot be deleted. Servers without a category live here.
pub const DEFAULT: &str = "default";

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
    pub category: String,
    /// Version 0.1 had flat groups. Read once, to turn them into categories.
    #[serde(skip_serializing)]
    pub group: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Category {
    pub id: String,
    pub name: String,
    /// An emoji, a `data:image/png` URL, or empty for the plain folder.
    pub icon: String,
    /// Empty for a top-level category.
    pub parent: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Data {
    pub categories: Vec<Category>,
    pub servers: Vec<Server>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum File {
    V1(Vec<Server>),
    V2(Data),
}

trait Item {
    fn id(&self) -> &str;
}
impl Item for Server {
    fn id(&self) -> &str {
        &self.id
    }
}
impl Item for Category {
    fn id(&self) -> &str {
        &self.id
    }
}

impl Server {
    fn same_target(&self, o: &Server) -> bool {
        self.name == o.name && self.host == o.host && self.port == o.port && self.user == o.user
    }

    pub fn key_missing(&self) -> bool {
        !self.key_path.is_empty() && !expand_home(&self.key_path).is_file()
    }
}

impl Data {
    fn category(&self, id: &str) -> Option<&Category> {
        self.categories.iter().find(|c| c.id == id)
    }

    /// Whether `id` is `ancestor` or sits somewhere below it.
    fn is_within(&self, id: &str, ancestor: &str) -> bool {
        let mut at = id;
        // Bounded, so a damaged file with a loop cannot hang the app.
        for _ in 0..=self.categories.len() {
            if at == ancestor {
                return true;
            }
            match self.category(at) {
                Some(c) => at = &c.parent,
                None => return false,
            }
        }
        true
    }

    fn check_parent(&self, id: &str, parent: &str) -> io::Result<()> {
        if !parent.is_empty() && self.category(parent).is_none() {
            return Err(io::Error::other("That category no longer exists"));
        }
        if !parent.is_empty() && self.is_within(parent, id) {
            return Err(io::Error::other("A category cannot go inside itself"));
        }
        Ok(())
    }

    /// Repairs anything that would hide a server or category from the tree.
    fn normalize(&mut self) {
        if self.category(DEFAULT).is_none() {
            self.categories.insert(
                0,
                Category { id: DEFAULT.into(), name: "Default".into(), ..Default::default() },
            );
        }
        for i in 0..self.categories.len() {
            let (id, parent) = (self.categories[i].id.clone(), self.categories[i].parent.clone());
            if self.check_parent(&id, &parent).is_err() {
                self.categories[i].parent.clear();
            }
        }
        let known: HashSet<String> = self.categories.iter().map(|c| c.id.clone()).collect();
        for s in self.servers.iter_mut().filter(|s| !known.contains(&s.category)) {
            s.category = DEFAULT.into();
        }
    }

    fn from_v1(mut servers: Vec<Server>) -> Self {
        servers.sort_by_key(|s| s.name.to_lowercase());
        let mut names: Vec<_> = servers.iter().map(|s| s.group.clone()).filter(|g| !g.is_empty()).collect();
        names.sort();
        names.dedup();
        let categories: Vec<_> =
            names.into_iter().map(|name| Category { id: new_id(), name, ..Default::default() }).collect();
        for s in &mut servers {
            if let Some(c) = categories.iter().find(|c| c.name == s.group) {
                s.category = c.id.clone();
            }
            s.group.clear();
        }
        Data { categories, servers }
    }
}

/// Moves the items in `ids` so that they sit just before `before`, or at the end.
fn relocate<T: Item>(list: &mut Vec<T>, ids: &[String], before: Option<&str>) {
    let is_moving = |x: &T| ids.iter().any(|i| i == x.id());
    let end = before.and_then(|b| list.iter().position(|x| x.id() == b)).unwrap_or(list.len());
    let at = list[..end].iter().filter(|x| !is_moving(x)).count();
    let (moving, mut rest): (Vec<T>, Vec<T>) = std::mem::take(list).into_iter().partition(is_moving);
    let tail = rest.split_off(at);
    rest.extend(moving);
    rest.extend(tail);
    *list = rest;
}

/// Puts the items in `ids` in that order, using only the places they already hold.
fn arrange<T: Item + Clone>(list: &mut [T], ids: &[String]) {
    let wanted: Vec<T> =
        ids.iter().filter_map(|id| list.iter().find(|x| x.id() == id).cloned()).collect();
    let places: Vec<usize> = (0..list.len()).filter(|&i| ids.iter().any(|id| id == list[i].id())).collect();
    if places.len() == wanted.len() {
        for (place, item) in places.into_iter().zip(wanted) {
            list[place] = item;
        }
    }
}

pub struct Store {
    path: PathBuf,
    data: Data,
    /// Set in the Mac App Store version: chosen key files are copied here. See `keep_key`.
    keys: Option<PathBuf>,
}

impl Store {
    pub fn open(path: PathBuf) -> io::Result<Self> {
        let mut data = match read_json(&path)? {
            Some(File::V2(data)) => data,
            Some(File::V1(servers)) => {
                // Version 0.1 cannot read what is saved from now on.
                fs::copy(&path, path.with_extension("v1.json"))?;
                Data::from_v1(servers)
            }
            None => Data::default(),
        };
        data.normalize();
        Ok(Self { path, data, keys: None })
    }

    /// Copies key files into `dir` from now on, when a server is saved or its key relinked.
    pub fn keep_keys_in(&mut self, dir: PathBuf) {
        self.keys = Some(dir);
    }

    pub fn data(&self) -> &Data {
        &self.data
    }

    pub fn get(&self, id: &str) -> Option<Server> {
        self.data.servers.iter().find(|s| s.id == id).cloned()
    }

    /// Adds the server, or replaces the one with the same id.
    pub fn save_server(&mut self, mut server: Server) -> io::Result<()> {
        if server.id.is_empty() {
            server.id = new_id();
        }
        if let Some(dir) = &self.keys {
            server.key_path = keep_key(&server.key_path, dir);
        }
        self.edit(|d| {
            match d.servers.iter_mut().find(|s| s.id == server.id) {
                Some(slot) => *slot = server,
                None => d.servers.push(server),
            }
            Ok(())
        })
    }

    pub fn delete_servers(&mut self, ids: &[String]) -> io::Result<()> {
        self.edit(|d| {
            d.servers.retain(|s| !ids.contains(&s.id));
            Ok(())
        })
    }

    pub fn move_servers(&mut self, ids: &[String], category: &str, before: Option<&str>) -> io::Result<()> {
        self.edit(|d| {
            if d.category(category).is_none() {
                return Err(io::Error::other("That category no longer exists"));
            }
            for s in d.servers.iter_mut().filter(|s| ids.contains(&s.id)) {
                s.category = category.into();
            }
            relocate(&mut d.servers, ids, before);
            Ok(())
        })
    }

    /// Adds the category, or replaces the one with the same id. Returns the id.
    pub fn save_category(&mut self, mut category: Category) -> io::Result<String> {
        category.name = category.name.trim().to_string();
        if category.name.is_empty() {
            return Err(io::Error::other("A category needs a name"));
        }
        if category.id.is_empty() {
            category.id = new_id();
        }
        let id = category.id.clone();
        self.edit(|d| {
            d.check_parent(&category.id, &category.parent)?;
            match d.categories.iter_mut().find(|c| c.id == category.id) {
                Some(slot) => *slot = category,
                None => d.categories.push(category),
            }
            Ok(())
        })?;
        Ok(id)
    }

    pub fn move_category(&mut self, id: &str, parent: &str, before: Option<&str>) -> io::Result<()> {
        self.edit(|d| {
            d.check_parent(id, parent)?;
            if let Some(c) = d.categories.iter_mut().find(|c| c.id == id) {
                c.parent = parent.into();
            }
            relocate(&mut d.categories, &[id.to_string()], before);
            Ok(())
        })
    }

    /// Deletes only the category. What was in it moves up one level.
    pub fn delete_category(&mut self, id: &str) -> io::Result<()> {
        self.edit(|d| {
            if id == DEFAULT {
                return Err(io::Error::other("The default category cannot be deleted"));
            }
            let Some(parent) = d.category(id).map(|c| c.parent.clone()) else {
                return Ok(());
            };
            d.categories.retain(|c| c.id != id);
            for c in d.categories.iter_mut().filter(|c| c.parent == id) {
                c.parent = parent.clone();
            }
            for s in d.servers.iter_mut().filter(|s| s.category == id) {
                s.category = if parent.is_empty() { DEFAULT.into() } else { parent.clone() };
            }
            Ok(())
        })
    }

    /// Reorders siblings, for "sort A to Z".
    pub fn arrange(&mut self, ids: &[String]) -> io::Result<()> {
        self.edit(|d| {
            arrange(&mut d.categories, ids);
            arrange(&mut d.servers, ids);
            Ok(())
        })
    }

    /// Adds servers that are not already saved. Returns (added, skipped).
    pub fn import(&mut self, incoming: Vec<Server>) -> io::Result<(usize, usize)> {
        let (before, total) = (self.data.servers.len(), incoming.len());
        self.edit(|d| {
            for mut s in incoming {
                if !d.servers.iter().any(|e| e.same_target(&s)) {
                    s.id = new_id();
                    d.servers.push(s);
                }
            }
            Ok(())
        })?;
        let added = self.data.servers.len() - before;
        Ok((added, total - added))
    }

    /// Points servers whose key file is missing at a file of the same name in `folder`.
    /// This is how keys saved as `C:\keys\prod.ppk` are found again on a Mac.
    pub fn relink_keys(&mut self, folder: &Path) -> io::Result<usize> {
        let mut fixed = 0;
        let keys = self.keys.clone();
        self.edit(|d| {
            for s in d.servers.iter_mut().filter(|s| s.key_missing()) {
                let name = s.key_path.rsplit(['/', '\\']).next().unwrap_or_default();
                let candidate = folder.join(name);
                if !name.is_empty() && candidate.is_file() {
                    s.key_path = candidate.to_string_lossy().into_owned();
                    if let Some(dir) = &keys {
                        s.key_path = keep_key(&s.key_path, dir);
                    }
                    fixed += 1;
                }
            }
            Ok(())
        })?;
        Ok(fixed)
    }

    pub fn missing_keys(&self) -> usize {
        self.data.servers.iter().filter(|s| s.key_missing()).count()
    }

    /// Nothing changes in memory unless the change was valid and reached the disk.
    fn edit(&mut self, change: impl FnOnce(&mut Data) -> io::Result<()>) -> io::Result<()> {
        let mut next = self.data.clone();
        change(&mut next)?;
        next.normalize();
        write_json(&self.path, &next)?;
        self.data = next;
        Ok(())
    }
}

/// None when there is no file. One that cannot be parsed is moved aside, never overwritten.
pub fn read_json<T: DeserializeOwned>(path: &Path) -> io::Result<Option<T>> {
    match fs::read(path) {
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(value) => Ok(Some(value)),
            Err(_) => {
                fs::rename(path, path.with_extension("json.corrupt"))?;
                Ok(None)
            }
        },
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// Replaces the file in one step, so a crash never leaves half of it.
pub fn write_json<T: Serialize>(path: &Path, value: &T) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(value)?)?;
    fs::rename(&tmp, path)
}

pub fn expand_home(path: &str) -> PathBuf {
    match (path.strip_prefix("~/"), dirs::home_dir()) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => PathBuf::from(path),
    }
}

/// Copies a key file into `dir` and returns the copy's path. The Mac App Store version runs
/// in a sandbox, where a file the user picked can be read only until Shoal quits; a copy in
/// Shoal's own folder keeps working. A key that is already in `dir`, or that cannot be read
/// now, keeps its path. A different key with the same name gets a number added.
pub fn keep_key(path: &str, dir: &Path) -> String {
    let source = expand_home(path);
    if path.is_empty() || source.starts_with(dir) {
        return path.into();
    }
    let Ok(bytes) = fs::read(&source) else { return path.into() };
    if fs::create_dir_all(dir).is_err() {
        return path.into();
    }
    let name = source.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "key".into());
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem.to_string(), format!(".{ext}")),
        _ => (name.clone(), String::new()),
    };
    for n in 1.. {
        let target = if n == 1 { dir.join(&name) } else { dir.join(format!("{stem}-{n}{ext}")) };
        match fs::read(&target) {
            Ok(existing) if existing == bytes => return target.to_string_lossy().into_owned(),
            Ok(_) => continue,
            Err(_) => {
                return match write_private(&target, &bytes) {
                    Ok(()) => target.to_string_lossy().into_owned(),
                    Err(_) => path.into(),
                }
            }
        }
    }
    unreachable!()
}

/// A private key must be readable by its owner only, or OpenSSH-style tools refuse it.
fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)?.write_all(bytes)
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server(name: &str, key: &str) -> Server {
        Server { name: name.into(), host: "h".into(), port: 22, key_path: key.into(), ..Default::default() }
    }

    fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path().join("servers.json")).unwrap();
        (dir, store)
    }

    fn add(s: &mut Store, name: &str, parent: &str) -> String {
        s.save_category(Category { name: name.into(), parent: parent.into(), ..Default::default() }).unwrap()
    }

    /// "parent/name" for every category, in order.
    fn shape(s: &Store) -> Vec<String> {
        let d = s.data();
        let name = |id: &str| d.category(id).map(|c| c.name.clone()).unwrap_or_default();
        d.categories.iter().map(|c| format!("{}/{}", name(&c.parent), c.name)).collect()
    }

    fn names_in(s: &Store, category: &str) -> String {
        s.data().servers.iter().filter(|x| x.category == category).map(|x| x.name.as_str()).collect()
    }

    fn ids(s: &Store, names: &str) -> Vec<String> {
        let find = |n: char| s.data().servers.iter().find(|x| x.name == n.to_string()).unwrap().id.clone();
        names.chars().map(find).collect()
    }

    #[test]
    fn importing_twice_adds_nothing_and_survives_reopen() {
        let (dir, mut s) = store();
        assert_eq!(s.import(vec![server("a", ""), server("b", "")]).unwrap(), (2, 0));
        assert_eq!(s.import(vec![server("a", ""), server("c", "")]).unwrap(), (1, 1));
        assert_eq!(names_in(&s, DEFAULT), "abc");
        assert_eq!(Store::open(dir.path().join("servers.json")).unwrap().data(), s.data());
    }

    #[test]
    fn version_1_files_keep_every_server_and_a_backup() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("servers.json");
        let old = r#"[{"id":"2","name":"b","host":"h","port":22,"user":"u","keyPath":"k","group":""},
                      {"id":"1","name":"A","host":"h","port":22,"user":"","keyPath":"","group":"Prod"}]"#;
        fs::write(&path, old).unwrap();
        let mut s = Store::open(path.clone()).unwrap();
        assert_eq!(shape(&s), ["/Default", "/Prod"]);
        assert_eq!(names_in(&s, DEFAULT), "b");
        assert_eq!((s.get("2").unwrap().key_path.as_str(), s.get("2").unwrap().user.as_str()), ("k", "u"));
        assert_eq!(fs::read_to_string(dir.path().join("servers.v1.json")).unwrap(), old);
        s.arrange(&[]).unwrap();
        assert_eq!(Store::open(path).unwrap().data(), s.data());
    }

    #[test]
    fn corrupt_file_is_kept_aside() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("servers.json");
        fs::write(&path, "{oops").unwrap();
        assert!(Store::open(path.clone()).unwrap().data().servers.is_empty());
        assert_eq!(fs::read_to_string(path.with_extension("json.corrupt")).unwrap(), "{oops");
    }

    #[test]
    fn kept_keys_are_copied_once_and_never_mixed_up() {
        let dir = tempfile::tempdir().unwrap();
        let (outside, keys) = (dir.path().join("picked"), dir.path().join("keys"));
        fs::create_dir_all(outside.join("other")).unwrap();
        fs::write(outside.join("id_ed25519"), "A").unwrap();
        fs::write(outside.join("other/id_ed25519"), "B").unwrap();
        let first = keep_key(&outside.join("id_ed25519").to_string_lossy(), &keys);
        assert_eq!(fs::read_to_string(&first).unwrap(), "A");
        assert!(Path::new(&first).starts_with(&keys));
        // The same key again: the same copy. Another key of that name: a second copy.
        assert_eq!(keep_key(&outside.join("id_ed25519").to_string_lossy(), &keys), first);
        let second = keep_key(&outside.join("other/id_ed25519").to_string_lossy(), &keys);
        assert!(second.ends_with("id_ed25519-2"), "{second}");
        assert_eq!(fs::read_to_string(&second).unwrap(), "B");
        // Kept already, unreadable or empty: the path stays as it is.
        assert_eq!(keep_key(&first, &keys), first);
        assert_eq!(keep_key("/nowhere/key.ppk", &keys), "/nowhere/key.ppk");
        assert_eq!(keep_key("", &keys), "");

        let mut store = Store::open(dir.path().join("servers.json")).unwrap();
        store.keep_keys_in(keys.clone());
        let picked = outside.join("deploy.ppk");
        fs::write(&picked, "C").unwrap();
        store.save_server(server("a", &picked.to_string_lossy())).unwrap();
        let saved = &store.data().servers[0].key_path;
        assert_eq!(Path::new(saved), keys.join("deploy.ppk"));
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&fs::metadata(saved).unwrap().permissions()) & 0o777, 0o600);
    }

    #[test]
    fn windows_key_paths_relink_by_file_name() {
        let (dir, mut s) = store();
        fs::write(dir.path().join("prod.ppk"), "x").unwrap();
        s.import(vec![server("a", r"Z:\nope\prod.ppk"), server("b", r"Z:\nope\other.ppk")]).unwrap();
        assert_eq!(s.missing_keys(), 2);
        assert_eq!(s.relink_keys(dir.path()).unwrap(), 1);
        assert_eq!(s.missing_keys(), 1);
    }

    #[test]
    fn categories_nest_move_and_refuse_loops() {
        let (_dir, mut s) = store();
        let a = add(&mut s, "a", "");
        let b = add(&mut s, "b", &a);
        let c = add(&mut s, "c", &b);
        for parent in [&a, &b, &c] {
            assert!(s.move_category(&a, parent, None).is_err());
        }
        assert_eq!(shape(&s), ["/Default", "/a", "a/b", "b/c"]);
        s.move_category(&c, "", Some(DEFAULT)).unwrap();
        assert_eq!(shape(&s), ["/c", "/Default", "/a", "a/b"]);
        s.move_category(&c, &a, Some(&b)).unwrap();
        assert_eq!(shape(&s), ["/Default", "/a", "a/c", "a/b"]);
        assert!(s.save_category(Category { name: "  ".into(), ..Default::default() }).is_err());
    }

    #[test]
    fn servers_move_together_and_into_place() {
        let (_dir, mut s) = store();
        s.import("abcde".chars().map(|c| server(&c.to_string(), "")).collect()).unwrap();
        let x = add(&mut s, "x", "");
        let (be, a, b, d) = (ids(&s, "be"), ids(&s, "a"), ids(&s, "b"), ids(&s, "d"));
        s.move_servers(&be, &x, None).unwrap();
        assert_eq!((names_in(&s, DEFAULT), names_in(&s, &x)), ("acd".into(), "be".into()));
        s.move_servers(&a, &x, Some(&be[1])).unwrap();
        assert_eq!(names_in(&s, &x), "bae");
        s.move_servers(&d, DEFAULT, Some(&ids(&s, "c")[0])).unwrap();
        assert_eq!(names_in(&s, DEFAULT), "dc");
        // Dropping a selection on one of its own members keeps it together.
        s.move_servers(&be, &x, Some(&b[0])).unwrap();
        assert_eq!(names_in(&s, &x), "bea");
        assert!(s.move_servers(&a, "gone", None).is_err());
    }

    #[test]
    fn deleting_a_category_never_deletes_servers() {
        let (_dir, mut s) = store();
        s.import(vec![server("a", ""), server("b", "")]).unwrap();
        let top = add(&mut s, "top", "");
        let sub = add(&mut s, "sub", &top);
        let leaf = add(&mut s, "leaf", &sub);
        let (a, b) = (ids(&s, "a"), ids(&s, "b"));
        s.move_servers(&a, &sub, None).unwrap();
        s.move_servers(&b, &leaf, None).unwrap();
        s.delete_category(&sub).unwrap();
        assert_eq!(shape(&s), ["/Default", "/top", "top/leaf"]);
        assert_eq!((names_in(&s, &top), names_in(&s, &leaf)), ("a".into(), "b".into()));
        s.delete_category(&top).unwrap();
        assert_eq!(names_in(&s, DEFAULT), "a");
        assert!(s.delete_category(DEFAULT).is_err());
    }

    #[test]
    fn arranging_leaves_other_items_where_they_are() {
        let (_dir, mut s) = store();
        s.import("dbca".chars().map(|c| server(&c.to_string(), "")).collect()).unwrap();
        let order = ids(&s, "abd");
        s.arrange(&order).unwrap();
        assert_eq!(names_in(&s, DEFAULT), "abcd");
    }

    #[test]
    fn damaged_trees_are_repaired() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("servers.json");
        fs::write(
            &path,
            r#"{"categories":[{"id":"a","name":"a","parent":"b"},{"id":"b","name":"b","parent":"a"},
                {"id":"c","name":"c","parent":"gone"}],"servers":[{"id":"1","name":"s","category":"gone"}]}"#,
        )
        .unwrap();
        let s = Store::open(path).unwrap();
        assert_eq!(shape(&s), ["/Default", "/a", "a/b", "/c"]);
        assert_eq!(names_in(&s, DEFAULT), "s");
    }
}
