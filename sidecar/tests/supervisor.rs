use std::ffi::OsString;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use nix::sys::signal::kill;
use nix::unistd::Pid;
use shoes_admin::supervisor::{ShoesState, Supervisor, SupervisorTiming};

fn fake_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-shoes.sh")
}

/// The fake takes its mode as `$1` (it also honours FAKE_SHOES_MODE) so that
/// parallel tests do not share process-wide environment.
fn start(mode: &str, unit_ms: u64) -> Supervisor {
    Supervisor::start_with_timing(
        fake_bin(),
        vec![OsString::from(mode)],
        SupervisorTiming::scaled(Duration::from_millis(unit_ms)),
    )
}

async fn wait_for<F: Fn(&Supervisor) -> bool>(sup: &Supervisor, what: &str, f: F) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !f(sup) {
        assert!(
            Instant::now() < deadline,
            "timed out waiting for {what}: {:?}",
            sup.status()
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test]
async fn reaches_ready_with_fake_shoes() {
    let sup = start("ready", 50);
    assert_eq!(sup.status().state, ShoesState::Starting);
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let status = sup.status();
    assert_eq!(status.version.as_deref(), Some("shoes 0.3.6"));
    assert!(status.pid.is_some());
    assert!(sup.recent_lines().contains(&"Servers ready".to_string()));
    sup.shutdown().await;
}

#[tokio::test]
async fn crash_loop_backs_off_and_reports_error() {
    let unit = Duration::from_millis(50);
    let sup = start("crash", 50);
    wait_for(&sup, "second crash", |s| s.status().restarts >= 2).await;
    // The second exit waits backoff_for(1) = 2 units before the next respawn.
    // `second_exit` is taken when the poll notices the restart, up to one poll
    // late, so the measured gap can read slightly under 2 units. 1.5 units
    // still tells the 2-unit backoff apart from a 1-unit (unbacked-off) retry.
    let second_exit = Instant::now();
    wait_for(&sup, "third crash", |s| s.status().restarts >= 3).await;
    assert!(
        second_exit.elapsed() >= unit * 3 / 2,
        "second retry came after only {:?}",
        second_exit.elapsed()
    );
    let status = sup.status();
    assert!(matches!(
        status.state,
        ShoesState::Exited | ShoesState::Starting
    ));
    assert_eq!(
        status.last_error.as_deref(),
        Some("shoes: bind 127.0.0.1:19090: address in use")
    );
    sup.shutdown().await;
}

#[tokio::test]
async fn info_on_stderr_is_not_an_error_while_ready() {
    let sup = start("readyinfo", 50);
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    wait_for(&sup, "trailing INFO line", |s| {
        s.recent_lines().iter().any(|l| l.contains("listening on"))
    })
    .await;
    assert_eq!(sup.status().last_error, None);
    sup.shutdown().await;
}

#[tokio::test]
async fn shutdown_stops_child_and_restart_loop() {
    let sup = start("ready", 50);
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let pid = sup.status().pid.expect("pid");
    sup.shutdown().await;
    // Signal 0 only checks existence; ESRCH means the process is gone.
    assert!(kill(Pid::from_raw(pid as i32), None).is_err());
    assert_eq!(sup.status().state, ShoesState::Exited);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(sup.status().state, ShoesState::Exited, "no respawn");
}

#[tokio::test]
async fn invalid_utf8_line_does_not_stop_reading() {
    let sup = start("badutf8", 50);
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let lines = sup.recent_lines();
    let bad = lines
        .iter()
        .position(|l| l == "x\u{FFFD}y")
        .expect("lossy line");
    assert_eq!(
        lines.get(bad + 1).map(String::as_str),
        Some("Servers ready")
    );
    sup.shutdown().await;
}
