//! Looks for a newer Shoal on the CDN and installs it, the way Remote Connection does.
//!
//! `scripts/publish.mjs` uploads `<BASE>/<os>/latest.json` with the version, the installer's
//! URL, size and SHA-256. On Windows the installer is downloaded, checked and run in passive
//! mode, which closes Shoal, installs and starts it again. A Linux AppImage is downloaded,
//! checked and put in place of the running one, which then starts again. On macOS, and for a
//! Linux .deb or .rpm install, the new package opens in the browser. Copies from the Microsoft Store or the App Store never update themselves.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{cmp::Ordering, io::Read, time::Duration};

/// Where `scripts/publish.mjs` uploads. `SHOAL_UPDATE_URL` replaces it, to test against
/// another server.
const BASE: &str = "https://devlance.ams3.cdn.digitaloceanspaces.com/installation/shoal";

#[cfg(windows)]
const OS: &str = "windows";
#[cfg(target_os = "macos")]
const OS: &str = "mac";
#[cfg(not(any(windows, target_os = "macos")))]
const OS: &str = "linux";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Asset {
    pub file: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
}

#[derive(Debug, Deserialize)]
struct Manifest {
    version: String,
    #[serde(default)]
    notes: String,
    #[serde(flatten)]
    main: Asset,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Update {
    pub version: String,
    pub notes: String,
    pub asset: Asset,
}

/// How this copy was installed, which decides who updates it.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    /// From our installer or dmg: Shoal updates itself.
    Direct,
    /// From the Microsoft Store or the App Store, which do the updating.
    Store,
    /// A debug build: checks only when asked and never installs.
    Dev,
}

pub fn channel() -> Channel {
    if is_store_copy() {
        Channel::Store
    } else if cfg!(debug_assertions) {
        Channel::Dev
    } else {
        Channel::Direct
    }
}

/// An MSIX package, as the Store installs, gives the process a package identity.
#[cfg(windows)]
fn is_store_copy() -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentPackageFullName(length: *mut u32, name: *mut u16) -> i32;
    }
    const APPMODEL_ERROR_NO_PACKAGE: i32 = 15700;
    let mut length = 0u32;
    // SAFETY: with a length of 0 the function only reports the length it would need.
    let status = unsafe { GetCurrentPackageFullName(&mut length, std::ptr::null_mut()) };
    status != APPMODEL_ERROR_NO_PACKAGE
}

/// The App Store build is made with SHOAL_APP_STORE set (see .github/workflows/appstore.yml),
/// so it never updates itself, even before the store adds its receipt to the bundle
/// (Shoal.app/Contents/_MASReceipt/receipt), as in App Review and TestFlight.
#[cfg(target_os = "macos")]
fn is_store_copy() -> bool {
    let receipt = std::env::current_exe()
        .ok()
        .and_then(|exe| Some(exe.parent()?.parent()?.join("_MASReceipt/receipt")));
    option_env!("SHOAL_APP_STORE").is_some_and(|v| !v.is_empty()) || receipt.is_some_and(|r| r.exists())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn is_store_copy() -> bool {
    false
}

/// Orders versions like `1.2.10` > `1.2.9` and `1.0.0` > `1.0.0-beta`, as Remote Connection does.
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    fn parse(v: &str) -> (Vec<u64>, &str) {
        let v = v.trim().trim_start_matches('v');
        let (core, pre) = v.split_once('-').unwrap_or((v, ""));
        (core.split('.').map(|n| n.parse().unwrap_or(0)).collect(), pre)
    }
    let ((x, xp), (y, yp)) = (parse(a), parse(b));
    for i in 0..x.len().max(y.len()) {
        match x.get(i).unwrap_or(&0).cmp(y.get(i).unwrap_or(&0)) {
            Ordering::Equal => {}
            other => return other,
        }
    }
    match (xp.is_empty(), yp.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => xp.cmp(yp),
    }
}

/// Builds without a real version (0.0.0, *-dev) never report updates.
pub fn is_dev_version(v: &str) -> bool {
    v.starts_with("0.0.0") || v.to_ascii_lowercase().contains("dev")
}

/// The installer for this computer: the right kind of file, for this processor if the
/// release has several.
fn pick_asset(m: &Manifest) -> Option<Asset> {
    pick_asset_for(m, OS, appimage().is_some())
}

fn pick_asset_for(m: &Manifest, os: &str, appimage: bool) -> Option<Asset> {
    let ext = match os {
        "mac" => ".dmg",
        "linux" if appimage => ".appimage",
        "linux" => ".deb",
        _ => ".exe",
    };
    let arch = match (os, std::env::consts::ARCH) {
        ("mac", _) => ["universal", std::env::consts::ARCH],
        ("linux", "aarch64") => ["arm64", "aarch64"],
        ("linux", _) => ["amd64", "x86_64"],
        (_, "aarch64") => ["arm64", "aarch64"],
        _ => ["x64", "x86_64"],
    };
    let mut all = vec![m.main.clone()];
    all.extend(m.assets.iter().cloned());
    let fits: Vec<Asset> = all.into_iter().filter(|a| a.file.to_ascii_lowercase().ends_with(ext)).collect();
    fits.iter()
        .find(|a| arch.iter().any(|t| a.file.contains(t)))
        .or(fits.first())
        .cloned()
}

fn agent() -> ureq::Agent {
    let tls = ureq::tls::TlsConfig::builder()
        .provider(ureq::tls::TlsProvider::NativeTls)
        .root_certs(ureq::tls::RootCerts::PlatformVerifier)
        .build();
    ureq::Agent::config_builder()
        .tls_config(tls)
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .user_agent(format!("Shoal/{} ({OS})", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

fn base() -> String {
    std::env::var("SHOAL_UPDATE_URL").unwrap_or_else(|_| BASE.into()).trim_end_matches('/').into()
}

/// Asks the CDN for the latest release. `None` when this copy is up to date or nothing is
/// published for this OS yet.
pub fn check(current: &str) -> Result<Option<Update>, String> {
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
    let url = format!("{}/{OS}/latest.json?t={stamp}", base());
    let mut res = match agent().get(&url).call() {
        // The Space answers 403, not 404, for a file that is not there.
        Err(ureq::Error::StatusCode(403 | 404)) => return Ok(None),
        Err(e) => return Err(format!("Could not reach the update server: {e}")),
        Ok(r) => r,
    };
    let text = res
        .body_mut()
        .with_config()
        .limit(1 << 20)
        .read_to_string()
        .map_err(|e| format!("Could not read the update information: {e}"))?;
    let m: Manifest = serde_json::from_str(&text).map_err(|e| format!("The update information is not valid: {e}"))?;
    if compare_versions(&m.version, current) != Ordering::Greater {
        return Ok(None);
    }
    let asset = pick_asset(&m).ok_or("The new version has no installer for this computer.")?;
    Ok(Some(Update { version: m.version, notes: m.notes, asset }))
}

/// Downloads into `<name>.partial`, checks size and SHA-256, then gives it its real name, so a
/// broken download is never run. Used where Shoal installs in place: Windows, Linux AppImage.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn download(asset: &Asset, dir: &std::path::Path, progress: impl Fn(u64, u64)) -> Result<std::path::PathBuf, String> {
    let name = std::path::Path::new(&asset.file)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty() && *n == asset.file)
        .ok_or("The installer's file name is not valid.")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let done = dir.join(name);
    let partial = dir.join(format!("{name}.partial"));

    let mut res = agent()
        .get(&asset.url)
        .config()
        .timeout_recv_body(Some(Duration::from_secs(600)))
        .build()
        .call()
        .map_err(|e| format!("The download failed: {e}"))?;
    let mut body = res.body_mut().with_config().limit(asset.size + 1).reader();
    let mut file = std::fs::File::create(&partial).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let (mut got, mut shown) = (0u64, 0u64);
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = body.read(&mut buf).map_err(|e| format!("The download failed: {e}"))?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
        std::io::Write::write_all(&mut file, &buf[..n]).map_err(|e| e.to_string())?;
        got += n as u64;
        if got - shown >= 256 * 1024 || got == asset.size {
            shown = got;
            progress(got, asset.size);
        }
    }
    drop(file);
    let digest: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if got != asset.size || !digest.eq_ignore_ascii_case(&asset.sha256) {
        let _ = std::fs::remove_file(&partial);
        return Err("The download is damaged (its size or checksum is wrong). Try again later.".into());
    }
    let _ = std::fs::remove_file(&done);
    std::fs::rename(&partial, &done).map_err(|e| e.to_string())?;
    Ok(done)
}

/// Windows: download, check and start the installer. The caller quits Shoal right after;
/// the installer waits for that, installs and starts the new version.
#[cfg(windows)]
pub fn install(update: &Update, progress: impl Fn(u64, u64)) -> Result<(), String> {
    let file = download(&update.asset, &std::env::temp_dir().join("shoal-update"), progress)?;
    // /P: passive, a progress bar and no questions. /R: start Shoal again. /UPDATE: keep the
    // install as it is (shortcuts, WebView2) and only replace the files.
    std::process::Command::new(&file)
        .args(["/P", "/R", "/UPDATE"])
        .spawn()
        .map_err(|e| format!("Could not start the installer: {e}"))?;
    Ok(())
}

/// Linux: an AppImage is replaced by the new one and that is started; the caller then quits.
/// A .deb or .rpm install gets the new package in the browser, to install like the first.
#[cfg(target_os = "linux")]
pub fn install(update: &Update, progress: impl Fn(u64, u64)) -> Result<(), String> {
    let Some(current) = appimage() else { return open_download(&update.asset.url) };
    let dir = current.parent().ok_or("The AppImage's folder is not known.")?;
    // In the same folder, so that the rename below cannot cross file systems.
    let file = download(&update.asset, &dir.join(".shoal-update"), progress)
        .map_err(|e| format!("{e} (Shoal needs to be able to write to {})", dir.display()))?;
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    // Linux keeps the running program's file until it exits, so replacing it is safe.
    std::fs::rename(&file, &current).map_err(|e| format!("Could not replace {}: {e}", current.display()))?;
    let _ = std::fs::remove_dir(dir.join(".shoal-update"));
    std::process::Command::new(&current)
        .spawn()
        .map_err(|e| format!("Updated, but could not start the new version: {e}"))?;
    Ok(())
}

/// macOS: the disk image opens in the browser; dragging it to Applications is up to the user.
#[cfg(target_os = "macos")]
pub fn install(update: &Update, _progress: impl Fn(u64, u64)) -> Result<(), String> {
    open_download(&update.asset.url)
}

#[cfg(not(windows))]
fn open_download(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(not(target_os = "macos"))]
    let opener = "xdg-open";
    if !url.starts_with("https://") {
        return Err("The download address is not secure.".into());
    }
    std::process::Command::new(opener)
        .arg(url)
        .spawn()
        .map_err(|e| format!("Could not open the download: {e}"))?;
    Ok(())
}

/// The AppImage Shoal runs from, if it is one. Its runtime sets APPIMAGE to the file's path.
fn appimage() -> Option<std::path::PathBuf> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    std::env::var_os("APPIMAGE").map(std::path::PathBuf::from).filter(|p| p.is_file())
}

/// Whether `install` replaces this copy (and so Shoal must quit) or only opens a download.
pub fn installs_in_place() -> bool {
    cfg!(windows) || appimage().is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        assert_eq!(compare_versions("0.4.0", "0.3.0"), Ordering::Greater);
        assert_eq!(compare_versions("0.10.0", "0.9.9"), Ordering::Greater);
        assert_eq!(compare_versions("1.0", "1.0.0"), Ordering::Equal);
        assert_eq!(compare_versions("1.0.0", "1.0.0-beta.2"), Ordering::Greater);
        assert_eq!(compare_versions("1.0.0-beta.1", "1.0.0-beta.2"), Ordering::Less);
        assert_eq!(compare_versions("v0.3.1", "0.3.0"), Ordering::Greater);
        assert!(is_dev_version("0.0.0-local") && is_dev_version("1.2.0-dev") && !is_dev_version("0.3.0"));
    }

    fn asset(file: &str) -> Asset {
        Asset { file: file.into(), url: format!("https://x/{file}"), sha256: String::new(), size: 1 }
    }

    #[test]
    fn picks_the_installer_for_this_computer() {
        let m = Manifest {
            version: "9.0.0".into(),
            notes: String::new(),
            main: asset("Shoal_9.0.0_universal.dmg"),
            assets: vec![
                asset("Shoal_9.0.0_universal.dmg"),
                asset("Shoal_9.0.0_arm64-setup.exe"),
                asset("Shoal_9.0.0_x64-setup.exe"),
                asset("Shoal_9.0.0_amd64.deb"),
                asset("Shoal_9.0.0_arm64.deb"),
            ],
        };
        let got = pick_asset_for(&m, OS, false).unwrap().file;
        if OS == "mac" {
            assert_eq!(got, "Shoal_9.0.0_universal.dmg");
        } else if OS == "linux" {
            let arch = if std::env::consts::ARCH == "aarch64" { "arm64" } else { "amd64" };
            assert_eq!(got, format!("Shoal_9.0.0_{arch}.deb"));
        } else if std::env::consts::ARCH == "aarch64" {
            assert_eq!(got, "Shoal_9.0.0_arm64-setup.exe");
        } else {
            assert_eq!(got, "Shoal_9.0.0_x64-setup.exe");
        }
    }

    #[test]
    fn linux_picks_the_appimage_or_the_deb() {
        let m = Manifest {
            version: "9.0.0".into(),
            notes: String::new(),
            main: asset("Shoal_9.0.0_amd64.AppImage"),
            assets: vec![
                asset("Shoal_9.0.0_amd64.AppImage"),
                asset("Shoal_9.0.0_amd64.deb"),
                asset("Shoal-9.0.0-1.x86_64.rpm"),
            ],
        };
        if std::env::consts::ARCH == "x86_64" {
            assert_eq!(pick_asset_for(&m, "linux", true).unwrap().file, "Shoal_9.0.0_amd64.AppImage");
            assert_eq!(pick_asset_for(&m, "linux", false).unwrap().file, "Shoal_9.0.0_amd64.deb");
        }
        assert!(pick_asset_for(&m, "windows", false).is_none());
    }

    #[test]
    fn reads_the_published_manifest() {
        let json = r#"{"version":"0.4.0","os":"windows","file":"Shoal_0.4.0_x64-setup.exe",
            "url":"https://cdn/x.exe","sha256":"ab","size":5,"published_at":"2026-01-01T00:00:00Z",
            "notes":"Fixes","min_version":null,"assets":[]}"#;
        let m: Manifest = serde_json::from_str(json).unwrap();
        assert_eq!((m.version.as_str(), m.main.size, m.notes.as_str()), ("0.4.0", 5, "Fixes"));
    }

    /// A download whose bytes do not match the manifest is thrown away and never run.
    #[test]
    fn refuses_a_damaged_download() {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming().take(2) {
                let mut s = stream.unwrap();
                let mut line = String::new();
                let mut r = BufReader::new(s.try_clone().unwrap());
                while r.read_line(&mut line).unwrap() > 2 {
                    line.clear();
                }
                let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello");
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let good = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        let mut a = Asset { file: "s.exe".into(), url: format!("http://127.0.0.1:{port}/s.exe"), sha256: "00".into(), size: 5 };
        assert!(download(&a, dir.path(), |_, _| {}).unwrap_err().contains("damaged"));
        assert!(!dir.path().join("s.exe").exists() && !dir.path().join("s.exe.partial").exists());
        a.sha256 = good.into();
        let file = download(&a, dir.path(), |_, _| {}).unwrap();
        assert_eq!(std::fs::read(file).unwrap(), b"hello");
    }
}

#[cfg(test)]
mod network {
    /// Reaches the real CDN over the system's TLS. Run with `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn the_cdn_answers() {
        assert!(super::check("0.0.1").is_ok());
        let bad = super::agent().get("https://expired.badssl.com/").call();
        assert!(bad.is_err(), "an expired certificate must be refused");
    }
}
