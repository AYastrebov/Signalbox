//! Where the panel listens: an address, or a Unix socket for a reverse proxy
//! on the same machine (spec 33).

use std::fmt;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::str::FromStr;

use anyhow::{Context, ensure};
use serde::{Deserialize, Serialize};

/// Overrides `listen` in signalbox.toml on every start.
pub const LISTEN_ENV: &str = "SIGNALBOX_LISTEN";
const UNIX: &str = "unix:";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub enum Listen {
    Tcp(SocketAddr),
    Unix(PathBuf),
}

impl Listen {
    /// What [`LISTEN_ENV`] says, if it's set. Compose passes an unset
    /// variable on as an empty one in some forms, so empty is unset.
    pub fn from_env() -> anyhow::Result<Option<Self>> {
        match std::env::var(LISTEN_ENV) {
            Ok(s) if s.trim().is_empty() => Ok(None),
            Ok(s) => s.parse().map(Some).context(LISTEN_ENV),
            Err(std::env::VarError::NotPresent) => Ok(None),
            Err(e) => Err(e).context(LISTEN_ENV),
        }
    }
}

impl FromStr for Listen {
    type Err = anyhow::Error;

    fn from_str(s: &str) -> anyhow::Result<Self> {
        let s = s.trim();
        if let Some(path) = s.strip_prefix(UNIX) {
            let path = PathBuf::from(path);
            ensure!(
                path.is_absolute() && path.file_name().is_some(),
                "{s:?} isn't unix: and the absolute path of a socket"
            );
            return Ok(Listen::Unix(path));
        }
        s.parse()
            .map(Listen::Tcp)
            .with_context(|| format!("{s:?} isn't an address like 0.0.0.0:8443, or unix:/path"))
    }
}

impl fmt::Display for Listen {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Listen::Tcp(addr) => addr.fmt(f),
            Listen::Unix(path) => write!(f, "{UNIX}{}", path.display()),
        }
    }
}

impl TryFrom<String> for Listen {
    type Error = String;

    fn try_from(s: String) -> Result<Self, String> {
        s.parse().map_err(|e: anyhow::Error| format!("{e:#}"))
    }
}

impl From<Listen> for String {
    fn from(l: Listen) -> String {
        l.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_or_a_socket() {
        for s in ["0.0.0.0:8443", "[::1]:8443", "unix:/run/signalbox/hub.sock"] {
            assert_eq!(s.parse::<Listen>().unwrap().to_string(), s);
        }
        assert_eq!(
            " unix:/run/x.sock\n".parse::<Listen>().unwrap(),
            Listen::Unix("/run/x.sock".into())
        );
        for s in [
            "",
            "8443",
            "localhost:8443",
            "unix:",
            "unix:x.sock",
            "unix:/",
        ] {
            assert!(s.parse::<Listen>().is_err(), "{s:?}");
        }
    }
}
