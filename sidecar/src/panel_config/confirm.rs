//! Reading shoes' answer to a reload or restart from the supervisor's events.

use std::time::Duration;

use anyhow::anyhow;
use tokio::sync::broadcast;
use tokio::time::Instant;

use crate::supervisor::{OutputEvent, Supervisor, SupervisorEvent};

/// What shoes said after the trigger.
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
/// reload that went unconfirmed (it took longer than the confirm timeout)
/// can be taken as this reload's confirmation. That is accepted: the
/// earlier run was already recorded as unconfirmed, shoes reloads from
/// the file and so reaches this file in the end, and a reload slower than
/// the 30 s timeout is not something shoes does in practice.
pub(super) async fn await_reload(
    rx: &mut broadcast::Receiver<SupervisorEvent>,
    timeout: Duration,
    sup: &Supervisor,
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
                return Ok(Confirm::Died(exit_message(sup, code)));
            }
            SupervisorEvent::SpawnFailed { error } => return Ok(Confirm::SpawnFailed(error)),
            SupervisorEvent::Output(OutputEvent::Other) | SupervisorEvent::Spawned { .. } => {}
        }
    }
}

/// Waits up to `timeout` for a child started by `restart_now` to report
/// ready or die. Events before its `Spawned` belong to the child being
/// replaced.
pub(super) async fn await_restart(
    rx: &mut broadcast::Receiver<SupervisorEvent>,
    timeout: Duration,
    sup: &Supervisor,
) -> anyhow::Result<Confirm> {
    let deadline = Instant::now() + timeout;
    let mut spawned = false;
    loop {
        let Some(event) = next_event(rx, deadline).await? else {
            return Ok(Confirm::Silent);
        };
        match event {
            SupervisorEvent::SpawnFailed { error } => return Ok(Confirm::SpawnFailed(error)),
            SupervisorEvent::Spawned { .. } => spawned = true,
            SupervisorEvent::Output(OutputEvent::Ready) if spawned => {
                return Ok(Confirm::Ready);
            }
            SupervisorEvent::Exited { code } if spawned => {
                return Ok(Confirm::Died(exit_message(sup, code)));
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
