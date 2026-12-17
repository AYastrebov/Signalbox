//! The apply pipeline against `tests/fixtures/fake-shoes.sh` in `reloadable`
//! mode. Every apply test checks both the result and the file on disk.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use nix::sys::signal::kill;
use nix::unistd::Pid;
use shoes_admin::db::Db;
use shoes_admin::panel_config::managed::ManagedEntry;
use shoes_admin::panel_config::pipeline::{
    ApplyError, ApplyRequest, DriftResolution, Pipeline, PipelineDeps, PipelineTiming, Urgency,
};
use shoes_admin::panel_config::render::render;
use shoes_admin::panel_config::store;
use shoes_admin::panel_config::{ApplyOutcome, ApplyResult, ImpactKind, Outcome, ProblemSource};
use shoes_admin::supervisor::{ShoesState, Supervisor, SupervisorTiming};

const MAIN_YAML: &str = "- clash_api_address: \"127.0.0.1:1\"\n  secret: \"s\"\n";

fn fake_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-shoes.sh")
}

fn socks(port: u16) -> String {
    format!("- address: 127.0.0.1:{port}\n  protocol:\n    type: socks\n")
}

fn with_marker(port: u16, marker: &str) -> String {
    format!("{}# fake: {marker}\n", socks(port))
}

struct Harness {
    dir: tempfile::TempDir,
    db: Db,
    sup: Supervisor,
    pipeline: Pipeline,
}

impl Harness {
    /// Starts shoes on `[]` and waits for it to be ready.
    async fn new() -> Self {
        let h = Self::with_panel("[]\n").await;
        h.wait_for("shoes ready", |h| h.sup.status().state == ShoesState::Ready)
            .await;
        h
    }

    /// Starts shoes on `panel_body` without waiting for anything.
    async fn with_panel(panel_body: &str) -> Self {
        Self::with_supervisor_bin(panel_body, fake_bin()).await
    }

    /// As `with_panel`, but the supervisor runs `sup_bin` while `shoes check`
    /// still runs the fake.
    async fn with_supervisor_bin(panel_body: &str, sup_bin: PathBuf) -> Self {
        Self::build(panel_body, sup_bin, Vec::new()).await
    }

    /// As `with_panel`, with `seed` revisions in the database before start.
    async fn with_seed(panel_body: &str, seed: Vec<store::NewRevision>) -> Self {
        Self::build(panel_body, fake_bin(), seed).await
    }

    async fn build(panel_body: &str, sup_bin: PathBuf, seed: Vec<store::NewRevision>) -> Self {
        Self::build_with(panel_body, sup_bin, seed, timing()).await
    }

    async fn build_with(
        panel_body: &str,
        sup_bin: PathBuf,
        seed: Vec<store::NewRevision>,
        timing: PipelineTiming,
    ) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join("main.yaml");
        let panel = dir.path().join("panel.shoes.yaml");
        std::fs::write(&main, MAIN_YAML).unwrap();
        std::fs::write(&panel, panel_body).unwrap();
        let sup = Supervisor::start_with_timing(
            sup_bin,
            vec![
                OsString::from("reloadable"),
                main.into_os_string(),
                panel.into_os_string(),
            ],
            dir.path().to_path_buf(),
            SupervisorTiming::scaled(Duration::from_millis(50)),
        );
        let db = Db::open_in_memory().unwrap();
        for rev in seed {
            store::insert_revision(&db, rev).await.unwrap();
        }
        let pipeline = Pipeline::start(
            PipelineDeps {
                db: db.clone(),
                supervisor: sup.clone(),
                shoes_bin: fake_bin(),
                config_dir: dir.path().to_path_buf(),
            },
            timing,
        )
        .await
        .unwrap();
        Harness {
            dir,
            db,
            sup,
            pipeline,
        }
    }

    /// A new pipeline on the same database and directory, as after a hub
    /// restart. The old worker stops once its handle is dropped.
    async fn restart_pipeline(&mut self) {
        self.pipeline = Pipeline::start(
            PipelineDeps {
                db: self.db.clone(),
                supervisor: self.sup.clone(),
                shoes_bin: fake_bin(),
                config_dir: self.dir.path().to_path_buf(),
            },
            timing(),
        )
        .await
        .unwrap();
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    fn disk(&self) -> String {
        std::fs::read_to_string(self.path("panel.shoes.yaml")).unwrap()
    }

    /// Whether the file holds `text`; false mid-swap, when it's briefly gone.
    fn disk_is(&self, text: &str) -> bool {
        std::fs::read_to_string(self.path("panel.shoes.yaml")).is_ok_and(|t| t == text)
    }

    fn hups(&self) -> String {
        std::fs::read_to_string(self.path("panel.shoes.yaml.hups"))
            .unwrap()
            .trim()
            .to_string()
    }

    fn candidates(&self) -> Vec<String> {
        std::fs::read_dir(self.dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with(".panel.shoes.yaml.candidate-"))
            .collect()
    }

    async fn live_id(&self) -> Option<i64> {
        store::live_revision(&self.db)
            .await
            .unwrap()
            .map(|r| r.summary.id)
    }

    async fn revision_count(&self) -> usize {
        store::list_revisions(&self.db, None, 100)
            .await
            .unwrap()
            .len()
    }

    async fn apply(&self, custom: &str) -> Result<ApplyResult, ApplyError> {
        let expected_live = self.live_id().await;
        self.pipeline
            .apply(request(custom, expected_live, Urgency::Now))
            .await
    }

    async fn applied(&self, custom: &str) -> ApplyResult {
        let res = self.apply(custom).await.unwrap();
        assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
        res
    }

    /// A hand edit shows once the pipeline next looks at the disk.
    async fn wait_for_drift(&self) {
        self.wait_for("drift", |h| h.pipeline.status().drift).await;
    }

    async fn wait_for(&self, what: &str, f: impl Fn(&Self) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !f(self) {
            assert!(
                Instant::now() < deadline,
                "timed out waiting for {what}: {:?}",
                self.sup.status()
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

fn timing() -> PipelineTiming {
    PipelineTiming {
        check_timeout: Duration::from_secs(2),
        confirm_timeout: Duration::from_secs(2),
        batch_window: Duration::from_millis(300),
        disk_poll: Duration::from_millis(100),
        late_confirm_grace: Duration::from_secs(1),
        download_confirm_timeout: Duration::from_secs(6),
        reload_settle: Duration::from_millis(400),
    }
}

fn request(custom: &str, expected_live: Option<i64>, urgency: Urgency) -> ApplyRequest {
    ApplyRequest {
        custom_yaml: custom.to_string(),
        message: "test".to_string(),
        actor: "admin".to_string(),
        expected_live,
        urgency,
        restored_from: None,
        managed: None,
    }
}

fn rev_id(res: &ApplyResult) -> i64 {
    res.revision.as_ref().expect("a revision").id
}

#[tokio::test]
async fn applied_on_servers_ready() {
    let h = Harness::new().await;
    let custom = socks(1080);
    let res = h.applied(&custom).await;
    assert_eq!(h.disk(), render("", &custom));
    assert!(h.path("panel.shoes.yaml.prev").exists());
    assert_eq!(h.hups(), "1");
    assert_eq!(h.live_id().await, Some(rev_id(&res)));
    let rev = res.revision.unwrap();
    assert_eq!(rev.outcome, Outcome::Applied);
    assert_eq!(rev.actor, "admin");
    assert!(h.candidates().is_empty());
    assert!(!h.pipeline.status().drift);
}

#[tokio::test]
async fn unchanged_does_not_reload() {
    let h = Harness::new().await;
    let custom = socks(1080);
    let first = h.applied(&custom).await;
    let second = h.apply(&custom).await.unwrap();
    assert_eq!(second.outcome, ApplyOutcome::Unchanged);
    assert_eq!(rev_id(&second), rev_id(&first));
    assert_eq!(h.revision_count().await, 1);
    assert_eq!(h.hups(), "1");
    assert_eq!(h.disk(), render("", &custom));
}

#[tokio::test]
async fn check_failed_leaves_disk() {
    let h = Harness::new().await;
    let before = h.disk();
    let res = h
        .apply(&with_marker(1080, "check-fail bad key"))
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::CheckFailed);
    assert_eq!(res.problems.len(), 1);
    assert_eq!(res.problems[0].source, ProblemSource::Shoes);
    assert!(res.problems[0].message.contains("bad key"), "{res:?}");
    assert!(
        res.shoes_message.as_deref().unwrap().contains("bad key"),
        "{res:?}"
    );
    assert_eq!(res.revision.unwrap().outcome, Outcome::CheckFailed);
    assert_eq!(h.disk(), before);
    assert!(h.candidates().is_empty());
    assert_eq!(h.hups(), "0");
    assert_eq!(h.live_id().await, None);
}

/// Waits until neither pid exists any more.
async fn assert_gone(pids_file: &Path) {
    let pids = std::fs::read_to_string(pids_file).expect("the fake wrote its pids");
    let pids: Vec<i32> = pids
        .split_whitespace()
        .map(|p| p.parse().unwrap())
        .collect();
    assert_eq!(pids.len(), 2);
    let deadline = Instant::now() + Duration::from_secs(5);
    for pid in pids {
        while kill(Pid::from_raw(pid), None).is_ok() {
            assert!(Instant::now() < deadline, "check process {pid} still alive");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

#[tokio::test]
async fn check_timeout() {
    let h = Harness::new().await;
    let before = h.disk();
    let res = h.apply(&with_marker(1080, "check-hang")).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::CheckFailed);
    assert_eq!(
        res.shoes_message.as_deref(),
        Some("shoes check timed out after 2 s")
    );
    assert!(res.problems[0].message.contains("timed out after 2 s"));
    assert_eq!(h.disk(), before);
    assert!(h.candidates().is_empty());
    assert_gone(&h.path("main.yaml.check-pids")).await;
    assert_eq!(h.hups(), "0");
}

#[tokio::test]
async fn rejected_retained_restores_prev() {
    let h = Harness::new().await;
    let good = h.applied(&socks(1080)).await;
    let previous = h.disk();
    let res = h.apply(&with_marker(1081, "hup-retained")).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Rejected);
    assert_eq!(
        res.shoes_message.as_deref(),
        Some("Reload rejected; current servers retained: fake")
    );
    assert_eq!(res.revision.unwrap().outcome, Outcome::Rejected);
    assert_eq!(h.disk(), previous);
    assert_eq!(h.live_id().await, Some(rev_id(&good)));
    assert!(!h.pipeline.status().drift);
}

#[tokio::test]
async fn rejected_restored_restores_prev() {
    let h = Harness::new().await;
    let good = h.applied(&socks(1080)).await;
    let previous = h.disk();
    let res = h.apply(&with_marker(1081, "hup-restored")).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Rejected);
    assert_eq!(
        res.shoes_message.as_deref(),
        Some("Reload rejected; previous servers restored: fake")
    );
    assert_eq!(h.disk(), previous);
    assert_eq!(h.live_id().await, Some(rev_id(&good)));
}

#[tokio::test]
async fn fatal_reload_restores_and_restarts() {
    let h = Harness::new().await;
    let good = h.applied(&socks(1080)).await;
    let previous = h.disk();
    let pid = h.sup.status().pid;
    let res = h.apply(&with_marker(1081, "hup-fatal")).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::FailedRestored, "{res:?}");
    let msg = res.shoes_message.unwrap();
    assert!(msg.contains("Reload activation failed: fake"), "{msg}");
    assert!(
        msg.contains("restarted on the previous file: Servers ready"),
        "{msg}"
    );
    assert_eq!(h.disk(), previous);
    let status = h.sup.status();
    assert_eq!(status.state, ShoesState::Ready);
    assert_ne!(status.pid, pid);
    assert_eq!(h.live_id().await, Some(rev_id(&good)));
}

#[tokio::test]
async fn silent_is_unconfirmed() {
    let h = Harness::new().await;
    let custom = with_marker(1080, "hup-silent");
    let res = h.apply(&custom).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Unconfirmed);
    assert!(
        res.shoes_message.as_deref().unwrap().contains("within 2 s"),
        "{res:?}"
    );
    assert_eq!(h.disk(), render("", &custom));
    assert_eq!(h.live_id().await, Some(rev_id(&res)));
    assert_eq!(h.hups(), "1");
}

#[tokio::test]
async fn recovers_when_shoes_is_down() {
    let h = Harness::with_panel("# fake: start-crash\n[]\n").await;
    h.wait_for("a crash loop", |h| h.sup.status().restarts >= 2)
        .await;
    assert_ne!(h.sup.status().state, ShoesState::Ready);
    let custom = socks(1080);
    let res = h.apply(&custom).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    assert_eq!(h.disk(), render("", &custom));
    assert_eq!(h.sup.status().state, ShoesState::Ready);
}

#[tokio::test]
async fn invalid_custom_is_422_before_check() {
    let h = Harness::new().await;
    let before = h.disk();
    match h.apply("[1]").await {
        Err(ApplyError::Invalid(problems)) => assert!(!problems.is_empty()),
        other => panic!("expected Invalid, got {other:?}"),
    }
    assert_eq!(h.disk(), before);
    assert_eq!(h.revision_count().await, 0);
    assert_eq!(h.hups(), "0");
}

#[tokio::test]
async fn stale_if_match_at_run_time() {
    let h = Harness::new().await;
    let current = h.live_id().await;
    let (a, b) = tokio::join!(
        h.pipeline
            .apply(request(&socks(1080), current, Urgency::Now)),
        h.pipeline
            .apply(request(&socks(1081), current, Urgency::Now)),
    );
    let (applied, stale) = match (a, b) {
        (Ok(ok), Err(err)) | (Err(err), Ok(ok)) => (ok, err),
        other => panic!("expected one applied and one stale, got {other:?}"),
    };
    assert_eq!(applied.outcome, ApplyOutcome::Applied);
    match stale {
        ApplyError::Stale { live } => assert_eq!(live, Some(rev_id(&applied))),
        other => panic!("expected Stale, got {other:?}"),
    }
    assert_eq!(h.revision_count().await, 1);
    assert_eq!(h.hups(), "1");
}

#[tokio::test]
async fn batched_requests_coalesce() {
    let h = Harness::new().await;
    let mut tasks = Vec::new();
    for i in 0..10u16 {
        let pipeline = h.pipeline.clone();
        tasks.push(tokio::spawn(async move {
            pipeline
                .apply(request(&socks(2000 + i), None, Urgency::Batched))
                .await
        }));
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let mut ids = Vec::new();
    for t in tasks {
        let res = t.await.unwrap().unwrap();
        assert_eq!(res.outcome, ApplyOutcome::Applied);
        ids.push(rev_id(&res));
    }
    assert!(ids.iter().all(|id| *id == ids[0]), "{ids:?}");
    assert_eq!(h.revision_count().await, 1);
    assert_eq!(h.hups(), "1");
    assert_eq!(h.disk(), render("", &socks(2009)));
}

/// Each batched request's own `expected_live` is checked: a stale one is
/// refused while the rest of its batch applies.
#[tokio::test]
async fn batched_stale_request_is_refused_alone() {
    let h = Harness::new().await;
    let first = h.applied(&socks(1080)).await;
    let live = Some(rev_id(&first));
    let mut tasks = Vec::new();
    // The stale one (based on "no revision yet") sits mid-batch.
    for (i, expected) in [live, None, live].into_iter().enumerate() {
        let pipeline = h.pipeline.clone();
        tasks.push(tokio::spawn(async move {
            pipeline
                .apply(request(&socks(2000 + i as u16), expected, Urgency::Batched))
                .await
        }));
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let mut results = Vec::new();
    for t in tasks {
        results.push(t.await.unwrap());
    }
    match &results[1] {
        Err(ApplyError::Stale { live: l }) => assert_eq!(*l, live),
        other => panic!("expected Stale, got {other:?}"),
    }
    let a = results[0].as_ref().unwrap();
    let b = results[2].as_ref().unwrap();
    assert_eq!(a.outcome, ApplyOutcome::Applied, "{a:?}");
    assert_eq!(rev_id(a), rev_id(b));
    assert_eq!(h.disk(), render("", &socks(2002)));
    assert_eq!(h.revision_count().await, 2);
}

/// The window is capped from its first request, so a steady stream of
/// batched requests still runs.
#[tokio::test]
async fn batch_window_is_capped() {
    let h = Harness::new().await;
    // 300 ms window, so the cap is 1.2 s; requests come every 100 ms for 5 s.
    // Under a plain debounce the first would wait for the whole stream.
    let started = Instant::now();
    let first = {
        let pipeline = h.pipeline.clone();
        tokio::spawn(async move {
            let res = pipeline
                .apply(request(&socks(3000), None, Urgency::Batched))
                .await;
            (res, started.elapsed())
        })
    };
    let mut rest = Vec::new();
    for i in 1..50u16 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let pipeline = h.pipeline.clone();
        rest.push(tokio::spawn(async move {
            // Once the first run applied, these are stale; only the first
            // request's timing matters here.
            pipeline
                .apply(request(&socks(3000 + i), None, Urgency::Batched))
                .await
        }));
    }
    let (res, took) = first.await.unwrap();
    assert_eq!(res.unwrap().outcome, ApplyOutcome::Applied);
    assert!(
        took < Duration::from_secs(4),
        "the first run waited {took:?}"
    );
    for t in rest {
        let _ = t.await.unwrap();
    }
}

/// The cap counts from when a request was queued, not from when the worker
/// got to it: requests queued behind a long run don't wait a fresh cap.
#[tokio::test]
async fn batch_cap_counts_from_arrival() {
    let timing = PipelineTiming {
        batch_window: Duration::from_millis(500),
        ..timing()
    };
    let h = Harness::build_with("[]\n", fake_bin(), Vec::new(), timing).await;
    h.wait_for("shoes ready", |h| h.sup.status().state == ShoesState::Ready)
        .await;
    let started = Instant::now();
    // Keeps the worker busy for the 2 s confirm timeout.
    let busy = {
        let pipeline = h.pipeline.clone();
        tokio::spawn(async move {
            pipeline
                .apply(request(
                    &with_marker(1080, "hup-silent"),
                    None,
                    Urgency::Now,
                ))
                .await
        })
    };
    tokio::time::sleep(Duration::from_millis(100)).await;
    let first = {
        let pipeline = h.pipeline.clone();
        tokio::spawn(async move {
            // Based on no revision: stale once the busy run lands, which is
            // fine; only when it's answered matters.
            let _ = pipeline
                .apply(request(&socks(3000), None, Urgency::Batched))
                .await;
            started.elapsed()
        })
    };
    // A steady stream until 5 s in. With the cap from arrival (0.1 s + 2 s)
    // the first runs right after the busy run, and is answered once the late
    // answer has had its 1 s, at about 3.1 s; counted from pickup (about
    // 2 s + 2 s) it would be at about 5 s.
    let mut rest = Vec::new();
    for i in 1..48u16 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let pipeline = h.pipeline.clone();
        rest.push(tokio::spawn(async move {
            pipeline
                .apply(request(&socks(3000 + i), None, Urgency::Batched))
                .await
        }));
    }
    let took = first.await.unwrap();
    assert!(
        took < Duration::from_millis(4700),
        "answered after {took:?}"
    );
    let _ = busy.await.unwrap();
    for t in rest {
        let _ = t.await.unwrap();
    }
}

/// The latest request of a batch is stale: it's refused, and the latest
/// valid request's text runs.
#[tokio::test]
async fn batched_latest_stale_request_is_refused() {
    let h = Harness::new().await;
    let first = h.applied(&socks(1080)).await;
    let live = Some(rev_id(&first));
    let mut tasks = Vec::new();
    for (i, expected) in [live, live, None].into_iter().enumerate() {
        let pipeline = h.pipeline.clone();
        tasks.push(tokio::spawn(async move {
            pipeline
                .apply(request(&socks(2000 + i as u16), expected, Urgency::Batched))
                .await
        }));
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let mut results = Vec::new();
    for t in tasks {
        results.push(t.await.unwrap());
    }
    match &results[2] {
        Err(ApplyError::Stale { live: l }) => assert_eq!(*l, live),
        other => panic!("expected Stale, got {other:?}"),
    }
    let a = results[0].as_ref().unwrap();
    let b = results[1].as_ref().unwrap();
    assert_eq!(b.outcome, ApplyOutcome::Applied, "{b:?}");
    assert_eq!(rev_id(a), rev_id(b));
    assert_eq!(h.disk(), render("", &socks(2001)));
}

fn fake_ip(range: &str) -> String {
    format!(
        "- address: 127.0.0.1:1080\n  protocol:\n    type: socks\n  dns:\n    fake_ip:\n      ipv4_range: {range}\n"
    )
}

#[tokio::test]
async fn restart_only_change_restarts() {
    let h = Harness::new().await;
    h.applied(&fake_ip("198.18.0.0/16")).await;
    let pid = h.sup.status().pid;
    let res = h.apply(&fake_ip("198.19.0.0/16")).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    assert_eq!(h.disk(), render("", &fake_ip("198.19.0.0/16")));
    let status = h.sup.status();
    assert_eq!(status.state, ShoesState::Ready);
    // A new pid is the evidence: a SIGHUP keeps the process, and the fake
    // resets `.hups` on every start, so counting HUPs proves nothing here.
    assert_ne!(status.pid, pid, "restarted");
}

#[tokio::test]
async fn check_reports_impact() {
    let h = Harness::new().await;
    let custom = "- name: hy\n  address: 0.0.0.0:4433\n  protocol:\n    type: hysteria2\n";
    let res = h.pipeline.check(custom, None).await.unwrap();
    assert!(res.ok, "{res:?}");
    assert!(res.problems.is_empty());
    let impact = res.impact.unwrap();
    assert_eq!(impact.kind, ImpactKind::Reload);
    // A listener that isn't running yet has no sessions to drop (spec 27 follow-up).
    assert!(impact.dropped.is_empty(), "{impact:?}");
    // A check writes nothing and reloads nothing.
    assert_eq!(h.disk(), "[]\n");
    assert!(h.candidates().is_empty());
    assert_eq!(h.hups(), "0");
    assert_eq!(h.revision_count().await, 0);
}

/// An apply restarts shoes that isn't ready, so the check says so.
#[tokio::test]
async fn check_reports_restart_when_shoes_is_not_ready() {
    let h = Harness::with_panel(&with_marker(1080, "start-crash")).await;
    h.wait_for("a crash", |h| h.sup.status().restarts >= 1)
        .await;
    assert_ne!(h.sup.status().state, ShoesState::Ready);
    let res = h.pipeline.check(&socks(1081), None).await.unwrap();
    assert!(res.ok, "{res:?}");
    assert_eq!(res.impact.unwrap().kind, ImpactKind::Restart);
}

#[tokio::test]
async fn check_failure_has_no_impact() {
    let h = Harness::new().await;
    let res = h
        .pipeline
        .check(&with_marker(1080, "check-fail bad key"), None)
        .await
        .unwrap();
    assert!(!res.ok);
    assert!(res.impact.is_none());
    assert!(res.problems[0].message.contains("bad key"));
    assert!(h.candidates().is_empty());
}

#[tokio::test]
async fn checks_from_two_callers_wait_their_turn() {
    // Two tabs or sessions: the second check waits for the first instead of
    // cancelling it, and both get their own answer.
    let h = Harness::new().await;
    let older = {
        let pipeline = h.pipeline.clone();
        tokio::spawn(async move { pipeline.check(&with_marker(1080, "check-hang"), None).await })
    };
    let pids = h.path("main.yaml.check-pids");
    h.wait_for("the hanging check", |_| pids.exists()).await;
    let newer = h.pipeline.check(&socks(1081), None).await.unwrap();
    assert!(newer.ok, "{newer:?}");
    let older = older
        .await
        .unwrap()
        .expect("the older check answered, not cancelled");
    assert!(!older.ok);
    assert!(older.problems[0].message.contains("timed out"), "{older:?}");
    assert_gone(&pids).await;
    assert!(h.candidates().is_empty());
}

#[tokio::test]
async fn a_dropped_check_stops_and_frees_the_turn() {
    // A caller that stops waiting (the browser aborted its request) takes its
    // `shoes check` with it, and the next check doesn't wait out its timeout.
    let h = Harness::new().await;
    let older = {
        let pipeline = h.pipeline.clone();
        tokio::spawn(async move { pipeline.check(&with_marker(1080, "check-hang"), None).await })
    };
    let pids = h.path("main.yaml.check-pids");
    h.wait_for("the hanging check", |_| pids.exists()).await;
    older.abort();
    assert_gone(&pids).await;
    let started = Instant::now();
    let newer = h.pipeline.check(&socks(1081), None).await.unwrap();
    assert!(newer.ok, "{newer:?}");
    assert!(
        started.elapsed() < Duration::from_millis(1500),
        "the next check didn't wait for the dropped one's timeout"
    );
    assert!(h.candidates().is_empty());
}

#[tokio::test]
async fn drift_blocks_apply() {
    let h = Harness::new().await;
    h.applied(&socks(1080)).await;
    let mut text = h.disk();
    text.push_str("# hand edit\n");
    std::fs::write(h.path("panel.shoes.yaml"), &text).unwrap();
    h.wait_for_drift().await;
    let live = h.live_id().await;
    match h
        .pipeline
        .apply(request(&socks(1081), live, Urgency::Now))
        .await
    {
        Err(ApplyError::Drift) => {}
        other => panic!("expected Drift, got {other:?}"),
    }
    assert_eq!(h.disk(), text);
    assert!(h.pipeline.view().await.unwrap().drift);
}

#[tokio::test]
async fn view_redacts_main_yaml() {
    let h = Harness::new().await;
    let custom = socks(1080);
    let res = h.applied(&custom).await;
    let view = h.pipeline.view().await.unwrap();
    assert_eq!(view.live.map(|l| l.id), Some(rev_id(&res)));
    assert_eq!(view.custom_yaml, custom);
    assert_eq!(view.rendered_yaml, render("", &custom));
    assert!(!view.main_yaml.contains("\"s\""));
    assert!(view.main_yaml.contains("••••••"));
    assert!(!view.drift);
    assert_eq!(view.schema_version, "panel-0.3.8-6");
    let status = h.pipeline.status();
    assert_eq!(status.live_revision, Some(rev_id(&res)));
    assert_eq!(status.outcome, Some(Outcome::Applied));
}

#[tokio::test]
async fn own_swap_is_not_drift() {
    let h = Harness::new().await;
    let custom = with_marker(1080, "hup-silent");
    let silent = {
        let pipeline = h.pipeline.clone();
        tokio::spawn(async move { pipeline.apply(request(&custom, None, Urgency::Now)).await })
    };
    let new = render("", &with_marker(1080, "hup-silent"));
    h.wait_for("the swap", |h| h.disk_is(&new)).await;
    // Waiting for shoes' answer now (up to the 2 s confirm timeout).
    assert!(!silent.is_finished());
    assert!(!h.pipeline.status().drift);
    assert!(!h.pipeline.view().await.unwrap().drift);
    let res = silent.await.unwrap().unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Unconfirmed);

    let previous = h.disk();
    let res = h.apply(&with_marker(1081, "hup-retained")).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Rejected);
    assert_eq!(h.disk(), previous);
    assert!(!h.pipeline.status().drift);
    assert!(!h.pipeline.view().await.unwrap().drift);
}

/// Outcome table row 4: a restart ends in a crash before `Servers ready`.
#[tokio::test]
async fn restart_crash_restores_and_restarts() {
    let h = Harness::new().await;
    let good = h.applied(&socks(1080)).await;
    let previous = h.disk();
    // A restart-only change, so the pipeline restarts instead of reloading,
    // and the new child crashes on start.
    let bad = format!("{}# fake: start-crash\n", fake_ip("198.18.0.0/16"));
    let res = h.apply(&bad).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::FailedRestored, "{res:?}");
    let msg = res.shoes_message.unwrap();
    assert!(
        msg.contains("shoes exited with code 1: shoes: fake start failure"),
        "{msg}"
    );
    assert!(
        msg.contains("restarted on the previous file: Servers ready"),
        "{msg}"
    );
    assert_eq!(h.disk(), previous);
    assert_eq!(h.sup.status().state, ShoesState::Ready);
    assert_eq!(h.live_id().await, Some(rev_id(&good)));
    assert!(!h.pipeline.status().drift);
}

/// R8: a restart whose spawn fails is `failed_restored` at once, not a
/// confirm-timeout wait for `unconfirmed`.
#[tokio::test]
async fn spawn_failure_is_failed_restored_without_waiting() {
    let missing = PathBuf::from("/nonexistent/shoes-for-pipeline-test");
    let h = Harness::with_supervisor_bin("[]\n", missing).await;
    h.wait_for("a failed spawn", |h| h.sup.status().last_error.is_some())
        .await;
    let before = h.disk();
    let started = Instant::now();
    let res = h.apply(&socks(1080)).await.unwrap();
    assert!(
        started.elapsed() < Duration::from_millis(1500),
        "took {:?}",
        started.elapsed()
    );
    assert_eq!(res.outcome, ApplyOutcome::FailedRestored, "{res:?}");
    assert!(
        res.shoes_message
            .as_deref()
            .unwrap()
            .contains("failed to start /nonexistent/shoes-for-pipeline-test"),
        "{res:?}"
    );
    assert_eq!(h.disk(), before);
    assert_eq!(h.live_id().await, None);
    assert!(!h.pipeline.status().drift);
}

/// R12: when recording the outcome fails, the run still reconciles the disk
/// hash, so the next apply isn't refused as drift.
#[tokio::test]
async fn failed_bookkeeping_does_not_lock_out() {
    let h = Harness::new().await;
    let custom = with_marker(1080, "hup-silent");
    let run = {
        let pipeline = h.pipeline.clone();
        tokio::spawn(async move { pipeline.apply(request(&custom, None, Urgency::Now)).await })
    };
    let new = render("", &with_marker(1080, "hup-silent"));
    h.wait_for("the swap", |h| h.disk_is(&new)).await;
    // Break the revisions table while the run waits for shoes.
    h.db.call(|c| c.execute_batch("ALTER TABLE config_revisions RENAME TO hidden"))
        .await
        .unwrap();
    match run.await.unwrap() {
        Err(ApplyError::Internal(_)) => {}
        other => panic!("expected Internal, got {other:?}"),
    }
    h.db.call(|c| c.execute_batch("ALTER TABLE hidden RENAME TO config_revisions"))
        .await
        .unwrap();
    assert!(!h.pipeline.status().drift);
    let res = h.apply(&socks(1081)).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    assert_eq!(h.disk(), render("", &socks(1081)));
}

fn seeded(custom: &str, outcome: Outcome) -> store::NewRevision {
    let rendered = render("", custom);
    store::NewRevision {
        actor: "admin".into(),
        message: "seed".into(),
        custom_yaml: custom.into(),
        rendered_hash: shoes_admin::panel_config::render::rendered_hash(&rendered),
        rendered_yaml: rendered,
        outcome,
        shoes_message: None,
        restored_from: None,
        managed: Vec::new(),
    }
}

#[tokio::test]
async fn fresh_install_no_revision_no_drift() {
    let h = Harness::new().await;
    assert_eq!(h.revision_count().await, 0);
    assert!(!h.pipeline.status().drift);
    assert_eq!(h.live_id().await, None);
}

#[tokio::test]
async fn hand_edited_file_imported() {
    let text = format!("# my listener\n{}", socks(1080));
    let h = Harness::with_panel(&text).await;
    assert_eq!(h.revision_count().await, 1);
    let rev = store::live_revision(&h.db).await.unwrap().unwrap();
    assert_eq!(rev.summary.message, "Imported from disk");
    assert_eq!(rev.summary.outcome, Outcome::Applied);
    assert_eq!(rev.custom_yaml, text);
    assert_eq!(rev.rendered_yaml, text);
    assert_eq!(h.disk(), text);
    assert!(!h.pipeline.status().drift);
    assert_eq!(h.pipeline.status().live_revision, Some(rev.summary.id));
    h.wait_for("shoes ready", |h| h.sup.status().state == ShoesState::Ready)
        .await;
    // The first apply wraps the imported text with the panel's header.
    let res = h.applied(&text).await;
    assert_eq!(h.disk(), render("", &text));
    assert_eq!(rev_id(&res), 2);
}

#[tokio::test]
async fn edit_on_disk_is_drift_and_blocks_apply() {
    let h = Harness::new().await;
    h.applied(&socks(1080)).await;
    let mut edited = h.disk();
    edited.push_str("# hand edit\n");
    std::fs::write(h.path("panel.shoes.yaml"), &edited).unwrap();
    h.wait_for_drift().await;
    assert!(h.pipeline.view().await.unwrap().drift);
    assert!(matches!(
        h.apply(&socks(1081)).await,
        Err(ApplyError::Drift)
    ));
    assert_eq!(h.disk(), edited);
    assert_eq!(h.revision_count().await, 1);
}

/// R27: Import applies the file's entries through `shoes check` and a
/// reload, as shoes (run with `--no-reload`) never read the hand edit.
#[tokio::test]
async fn resolve_drift_import() {
    let h = Harness::new().await;
    h.applied(&socks(1080)).await;
    let mut edited = h.disk();
    edited.push_str(&socks(1081));
    std::fs::write(h.path("panel.shoes.yaml"), &edited).unwrap();
    let res = h
        .pipeline
        .resolve_drift(DriftResolution::Import, "admin")
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    let rev = store::get_revision(&h.db, rev_id(&res))
        .await
        .unwrap()
        .unwrap();
    let custom = format!("{}{}", socks(1080), socks(1081));
    assert_eq!(rev.custom_yaml, custom, "no header or marker");
    assert_eq!(rev.summary.message, "Imported from disk after a hand edit");
    assert_eq!(rev.summary.actor, "admin");
    assert_eq!(h.disk(), render("", &custom));
    assert_eq!(h.live_id().await, Some(rev_id(&res)));
    assert!(!h.pipeline.status().drift);
    assert_eq!(h.hups(), "2", "the import reloaded shoes");
    // No drift left to resolve.
    assert!(matches!(
        h.pipeline
            .resolve_drift(DriftResolution::Import, "admin")
            .await,
        Err(ApplyError::NoDrift)
    ));
}

/// A hand edit that keeps the panel's own format renders to the file as it
/// is; the import still reloads, since shoes isn't running it.
#[tokio::test]
async fn resolve_drift_import_of_rendered_text_reloads() {
    let h = Harness::new().await;
    h.applied(&socks(1080)).await;
    let custom = socks(1081);
    std::fs::write(h.path("panel.shoes.yaml"), render("", &custom)).unwrap();
    h.wait_for_drift().await;
    let res = h
        .pipeline
        .resolve_drift(DriftResolution::Import, "admin")
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    assert_eq!(h.hups(), "2");
    assert_eq!(h.disk(), render("", &custom));
    assert!(!h.pipeline.status().drift);
    let rev = store::live_revision(&h.db).await.unwrap().unwrap();
    assert_eq!(rev.custom_yaml, custom);
}

#[tokio::test]
async fn resolve_drift_import_check_failed_keeps_drift() {
    let h = Harness::new().await;
    let good = h.applied(&socks(1080)).await;
    let mut edited = h.disk();
    edited.push_str(
        "# fake: check-fail bad key
",
    );
    std::fs::write(h.path("panel.shoes.yaml"), &edited).unwrap();
    let res = h
        .pipeline
        .resolve_drift(DriftResolution::Import, "admin")
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::CheckFailed, "{res:?}");
    assert!(res.problems[0].message.contains("bad key"), "{res:?}");
    assert_eq!(h.disk(), edited);
    assert_eq!(h.hups(), "1");
    assert_eq!(h.live_id().await, Some(rev_id(&good)));
    assert!(
        h.pipeline.status().drift,
        "the hand edit is still unresolved"
    );
    assert!(h.pipeline.view().await.unwrap().drift);
    // Overwrite still settles it.
    let res = h
        .pipeline
        .resolve_drift(DriftResolution::Overwrite, "admin")
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    assert!(!h.pipeline.status().drift);
}

#[tokio::test]
async fn resolve_drift_import_rejected_keeps_drift() {
    let h = Harness::new().await;
    h.applied(&socks(1080)).await;
    let mut edited = h.disk();
    edited.push_str(
        "# fake: hup-retained
",
    );
    std::fs::write(h.path("panel.shoes.yaml"), &edited).unwrap();
    let res = h
        .pipeline
        .resolve_drift(DriftResolution::Import, "admin")
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Rejected, "{res:?}");
    assert_eq!(h.disk(), edited, ".prev put the hand edit back");
    assert!(h.pipeline.status().drift);
}

/// Checks a hand-edited import that killed shoes: the rollback restarts it on
/// the live revision, not on the edit it never ran.
async fn import_that_dies(h: &Harness, edit: &str) {
    let good = h.applied(&socks(1080)).await;
    let live_rendered = h.disk();
    let mut edited = h.disk();
    edited.push_str(edit);
    std::fs::write(h.path("panel.shoes.yaml"), &edited).unwrap();
    let pid = h.sup.status().pid;
    let res = h
        .pipeline
        .resolve_drift(DriftResolution::Import, "admin")
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::FailedRestored, "{res:?}");
    let msg = res.shoes_message.as_deref().unwrap();
    assert!(
        msg.contains("restarted on the live revision: Servers ready"),
        "{msg}"
    );
    assert_eq!(h.disk(), live_rendered);
    let status = h.sup.status();
    assert_eq!(status.state, ShoesState::Ready);
    assert_ne!(status.pid, pid, "a new shoes");
    assert!(!h.pipeline.status().drift);
    assert!(!h.pipeline.view().await.unwrap().drift);
    assert_eq!(h.live_id().await, Some(rev_id(&good)));
    let failed = store::get_revision(&h.db, rev_id(&res))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(failed.custom_yaml, format!("{}{edit}", socks(1080)));
    assert_eq!(failed.summary.outcome, Outcome::FailedRestored);
    // The hand edit is in History; a `.prev` holding it would only mislead.
    assert!(!h.path("panel.shoes.yaml.prev").exists());
    // Applying works again.
    h.applied(&socks(1081)).await;
}

#[tokio::test]
async fn resolve_drift_import_fatal_reload_restarts_on_live() {
    let h = Harness::new().await;
    import_that_dies(&h, "# fake: hup-fatal\n").await;
}

#[tokio::test]
async fn resolve_drift_import_restart_crash_restarts_on_live() {
    let h = Harness::new().await;
    // A restart-only change, so the import restarts shoes, which then crashes.
    let edit = "- address: 127.0.0.1:1090\n  protocol:\n    type: socks\n  dns:\n    fake_ip:\n      ipv4_range: 198.18.0.0/16\n# fake: start-crash\n";
    import_that_dies(&h, edit).await;
}

/// As `import_that_dies`, on a fresh install: no revision went live, so the
/// rollback restarts shoes on the empty file, not on the hand edit.
async fn first_import_that_dies(edit: &str) {
    let h = Harness::new().await;
    assert_eq!(h.live_id().await, None);
    std::fs::write(h.path("panel.shoes.yaml"), edit).unwrap();
    h.wait_for_drift().await;
    let pid = h.sup.status().pid;
    let res = h
        .pipeline
        .resolve_drift(DriftResolution::Import, "admin")
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::FailedRestored, "{res:?}");
    let msg = res.shoes_message.as_deref().unwrap();
    assert!(
        msg.contains("restarted on the empty configuration: Servers ready"),
        "{msg}"
    );
    assert_eq!(h.disk(), render("", ""));
    assert_eq!(mode_of(&h.path("panel.shoes.yaml")), 0o600);
    assert!(!h.path("panel.shoes.yaml.prev").exists());
    let status = h.sup.status();
    assert_eq!(status.state, ShoesState::Ready);
    assert_ne!(status.pid, pid, "a new shoes");
    assert!(!h.pipeline.status().drift);
    assert!(!h.pipeline.view().await.unwrap().drift);
    assert_eq!(h.live_id().await, None);
    let failed = store::get_revision(&h.db, rev_id(&res))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(failed.custom_yaml, edit, "the hand edit is kept in History");
    h.applied(&socks(1081)).await;
}

#[tokio::test]
async fn first_import_fatal_reload_restarts_on_empty() {
    first_import_that_dies(&with_marker(1080, "hup-fatal")).await;
}

#[tokio::test]
async fn first_import_restart_crash_restarts_on_empty() {
    first_import_that_dies(&format!(
        "{}# fake: start-crash\n",
        fake_ip("198.18.0.0/16")
    ))
    .await;
}

#[tokio::test]
async fn resolve_drift_import_invalid_is_invalid() {
    let h = Harness::new().await;
    let good = h.applied(&socks(1080)).await;
    std::fs::write(
        h.path("panel.shoes.yaml"),
        "address: 127.0.0.1:1080
",
    )
    .unwrap();
    match h
        .pipeline
        .resolve_drift(DriftResolution::Import, "admin")
        .await
    {
        Err(ApplyError::Invalid(problems)) => assert!(!problems.is_empty()),
        other => panic!("expected Invalid, got {other:?}"),
    }
    assert_eq!(h.revision_count().await, 1);
    assert_eq!(h.live_id().await, Some(rev_id(&good)));
    assert_eq!(h.hups(), "1");
    assert!(h.pipeline.status().drift);
}

#[cfg(unix)]
fn mode_of(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).unwrap().permissions().mode() & 0o777
}

/// The panel file can hold credentials: an apply never widens it.
#[tokio::test]
async fn applies_keep_the_file_private() {
    let h = Harness::new().await;
    h.applied(&socks(1080)).await;
    assert_eq!(mode_of(&h.path("panel.shoes.yaml")), 0o600);
}

#[tokio::test]
async fn restore_without_prev_keeps_the_file_private() {
    let mut h = Harness::new().await;
    // No file: the swap has nothing to move to `.prev`.
    std::fs::remove_file(h.path("panel.shoes.yaml")).unwrap();
    store::set_disk_hash(&h.db, &shoes_admin::panel_config::render::rendered_hash(""))
        .await
        .unwrap();
    // As after a hub restart, so the pipeline takes the stored hash.
    h.restart_pipeline().await;
    let res = h.apply(&with_marker(1080, "hup-retained")).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Rejected, "{res:?}");
    assert_eq!(h.disk(), render("", ""));
    assert!(!h.path("panel.shoes.yaml.prev").exists());
    assert_eq!(mode_of(&h.path("panel.shoes.yaml")), 0o600);
}

#[tokio::test]
async fn resolve_drift_overwrite() {
    let h = Harness::new().await;
    let custom = socks(1080);
    h.applied(&custom).await;
    std::fs::write(h.path("panel.shoes.yaml"), "# something else\n[]\n").unwrap();
    h.wait_for_drift().await;
    let res = h
        .pipeline
        .resolve_drift(DriftResolution::Overwrite, "admin")
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    assert_eq!(h.disk(), render("", &custom));
    assert!(!h.pipeline.status().drift);
    assert_eq!(h.live_id().await, Some(rev_id(&res)));
    assert_eq!(h.hups(), "2");
    assert!(matches!(
        h.pipeline
            .resolve_drift(DriftResolution::Overwrite, "admin")
            .await,
        Err(ApplyError::NoDrift)
    ));
}

#[tokio::test]
async fn resolve_drift_overwrite_without_live_applies_empty() {
    let h = Harness::new().await;
    std::fs::write(h.path("panel.shoes.yaml"), "[]\n# edited\n").unwrap();
    // No revision existed at start, so the stored hash is of the old `[]`.
    h.wait_for_drift().await;
    let res = h
        .pipeline
        .resolve_drift(DriftResolution::Overwrite, "admin")
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    assert_eq!(h.disk(), render("", ""));
}

#[tokio::test]
async fn pending_matching_disk_becomes_unconfirmed() {
    let custom = socks(1080);
    let h = Harness::with_seed(
        &render("", &custom),
        vec![seeded(&custom, Outcome::Pending)],
    )
    .await;
    let rev = store::live_revision(&h.db).await.unwrap().unwrap();
    assert_eq!(rev.summary.outcome, Outcome::Unconfirmed);
    assert_eq!(h.pipeline.status().outcome, Some(Outcome::Unconfirmed));
    assert!(!h.pipeline.status().drift);
    assert_eq!(h.revision_count().await, 1);
}

#[tokio::test]
async fn pending_not_matching_becomes_interrupted() {
    let h = Harness::with_seed("[]\n", vec![seeded(&socks(1080), Outcome::Pending)]).await;
    assert_eq!(h.live_id().await, None);
    let revs = store::list_revisions(&h.db, None, 10).await.unwrap();
    assert_eq!(revs.len(), 1);
    assert_eq!(revs[0].outcome, Outcome::Interrupted);
    assert!(!h.pipeline.status().drift);
    assert!(store::pending_revisions(&h.db).await.unwrap().is_empty());
}

#[tokio::test]
async fn import_resets_stale_disk_hash() {
    let mut h = Harness::new().await;
    // The hub ran once on `[]`; then the file was hand-written while down.
    let text = format!("# by hand\n{}", socks(1080));
    std::fs::write(h.path("panel.shoes.yaml"), &text).unwrap();
    h.restart_pipeline().await;
    assert_eq!(h.revision_count().await, 1);
    let rev = store::live_revision(&h.db).await.unwrap().unwrap();
    assert_eq!(rev.summary.message, "Imported from disk");
    assert_eq!(rev.custom_yaml, text);
    assert!(!h.pipeline.status().drift);
    h.applied(&socks(1081)).await;
}

#[tokio::test]
async fn reconcile_removes_leftover_candidates() {
    let mut h = Harness::new().await;
    std::fs::write(h.path(".panel.shoes.yaml.candidate-deadbeef"), "[]\n").unwrap();
    assert_eq!(h.candidates().len(), 1);
    h.restart_pipeline().await;
    assert!(h.candidates().is_empty());
}

/// A database error while rolling back must not keep the refused file on disk.
#[tokio::test]
async fn rollback_happens_despite_a_database_error() {
    let h = Harness::new().await;
    h.applied(&socks(1080)).await;
    let previous = h.disk();
    let custom = with_marker(1081, "hup-slow-retained");
    let run = {
        let pipeline = h.pipeline.clone();
        let live = h.live_id().await;
        let custom = custom.clone();
        tokio::spawn(async move { pipeline.apply(request(&custom, live, Urgency::Now)).await })
    };
    let new = render("", &custom);
    h.wait_for("the swap", |h| h.disk_is(&new)).await;
    h.db.call(|c| c.execute_batch("ALTER TABLE config_state RENAME TO hidden_state"))
        .await
        .unwrap();
    match run.await.unwrap() {
        Err(ApplyError::Internal(_)) => {}
        other => panic!("expected Internal, got {other:?}"),
    }
    assert_eq!(h.disk(), previous);
    // The hub's own rollback is not drift, though the database missed it.
    assert!(!h.pipeline.status().drift);
    h.db.call(|c| c.execute_batch("ALTER TABLE hidden_state RENAME TO config_state"))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!h.pipeline.status().drift);
    assert!(!h.pipeline.view().await.unwrap().drift);
    let res = h.apply(&socks(1082)).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
}

#[tokio::test]
async fn edit_while_down_is_drift() {
    let mut h = Harness::new().await;
    h.applied(&socks(1080)).await;
    let mut edited = h.disk();
    edited.push_str("# edited while down\n");
    std::fs::write(h.path("panel.shoes.yaml"), &edited).unwrap();
    h.restart_pipeline().await;
    assert!(h.pipeline.status().drift);
    assert!(matches!(
        h.apply(&socks(1081)).await,
        Err(ApplyError::Drift)
    ));
    assert_eq!(h.disk(), edited);
}

/// `status()` answers from memory; the disk is looked at in the background
/// (and by `view()`), so a hand edit shows within a poll.
#[tokio::test]
async fn status_reads_no_file_and_drift_shows_within_a_poll() {
    let slow = PipelineTiming {
        disk_poll: Duration::from_secs(60),
        ..timing()
    };
    let h = Harness::build_with("[]\n", fake_bin(), Vec::new(), slow).await;
    std::fs::write(h.path("panel.shoes.yaml"), "[]\n# edited\n").unwrap();
    assert!(!h.pipeline.status().drift, "status() read the file");
    assert!(h.pipeline.view().await.unwrap().drift);
    assert!(
        h.pipeline.status().drift,
        "view() refreshes what status() sees"
    );

    let h = Harness::new().await;
    std::fs::write(h.path("panel.shoes.yaml"), "[]\n# edited\n").unwrap();
    let edited = Instant::now();
    h.wait_for_drift().await;
    assert!(
        edited.elapsed() < Duration::from_secs(3),
        "{:?}",
        edited.elapsed()
    );
    // And an undo clears it again.
    std::fs::write(h.path("panel.shoes.yaml"), "[]\n").unwrap();
    h.wait_for("no drift", |h| !h.pipeline.status().drift).await;
}

/// Timing for the late-answer tests: a grace window (3 s) wider than the
/// confirm timeout (2 s), so "waited for the grace" and "didn't" are seconds
/// apart even on a loaded runner.
fn late_timing() -> PipelineTiming {
    PipelineTiming {
        late_confirm_grace: Duration::from_secs(3),
        ..timing()
    }
}

async fn late_harness() -> Harness {
    let h = Harness::build_with("[]\n", fake_bin(), Vec::new(), late_timing()).await;
    h.wait_for("shoes ready", |h| h.sup.status().state == ShoesState::Ready)
        .await;
    h
}

async fn audit_rows(h: &Harness) -> Vec<(String, String, String)> {
    h.db.call(|c| {
        let mut st = c.prepare("SELECT actor, action, detail FROM audit_log ORDER BY id")?;
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect()
    })
    .await
    .unwrap()
}

async fn outcome_of(h: &Harness, id: i64) -> Outcome {
    store::get_revision(&h.db, id)
        .await
        .unwrap()
        .unwrap()
        .summary
        .outcome
}

/// An unconfirmed reload whose `Servers ready` comes late, during the next
/// apply: it confirms the earlier revision (audited as the system's), and the
/// next apply waits for its own answer (here none, so it's unconfirmed too).
#[tokio::test]
async fn late_ready_confirms_the_earlier_revision_not_the_next() {
    let h = late_harness().await;
    // Answers 2.5 s after the HUP; the confirm timeout is 2 s.
    let slow = h.apply(&with_marker(1080, "hup-late 2.5")).await.unwrap();
    assert_eq!(slow.outcome, ApplyOutcome::Unconfirmed, "{slow:?}");
    let next = h.apply(&with_marker(1081, "hup-silent")).await.unwrap();
    assert_eq!(next.outcome, ApplyOutcome::Unconfirmed, "{next:?}");
    assert_eq!(outcome_of(&h, rev_id(&slow)).await, Outcome::Applied);
    assert_eq!(h.live_id().await, Some(rev_id(&next)));
    assert_eq!(h.disk(), render("", &with_marker(1081, "hup-silent")));
    let detail = format!("rev={} confirmed late", rev_id(&slow));
    assert!(
        audit_rows(&h)
            .await
            .contains(&("system".into(), "config_applied".into(), detail)),
        "{:?}",
        audit_rows(&h).await
    );
}

/// The late answer arrived between runs: it's still the earlier revision's,
/// and the next apply, finding it already there, doesn't wait for one.
#[tokio::test]
async fn late_ready_between_runs_confirms_the_earlier_revision() {
    let h = late_harness().await;
    let slow = h.apply(&with_marker(1080, "hup-late 2.2")).await.unwrap();
    assert_eq!(slow.outcome, ApplyOutcome::Unconfirmed, "{slow:?}");
    tokio::time::sleep(Duration::from_millis(800)).await;
    let started = Instant::now();
    let next = h.applied(&socks(1081)).await;
    // Well under the 3 s grace it would otherwise have waited.
    assert!(
        started.elapsed() < Duration::from_millis(2500),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(outcome_of(&h, rev_id(&slow)).await, Outcome::Applied);
    assert_eq!(h.live_id().await, Some(rev_id(&next)));
}

/// A late answer that never comes costs the next apply the grace window, no
/// more: its own fast `Servers ready` still confirms it.
#[tokio::test]
async fn missing_late_ready_does_not_block_the_next_confirmation() {
    let h = late_harness().await;
    let silent = h.apply(&with_marker(1080, "hup-silent")).await.unwrap();
    assert_eq!(silent.outcome, ApplyOutcome::Unconfirmed);
    let started = Instant::now();
    h.applied(&socks(1081)).await;
    // The 3 s grace plus its reply; not the grace plus a 2 s confirm timeout.
    assert!(
        started.elapsed() < Duration::from_millis(4500),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(outcome_of(&h, rev_id(&silent)).await, Outcome::Unconfirmed);
}

/// B goes unconfirmed, then shoes rejects it late. The next run settles that
/// first: B is `rejected` (audited), A is live again and its text is back on
/// disk, so an edit based on B is stale and a rejected apply restores A.
#[tokio::test]
async fn late_rejection_puts_the_live_revision_back() {
    let h = late_harness().await;
    let a = h.applied(&socks(1080)).await;
    let a_text = h.disk();
    let b = h
        .apply(&with_marker(1081, "hup-late-rejected 2.5"))
        .await
        .unwrap();
    assert_eq!(b.outcome, ApplyOutcome::Unconfirmed, "{b:?}");
    // Based on B, as the editor would be.
    let c = with_marker(1082, "hup-retained");
    match h
        .pipeline
        .apply(request(&c, Some(rev_id(&b)), Urgency::Now))
        .await
    {
        Err(ApplyError::Stale { live }) => assert_eq!(live, Some(rev_id(&a))),
        other => panic!("expected Stale, got {other:?}"),
    }
    assert_eq!(outcome_of(&h, rev_id(&b)).await, Outcome::Rejected);
    assert_eq!(h.live_id().await, Some(rev_id(&a)));
    assert_eq!(h.disk(), a_text, "shoes runs A, so A is on disk");
    assert_eq!(mode_of(&h.path("panel.shoes.yaml")), 0o600);
    assert!(!h.pipeline.status().drift);
    let detail = format!("rev={} confirmed late", rev_id(&b));
    assert!(
        audit_rows(&h)
            .await
            .contains(&("system".into(), "config_rejected".into(), detail)),
        "{:?}",
        audit_rows(&h).await
    );
    // Now based on A: shoes rejects it, and the rollback restores A, not B.
    let res = h
        .pipeline
        .apply(request(&c, Some(rev_id(&a)), Urgency::Now))
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Rejected, "{res:?}");
    assert_eq!(h.disk(), a_text);
    assert_eq!(h.live_id().await, Some(rev_id(&a)));
    assert!(!h.pipeline.status().drift);
    assert!(!h.pipeline.view().await.unwrap().drift);
}

/// After a late rejection the run compares against what shoes runs (A), so
/// a restart-only change from A restarts shoes rather than reloading it.
#[tokio::test]
async fn late_rejection_then_restart_only_change_restarts() {
    let h = late_harness().await;
    let a = h.applied(&fake_ip("198.18.0.0/16")).await;
    // B keeps A's fake_ip range, so A to B is a reload.
    let b_text = format!(
        "{}{}",
        fake_ip("198.18.0.0/16"),
        with_marker(1081, "hup-late-rejected 2.5")
    );
    let b = h.apply(&b_text).await.unwrap();
    assert_eq!(b.outcome, ApplyOutcome::Unconfirmed, "{b:?}");
    let pid = h.sup.status().pid;
    let res = h
        .pipeline
        .apply(request(
            &fake_ip("198.19.0.0/16"),
            Some(rev_id(&a)),
            Urgency::Now,
        ))
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    assert_ne!(h.sup.status().pid, pid, "restarted, not reloaded");
    assert_eq!(outcome_of(&h, rev_id(&b)).await, Outcome::Rejected);
    assert_eq!(h.disk(), render("", &fake_ip("198.19.0.0/16")));
}

/// Re-applying B's text once shoes rejected it late isn't `unchanged`: the
/// rejection is settled first, and the request based on B is stale.
#[tokio::test]
async fn reapplying_a_late_rejected_text_is_not_unchanged() {
    let h = late_harness().await;
    let a = h.applied(&socks(1080)).await;
    let b_text = with_marker(1081, "hup-late-rejected 2.5");
    let b = h.apply(&b_text).await.unwrap();
    assert_eq!(b.outcome, ApplyOutcome::Unconfirmed, "{b:?}");
    match h.apply(&b_text).await {
        Err(ApplyError::Stale { live }) => assert_eq!(live, Some(rev_id(&a))),
        other => panic!("expected Stale, got {other:?}"),
    }
    assert_eq!(outcome_of(&h, rev_id(&b)).await, Outcome::Rejected);
    assert_eq!(h.disk(), render("", &socks(1080)));
}

/// A database error while writing the rollback file doesn't cut the
/// rollback short: shoes is still restarted, and the error is returned.
#[tokio::test]
async fn died_rollback_finishes_despite_a_database_error() {
    let h = Harness::new().await;
    h.applied(&socks(1080)).await;
    let live_text = h.disk();
    // Without the panel's header, so the import renders to other text and
    // the swap is visible.
    let edited = format!("# mine\n{}# fake: hup-slow-fatal\n", socks(1080));
    std::fs::write(h.path("panel.shoes.yaml"), &edited).unwrap();
    h.wait_for_drift().await;
    let pid = h.sup.status().pid;
    let run = {
        let pipeline = h.pipeline.clone();
        tokio::spawn(async move {
            pipeline
                .resolve_drift(DriftResolution::Import, "admin")
                .await
        })
    };
    // Break the state table once the import's swap is in: the rollback's
    // hash write then fails.
    let imported = render("", &edited);
    h.wait_for("the swap", |h| h.disk_is(&imported)).await;
    h.db.call(|c| c.execute_batch("ALTER TABLE config_state RENAME TO hidden_state"))
        .await
        .unwrap();
    match run.await.unwrap() {
        Err(ApplyError::Internal(_)) => {}
        other => panic!("expected Internal, got {other:?}"),
    }
    h.db.call(|c| c.execute_batch("ALTER TABLE hidden_state RENAME TO config_state"))
        .await
        .unwrap();
    assert_eq!(h.disk(), live_text);
    assert!(!h.path("panel.shoes.yaml.prev").exists());
    h.wait_for("a new shoes", |h| {
        let s = h.sup.status();
        s.state == ShoesState::Ready && s.pid != pid
    })
    .await;
    assert!(!h.pipeline.status().drift);
}

/// shoes 0.3.7 reloads on its own when a remote rule source refreshes. Its
/// `Servers ready` and rejection, with no apply in flight, settle no
/// revision: the applied one stays applied and its file stays in place,
/// `last_error` stays clear, and the next apply gets its own answer.
#[tokio::test]
async fn unprompted_reload_answers_settle_no_revision() {
    let h = Harness::new().await;
    let a_text = with_marker(1080, "reload-unprompted 0.5");
    let a = h.applied(&a_text).await;
    h.wait_for("the unprompted reload", |h| {
        h.sup
            .recent_lines()
            .iter()
            .any(|l| l == "Reload rejected; current servers retained: fake unprompted")
    })
    .await;
    assert_eq!(outcome_of(&h, rev_id(&a)).await, Outcome::Applied);
    assert_eq!(h.pipeline.status().outcome, Some(Outcome::Applied));
    assert_eq!(h.sup.status().last_error, None);
    assert_eq!(h.disk(), render("", &a_text));
    let b = h.applied(&socks(1081)).await;
    assert_eq!(b.revision.as_ref().unwrap().outcome, Outcome::Applied);
    assert_eq!(outcome_of(&h, rev_id(&a)).await, Outcome::Applied);
    assert_eq!(h.live_id().await, Some(rev_id(&b)));
}

/// A rule-set group row with one remote source, and the custom text whose
/// markers make the fake check refuse it until `cache` exists.
fn remote_rows() -> Vec<ManagedEntry> {
    vec![ManagedEntry {
        user_ports: None,
        users: None,
        id: 1,
        enabled: true,
        note: String::new(),
        entry: serde_json::json!({
            "rule_source_group": "lists",
            "rules": [{
                "url": "https://example.net/list.srs",
                "download": {"client_chain": "direct", "bootstrap_url": "system"},
            }],
        }),
    }]
}

fn uncached(h: &Harness, markers: &[&str]) -> String {
    let cache = h.path("cache.rules");
    let mut text = format!(
        "{}# fake: check-uncached {}\n",
        socks(1080),
        cache.display()
    );
    for marker in markers {
        text.push_str(&format!("# fake: {marker}\n"));
    }
    text
}

impl Harness {
    async fn apply_rows(&self, custom: &str, rows: Vec<ManagedEntry>) -> ApplyResult {
        let mut req = request(custom, self.live_id().await, Urgency::Now);
        req.managed = Some(rows);
        self.pipeline.apply(req).await.unwrap()
    }
}

/// Spec 28 B11: `shoes check` refuses a remote rule source with no cached
/// copy, so the row is checked with the source swapped for an empty file,
/// and the apply waits past the usual confirm timeout for the download.
#[tokio::test]
async fn a_remote_source_applies_after_its_download() {
    let h = Harness::new().await;
    let cache = h.path("cache.rules");
    // 3 s: longer than the 2 s confirm timeout, within the download's 6 s.
    let custom = uncached(&h, &[&format!("hup-download 3 {}", cache.display())]);
    let check = h
        .pipeline
        .check(&custom, Some(remote_rows()))
        .await
        .unwrap();
    assert!(check.ok, "{check:?}");
    assert!(check.impact.unwrap().downloads);
    assert!(h.candidates().is_empty(), "{:?}", h.candidates());

    let res = h.apply_rows(&custom, remote_rows()).await;
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    assert!(cache.exists());
    assert!(h.disk().contains("url: https://example.net/list.srs"));
    assert!(h.candidates().is_empty(), "{:?}", h.candidates());

    // Cached now: the next check is the real one and downloads nothing.
    let again = format!("{custom}# again\n");
    let check = h.pipeline.check(&again, Some(remote_rows())).await.unwrap();
    assert!(!check.impact.unwrap().downloads);
}

#[tokio::test]
async fn a_failed_download_rolls_back() {
    let h = Harness::new().await;
    let before = h.disk();
    let custom = uncached(&h, &["hup-retained"]);
    let res = h.apply_rows(&custom, remote_rows()).await;
    assert_eq!(res.outcome, ApplyOutcome::Rejected, "{res:?}");
    assert_eq!(h.disk(), before);
    assert_eq!(h.live_id().await, None);
}

/// The stub check is a real check of everything but the remote sources.
#[tokio::test]
async fn the_stub_check_catches_an_unrelated_error() {
    let h = Harness::new().await;
    let before = h.disk();
    let custom = uncached(&h, &["check-fail bad key"]);
    let res = h.apply_rows(&custom, remote_rows()).await;
    assert_eq!(res.outcome, ApplyOutcome::CheckFailed, "{res:?}");
    assert!(res.problems[0].message.contains("bad key"), "{res:?}");
    assert_eq!(h.hups(), "0");
    assert_eq!(h.disk(), before);
    assert!(h.candidates().is_empty(), "{:?}", h.candidates());
}

/// A remote source written by hand isn't stubbed: without a cached copy it
/// fails the check with shoes' message, as before.
#[tokio::test]
async fn a_hand_written_remote_source_is_not_stubbed() {
    let h = Harness::new().await;
    let custom = format!(
        "{}# bootstrap_url\n",
        uncached(&h, &["hup-download 0 /nonexistent/x"])
    );
    let res = h.apply(&custom).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::CheckFailed, "{res:?}");
    assert!(
        res.problems[0].message.contains("remote cache unavailable"),
        "{res:?}"
    );
    assert_eq!(h.hups(), "0");
}

/// shoes was reloading on its own (a remote source refreshed) when the
/// SIGHUP came: the first `Servers ready` is about the old file. The apply
/// waits for the answer that follows the download.
#[tokio::test]
async fn an_own_reload_does_not_confirm_a_download() {
    let h = Harness::new().await;
    let cache = h.path("cache.rules");
    let custom = uncached(
        &h,
        &[
            "hup-own-first",
            &format!("hup-download 1 {}", cache.display()),
        ],
    );
    let res = h.apply_rows(&custom, remote_rows()).await;
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    assert!(cache.exists(), "confirmed before the download finished");
}

/// The same race with no download: the own reload's `Servers ready`, then
/// shoes refuses the new file. With a remote source in the file the apply
/// waits for that second answer and rolls back.
#[tokio::test]
async fn an_own_reload_does_not_hide_a_refusal() {
    let h = Harness::new().await;
    let cache = h.path("cache.rules");
    std::fs::write(&cache, "").unwrap();
    let first = uncached(&h, &[]);
    let a = h.apply_rows(&first, remote_rows()).await;
    assert_eq!(a.outcome, ApplyOutcome::Applied, "{a:?}");
    let live = h.disk();

    let second = uncached(&h, &["hup-own-first", "hup-retained"]);
    let res = h.apply_rows(&second, remote_rows()).await;
    assert_eq!(res.outcome, ApplyOutcome::Rejected, "{res:?}");
    assert_eq!(h.disk(), live);
    assert_eq!(h.live_id().await, Some(rev_id(&a)));
}

/// "Reload shoes" settles as an apply does: with a remote source in the
/// file, shoes' own reload's `Servers ready` doesn't hide its refusal of
/// the SIGHUP.
#[tokio::test]
async fn a_reload_waits_out_an_own_reload() {
    let h = Harness::new().await;
    // A TUN route change makes this apply a restart, so the markers only
    // answer the reload below.
    let custom = format!(
        "{}# bootstrap_url\n# fake: hup-own-first\n# fake: hup-retained\n\
         - device_name: tun0\n  route_address: [10.0.0.0/8]\n",
        socks(1080)
    );
    let a = h.applied(&custom).await;
    let res = h.pipeline.reload(Some(rev_id(&a))).await.unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Rejected, "{res:?}");
    assert_eq!(h.hups(), "1");
}

/// shoes reloads but never saves the cache: not confirmed, and it says why.
#[tokio::test]
async fn a_reload_that_leaves_no_cache_is_unconfirmed() {
    let h = Harness::new().await;
    let custom = uncached(&h, &[]);
    let res = h.apply_rows(&custom, remote_rows()).await;
    assert_eq!(res.outcome, ApplyOutcome::Unconfirmed, "{res:?}");
    assert!(
        res.shoes_message.as_deref().unwrap().contains("rule cache"),
        "{res:?}"
    );
}
