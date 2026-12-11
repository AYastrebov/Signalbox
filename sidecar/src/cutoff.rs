//! Ending the connections of users who were cut off (spec 31, stages 1b and 4).
//!
//! A reload takes a user's own listener or path away, but shoes lets what it
//! accepted before run on, for as long as the operator's `reload_grace_secs`
//! allows. So the hub has the controller end everything that came in by it.
//! It is the user's alone ([`Door`], `user_listeners.rs`).

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::{Instant, timeout};

use crate::error::ApiError;
use crate::http::Controller;
use crate::share::enc;
use crate::user_listeners::Door;

#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// How soon to do it again: shoes may have been slow to reload, and still
    /// have accepted connections. Then twice that, and so on.
    pub again: Duration,
    /// How soon to try again, at the latest, while it fails.
    pub retry: Duration,
    /// How long a replaced listener's connections can last: the most that
    /// shoes takes for `reload_grace_secs`.
    pub drain: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Timing {
            again: Duration::from_secs(1),
            retry: Duration::from_secs(3),
            drain: Duration::from_secs(86400),
        }
    }
}

/// Ends the connections of users whose doors leave `running` (see
/// [`crate::panel_config::pipeline::Pipeline::doors`]). Returns with the
/// pipeline.
pub async fn keep_out(
    mut running: watch::Receiver<HashSet<Door>>,
    controller: Controller,
    timing: Timing,
) {
    let mut now = running.borrow_and_update().clone();
    // Also the former doors of users who are still let in: whoever is cut off
    // later may have come by one of those.
    let mut gone: HashMap<Door, Instant> = HashMap::new();
    let mut wait = timing.again;
    let mut failing = false;
    loop {
        let changed = if cut_off(&gone, &now).is_empty() {
            Some(running.changed().await)
        } else {
            timeout(wait, running.changed()).await.ok()
        };
        match changed {
            Some(Err(_)) => return,
            Some(Ok(())) => wait = timing.again,
            None => wait *= 2,
        }
        let before = std::mem::replace(&mut now, running.borrow_and_update().clone());
        let left = before.into_iter().filter(|door| !now.contains(door));
        gone.extend(left.map(|door| (door, Instant::now())));
        gone.retain(|door, at| !now.contains(door) && at.elapsed() < timing.drain);

        let ended = end(&controller, &cut_off(&gone, &now)).await;
        if let Err(e) = &ended {
            if !failing {
                eprintln!("ending the connections of a user who was cut off: {e:?}");
            }
            // shoes may be on its way up.
            wait = wait.min(timing.retry);
        }
        failing = ended.is_err();
    }
}

/// Those of `gone` whose users have none in `now` instead.
fn cut_off<'a>(gone: &'a HashMap<Door, Instant>, now: &HashSet<Door>) -> Vec<&'a Door> {
    let in_use: HashSet<&str> = now.iter().map(|door| door.key.as_str()).collect();
    gone.keys()
        .filter(|door| !in_use.contains(door.key.as_str()))
        .collect()
}

async fn end(controller: &Controller, doors: &[&Door]) -> Result<(), ApiError> {
    let mut ended = Ok(());
    for door in doors {
        let inbound = enc(&door.inbound);
        let path = match &door.scope {
            None => format!("/inbounds/{inbound}/connections"),
            Some(scope) => format!("/inbounds/{inbound}/scopes/{}/connections", enc(scope)),
        };
        ended = ended.and(controller.delete(&path).await);
    }
    ended
}
