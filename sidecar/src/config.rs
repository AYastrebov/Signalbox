use std::fs::OpenOptions;
use std::io::Write;
use std::net::SocketAddr;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use anyhow::Context;
use serde::{Deserialize, Serialize};

use crate::listen::Listen;

/// Persistent agent settings, stored as `signalbox.toml` in the data dir.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdminConfig {
    pub data_dir: PathBuf,
    pub config_dir: PathBuf,
    pub shoes_bin: PathBuf,
    pub listen: Listen,
    pub insecure_http: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tls_cert: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tls_key: Option<PathBuf>,
    pub panel_path: String,
    pub controller_addr: SocketAddr,
    pub controller_secret: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ui_dir: Option<PathBuf>,
    /// Quiet time before a batch of automated changes is applied.
    #[serde(default = "default_apply_batch_window_ms")]
    pub apply_batch_window_ms: u64,
}

fn default_apply_batch_window_ms() -> u64 {
    3000
}

impl AdminConfig {
    pub fn path_in(data_dir: &Path) -> PathBuf {
        data_dir.join("signalbox.toml")
    }

    pub fn load(path: &Path) -> anyhow::Result<Self> {
        let text =
            std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
        toml::from_str(&text).with_context(|| format!("parsing {}", path.display()))
    }

    /// Writes the config whole or not at all: a 0600 temporary file in the
    /// same directory, synced, then renamed over `path`. A crash mid-write
    /// leaves the old file (and the controller secret in it) intact.
    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        let text = toml::to_string_pretty(self).context("serializing config")?;
        let dir = match path.parent() {
            Some(d) if !d.as_os_str().is_empty() => d,
            _ => Path::new("."),
        };
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "signalbox.toml".into());
        let suffix = hex::encode(crate::accounts::random_bytes(4));
        let tmp = dir.join(format!(".{name}.tmp-{suffix}"));
        let result = (|| -> anyhow::Result<()> {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&tmp)
                .with_context(|| format!("writing {}", tmp.display()))?;
            // `mode` is filtered by the umask; make sure of 0600.
            file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
            file.write_all(text.as_bytes())?;
            file.sync_all()?;
            std::fs::rename(&tmp, path)
                .with_context(|| format!("renaming {} to {}", tmp.display(), path.display()))?;
            // The rename itself, durable: best effort.
            if let Ok(d) = std::fs::File::open(dir) {
                let _ = d.sync_all();
            }
            Ok(())
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        result.with_context(|| format!("writing {}", path.display()))
    }

    /// TLS is used unless the listen IP is loopback, plain HTTP was requested
    /// or a proxy on this machine comes in by a socket.
    pub fn uses_tls(&self) -> bool {
        match &self.listen {
            Listen::Tcp(addr) => !(self.insecure_http || addr.ip().is_loopback()),
            Listen::Unix(_) => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;

    fn sample() -> AdminConfig {
        AdminConfig {
            data_dir: "/var/lib/signalbox".into(),
            config_dir: "/etc/signalbox".into(),
            shoes_bin: "/usr/local/bin/shoes".into(),
            listen: "0.0.0.0:8443".parse().unwrap(),
            insecure_http: false,
            tls_cert: Some(PathBuf::from("/tls/cert.pem")),
            tls_key: Some(PathBuf::from("/tls/key.pem")),
            panel_path: "abcd1234efgh5678".into(),
            controller_addr: "127.0.0.1:19090".parse().unwrap(),
            controller_secret: "deadbeef".into(),
            ui_dir: Some(PathBuf::from("/ui")),
            apply_batch_window_ms: 3000,
        }
    }

    #[test]
    fn config_batch_window_default() {
        let dir = tempfile::tempdir().unwrap();
        let path = AdminConfig::path_in(dir.path());
        sample().save(&path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let text: String = text
            .lines()
            .filter(|l| !l.starts_with("apply_batch_window_ms"))
            .map(|l| format!("{l}\n"))
            .collect();
        std::fs::write(&path, text).unwrap();
        let mut cfg = sample();
        cfg.apply_batch_window_ms = 3000;
        assert_eq!(AdminConfig::load(&path).unwrap(), cfg);
    }

    #[test]
    fn save_then_load_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let path = AdminConfig::path_in(dir.path());
        assert_eq!(path, dir.path().join("signalbox.toml"));
        let cfg = sample();
        cfg.save(&path).unwrap();
        assert_eq!(AdminConfig::load(&path).unwrap(), cfg);
        let none = AdminConfig {
            tls_cert: None,
            tls_key: None,
            ui_dir: None,
            ..sample()
        };
        none.save(&path).unwrap();
        assert_eq!(AdminConfig::load(&path).unwrap(), none);
    }

    #[test]
    fn save_sets_mode_0600() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("c.toml");
        sample().save(&path).unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        // overwriting a looser file tightens it
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        sample().save(&path).unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[test]
    fn uses_tls_false_only_for_loopback_or_insecure() {
        let c = |l: &str, i| AdminConfig {
            listen: l.parse().unwrap(),
            insecure_http: i,
            ..sample()
        };
        assert!(!c("127.0.0.1:8443", false).uses_tls());
        assert!(c("0.0.0.0:8443", false).uses_tls());
        assert!(!c("0.0.0.0:8443", true).uses_tls());
        assert!(!c("[::1]:8443", false).uses_tls());
        assert!(c("[::]:8443", false).uses_tls());
        assert!(!c("unix:/run/hub.sock", false).uses_tls());
    }

    /// The old file is replaced, never truncated in place: a reader holding
    /// it still sees the old text, and no temporary file is left behind.
    #[test]
    fn save_replaces_the_file_atomically() {
        use std::os::unix::fs::MetadataExt;
        let dir = tempfile::tempdir().unwrap();
        let path = AdminConfig::path_in(dir.path());
        std::fs::write(&path, "old = true\n").unwrap();
        let old = std::fs::File::open(&path).unwrap();
        let old_ino = old.metadata().unwrap().ino();
        sample().save(&path).unwrap();
        assert_ne!(std::fs::metadata(&path).unwrap().ino(), old_ino);
        let mut held = String::new();
        std::io::Read::read_to_string(&mut &old, &mut held).unwrap();
        assert_eq!(held, "old = true\n");
        assert_eq!(AdminConfig::load(&path).unwrap(), sample());
        let names: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, ["signalbox.toml"]);
    }

    /// A failed save leaves the old file as it was and no temporary file.
    #[test]
    fn failed_save_leaves_the_old_file() {
        let dir = tempfile::tempdir().unwrap();
        // A directory at the path: the rename onto it fails.
        let path = dir.path().join("c.toml");
        std::fs::create_dir(&path).unwrap();
        std::fs::write(path.join("keep"), "x").unwrap();
        assert!(sample().save(&path).is_err());
        assert!(path.join("keep").exists());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
