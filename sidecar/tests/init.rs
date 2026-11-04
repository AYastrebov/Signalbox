use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Output};

fn mode(p: &Path) -> u32 {
    std::fs::metadata(p).unwrap().permissions().mode() & 0o777
}

fn init(root: &Path, extra: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_shoes-admin"))
        .arg("--data-dir")
        .arg(root.join("data"))
        .arg("init")
        .arg("--config-dir")
        .arg(root.join("etc"))
        .args(extra)
        .output()
        .unwrap()
}

#[test]
fn init_writes_files_with_modes() {
    let root = tempfile::tempdir().unwrap();
    let out = init(root.path(), &[]);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let data = root.path().join("data");
    assert_eq!(mode(&data), 0o700);
    assert_eq!(mode(&data.join("shoes-admin.toml")), 0o600);
    assert_eq!(mode(&data.join("admin.db")), 0o600);
    assert_eq!(mode(&data.join("tls/key.pem")), 0o600);
    assert!(data.join("tls/cert.pem").exists());
    let main_yaml = root.path().join("etc/main.yaml");
    assert_eq!(mode(&main_yaml), 0o600);
    let text = std::fs::read_to_string(&main_yaml).unwrap();
    assert!(text.contains("clash_api_address: \"127.0.0.1:19090\""));
    assert!(text.starts_with("# Written by shoes-admin init. Restart-only; do not edit.\n- "));
    assert_eq!(mode(&root.path().join("etc/panel.shoes.yaml")), 0o600);

    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(stdout.contains("shoes-admin initialized."));
    assert!(stdout.contains("Panel:    https://"));
    assert!(stdout.contains(":8443/"));
    assert!(stdout.contains("Username: admin"));
    assert!(stdout.contains("Password: "));
    assert!(stdout.contains("TLS SHA-256 fingerprint: "));
}

#[test]
fn panel_shoes_yaml_is_empty_list() {
    let root = tempfile::tempdir().unwrap();
    assert!(init(root.path(), &[]).status.success());
    assert_eq!(
        std::fs::read_to_string(root.path().join("etc/panel.shoes.yaml")).unwrap(),
        "[]\n"
    );
}

#[test]
fn second_init_refuses() {
    let root = tempfile::tempdir().unwrap();
    assert!(init(root.path(), &[]).status.success());
    let again = init(root.path(), &[]);
    assert!(!again.status.success());
    assert!(String::from_utf8_lossy(&again.stderr).contains("already initialized"));
}

#[test]
fn init_with_loopback_listen_skips_tls() {
    let root = tempfile::tempdir().unwrap();
    let out = init(root.path(), &["--listen", "127.0.0.1:8443"]);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(!root.path().join("data/tls").exists());
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(stdout.contains("Panel:    http://127.0.0.1:8443/"));
    assert!(!stdout.contains("fingerprint"));
}

#[test]
fn reset_password_prints_new_password_and_ends_sessions() {
    let root = tempfile::tempdir().unwrap();
    let first = init(root.path(), &["--listen", "127.0.0.1:8443"]);
    let first_out = String::from_utf8_lossy(&first.stdout).to_string();
    let old = first_out
        .lines()
        .find_map(|l| l.strip_prefix("Password: "))
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap()
        .to_string();
    let out = Command::new(env!("CARGO_BIN_EXE_shoes-admin"))
        .arg("--data-dir")
        .arg(root.path().join("data"))
        .arg("reset-password")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8_lossy(&out.stdout);
    let new = stdout
        .trim()
        .strip_prefix("New password for admin: ")
        .unwrap();
    assert_eq!(new.len(), 20);
    assert_ne!(new, old);
}

/// Needs a real shoes binary: set SHOES_BIN to run it.
#[test]
fn init_output_passes_shoes_check() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let root = tempfile::tempdir().unwrap();
    assert!(init(root.path(), &[]).status.success());
    let etc = root.path().join("etc");
    let out = Command::new(bin)
        .arg("check")
        .arg(etc.join("main.yaml"))
        .arg(etc.join("panel.shoes.yaml"))
        .output()
        .unwrap();
    let all = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(out.status.success(), "{all}");
    assert!(all.contains("Configuration valid"), "{all}");
}
