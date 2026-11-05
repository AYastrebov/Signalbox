//! Reading shoes' answer to a reload or restart from the supervisor's events.

use std::time::Duration;

use anyhow::anyhow;
use tokio::sync::broadcast;
use tokio::time::Instant;

use crate::supervisor::{OutputEvent, Supervisor, SupervisorEvent};

/// What shoes said after the trigger.
#[derive(Debug)]
pub(super) enum Confirm {
    Ready,
    Rejected(String),
    /// The reload failed and shoes exited, or a (re)started shoes died.
    Died(String),
    SpawnFailed(String),
    Silent,
}

/// Why shoes exited, for messages: the code and its last error line.
pub(super) fn exit_message(sup: &Supervisor, code: Option<i32>) -> String {
    let status = sup.status();
    let how = match code {
        Some(code) => format!("shoes exited with code {code}"),
        None => "shoes was killed by a signal".to_string(),
    };
    match status.last_error {
        Some(err) => format!("{how}: {err}"),
        None => how,
    }
}

/// Waits up to `timeout` for shoes' answer to a SIGHUP.
///
/// shoes' answer carries no id, so a late `Servers ready` from an earlier
/// reload that went unconfirmed could pass for this reload's. The pipeline
/// keeps a silent run's event stream for that reason, and before its next
/// SIGHUP waits up to `late_confirm_grace` for the late answer, which then
/// settles the earlier revision (see `Inner::settle_outstanding`). Only
/// then does it signal and call this, so what this sees is this reload's
/// answer, unless shoes answers later still than the grace window.
pub(super) async fn await_reload(
    rx: &mut broadcast::Receiver<SupervisorEvent>,
    timeout: Duration,
    exit_message: &(dyn Fn(Option<i32>) -> String + Sync),
) -> anyhow::Result<Confirm> {
    let deadline = Instant::now() + timeout;
    loop {
        let Some(event) = next_event(rx, deadline).await? else {
            return Ok(Confirm::Silent);
        };
        match event {
            SupervisorEvent::Output(OutputEvent::Ready) => return Ok(Confirm::Ready),
            SupervisorEvent::Output(OutputEvent::RejectedRetained(m)) => {
                return Ok(Confirm::Rejected(format!(
                    "Reload rejected; current servers retained: {m}"
                )));
            }
            SupervisorEvent::Output(OutputEvent::RejectedRestored(m)) => {
                return Ok(Confirm::Rejected(format!(
                    "Reload rejected; previous servers restored: {m}"
                )));
            }
            // shoes exits right after this line; restore and restart at
            // once rather than wait for the exit.
            SupervisorEvent::Output(OutputEvent::ActivationFailed(m)) => {
                return Ok(Confirm::Died(format!("Reload activation failed: {m}")));
            }
            SupervisorEvent::Exited { code } => {
                return Ok(Confirm::Died(exit_message(code)));
            }
            SupervisorEvent::SpawnFailed { error } => return Ok(Confirm::SpawnFailed(error)),
            SupervisorEvent::Output(OutputEvent::Other) | SupervisorEvent::Spawned { .. } => {}
        }
    }
}

/// Waits up to `timeout` for a child started by `restart_now` to report
/// ready or die. Events before its `Spawned` belong to the child being
/// replaced, `killed`: the pid `restart_now` returned.
pub(super) async fn await_restart(
    rx: &mut broadcast::Receiver<SupervisorEvent>,
    timeout: Duration,
    killed: Option<u32>,
    exit_message: &(dyn Fn(Option<i32>) -> String + Sync),
) -> anyhow::Result<Confirm> {
    let deadline = Instant::now() + timeout;
    let mut spawned = false;
    loop {
        let Some(event) = next_event(rx, deadline).await? else {
            return Ok(Confirm::Silent);
        };
        match event {
            SupervisorEvent::SpawnFailed { error } => return Ok(Confirm::SpawnFailed(error)),
            // The child `restart_now` signalled may have spawned after the
            // subscription (a backoff respawn just before the call): its
            // `Spawned`, and so its exit, aren't the new child's.
            SupervisorEvent::Spawned { pid } if Some(pid) != killed => spawned = true,
            SupervisorEvent::Output(OutputEvent::Ready) if spawned => {
                return Ok(Confirm::Ready);
            }
            SupervisorEvent::Exited { code } if spawned => {
                return Ok(Confirm::Died(exit_message(code)));
            }
            _ => {}
        }
    }
}

/// The next supervisor event before `deadline`, or `None` at the deadline.
/// Lag only means missed events, so reading goes on.
pub(super) async fn next_event(
    rx: &mut broadcast::Receiver<SupervisorEvent>,
    deadline: Instant,
) -> anyhow::Result<Option<SupervisorEvent>> {
    loop {
        match tokio::time::timeout_at(deadline, rx.recv()).await {
            Err(_) => return Ok(None),
            Ok(Ok(event)) => return Ok(Some(event)),
            Ok(Err(broadcast::error::RecvError::Lagged(_))) => continue,
            Ok(Err(broadcast::error::RecvError::Closed)) => {
                return Err(anyhow!("the supervisor's event stream closed"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_reason(code: Option<i32>) -> String {
        format!("exited {code:?}")
    }

    /// A backoff respawn recorded just before `restart_now`: its `Spawned`
    /// and the `Exited` of that child, killed by the call, are not the new
    /// child's.
    #[tokio::test]
    async fn restart_ignores_the_killed_childs_events() {
        let (tx, mut rx) = broadcast::channel(16);
        for event in [
            SupervisorEvent::Spawned { pid: 7 },
            SupervisorEvent::Exited { code: None },
            SupervisorEvent::Spawned { pid: 8 },
            SupervisorEvent::Output(OutputEvent::Ready),
        ] {
            tx.send(event).unwrap();
        }
        let got = await_restart(&mut rx, Duration::from_secs(1), Some(7), &no_reason)
            .await
            .unwrap();
        assert!(matches!(got, Confirm::Ready), "{got:?}");
    }

    #[tokio::test]
    async fn restart_reports_the_new_childs_death() {
        let (tx, mut rx) = broadcast::channel(16);
        for event in [
            SupervisorEvent::Exited { code: None },
            SupervisorEvent::Spawned { pid: 8 },
            SupervisorEvent::Exited { code: Some(1) },
        ] {
            tx.send(event).unwrap();
        }
        let got = await_restart(&mut rx, Duration::from_secs(1), Some(7), &no_reason)
            .await
            .unwrap();
        assert!(
            matches!(got, Confirm::Died(ref m) if m == "exited Some(1)"),
            "{got:?}"
        );
    }
}
