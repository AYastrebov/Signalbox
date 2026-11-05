//! First-time setup: config files, TLS material and the admin account.

use std::fs::OpenOptions;
use std::io::Write;
use std::net::SocketAddr;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use sha2::{Digest, Sha256};

use crate::accounts;
use crate::config::AdminConfig;
use crate::db::Db;

pub struct InitOptions {
    pub data_dir: PathBuf,
    pub config_dir: PathBuf,
    pub shoes_bin: PathBuf,
    pub listen: SocketAddr,
    pub insecure_http: bool,
}

pub struct InitOutcome {
    pub config: AdminConfig,
    pub admin_password: String,
    /// The panel's URL path, `/<panel_path>/`.
    pub panel_url_path: String,
    /// Colon-separated upper-case SHA-256 of the generated certificate.
    pub tls_fingerprint: Option<String>,
}

/// First line of the main.yaml init writes; marks the file as init's own.
const MAIN_YAML_HEADER: &str = "# Written by shoes-admin init";
const CONTROLLER_ADDR: &str = "127.0.0.1:19090";
const PANEL_PATH_ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";

pub async fn run_init(opts: InitOptions) -> anyhow::Result<InitOutcome> {
    let config_path = AdminConfig::path_in(&opts.data_dir);
    if config_path.exists() {
        bail!("already initialized ({} exists)", config_path.display());
    }

    // Never touch an operator's files: check everything before writing.
    let main_yaml = opts.config_dir.join("main.yaml");
    ensure_main_yaml_is_ours(&main_yaml)?;
    let panel_yaml = opts.config_dir.join("panel.shoes.yaml");
    let db_path = opts.data_dir.join("admin.db");
    if db_path.exists() && db_has_accounts(&db_path)? {
        bail!(
            "{} already has accounts but {} is missing; restore the config or move the database aside",
            db_path.display(),
            config_path.display()
        );
    }

    create_dir(&opts.data_dir, Some(0o700))?;
    create_dir(&opts.config_dir, None)?;

    let mut config = AdminConfig {
        data_dir: opts.data_dir.clone(),
        config_dir: opts.config_dir.clone(),
        shoes_bin: opts.shoes_bin,
        listen: opts.listen,
        insecure_http: opts.insecure_http,
        tls_cert: None,
        tls_key: None,
        panel_path: accounts::random_string(PANEL_PATH_ALPHABET, 16),
        controller_addr: CONTROLLER_ADDR.parse().expect("valid controller address"),
        controller_secret: hex::encode(accounts::random_bytes(32)),
        ui_dir: None,
        apply_batch_window_ms: 3000,
    };

    write_private(
        &main_yaml,
        format!(
            "{MAIN_YAML_HEADER}. Restart-only; do not edit.\n\
             - clash_api_address: \"{}\"\n  secret: \"{}\"\n",
            config.controller_addr, config.controller_secret
        )
        .as_bytes(),
    )?;
    // An existing panel.shoes.yaml holds the panel's servers: keep it.
    if !panel_yaml.exists() {
        write_private(&panel_yaml, b"[]\n")?;
    }

    let mut tls_fingerprint = None;
    if config.uses_tls() {
        let tls_dir = opts.data_dir.join("tls");
        create_dir(&tls_dir, Some(0o700))?;
        let (cert_pem, key_pem, fingerprint) = generate_self_signed()?;
        let cert_path = tls_dir.join("cert.pem");
        let key_path = tls_dir.join("key.pem");
        write_private(&cert_path, cert_pem.as_bytes())?;
        write_private(&key_path, key_pem.as_bytes())?;
        config.tls_cert = Some(cert_path);
        config.tls_key = Some(key_path);
        tls_fingerprint = Some(fingerprint);
    }

    // A database left behind by an interrupted init has no config marker
    // and no accounts (checked above).
    for suffix in ["", "-wal", "-shm"] {
        let mut p = db_path.clone().into_os_string();
        p.push(suffix);
        let _ = std::fs::remove_file(p);
    }
    let db = Db::open(&db_path)?;
    let admin_password = accounts::generate_password();
    accounts::create_account(&db, "admin", &admin_password).await?;
    accounts::audit(&db, "system", "init", "", accounts::now_secs()).await?;

    // Written last: its presence marks the install as initialized.
    config.save(&config_path)?;

    let panel_url_path = format!("/{}/", config.panel_path);
    Ok(InitOutcome {
        config,
        admin_password,
        panel_url_path,
        tls_fingerprint,
    })
}

/// main.yaml may be overwritten only when init wrote it.
fn ensure_main_yaml_is_ours(path: &Path) -> anyhow::Result<()> {
    let text = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    if !text.starts_with(MAIN_YAML_HEADER.as_bytes()) {
        bail!(
            "{} already exists and was not written by shoes-admin init; move it aside or adopt it later",
            path.display()
        );
    }
    Ok(())
}

/// Whether a leftover admin.db holds any account (a partial init holds none).
fn db_has_accounts(path: &Path) -> anyhow::Result<bool> {
    use rusqlite::{Connection, OpenFlags};
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .with_context(|| format!("opening {}", path.display()))?;
    let has_table: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'accounts')",
            [],
            |r| r.get(0),
        )
        .with_context(|| format!("reading {}", path.display()))?;
    if !has_table {
        return Ok(false);
    }
    let rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM accounts", [], |r| r.get(0))
        .with_context(|| format!("reading {}", path.display()))?;
    Ok(rows > 0)
}

fn create_dir(path: &Path, mode: Option<u32>) -> anyhow::Result<()> {
    std::fs::create_dir_all(path).with_context(|| format!("creating {}", path.display()))?;
    if let Some(mode) = mode {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
            .with_context(|| format!("setting mode on {}", path.display()))?;
    }
    Ok(())
}

fn write_private(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)
        .with_context(|| format!("writing {}", path.display()))?;
    file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    file.write_all(bytes)
        .with_context(|| format!("writing {}", path.display()))
}

/// The machine hostname, if it can be read.
pub fn hostname() -> Option<String> {
    hostname::get()
        .ok()
        .and_then(|h| h.into_string().ok())
        .filter(|h| !h.is_empty())
}

fn generate_self_signed() -> anyhow::Result<(String, String, String)> {
    let mut names = vec!["localhost".to_string()];
    if let Some(h) = hostname().filter(|h| h != "localhost") {
        names.push(h);
    }
    let rcgen::CertifiedKey { cert, signing_key } =
        rcgen::generate_simple_self_signed(names).context("generating TLS certificate")?;
    let fingerprint = Sha256::digest(cert.der().as_ref())
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(":");
    Ok((cert.pem(), signing_key.serialize_pem(), fingerprint))
}
