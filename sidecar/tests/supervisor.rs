use std::ffi::OsString;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use shoes_admin::supervisor::{
    OutputEvent, ShoesState, Supervisor, SupervisorEvent, SupervisorTiming,
};
use tokio::sync::broadcast;

fn fake_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-shoes.sh")
}

/// The fake takes its mode as `$1` (it also honours FAKE_SHOES_MODE) so that
/// parallel tests do not share process-wide environment.
fn start(mode: &str, unit_ms: u64) -> Supervisor {
    Supervisor::start_with_timing(
        fake_bin(),
        vec![OsString::from(mode)],
        std::env::temp_dir(),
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
    assert_eq!(status.version.as_deref(), Some("shoes 0.3.8"));
    assert!(status.pid.is_some());
    assert!(sup.recent_lines().contains(&"Servers ready".to_string()));
    sup.shutdown().await;
}

#[tokio::test]
async fn child_runs_in_the_given_dir() {
    let dir = tempfile::tempdir().unwrap();
    let want = std::fs::canonicalize(dir.path()).unwrap();
    let sup = Supervisor::start_with_timing(
        fake_bin(),
        vec![OsString::from("pwd")],
        dir.path().to_path_buf(),
        SupervisorTiming::scaled(Duration::from_millis(50)),
    );
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let line = format!("cwd={}", want.display());
    assert!(
        sup.recent_lines().contains(&line),
        "{:?}",
        sup.recent_lines()
    );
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
async fn shutdown_sends_exited() {
    let sup = start("ready", 50);
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let mut rx = sup.subscribe();
    sup.shutdown().await;
    assert!(matches!(
        recv(&mut rx).await,
        SupervisorEvent::Exited { .. }
    ));
}

#[tokio::test]
async fn restart_now_during_shutdown_does_nothing() {
    let sup = start("ready", 50);
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let mut rx = sup.subscribe();
    let shutdown = tokio::spawn(sup.shutdown());
    // The shutdown future sets the stop flag on its first poll.
    tokio::task::yield_now().await;
    tokio::time::sleep(Duration::from_millis(20)).await;
    sup.restart_now();
    shutdown.await.unwrap();
    sup.restart_now();
    tokio::time::sleep(Duration::from_millis(300)).await;
    let mut events = Vec::new();
    while let Ok(event) = rx.try_recv() {
        events.push(event);
    }
    assert!(
        !events
            .iter()
            .any(|e| matches!(e, SupervisorEvent::Spawned { .. })),
        "{events:?}"
    );
    assert_eq!(sup.status().state, ShoesState::Exited);
    assert_eq!(sup.status().pid, None);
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

/// A fake in `reloadable` mode whose panel file starts out as `panel`.
struct Reloadable {
    _dir: tempfile::TempDir,
    panel: PathBuf,
    sup: Supervisor,
}

impl Reloadable {
    fn start(panel_body: &str) -> Self {
        Self::start_with_unit(panel_body, Duration::from_millis(50))
    }

    fn start_with_unit(panel_body: &str, unit: Duration) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join("shoes.yaml");
        let panel = dir.path().join("panel.shoes.yaml");
        std::fs::write(&main, "# main\n").unwrap();
        std::fs::write(&panel, panel_body).unwrap();
        let sup = Supervisor::start_with_timing(
            fake_bin(),
            vec![
                OsString::from("reloadable"),
                main.into_os_string(),
                panel.clone().into_os_string(),
            ],
            dir.path().to_path_buf(),
            SupervisorTiming::scaled(unit),
        );
        Self {
            _dir: dir,
            panel,
            sup,
        }
    }

    fn hups(&self) -> String {
        let mut path = self.panel.clone().into_os_string();
        path.push(".hups");
        std::fs::read_to_string(path).unwrap().trim().to_string()
    }
}

async fn recv(rx: &mut broadcast::Receiver<SupervisorEvent>) -> SupervisorEvent {
    tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .expect("timed out waiting for a supervisor event")
        .expect("event stream closed or lagged")
}

#[tokio::test]
async fn reload_emits_ready() {
    let f = Reloadable::start("# panel\n");
    wait_for(&f.sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    assert_eq!(f.hups(), "0");
    let _window = f.sup.apply_window();
    let mut rx = f.sup.subscribe();
    f.sup.reload().unwrap();
    assert!(matches!(
        recv(&mut rx).await,
        SupervisorEvent::Output(OutputEvent::Ready)
    ));
    assert_eq!(f.hups(), "1");
    f.sup.shutdown().await;
}

#[tokio::test]
async fn reload_retained_event() {
    let f = Reloadable::start("# panel\n# fake: hup-retained\n");
    wait_for(&f.sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let _window = f.sup.apply_window();
    let mut rx = f.sup.subscribe();
    f.sup.reload().unwrap();
    match recv(&mut rx).await {
        SupervisorEvent::Output(OutputEvent::RejectedRetained(reason)) => {
            assert_eq!(reason, "fake")
        }
        other => panic!("unexpected event {other:?}"),
    }
    f.sup.shutdown().await;
}

#[tokio::test]
async fn fatal_reload_emits_exit() {
    let f = Reloadable::start("# panel\n# fake: hup-fatal\n");
    wait_for(&f.sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let mut rx = f.sup.subscribe();
    f.sup.reload().unwrap();
    match recv(&mut rx).await {
        SupervisorEvent::Output(OutputEvent::ActivationFailed(_)) => {}
        other => panic!("unexpected event {other:?}"),
    }
    match recv(&mut rx).await {
        SupervisorEvent::Exited { code } => assert_eq!(code, Some(1)),
        other => panic!("unexpected event {other:?}"),
    }
    f.sup.shutdown().await;
}

const UNPROMPTED_REJECTION: &str = "Reload rejected; current servers retained: fake unprompted";

/// Waits until the fake's `count`th unprompted pair has been read: its
/// rejection, and its `Servers ready` (the startup's one plus `count`).
/// They come on stderr and stdout, which may be read in either order.
async fn wait_for_unprompted(sup: &Supervisor, count: usize) {
    wait_for(sup, "the unprompted reload", |s| {
        let lines = s.recent_lines();
        let n = |want: &str| lines.iter().filter(|l| *l == want).count();
        n(UNPROMPTED_REJECTION) >= count && n("Servers ready") > count
    })
    .await;
}

/// shoes 0.3.7 reloads on its own when a remote rule source refreshes. With
/// no apply in flight, its `Servers ready` and its rejection are ignored:
/// no event, and `last_error` stays as it was.
#[tokio::test]
async fn unprompted_reload_answers_are_ignored() {
    // A second's delay, so the subscription below comes first.
    let f = Reloadable::start("# panel\n# fake: reload-unprompted 1\n");
    wait_for(&f.sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let mut rx = f.sup.subscribe();
    wait_for_unprompted(&f.sup, 1).await;
    let status = f.sup.status();
    assert_eq!(status.last_error, None);
    assert_eq!(status.state, ShoesState::Ready);
    assert!(rx.try_recv().is_err(), "no event for an unprompted answer");
    f.sup.shutdown().await;
}

/// Inside an apply's window, answers are taken as today: the SIGHUP's own
/// `Servers ready` reaches the subscriber, and so do lines shoes prints on
/// its own meanwhile (which the supervisor can't tell apart).
#[tokio::test]
async fn answers_inside_an_apply_window_still_count() {
    let f = Reloadable::start("# panel\n# fake: reload-unprompted 0.5\n");
    wait_for(&f.sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    // Let the startup's unprompted pair pass outside any window.
    wait_for_unprompted(&f.sup, 1).await;
    let window = f.sup.apply_window();
    let mut rx = f.sup.subscribe();
    f.sup.reload().unwrap();
    // The SIGHUP's `Servers ready`, then the pair it scheduled, still inside
    // the window. stdout and stderr may be read in either order.
    let mut got = Vec::new();
    for _ in 0..3 {
        got.push(recv(&mut rx).await);
    }
    let ready = SupervisorEvent::Output(OutputEvent::Ready);
    let rejected = SupervisorEvent::Output(OutputEvent::RejectedRetained("fake unprompted".into()));
    assert_eq!(got.iter().filter(|e| **e == ready).count(), 2, "{got:?}");
    assert!(got.contains(&rejected), "{got:?}");
    // The rejection sets `last_error` as today; a `Servers ready` after it
    // clears it again.
    let want = (got.last() == Some(&rejected)).then_some(UNPROMPTED_REJECTION);
    assert_eq!(f.sup.status().last_error.as_deref(), want);
    drop(window);
    f.sup.shutdown().await;
}

#[tokio::test]
async fn reload_when_not_running_errs() {
    let f = Reloadable::start("# panel\n");
    wait_for(&f.sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    f.sup.shutdown().await;
    let err = f.sup.reload().unwrap_err();
    assert_eq!(err.to_string(), "shoes is not running");
}

/// Skips events until the first `Spawned`, as the apply pipeline does after
/// `restart_now`, and returns its pid.
async fn until_spawned(rx: &mut broadcast::Receiver<SupervisorEvent>) -> u32 {
    loop {
        if let SupervisorEvent::Spawned { pid } = recv(rx).await {
            return pid;
        }
    }
}

#[tokio::test]
async fn restart_now_skips_backoff() {
    // A wide unit, so the "well under one backoff unit" bound has margin on CI.
    let unit = Duration::from_millis(200);
    let f = Reloadable::start_with_unit("# panel\n# fake: start-crash\n", unit);
    // restarts = 4 means the loop now sleeps backoff_for(3) = 10 units.
    wait_for(&f.sup, "fourth crash", |s| s.status().restarts >= 4).await;
    let restarts = f.sup.status().restarts;
    std::fs::write(&f.panel, "# panel\n").unwrap();
    let mut rx = f.sup.subscribe();
    let called = Instant::now();
    f.sup.restart_now();
    // In backoff there is no old child, so the very next event is the spawn.
    let pid = match recv(&mut rx).await {
        SupervisorEvent::Spawned { pid } => pid,
        other => panic!("unexpected event {other:?}"),
    };
    assert_eq!(
        recv(&mut rx).await,
        SupervisorEvent::Output(OutputEvent::Ready)
    );
    assert!(
        called.elapsed() < unit * 3,
        "respawn took {:?}",
        called.elapsed()
    );
    let status = f.sup.status();
    assert_eq!(status.pid, Some(pid));
    assert_eq!(status.restarts, restarts, "not counted as a failure");
    f.sup.shutdown().await;
}

#[tokio::test]
async fn restart_now_restarts_running_child() {
    let f = Reloadable::start("# panel\n");
    wait_for(&f.sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let old_pid = f.sup.status().pid.expect("pid");
    let mut rx = f.sup.subscribe();
    f.sup.restart_now();
    // The old child's Exited comes before the new Spawned and is skipped.
    let new_pid = until_spawned(&mut rx).await;
    assert_ne!(new_pid, old_pid);
    assert_eq!(
        recv(&mut rx).await,
        SupervisorEvent::Output(OutputEvent::Ready)
    );
    // No Exited after the new child's Spawned: it stays up.
    assert!(
        tokio::time::timeout(Duration::from_millis(200), rx.recv())
            .await
            .is_err(),
        "unexpected event after the restart"
    );
    let status = f.sup.status();
    assert_eq!(status.pid, Some(new_pid));
    assert_eq!(status.restarts, 0, "not counted as a failure");
    assert!(kill(Pid::from_raw(old_pid as i32), None).is_err());
    f.sup.shutdown().await;
}

/// `restart_now` names the child it signalled, so a caller can tell that
/// child's events from its replacement's; `None` when no child was running.
#[tokio::test]
async fn restart_now_returns_the_signalled_pid() {
    let f = Reloadable::start("# panel\n");
    wait_for(&f.sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let old_pid = f.sup.status().pid.expect("pid");
    let mut rx = f.sup.subscribe();
    assert_eq!(f.sup.restart_now(), Some(old_pid));
    assert_ne!(until_spawned(&mut rx).await, old_pid);
    f.sup.shutdown().await;
    assert_eq!(f.sup.restart_now(), None, "nothing after shutdown");

    let f = Reloadable::start("# panel\n# fake: start-crash\n");
    wait_for(&f.sup, "a crash", |s| s.status().restarts >= 1).await;
    wait_for(&f.sup, "the backoff", |s| s.status().pid.is_none()).await;
    assert_eq!(f.sup.restart_now(), None, "no child in backoff");
    f.sup.shutdown().await;
}

#[tokio::test]
async fn restart_now_kills_a_child_that_ignores_term() {
    // TERM grace is 10 units: 500 ms.
    let sup = start("ignore-term", 50);
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let old_pid = sup.status().pid.expect("pid");
    let mut rx = sup.subscribe();
    let called = Instant::now();
    sup.restart_now();
    assert!(
        called.elapsed() < Duration::from_millis(100),
        "restart_now blocked for {:?}",
        called.elapsed()
    );
    let new_pid = until_spawned(&mut rx).await;
    assert_ne!(new_pid, old_pid);
    assert!(
        called.elapsed() >= Duration::from_millis(500),
        "killed before the grace ran out: {:?}",
        called.elapsed()
    );
    assert!(kill(Pid::from_raw(old_pid as i32), None).is_err());
    sup.shutdown().await;
}

#[tokio::test]
async fn missing_binary_emits_spawn_failed() {
    let dir = tempfile::tempdir().unwrap();
    let sup = Supervisor::start_with_timing(
        dir.path().join("no-such-shoes"),
        Vec::new(),
        dir.path().to_path_buf(),
        SupervisorTiming::scaled(Duration::from_millis(50)),
    );
    let mut rx = sup.subscribe();
    match recv(&mut rx).await {
        SupervisorEvent::SpawnFailed { error } => {
            assert!(error.starts_with("failed to start "), "{error}")
        }
        other => panic!("unexpected event {other:?}"),
    }
    let status = sup.status();
    assert_eq!(status.state, ShoesState::Exited);
    assert!(status.last_error.unwrap().starts_with("failed to start "));
    sup.shutdown().await;
}

/// Each event is sent only once `status()` reflects it.
#[tokio::test]
async fn status_is_current_when_events_arrive() {
    let f = Reloadable::start("# panel\n# fake: hup-fatal\n");
    // start() reads `--version` before the first spawn, so this subscription
    // normally sees the first run from its start; the checks hold either way.
    let mut rx = f.sup.subscribe();
    if !matches!(f.sup.status().state, ShoesState::Starting) {
        // Too late for the first Ready: provoke the exit check only.
        f.sup.reload().unwrap();
    }
    loop {
        let event = recv(&mut rx).await;
        let status = f.sup.status();
        match event {
            SupervisorEvent::Spawned { pid } => assert_eq!(status.pid, Some(pid)),
            SupervisorEvent::Output(OutputEvent::Ready) => {
                assert_eq!(status.state, ShoesState::Ready);
                f.sup.reload().unwrap();
            }
            SupervisorEvent::Exited { code } => {
                assert_eq!(code, Some(1));
                assert!(status.pid.is_none());
                assert_eq!(status.state, ShoesState::Exited);
                break;
            }
            _ => {}
        }
    }
    f.sup.shutdown().await;
}

/// The `check` mode contract the apply pipeline's tests rely on.
#[test]
fn fake_check_mode() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("shoes.yaml");
    let panel = dir.path().join("panel.shoes.yaml");
    std::fs::write(&main, "# main\n").unwrap();
    let check = || {
        std::process::Command::new(fake_bin())
            .arg("check")
            .arg(&main)
            .arg(&panel)
            .output()
            .unwrap()
    };

    std::fs::write(&panel, "# panel\n").unwrap();
    let out = check();
    assert!(out.status.success());
    assert_eq!(
        String::from_utf8_lossy(&out.stdout),
        "Starting dry run.\nConfiguration valid\n"
    );

    std::fs::write(&panel, "# panel\n# fake: check-fail bad port\n").unwrap();
    let out = check();
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&out.stderr),
        format!("shoes: {}: config[0]: bad port\n", panel.display())
    );
}

/// The pid a fake printed as `grandchild=<pid>`.
fn grandchild(sup: &Supervisor) -> Option<i32> {
    sup.recent_lines()
        .iter()
        .find_map(|l| l.strip_prefix("grandchild=")?.parse().ok())
}

/// Gone, or a zombie waiting for init to reap it.
/// Whether `pid` has exited (a zombie counts).
#[cfg(target_os = "linux")]
fn gone(pid: i32) -> bool {
    match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
        Err(_) => true,
        // `pid (comm) S ...`: the state follows the last `)`.
        Ok(stat) => stat
            .rsplit_once(')')
            .is_some_and(|(_, rest)| rest.trim_start().starts_with('Z')),
    }
}

/// Whether `pid` has exited (a zombie counts). No `/proc` here, so `ps`:
/// it prints nothing for a pid that's gone.
#[cfg(not(target_os = "linux"))]
fn gone(pid: i32) -> bool {
    let out = std::process::Command::new("ps")
        .args(["-o", "stat=", "-p", &pid.to_string()])
        .output()
        .expect("ps");
    let stat = String::from_utf8_lossy(&out.stdout);
    stat.trim().is_empty() || stat.trim_start().starts_with('Z')
}

async fn wait_gone(pid: i32) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !gone(pid) {
        assert!(Instant::now() < deadline, "{pid} still running");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// A grandchild holding the pipes after the child exited no longer keeps the
/// run from ending: reading stops after a bound and the grandchild is killed.
#[tokio::test]
async fn exit_is_reported_when_a_grandchild_holds_the_pipes() {
    let sup = start("orphan-pipes", 200);
    let mut rx = sup.subscribe();
    loop {
        if let SupervisorEvent::Exited { code } = recv_within(&mut rx, 10).await {
            assert_eq!(code, Some(3));
            break;
        }
    }
    let pid = grandchild(&sup).expect("grandchild pid");
    wait_gone(pid).await;
    assert_eq!(sup.status().last_error.as_deref(), Some("shoes: fake exit"));
    sup.shutdown().await;
}

async fn recv_within(rx: &mut broadcast::Receiver<SupervisorEvent>, secs: u64) -> SupervisorEvent {
    tokio::time::timeout(Duration::from_secs(secs), rx.recv())
        .await
        .expect("timed out waiting for a supervisor event")
        .expect("event stream closed or lagged")
}

/// Shutdown signals the child's whole process group.
#[tokio::test]
async fn shutdown_stops_what_the_child_started() {
    let sup = start("group", 50);
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let pid = grandchild(&sup).expect("grandchild pid");
    sup.shutdown().await;
    wait_gone(pid).await;
}

/// So does restart_now.
#[tokio::test]
async fn restart_now_stops_what_the_child_started() {
    let sup = start("group", 50);
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let pid = grandchild(&sup).expect("grandchild pid");
    let mut rx = sup.subscribe();
    sup.restart_now();
    until_spawned(&mut rx).await;
    wait_gone(pid).await;
    sup.shutdown().await;
}

/// Output is read during the TERM grace, so a child that prints a lot on
/// its way out isn't stuck on a full pipe until SIGKILL.
#[tokio::test]
async fn output_is_read_while_the_child_stops() {
    // A 2 s grace, far more than the flood takes.
    let sup = start("term-flood", 200);
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let mut rx = sup.subscribe();
    sup.shutdown().await;
    assert_eq!(
        recv(&mut rx).await,
        SupervisorEvent::Exited { code: Some(0) }
    );
    assert_eq!(sup.recent_lines().last().map(String::as_str), Some("bye"));
}

/// A clean stop doesn't turn shoes' last INFO line into an error, whether
/// shutdown or restart_now asked for it.
#[tokio::test]
async fn requested_stops_leave_last_error_alone() {
    let sup = start("readyinfo", 50);
    let info = |s: &Supervisor| s.recent_lines().iter().any(|l| l.contains("listening on"));
    wait_for(&sup, "trailing INFO line", info).await;
    let old = sup.status().pid.expect("pid");
    let mut rx = sup.subscribe();
    assert_eq!(sup.restart_now(), Some(old));
    loop {
        if let SupervisorEvent::Exited { .. } = recv(&mut rx).await {
            break;
        }
    }
    assert_eq!(sup.status().last_error, None);
    until_spawned(&mut rx).await;
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    sup.shutdown().await;
    assert_eq!(sup.status().last_error, None);
}

/// A `-V` probe that never answers is killed after `version_timeout`, and
/// shoes still starts.
#[tokio::test]
async fn version_probe_times_out() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("shoes-version-hang");
    std::os::unix::fs::symlink(fake_bin(), &bin).unwrap();
    let timing = SupervisorTiming {
        version_timeout: Duration::from_millis(300),
        ..SupervisorTiming::scaled(Duration::from_millis(50))
    };
    let sup = Supervisor::start_with_timing(
        bin,
        vec![OsString::from("ready")],
        dir.path().to_path_buf(),
        timing,
    );
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    assert_eq!(sup.status().version, None);
    sup.shutdown().await;
}

/// Dropping every handle stops the child, without a shutdown call.
#[tokio::test]
async fn dropping_the_last_handle_stops_shoes() {
    let sup = start("ready", 50);
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;
    let pid = sup.status().pid.expect("pid") as i32;
    let other = sup.clone();
    drop(sup);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!gone(pid), "a clone still holds it");
    drop(other);
    wait_gone(pid).await;
}

/// How shoes stopped is kept when it runs again, with the panic itself rather
/// than the hint printed after it. A failed start isn't a stop.
#[tokio::test]
async fn the_last_stop_outlives_the_restart() {
    let sup = start("panic", 50);
    wait_for(&sup, "a second start", |s| s.status().restarts >= 1).await;
    let exit = sup.status().last_exit.expect("a stop");
    assert_eq!((exit.code, exit.signal), (Some(101), None));
    assert!(exit.last_day >= 1);
    let said = "thread 'main' (4242) panicked at src/fake.rs:1:2: fake panic";
    assert_eq!(exit.message.as_deref(), Some(said));
    wait_for(&sup, "a second stop", |s| {
        s.status().last_exit.is_some_and(|e| e.last_day >= 2)
    })
    .await;
    sup.shutdown().await;

    let sup = start("crash", 50);
    wait_for(&sup, "two failed starts", |s| s.status().restarts >= 2).await;
    assert_eq!(sup.status().last_exit, None);
    sup.shutdown().await;
}

/// One killed from outside had no say, and one the hub stopped isn't a stop.
#[tokio::test]
async fn a_kill_is_a_stop_and_a_restart_is_not() {
    let sup = start("readyinfo", 50);
    let info = |s: &Supervisor| s.recent_lines().iter().any(|l| l.contains("listening on"));
    wait_for(&sup, "trailing INFO line", info).await;
    let old = sup.status().pid;
    sup.restart_now();
    let again = |s: &Supervisor| s.status().state == ShoesState::Ready && s.status().pid != old;
    wait_for(&sup, "a restart", again).await;
    assert_eq!(sup.status().last_exit, None);

    let pid = sup.status().pid.expect("pid");
    kill(Pid::from_raw(pid as i32), Signal::SIGKILL).unwrap();
    wait_for(&sup, "a stop", |s| s.status().last_exit.is_some()).await;
    let exit = sup.status().last_exit.unwrap();
    assert_eq!(
        (exit.code, exit.signal, exit.message),
        (None, Some(9), None)
    );
    wait_for(&sup, "ready", |s| s.status().state == ShoesState::Ready).await;

    // Each start is marked between the lines.
    use shoes_admin::shoes_output::RecentKind::Started;
    let recent = sup.recent();
    assert_eq!(recent[0].kind, Started);
    assert_eq!(recent.iter().filter(|l| l.kind == Started).count(), 3);
    assert!(recent.iter().all(|l| l.at > 1_700_000_000_000));
    sup.shutdown().await;
    assert_eq!(sup.status().last_exit.unwrap().last_day, 1);
}
