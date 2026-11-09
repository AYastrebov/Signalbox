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
    // A signed-in session, which the reset must end.
    let db_path = root.path().join("data/admin.db");
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let token = rt.block_on(async {
        let db = shoes_admin::db::Db::open(&db_path).unwrap();
        let id: i64 = db
            .call(|c| {
                c.query_row(
                    "SELECT id FROM accounts WHERE username = 'admin'",
                    [],
                    |r| r.get(0),
                )
            })
            .await
            .unwrap();
        let now = shoes_admin::accounts::now_secs();
        let token = shoes_admin::accounts::create_session(&db, id, now)
            .await
            .unwrap();
        assert!(
            shoes_admin::accounts::session_account(&db, &token, now)
                .await
                .unwrap()
                .is_some()
        );
        token
    });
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
    rt.block_on(async {
        let db = shoes_admin::db::Db::open(&db_path).unwrap();
        let now = shoes_admin::accounts::now_secs();
        assert_eq!(
            shoes_admin::accounts::session_account(&db, &token, now)
                .await
                .unwrap(),
            None,
            "the reset ended the session"
        );
        let left: i64 = db
            .call(|c| c.query_row("SELECT count(*) FROM sessions", [], |r| r.get(0)))
            .await
            .unwrap();
        assert_eq!(left, 0);
    });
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

fn stderr_of(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).to_string()
}

#[test]
fn init_refuses_an_operator_main_yaml_and_leaves_it_alone() {
    let root = tempfile::tempdir().unwrap();
    let etc = root.path().join("etc");
    std::fs::create_dir_all(&etc).unwrap();
    let operator = "- address: 0.0.0.0:443\n  protocol:\n    type: http\n";
    std::fs::write(etc.join("main.yaml"), operator).unwrap();
    let out = init(root.path(), &[]);
    assert!(!out.status.success());
    let err = stderr_of(&out);
    assert!(
        err.contains(&format!(
            "{} already exists and was not written by shoes-admin init; move it aside or adopt it later",
            etc.join("main.yaml").display()
        )),
        "{err}"
    );
    assert_eq!(
        std::fs::read_to_string(etc.join("main.yaml")).unwrap(),
        operator
    );
    assert!(!root.path().join("data/shoes-admin.toml").exists());
    assert!(!root.path().join("data/admin.db").exists());
}

#[test]
fn init_rewrites_its_own_main_yaml_and_keeps_panel_shoes_yaml() {
    let root = tempfile::tempdir().unwrap();
    assert!(init(root.path(), &[]).status.success());
    let etc = root.path().join("etc");
    let first_main = std::fs::read_to_string(etc.join("main.yaml")).unwrap();
    let panel = "- address: 0.0.0.0:8388\n  protocol:\n    type: shadowsocks\n";
    std::fs::write(etc.join("panel.shoes.yaml"), panel).unwrap();
    // A lost data volume: the whole data dir is gone, /etc/shoes is not.
    std::fs::remove_dir_all(root.path().join("data")).unwrap();

    let out = init(root.path(), &[]);
    assert!(out.status.success(), "{}", stderr_of(&out));
    let second_main = std::fs::read_to_string(etc.join("main.yaml")).unwrap();
    assert!(second_main.starts_with("# Written by shoes-admin init"));
    assert_ne!(second_main, first_main, "new secret written");
    assert_eq!(
        std::fs::read_to_string(etc.join("panel.shoes.yaml")).unwrap(),
        panel
    );
}

#[test]
fn init_refuses_an_admin_db_with_accounts_but_no_config() {
    let root = tempfile::tempdir().unwrap();
    assert!(init(root.path(), &[]).status.success());
    let data = root.path().join("data");
    std::fs::remove_file(data.join("shoes-admin.toml")).unwrap();
    let before = std::fs::read(data.join("admin.db")).unwrap();

    let out = init(root.path(), &[]);
    assert!(!out.status.success());
    let err = stderr_of(&out);
    assert!(
        err.contains(&format!(
            "{} already has accounts but {} is missing; restore the config or move the database aside",
            data.join("admin.db").display(),
            data.join("shoes-admin.toml").display()
        )),
        "{err}"
    );
    assert_eq!(std::fs::read(data.join("admin.db")).unwrap(), before);
}

#[test]
fn init_replaces_an_admin_db_without_accounts() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    // A partial init: the file exists but nothing was written to it.
    std::fs::write(data.join("admin.db"), b"").unwrap();
    let out = init(root.path(), &[]);
    assert!(out.status.success(), "{}", stderr_of(&out));
}
