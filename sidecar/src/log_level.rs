//! How much shoes logs (spec 36, stage 2). The level chosen in the panel is
//! kept in `hub_settings`. A running shoes takes it through its controller,
//! so no connection drops, and every later one starts with it as `RUST_LOG`.
//! Until one is chosen, shoes has the hub's own `RUST_LOG`, as ever.

use serde::{Deserialize, Serialize};
use tokio::sync::broadcast::error::RecvError;

use crate::db::Db;
use crate::http::Controller;
use crate::settings;
use crate::supervisor::{OutputEvent, Supervisor, SupervisorEvent};

/// The levels a released shoes has messages of.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Error,
    Warning,
    Info,
}

impl LogLevel {
    /// As shoes' controller names it.
    pub fn name(self) -> &'static str {
        match self {
            LogLevel::Error => "error",
            LogLevel::Warning => "warning",
            LogLevel::Info => "info",
        }
    }

    pub fn parse(name: &str) -> Option<LogLevel> {
        [LogLevel::Error, LogLevel::Warning, LogLevel::Info]
            .into_iter()
            .find(|level| level.name() == name)
    }
}

/// Where the level comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum LogLevelFrom {
    /// Chosen here.
    Panel,
    /// `RUST_LOG` in the hub's environment.
    Environment,
    /// shoes' own default.
    Default,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct LogLevelSetting {
    /// What shoes writes now, in its words, so `silent`, `debug` and `trace`
    /// are possible too. While it doesn't answer, what it starts with.
    pub level: String,
    pub from: LogLevelFrom,
    /// The level chosen here, when this shoes can't change its own while it
    /// runs: it takes effect when shoes next starts.
    #[schema(required = true)]
    pub pending: Option<LogLevel>,
}

/// One change at a time, so shoes, the supervisor and the database agree.
static CHANGE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub async fn set(
    db: &Db,
    supervisor: &Supervisor,
    controller: &Controller,
    level: LogLevel,
) -> anyhow::Result<()> {
    let _change = CHANGE.lock().await;
    settings::set_log_level(db, level).await?;
    supervisor.set_log_level(level);
    // One that is down or can't do it has the level from its next start on,
    // which `current` tells.
    let _ = tell(controller, level).await;
    Ok(())
}

pub async fn current(db: &Db, controller: &Controller) -> anyhow::Result<LogLevelSetting> {
    let chosen = settings::log_level(db).await?;
    let inherited = std::env::var("RUST_LOG").ok();
    Ok(describe(
        chosen,
        inherited.as_deref(),
        running(controller).await,
    ))
}

fn describe(
    chosen: Option<LogLevel>,
    inherited: Option<&str>,
    running: Option<String>,
) -> LogLevelSetting {
    let (from, start) = match (chosen, inherited.and_then(default_in)) {
        (Some(level), _) => (LogLevelFrom::Panel, level.name()),
        (None, Some(level)) => (LogLevelFrom::Environment, level),
        (None, None) => (LogLevelFrom::Default, LogLevel::Error.name()),
    };
    let behind = |level: &LogLevel| running.as_deref().is_some_and(|now| now != level.name());
    LogLevelSetting {
        pending: chosen.filter(behind),
        from,
        level: running.unwrap_or_else(|| start.to_owned()),
    }
}

/// Gives a shoes that just started the chosen level, if it has another: one
/// chosen while it was starting, or it has a `.shoes-debug` file beside it,
/// which it heeds before `RUST_LOG`.
pub async fn keep(supervisor: Supervisor, controller: Controller) {
    let mut events = supervisor.subscribe();
    let mut starting = true;
    loop {
        match events.recv().await {
            Ok(SupervisorEvent::Spawned { .. }) => starting = true,
            Ok(SupervisorEvent::Output(OutputEvent::Ready)) if starting => {
                starting = false;
                let _change = CHANGE.lock().await;
                let Some(level) = supervisor.log_level() else {
                    continue;
                };
                if running(&controller)
                    .await
                    .is_some_and(|now| now != level.name())
                {
                    let _ = tell(&controller, level).await;
                }
            }
            Ok(_) => {}
            Err(RecvError::Lagged(_)) => starting = true,
            Err(RecvError::Closed) => return,
        }
    }
}

async fn tell(controller: &Controller, level: LogLevel) -> Result<(), crate::error::ApiError> {
    let body = serde_json::json!({ "log-level": level.name() });
    controller.patch("/configs", &body).await
}

/// The level shoes says it has, if it answers.
async fn running(controller: &Controller) -> Option<String> {
    let configs: serde_json::Value = controller.get_json("/configs").await.ok()?;
    Some(configs.get("log-level")?.as_str()?.to_owned())
}

/// `RUST_LOG`'s directives as shoes splits them (logging.rs): a level for one
/// target (`quinn=warn`) with its name, one for all the others without.
fn directives(spec: &str) -> impl Iterator<Item = (Option<&str>, &'static str)> {
    spec.split(',').filter_map(|part| {
        let (target, level) = match part.trim().split_once('=') {
            Some((target, level)) => (Some(target), level),
            None => (None, part.trim()),
        };
        let level = match level.to_lowercase().as_str() {
            "off" => "silent",
            "error" => "error",
            "warn" => "warning",
            "info" => "info",
            "debug" => "debug",
            "trace" => "trace",
            _ => return None,
        };
        Some((target, level))
    })
}

/// The level `RUST_LOG` gives targets it doesn't name; `None` if it says
/// nothing shoes takes.
fn default_in(spec: &str) -> Option<&'static str> {
    let last = directives(spec)
        .filter(|(target, _)| target.is_none())
        .last();
    match last {
        Some((_, level)) => Some(level),
        None => directives(spec).next().map(|_| "silent"),
    }
}

/// `RUST_LOG` for a shoes that is to have `level`. Targets the inherited one
/// names keep their own, as they do when a running shoes changes its level.
pub fn rust_log(level: LogLevel, inherited: Option<&str>) -> String {
    let env = |level| match level {
        "silent" => "off",
        "warning" => "warn",
        other => other,
    };
    let named = directives(inherited.unwrap_or_default())
        .filter_map(|(target, level)| Some(format!(",{}={}", target?, env(level))));
    std::iter::once(env(level.name()).to_owned())
        .chain(named)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rust_log_keeps_the_targets_named_in_the_environment() {
        assert_eq!(rust_log(LogLevel::Info, None), "info");
        assert_eq!(rust_log(LogLevel::Warning, Some("debug")), "warn");
        assert_eq!(
            rust_log(
                LogLevel::Info,
                Some("error, quinn=warn,shoes::tcp=off,x=loud")
            ),
            "info,quinn=warn,shoes::tcp=off"
        );
    }

    #[test]
    fn the_default_of_rust_log_is_read_as_shoes_does() {
        for (spec, level) in [
            ("info", Some("info")),
            ("INFO", Some("info")),
            ("info,quinn=error,warn", Some("warning")),
            // Only a target: everything else is off.
            ("shoes=debug", Some("silent")),
            ("", None),
            ("loud", None),
        ] {
            assert_eq!(default_in(spec), level, "{spec}");
        }
    }

    #[test]
    fn says_where_the_level_comes_from_and_what_waits() {
        let setting = |level: &str, from, pending| LogLevelSetting {
            level: level.into(),
            from,
            pending,
        };
        let now = |level: &str| Some(level.to_owned());
        use LogLevelFrom::*;
        assert_eq!(
            describe(None, None, now("error")),
            setting("error", Default, None)
        );
        assert_eq!(
            describe(None, Some("shoes=info"), now("silent")),
            setting("silent", Environment, None)
        );
        // What is chosen here wins over the environment.
        let info = Some(LogLevel::Info);
        assert_eq!(
            describe(info, Some("error"), now("info")),
            setting("info", Panel, None)
        );
        // An older shoes goes on as it is.
        assert_eq!(
            describe(info, None, now("error")),
            setting("error", Panel, info)
        );
        // One that is down starts with it.
        assert_eq!(describe(info, None, None), setting("info", Panel, None));
    }
}
