use std::fs::OpenOptions;
use std::io::Write;
use std::net::SocketAddr;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use anyhow::Context;
use serde::{Deserialize, Serialize};

/// Persistent agent settings, stored as `shoes-admin.toml` in the data dir.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdminConfig {
    pub data_dir: PathBuf,
    pub config_dir: PathBuf,
    pub shoes_bin: PathBuf,
    pub listen: SocketAddr,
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
        data_dir.join("shoes-admin.toml")
    }

    pub fn load(path: &Path) -> anyhow::Result<Self> {
        let text =
            std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
        toml::from_str(&text).with_context(|| format!("parsing {}", path.display()))
    }

    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        let text = toml::to_string_pretty(self).context("serializing config")?;
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)
            .with_context(|| format!("writing {}", path.display()))?;
        // `mode` only applies on creation; tighten a pre-existing file too.
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        file.write_all(text.as_bytes())?;
        Ok(())
    }

    /// TLS is used unless the listen IP is loopback or plain HTTP was requested.
    pub fn uses_tls(&self) -> bool {
        !(self.insecure_http || self.listen.ip().is_loopback())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;

    fn sample() -> AdminConfig {
        AdminConfig {
            data_dir: "/var/lib/shoes-admin".into(),
            config_dir: "/etc/shoes".into(),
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
        assert_eq!(path, dir.path().join("shoes-admin.toml"));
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
    }
}
