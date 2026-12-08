//! Ending the connections of users who were cut off (spec 31, stage 1b).
//!
//! A reload takes a user's own listener away, but shoes lets what it accepted
//! before run on, for as long as the operator's `reload_grace_secs` allows.
//! So the hub has the controller end everything that a listener of that name
//! accepted. The name is the user's alone (`user_listeners.rs`).

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use tokio::sync::watch;
use tokio::time::{Instant, timeout};

use crate::error::ApiError;
use crate::http::Controller;
use crate::share::enc;
use crate::user_listeners::split_name;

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

/// Ends the connections of users whose listeners leave `running` (see
/// [`crate::panel_config::pipeline::Pipeline::user_listeners`]). Returns with
/// the pipeline.
pub async fn keep_out(
    mut running: watch::Receiver<HashSet<String>>,
    controller: Controller,
    timing: Timing,
) {
    let mut now = running.borrow_and_update().clone();
    // Also the former names of listeners that still run: whoever is cut off
    // later may be on one of those.
    let mut gone: HashMap<String, Instant> = HashMap::new();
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
        let left = before.into_iter().filter(|name| !now.contains(name));
        gone.extend(left.map(|name| (name, Instant::now())));
        gone.retain(|name, at| !now.contains(name) && at.elapsed() < timing.drain);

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

/// The names of `gone` listeners whose users have none in `now` instead.
fn cut_off<'a>(gone: &'a HashMap<String, Instant>, now: &HashSet<String>) -> Vec<&'a str> {
    let in_use: HashSet<&str> = now.iter().filter_map(|name| user(name)).collect();
    gone.keys()
        .filter(|name| user(name).is_some_and(|user| !in_use.contains(user)))
        .map(String::as_str)
        .collect()
}

/// The end of a listener's name, which stays when the listener is renamed.
fn user(name: &str) -> Option<&str> {
    split_name(name).map(|(_, end)| end)
}

async fn end(controller: &Controller, names: &[&str]) -> Result<(), ApiError> {
    let mut ended = Ok(());
    for name in names {
        let path = format!("/inbounds/{}/connections", enc(name));
        ended = ended.and(controller.delete(&path).await);
    }
    ended
}
