//! Closing the connections of users who were cut off (spec 31, stage 1b).
//!
//! A reload takes a user's own listener away, but shoes lets the connections
//! it accepted before run on, for as long as the operator's
//! `reload_grace_secs` allows. They carry the listener's name, which is the
//! user's alone (`user_listeners.rs`), so the hub closes them through the
//! controller. Once isn't enough: what the controller closes is one stream of
//! a multiplexed tunnel (AnyTLS, h2mux), and the client can open the next one
//! on the same tunnel. So it looks again, for as long as a tunnel can last.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use serde_json::Value;
use tokio::sync::watch;
use tokio::time::{Instant, timeout};

use crate::error::ApiError;
use crate::http::Controller;
use crate::user_listeners::split_name;

#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// How soon to look again after closing something.
    pub fast: Duration,
    /// How seldom, when there is nothing to close.
    pub slow: Duration,
    /// How long a replaced listener's connections can last: the most that
    /// shoes takes for `reload_grace_secs`.
    pub drain: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Timing {
            fast: Duration::from_secs(1),
            slow: Duration::from_secs(3),
            drain: Duration::from_secs(86400),
        }
    }
}

/// Closes the connections of listeners that leave `running` (see
/// [`crate::panel_config::pipeline::Pipeline::user_listeners`]). Ends with
/// the pipeline.
pub async fn keep_out(
    mut running: watch::Receiver<HashSet<String>>,
    controller: Controller,
    timing: Timing,
) {
    let mut known = running.borrow_and_update().clone();
    let mut gone: HashMap<String, Instant> = HashMap::new();
    let mut wait = timing.fast;
    let mut failing = false;
    loop {
        let changed = if gone.is_empty() {
            Some(running.changed().await)
        } else {
            timeout(wait, running.changed()).await.ok()
        };
        match changed {
            Some(Err(_)) => return,
            Some(Ok(())) => wait = timing.fast,
            None => {}
        }
        let now = running.borrow_and_update().clone();
        for name in known.difference(&now) {
            gone.insert(String::clone(name), Instant::now());
        }
        gone.retain(|name, at| !now.contains(name) && at.elapsed() < timing.drain);
        known = now;
        if gone.is_empty() {
            continue;
        }
        wait = match close(&controller, &gone).await {
            Ok(0) => (wait * 2).min(timing.slow),
            Ok(_) => timing.fast,
            Err(e) => {
                if !failing {
                    eprintln!("closing the connections of a user who was cut off: {e:?}");
                }
                failing = true;
                // shoes may be on its way up.
                continue;
            }
        };
        failing = false;
    }
}

/// How many it closed.
async fn close(controller: &Controller, gone: &HashMap<String, Instant>) -> Result<u32, ApiError> {
    let open = controller.get_json("/connections").await?;
    let mut closed = 0;
    for c in open["connections"].as_array().into_iter().flatten() {
        let name = c.pointer("/metadata/inboundName").and_then(Value::as_str);
        let theirs = name
            .and_then(split_name)
            .is_some_and(|(_, end)| gone.contains_key(end));
        let id = c["id"].as_str().filter(|id| {
            id.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        });
        if let (true, Some(id)) = (theirs, id) {
            controller.delete(&format!("/connections/{id}")).await?;
            closed += 1;
        }
    }
    Ok(closed)
}
