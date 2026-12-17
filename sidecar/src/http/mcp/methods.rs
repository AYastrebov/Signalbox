//! The methods an agent's code calls as `hub.<name>(args)` (specs 30 and 34).
//!
//! Each is an rmcp tool, for its schemas (what `typescript.rs` writes the
//! code's view from), its annotations (`read_only_hint` decides which tool and
//! token may call it) and its dispatch. Agents never see them as MCP tools:
//! `mod.rs` calls them for the sandbox, and has the rules they all keep.

use std::future::Future;
use std::time::Duration;

use axum::http::request::Parts;
use rmcp::handler::server::tool::Extension;
use rmcp::handler::server::wrapper::{Json, Parameters};
use rmcp::schemars::JsonSchema;
use rmcp::{tool, tool_router};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::HubMcp;
use crate::accounts::now_secs;
use crate::error::ApiError;
use crate::http::status::FEATURES;
use crate::panel_config::{ApplyOutcome, ApplyResult, store};
use crate::secrets::{mask_entry, scrub_values, unmask};
use crate::service::apply::{scrub, scrub_problems, scrub_revision, scrub_summary};
use crate::service::entries::{self, Edit, EntryRow};
use crate::service::users::{self, BulkChange, Details, QuotaLimit, UserRow};
use crate::service::{self, clients, config as service_config, reads, usage};
use crate::tokens::{Scope, TokenAuth};
use crate::usage::Span;
use crate::users::{Disabled, Reset};

/// How long a write waits for its apply: past the hub's longest
/// confirm (a downloading rule source, 150 s). The apply goes on regardless.
const APPLY_WAIT: Duration = Duration::from_secs(160);

fn token_of(parts: &Parts) -> Result<&TokenAuth, String> {
    parts
        .extensions
        .get::<TokenAuth>()
        .ok_or_else(|| "No token on this request".to_string())
}

fn actor_name(parts: &Parts) -> Result<String, String> {
    token_of(parts).map(|t| format!("token:{}", t.name))
}

fn expected(rev: i64) -> Option<i64> {
    (rev != 0).then_some(rev)
}

fn api_error(e: ApiError) -> String {
    match e {
        ApiError::Upstream(m) | ApiError::GatewayTimeout(m) => m,
        other => {
            eprintln!("signalbox: mcp: {other:?}");
            "Internal error".into()
        }
    }
}

impl HubMcp {
    async fn live_secrets(&self) -> Vec<String> {
        reads::live_secrets(self.state.hub())
            .await
            .unwrap_or_default()
    }

    /// Shoes' text, with the controller secret and every live secret out.
    fn clean(&self, text: &str, secrets: &[String]) -> String {
        scrub_values(&scrub(text, &self.state.config.controller_secret), secrets)
    }

    async fn error(&self, e: service::Error) -> String {
        match e {
            service::Error::NotFound => "No such entry, client, user or revision".into(),
            service::Error::Unprocessable(m) => m,
            service::Error::Invalid(mut p) => {
                let secrets = self.live_secrets().await;
                scrub_problems(&mut p, &self.state.config.controller_secret);
                let list: Vec<String> = p.iter().map(|p| scrub_values(&p.message, &secrets)).collect();
                format!("The configuration doesn't check: {}", list.join("; "))
            }
            service::Error::Stale { live } => format!(
                "Revision {} is live now, not the one you named. Read it again and retry with expected_revision: {}.",
                live.unwrap_or(0),
                live.unwrap_or(0)
            ),
            service::Error::Drift => "panel.shoes.yaml was changed outside the panel; resolve that on the panel's Config page first".into(),
            service::Error::NoDrift => "No drift".into(),
            service::Error::Internal(e) => {
                eprintln!("signalbox: mcp: {e:#}");
                "Internal error".into()
            }
        }
    }

    /// The live panel row `id`, as stored (secrets included: for unmasking,
    /// never returned).
    async fn stored_row(&self, id: u32) -> Result<EntryRow, String> {
        let list = entries::list(self.state.hub()).await.map_err(|e| {
            eprintln!("signalbox: mcp: {e:#}");
            "Internal error".to_string()
        })?;
        list.rows
            .into_iter()
            .find(|r| r.id == Some(id))
            .ok_or_else(|| format!("No panel entry {id}"))
    }

    /// Runs an apply detached: it finishes even if this call is dropped.
    async fn apply<F>(&self, run: F) -> Result<Json<WriteOut>, String>
    where
        F: Future<Output = Result<ApplyResult, service::Error>> + Send + 'static,
    {
        let handle = tokio::spawn(run);
        match tokio::time::timeout(APPLY_WAIT, handle).await {
            Ok(Ok(Ok(res))) => Ok(Json(self.written(res).await)),
            Ok(Ok(Err(e))) => Err(self.error(e).await),
            Ok(Err(e)) => {
                eprintln!("signalbox: mcp: apply task failed: {e}");
                Err("Internal error".into())
            }
            Err(_) => Ok(Json(WriteOut {
                summary: format!(
                    "Still applying after {} s; it goes on. Read list_revisions for its outcome.",
                    APPLY_WAIT.as_secs()
                ),
                outcome: "still_applying".into(),
                revision: None,
                problems: Vec::new(),
                shoes_message: None,
                removed: None,
            })),
        }
    }

    async fn user(&self, res: Result<UserRow, service::Error>) -> Result<Json<UserOut>, String> {
        match res {
            Ok(u) => Ok(Json(UserOut { user: value(&u) })),
            Err(e) => Err(self.error(e).await),
        }
    }

    async fn written(&self, res: ApplyResult) -> WriteOut {
        let secrets = self.live_secrets().await;
        let rev = res.revision.as_ref().map(|r| r.id);
        let n = rev.map_or_else(|| "none".to_string(), |r| r.to_string());
        let summary = match res.outcome {
            ApplyOutcome::Applied => format!("Applied as revision {n}; shoes confirmed it."),
            ApplyOutcome::Unchanged => "Nothing changed: it equals the live revision.".into(),
            ApplyOutcome::Unconfirmed => format!(
                "Written as revision {n}, but shoes didn't confirm in time; it may still be loading. Check get_status."
            ),
            ApplyOutcome::Rejected => {
                "shoes refused it; the change was rolled back and the previous config runs.".into()
            }
            ApplyOutcome::CheckFailed => "shoes check refused it; nothing changed.".into(),
            ApplyOutcome::FailedRestored => {
                "shoes failed to load it and was restored to the previous config.".into()
            }
            ApplyOutcome::Pending => format!("Revision {n} is pending."),
            ApplyOutcome::Interrupted => format!("Revision {n} was interrupted."),
        };
        WriteOut {
            summary,
            outcome: serde_json::to_value(res.outcome)
                .ok()
                .and_then(|v| v.as_str().map(str::to_owned))
                .unwrap_or_default(),
            revision: rev,
            problems: res
                .problems
                .iter()
                .map(|p| scrub_values(&p.message, &secrets))
                .collect(),
            shoes_message: res.shoes_message.map(|m| scrub_values(&m, &secrets)),
            removed: None,
        }
    }
}

// --- tool inputs and outputs -------------------------------------------------

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct LogsIn {
    /// How many of the newest lines to return (1–500; 100 by default).
    limit: Option<u32>,
    /// Only lines containing this text (case-sensitive).
    contains: Option<String>,
    /// Leave out lines that only mean a client hung up uncleanly, which
    /// shoes logs as errors (true by default).
    hide_client_closes: Option<bool>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct LimitIn {
    /// How many to return (1–200; 50 by default).
    limit: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct ListEntriesIn {
    /// Only this kind: server, tun, client_group, rule_group, rule_source_group, dns_group, certificate_source, pem, global_settings, cache_file, clash_api.
    kind: Option<String>,
    /// Only this source: panel (form-managed rows), custom (the YAML editor's text) or main (main.yaml, read-only).
    source: Option<String>,
    /// Skip this many matches.
    offset: Option<u32>,
    /// How many to return (1–200; 50 by default).
    limit: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct GetEntryIn {
    /// A panel row's id.
    id: Option<u32>,
    /// Or a source (custom or main) and the item's index in it.
    source: Option<String>,
    index: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct CheckEntryIn {
    /// The entry, in shoes' shape. •••••• where a stored secret stays.
    entry: Value,
    /// The panel row it would replace; a new row without.
    id: Option<u32>,
    /// With id, false checks the row turned off.
    enabled: Option<bool>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct AddEntryIn {
    /// The entry, in shoes' shape, with real secrets (none is masked yet).
    entry: Value,
    /// The live revision you read (get_status); 0 when there is none.
    expected_revision: i64,
    /// Where among the panel rows (the end by default).
    position: Option<usize>,
    note: Option<String>,
    /// The revision message (a default names the entry).
    message: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct ReplaceEntryIn {
    id: u32,
    /// The whole entry, in shoes' shape; •••••• keeps a stored secret.
    entry: Value,
    expected_revision: i64,
    note: Option<String>,
    message: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct SetEnabledIn {
    id: u32,
    enabled: bool,
    expected_revision: i64,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct DeleteEntryIn {
    id: u32,
    expected_revision: i64,
    message: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct AddClientIn {
    /// The WireGuard listener: its panel row's id.
    id: u32,
    /// What to call the client (up to 64 characters). No other client of the listener may have the name.
    name: String,
    /// The client's own public key, if it has one. Without it the hub makes the key, and the panel can show the client's config.
    public_key: Option<String>,
    expected_revision: i64,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct AddUserIn {
    /// Unique, up to 64 characters.
    name: String,
    note: Option<String>,
    /// When their access ends, in Unix seconds. Without it, never.
    expires_at: Option<i64>,
    /// The ids of the shared listeners (list_users) they may use. Without it, every one, later ones too.
    access: Option<Vec<u32>>,
    /// How many bytes they may move, up and down together. Without it, any number.
    quota_bytes: Option<u64>,
    /// How often the quota starts again (by default never).
    quota_reset: Option<ResetIn>,
}

/// At midnight UTC: weekly on Mondays, monthly on the 1st.
#[derive(Clone, Copy, Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(rename_all = "snake_case")]
enum ResetIn {
    Never,
    Daily,
    Weekly,
    Monthly,
}

impl From<ResetIn> for Option<Reset> {
    fn from(r: ResetIn) -> Self {
        match r {
            ResetIn::Never => None,
            ResetIn::Daily => Some(Reset::Daily),
            ResetIn::Weekly => Some(Reset::Weekly),
            ResetIn::Monthly => Some(Reset::Monthly),
        }
    }
}

/// The quota `now` with `bytes` (0 for none) and `reset` in place of its own.
fn quota_in(
    now: Option<QuotaLimit>,
    bytes: Option<u64>,
    reset: Option<ResetIn>,
) -> Result<Option<QuotaLimit>, String> {
    let bytes = match bytes {
        Some(0) => None,
        Some(b) => Some(b),
        None => now.map(|q| q.bytes),
    };
    match (bytes, reset) {
        (None, Some(_)) => Err("quota_reset needs a quota_bytes".into()),
        (None, None) => Ok(None),
        (Some(bytes), reset) => Ok(Some(QuotaLimit {
            bytes,
            reset: reset.map_or(now.and_then(|q| q.reset), Into::into),
        })),
    }
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct UpdateUserIn {
    /// The user's id (list_users).
    id: String,
    name: Option<String>,
    note: Option<String>,
    enabled: Option<bool>,
    /// When their access ends, in Unix seconds; 0 for never.
    expires_at: Option<i64>,
    /// The ids of the shared listeners (list_users) they may use, and no others.
    access: Option<Vec<u32>>,
    /// They may use every shared listener, later ones too. Not with access.
    access_all: Option<bool>,
    /// How many bytes they may move, up and down together; 0 for any number. What is used of it stays used.
    quota_bytes: Option<u64>,
    /// How often the quota starts again.
    quota_reset: Option<ResetIn>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct ChangeUsersIn {
    /// The users' ids (list_users).
    ids: Vec<String>,
    /// Move the expiry of those who have one by this many days; of someone expired, from now.
    add_days: Option<u32>,
    /// Raise the quota of those who have one by this many bytes, for good.
    add_quota_bytes: Option<u64>,
    /// Start the quota again of those who have one.
    restart_quota: Option<bool>,
    /// Delete them.
    delete: Option<bool>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct UserIn {
    /// The user's id (list_users).
    id: String,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct UsageIn {
    /// How far back, in hours (1 to 8784, a year; 720 by default).
    hours: Option<u32>,
    /// One user's alone: their id (list_users).
    user: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct RemoveClientIn {
    /// The WireGuard listener: its panel row's id.
    id: u32,
    /// The client's public key (list_clients).
    public_key: String,
    expected_revision: i64,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct ExpectedIn {
    expected_revision: i64,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct RevisionsIn {
    /// Revisions older than this id.
    before: Option<i64>,
    /// How many (1–100; 20 by default).
    limit: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct RevisionIn {
    id: i64,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct RestoreIn {
    id: i64,
    expected_revision: i64,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct StatusOut {
    summary: String,
    admin_version: String,
    /// starting, ready or exited.
    shoes_state: String,
    shoes_version: Option<String>,
    /// Why shoes isn't running, in its words; cleared once it runs again. null for a read-only token.
    shoes_last_error: Option<String>,
    shoes_restarts: u32,
    /// The last time shoes stopped by itself since the hub started; null if it hasn't.
    shoes_last_exit: Option<ExitOut>,
    /// The revision writes name as expected_revision; 0 when there is none.
    live_revision: i64,
    live_outcome: Option<String>,
    /// panel.shoes.yaml was changed outside the panel: writes are refused.
    drift: bool,
    /// The certificates shoes uses that expired or will soon, as last looked at; null until the hub has looked.
    certificates: Option<CertificatesOut>,
    /// What this hub can do, as the panel reads it.
    features: Vec<String>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct ExitOut {
    /// When, in Unix seconds.
    at: i64,
    /// The exit code; null when a signal ended it.
    code: Option<i32>,
    /// The signal that ended it. 9 comes from outside, often from a system that ran out of memory.
    signal: Option<i32>,
    /// What shoes said about it. null for a read-only token, and when its last line was about something else.
    message: Option<String>,
    /// How many times it stopped by itself in the last 24 hours.
    last_day: usize,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct CertificatesOut {
    /// How many are past their end.
    expired: usize,
    /// How many end within 14 days, or within a quarter of their lifetime if that's shorter.
    soon: usize,
    /// The one that needs looking at first; null when none does.
    worst: Option<WorstOut>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct WorstOut {
    /// The first name it is for, else its entry's name or its file.
    name: Option<String>,
    /// files, acme, pem, path or inline.
    kind: String,
    /// soon, expired, not_yet, waiting (ACME, none issued yet), missing, unreadable or invalid.
    state: String,
    /// When it ends, in Unix seconds.
    not_after: Option<i64>,
    /// Why its last renewal failed, in shoes' words. null for a read-only token.
    reason: Option<String>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct LogsOut {
    /// shoes' output, oldest first, secrets scrubbed.
    lines: Vec<String>,
    /// Matching lines before the limit.
    total: usize,
    truncated: bool,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct ConnectionsOut {
    connections: Vec<Value>,
    total: usize,
    truncated: bool,
    download_total: Option<u64>,
    upload_total: Option<u64>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct EntriesOut {
    live_revision: i64,
    /// Each with source, index, kind and (panel rows) id, enabled and note; entry has secrets masked.
    entries: Vec<Value>,
    total: usize,
    truncated: bool,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct ClientsOut {
    live_revision: i64,
    /// Each WireGuard listener (source, index and, for panel rows, id) with its clients: public_key, name, addresses in the tunnel, and whether the panel can show its config.
    listeners: Vec<Value>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct UsersOut {
    /// Whether shoes runs the users as listed: `state` done, pending or failed, and why.
    apply: Value,
    /// The listeners shared with users: id, name, the ports for users if each has one, whether each has a path of its WebSocket instead (`paths`), and how many users it has no port or address left for.
    listeners: Vec<Value>,
    /// id, name, note, enabled, disabled (why: admin, expired or quota), expires_at, access (the ids of the shared listeners they may use; null for every one), quota (bytes, how often it starts again, the bytes used, and when it next starts again; null for no limit), and listeners: what they have on each, a public key and addresses (WireGuard), a port, or neither (a path of their own, which is a secret).
    users: Vec<Value>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct UsageOut {
    /// Whether shoes counts users' traffic: not every build does.
    counted: bool,
    /// When the time asked for begins, in Unix seconds.
    from: i64,
    /// id, name, total (the bytes they uploaded and downloaded), and listeners: the same through each (without an id, those that aren't shared any more).
    users: Vec<Value>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct UserOut {
    user: Value,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct ChangedOut {
    /// How many users.
    changed: usize,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct DeletedOut {
    /// The user's id.
    deleted: String,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct EntryOut {
    entry: Value,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct CheckOut {
    summary: String,
    ok: bool,
    /// shoes' and the hub's words, quoted.
    problems: Vec<String>,
    /// none, reload or restart.
    impact: Option<String>,
    /// Listeners a restart would drop.
    dropped: Vec<String>,
    /// The change downloads a rule list first.
    downloads: bool,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct WriteOut {
    summary: String,
    /// applied, unchanged, unconfirmed, rejected, check_failed, failed_restored, still_applying.
    outcome: String,
    revision: Option<i64>,
    /// shoes' and the hub's words, quoted.
    problems: Vec<String>,
    shoes_message: Option<String>,
    /// delete_entry: what it removed, secrets masked.
    removed: Option<Value>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct RevisionsOut {
    revisions: Vec<Value>,
    truncated: bool,
}

#[derive(Serialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct RevisionOut {
    revision: Value,
}

/// A line shoes logs at error level that only means a client hung up
/// (`<addr> finished with error: …` with an EOF, reset, abort or broken pipe),
/// as the panel's Logs view reads it.
fn is_client_close(line: &str) -> bool {
    line.find("finished with error:").is_some_and(|at| {
        let rest = &line[at..];
        [
            "UnexpectedEof",
            "ConnectionReset",
            "ConnectionAborted",
            "BrokenPipe",
        ]
        .iter()
        .any(|k| rest.contains(&format!("kind: {k}")) || rest.contains(&format!("Kind({k}")))
    })
}

fn value<T: Serialize>(v: &T) -> Value {
    serde_json::to_value(v).unwrap_or(Value::Null)
}

/// A unit variant's name, as serde writes it.
fn name_of<T: Serialize>(v: T) -> String {
    serde_json::to_value(v)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default()
}

fn row_value(row: &EntryRow) -> Value {
    let mut v = serde_json::to_value(row).unwrap_or(Value::Null);
    if let Some(e) = v.get_mut("entry") {
        *e = mask_entry(e);
    }
    v
}

#[tool_router(router = methods, vis = "pub(super)")]
impl HubMcp {
    #[tool(
        description = "The hub and shoes: whether shoes runs, its version, its last error and the last time it stopped by itself, the live revision (writes name it as expected_revision), drift, and certificates that expired or will soon.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_status(
        &self,
        Extension(parts): Extension<Parts>,
    ) -> Result<Json<StatusOut>, String> {
        // shoes quotes values in its messages, and one mistyped in a file by
        // hand isn't a secret the hub knows to scrub: as `GET status`, a
        // read-only token gets none of them.
        let sees = token_of(&parts)?.scope == Scope::Admin;
        let s = self.state.supervisor.status();
        let c = self.state.pipeline.status();
        let secrets = self.live_secrets().await;
        let words = |text: Option<String>| text.filter(|_| sees).map(|t| self.clean(&t, &secrets));
        let state = name_of(s.state);
        let live = c.live_revision.unwrap_or(0);
        let certificates = self.state.certificates.summary().map(|c| CertificatesOut {
            expired: c.expired,
            soon: c.soon,
            worst: c.worst.map(|w| WorstOut {
                name: w.name,
                kind: name_of(w.kind),
                state: name_of(w.state),
                not_after: w.not_after,
                reason: words(w.reason),
            }),
        });
        let last_exit = s.last_exit.map(|e| ExitOut {
            at: e.at,
            code: e.code,
            signal: e.signal,
            message: words(e.message),
            last_day: e.last_day,
        });
        let mut summary = format!("shoes is {state}; the live revision is {live}");
        if c.drift {
            summary += "; panel.shoes.yaml was changed outside the panel";
        }
        if let Some(e) = last_exit.as_ref().filter(|e| e.last_day > 0) {
            let times = if e.last_day == 1 { "once" } else { "times" };
            let n = if e.last_day == 1 {
                String::new()
            } else {
                format!("{} ", e.last_day)
            };
            summary += &format!("; shoes stopped by itself {n}{times} in the last 24 hours");
        }
        if let Some(c) = certificates.as_ref().filter(|c| c.expired + c.soon > 0) {
            summary += &format!(
                "; certificates expired: {}, ending soon: {}",
                c.expired, c.soon
            );
        }
        Ok(Json(StatusOut {
            summary: summary + ".",
            admin_version: env!("CARGO_PKG_VERSION").into(),
            shoes_state: state,
            shoes_version: s.version,
            shoes_last_error: words(s.last_error),
            shoes_restarts: s.restarts,
            shoes_last_exit: last_exit,
            live_revision: live,
            live_outcome: c.outcome.map(name_of),
            drift: c.drift,
            certificates,
            features: FEATURES.iter().map(|f| (*f).to_owned()).collect(),
        }))
    }

    #[tool(
        description = "shoes' recent output (the hub keeps the last lines), newest last, with every secret scrubbed.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_logs(&self, Parameters(p): Parameters<LogsIn>) -> Result<Json<LogsOut>, String> {
        let limit = p.limit.unwrap_or(100).clamp(1, 500) as usize;
        let hide = p.hide_client_closes.unwrap_or(true);
        let lines: Vec<String> = self
            .state
            .supervisor
            .recent_lines()
            .into_iter()
            .filter(|l| !(hide && is_client_close(l)))
            .filter(|l| p.contains.as_deref().is_none_or(|c| l.contains(c)))
            .collect();
        let total = lines.len();
        let secrets = self.live_secrets().await;
        let lines = lines[total.saturating_sub(limit)..]
            .iter()
            .map(|l| self.clean(l, &secrets))
            .collect();
        Ok(Json(LogsOut {
            lines,
            total,
            truncated: total > limit,
        }))
    }

    #[tool(
        description = "Connections shoes has open now, from its controller: source, destination, route and traffic.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_connections(
        &self,
        Parameters(p): Parameters<LimitIn>,
    ) -> Result<Json<ConnectionsOut>, String> {
        let limit = p.limit.unwrap_or(50).clamp(1, 200) as usize;
        let v: Value = self
            .state
            .controller()
            .get_json("/connections")
            .await
            .map_err(api_error)?;
        let all = v["connections"].as_array().cloned().unwrap_or_default();
        let total = all.len();
        Ok(Json(ConnectionsOut {
            connections: all.into_iter().take(limit).collect(),
            total,
            truncated: total > limit,
            download_total: v["downloadTotal"].as_u64(),
            upload_total: v["uploadTotal"].as_u64(),
        }))
    }

    #[tool(
        description = "Every entry shoes runs, from the panel's rows, the YAML editor's text and main.yaml, with secrets masked. Filter by kind or source; paged.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_entries(
        &self,
        Parameters(p): Parameters<ListEntriesIn>,
    ) -> Result<Json<EntriesOut>, String> {
        let list = entries::list(self.state.hub())
            .await
            .map_err(|e| api_error(ApiError::Internal(e)))?;
        let matching: Vec<&EntryRow> = list
            .rows
            .iter()
            .filter(|r| p.kind.as_deref().is_none_or(|k| r.kind == k))
            .filter(|r| {
                p.source.as_deref().is_none_or(|s| {
                    serde_json::to_value(r.source)
                        .ok()
                        .and_then(|v| v.as_str().map(|v| v == s))
                        == Some(true)
                })
            })
            .collect();
        let total = matching.len();
        let offset = p.offset.unwrap_or(0) as usize;
        let limit = p.limit.unwrap_or(50).clamp(1, 200) as usize;
        let page: Vec<Value> = matching
            .iter()
            .skip(offset)
            .take(limit)
            .map(|r| row_value(r))
            .collect();
        Ok(Json(EntriesOut {
            live_revision: list.live.unwrap_or(0),
            truncated: offset + page.len() < total,
            entries: page,
            total,
        }))
    }

    #[tool(
        description = "One entry, secrets masked: a panel row by id, or an item of the YAML editor (source custom) or main.yaml (source main) by index.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_entry(
        &self,
        Parameters(p): Parameters<GetEntryIn>,
    ) -> Result<Json<EntryOut>, String> {
        let list = entries::list(self.state.hub())
            .await
            .map_err(|e| api_error(ApiError::Internal(e)))?;
        let row = match (p.id, p.source.as_deref(), p.index) {
            (Some(id), _, _) => list.rows.iter().find(|r| r.id == Some(id)),
            (None, Some(source), Some(index)) => list.rows.iter().find(|r| {
                r.index == index
                    && serde_json::to_value(r.source)
                        .ok()
                        .and_then(|v| v.as_str().map(|v| v == source))
                        == Some(true)
            }),
            _ => return Err("Give id, or source and index".into()),
        };
        let row = row.ok_or("No such entry")?;
        Ok(Json(EntryOut {
            entry: row_value(row),
        }))
    }

    #[tool(
        description = "What shoes would say about an entry beside the live ones, without applying: problems, and whether it reloads or restarts shoes. •••••• keeps a stored secret.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn check_entry(
        &self,
        Parameters(p): Parameters<CheckEntryIn>,
    ) -> Result<Json<CheckOut>, String> {
        let entry = match p.id {
            Some(id) => {
                let stored = self.stored_row(id).await?;
                let (e, missing) = unmask(&p.entry, &stored.entry);
                if !missing.is_empty() {
                    return Err(format!(
                        "•••••• where no secret is stored: {}",
                        missing.join(", ")
                    ));
                }
                e
            }
            None => p.entry,
        };
        let res = entries::check(self.state.hub(), entry, p.id, p.enabled).await;
        let res = match res {
            Ok(r) => r,
            Err(e) => return Err(self.error(e).await),
        };
        let secrets = self.live_secrets().await;
        let impact = res.impact.as_ref().and_then(|i| {
            serde_json::to_value(i.kind)
                .ok()
                .and_then(|v| v.as_str().map(str::to_owned))
        });
        let out_of_date: String = res
            .certificates
            .iter()
            .map(|c| {
                let name = c.names.first().or(c.path.as_ref());
                format!(
                    " The certificate for {} isn't valid now: nobody can connect by a listener that uses it.",
                    name.map_or("a listener", String::as_str)
                )
            })
            .collect();
        Ok(Json(CheckOut {
            summary: if res.ok {
                format!(
                    "shoes accepts it; applying it would {}.{out_of_date}",
                    match impact.as_deref() {
                        Some("restart") => "restart shoes, dropping its connections",
                        Some("reload") => "reload shoes",
                        _ => "change nothing shoes runs",
                    }
                )
            } else {
                "shoes refuses it; see problems.".into()
            },
            ok: res.ok,
            problems: res
                .problems
                .iter()
                .map(|p| scrub_values(&p.message, &secrets))
                .collect(),
            dropped: res
                .impact
                .as_ref()
                .map(|i| i.dropped.clone())
                .unwrap_or_default(),
            downloads: res.impact.as_ref().is_some_and(|i| i.downloads),
            impact,
        }))
    }

    #[tool(
        description = "Adds a panel entry (a listener, exit group, rule group, DNS group, certificate source, PEM, global settings) and applies it. expected_revision is the live revision you read.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false,
            open_world_hint = true
        )
    )]
    async fn add_entry(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<AddEntryIn>,
    ) -> Result<Json<WriteOut>, String> {
        let actor = actor_name(&parts)?;
        let (_, masked) = unmask(&p.entry, &Value::Null);
        if !masked.is_empty() {
            return Err(format!(
                "A new entry needs real values, not ••••••: {}",
                masked.join(", ")
            ));
        }
        let st = self.state.clone();
        let edit = Edit::Add {
            entry: p.entry,
            note: p.note,
            position: p.position,
            message: p.message,
        };
        let exp = expected(p.expected_revision);
        self.apply(async move { entries::edit(st.hub(), &actor, exp, edit).await })
            .await
    }

    #[tool(
        description = "Replaces a panel entry with this one and applies it. Send •••••• where a stored secret stays. expected_revision is the live revision you read.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = true
        )
    )]
    async fn replace_entry(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<ReplaceEntryIn>,
    ) -> Result<Json<WriteOut>, String> {
        let actor = actor_name(&parts)?;
        let stored = self.stored_row(p.id).await?;
        let (entry, missing) = unmask(&p.entry, &stored.entry);
        if !missing.is_empty() {
            return Err(format!(
                "•••••• where no secret is stored: {}",
                missing.join(", ")
            ));
        }
        let st = self.state.clone();
        let edit = Edit::Replace {
            id: p.id,
            entry,
            note: p.note,
            enabled: None,
            message: p.message,
        };
        let exp = expected(p.expected_revision);
        self.apply(async move { entries::edit(st.hub(), &actor, exp, edit).await })
            .await
    }

    #[tool(
        description = "Turns a panel entry on or off (off: shoes stops running it, the row stays) and applies it.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = true
        )
    )]
    async fn set_entry_enabled(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<SetEnabledIn>,
    ) -> Result<Json<WriteOut>, String> {
        let actor = actor_name(&parts)?;
        let stored = self.stored_row(p.id).await?;
        let st = self.state.clone();
        let edit = Edit::Replace {
            id: p.id,
            entry: stored.entry,
            note: None,
            enabled: Some(p.enabled),
            message: None,
        };
        let exp = expected(p.expected_revision);
        self.apply(async move { entries::edit(st.hub(), &actor, exp, edit).await })
            .await
    }

    #[tool(
        description = "Deletes a panel entry and applies it; returns what it removed (secrets masked). Only restoring an earlier revision brings it back.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = false
        )
    )]
    async fn delete_entry(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<DeleteEntryIn>,
    ) -> Result<Json<WriteOut>, String> {
        let actor = actor_name(&parts)?;
        let stored = self.stored_row(p.id).await?;
        let st = self.state.clone();
        let edit = Edit::Remove {
            id: p.id,
            message: p.message,
        };
        let exp = expected(p.expected_revision);
        let mut out = self
            .apply(async move { entries::edit(st.hub(), &actor, exp, edit).await })
            .await?;
        if out.0.outcome == "applied" {
            out.0.removed = Some(row_value(&stored));
        }
        Ok(out)
    }

    #[tool(
        description = "The clients of every WireGuard or AmneziaWG listener: names, public keys and tunnel addresses. Their configs are only in the panel.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_clients(&self) -> Result<Json<ClientsOut>, String> {
        let list = clients::list(self.state.hub())
            .await
            .map_err(|e| api_error(ApiError::Internal(e)))?;
        Ok(Json(ClientsOut {
            live_revision: list.live.unwrap_or(0),
            listeners: list
                .listeners
                .iter()
                .map(|l| serde_json::to_value(l).unwrap_or(Value::Null))
                .collect(),
        }))
    }

    #[tool(
        description = "Adds a client to a WireGuard or AmneziaWG listener and applies it. The hub makes its keys and picks its address; its config and QR code are shown in the panel, never here.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false,
            open_world_hint = false
        )
    )]
    async fn add_client(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<AddClientIn>,
    ) -> Result<Json<WriteOut>, String> {
        let actor = actor_name(&parts)?;
        let st = self.state.clone();
        let exp = expected(p.expected_revision);
        self.apply(async move {
            let key = p.public_key.as_deref();
            clients::add(st.hub(), &actor, exp, p.id, &p.name, key).await
        })
        .await
    }

    #[tool(
        description = "Removes a client from a WireGuard or AmneziaWG listener and applies it, ending its access. A listener's last client can't be removed: disable the listener (set_entry_enabled) instead.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = false
        )
    )]
    async fn remove_client(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<RemoveClientIn>,
    ) -> Result<Json<WriteOut>, String> {
        let actor = actor_name(&parts)?;
        let st = self.state.clone();
        let exp = expected(p.expected_revision);
        self.apply(async move { clients::remove(st.hub(), &actor, exp, p.id, &p.public_key).await })
            .await
    }

    #[tool(
        description = "The people the proxy is shared with: names, whether each is enabled, expiry, quota, and what they have on each shared listener. `apply` says whether shoes runs them as listed. Their configs are only in the panel.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_users(&self) -> Result<Json<UsersOut>, String> {
        match users::list(self.state.hub()).await {
            Ok(list) => Ok(Json(UsersOut {
                apply: value(&list.apply),
                listeners: list.listeners.iter().map(value).collect(),
                users: list.users.iter().map(value).collect(),
            })),
            Err(e) => Err(self.error(e).await),
        }
    }

    #[tool(
        description = "How many bytes each user uploaded and downloaded, in all and through each shared listener, in the last hours. Users who moved nothing are left out.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_usage(
        &self,
        Parameters(p): Parameters<UsageIn>,
    ) -> Result<Json<UsageOut>, String> {
        let hours = p.hours.unwrap_or(720).clamp(1, 8784);
        // The hour that runs is the last of them.
        let end = now_secs() / 3600 + 1;
        let span = Span {
            from: (end - i64::from(hours)) * 3600,
            step: hours * 3600,
            points: 1,
        };
        match usage::read(self.state.hub(), &self.state.uncounted, span, p.user).await {
            Ok(u) => Ok(Json(UsageOut {
                counted: u.counted,
                from: u.from,
                users: u
                    .users
                    .iter()
                    .map(|u| {
                        let mut v = value(u);
                        if let Some(o) = v.as_object_mut() {
                            o.remove("points");
                        }
                        v
                    })
                    .collect(),
            })),
            Err(e) => Err(self.error(e).await),
        }
    }

    #[tool(
        description = "Adds a user, with access to the listeners shared with users (one is shared in the panel): every one, or those in access. The hub makes their keys and passwords; their links, configs and QR codes are shown in the panel, never here. shoes reloads within seconds; users aren't in revisions.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false,
            open_world_hint = false
        )
    )]
    async fn add_user(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<AddUserIn>,
    ) -> Result<Json<UserOut>, String> {
        let actor = actor_name(&parts)?;
        let details = Details {
            name: p.name,
            note: p.note.unwrap_or_default(),
            enabled: true,
            expires_at: p.expires_at,
            access: p.access,
            quota: quota_in(None, p.quota_bytes, p.quota_reset)?,
        };
        self.user(users::add(self.state.hub(), &actor, details).await)
            .await
    }

    #[tool(
        description = "Changes a user: name, note, expiry, quota, which shared listeners they may use, or whether they are enabled. What you leave out stays. Disabling ends their access at once. Someone expired is let in again by a later expires_at (or 0). Someone whose quota is used up stays off until it is raised or starts again.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn update_user(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<UpdateUserIn>,
    ) -> Result<Json<UserOut>, String> {
        let actor = actor_name(&parts)?;
        let hub = self.state.hub();
        let now = match users::get(hub, &p.id).await {
            Ok(u) => u,
            Err(e) => return Err(self.error(e).await),
        };
        let had = now.quota.map(|q| QuotaLimit {
            bytes: q.bytes,
            reset: q.reset,
        });
        let expires_at = match p.expires_at {
            Some(0) => None,
            Some(at) => Some(at),
            None => now.expires_at,
        };
        // Off for the quota isn't off by the operator, and someone expired
        // whose expiry moves to later (or goes) is let in again, as in the
        // panel.
        let extended =
            now.disabled == Some(Disabled::Expired) && expires_at.is_none_or(|at| at > now_secs());
        let details = Details {
            name: p.name.unwrap_or(now.name),
            note: p.note.unwrap_or(now.note),
            enabled: p
                .enabled
                .unwrap_or(now.enabled || now.disabled == Some(Disabled::Quota) || extended),
            expires_at,
            access: match (p.access, p.access_all) {
                (Some(_), Some(true)) => {
                    return Err("Give access or access_all, not both".into());
                }
                (None, Some(true)) => None,
                (Some(ids), _) => Some(ids),
                (None, _) => now.access,
            },
            quota: quota_in(had, p.quota_bytes, p.quota_reset)?,
        };
        self.user(users::update(hub, &actor, &p.id, details).await)
            .await
    }

    #[tool(
        description = "Gives a user new keys and passwords on every listener: the links and configs they have stop working at once, and they need new ones from the panel.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = false
        )
    )]
    async fn rotate_user(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<UserIn>,
    ) -> Result<Json<UserOut>, String> {
        let actor = actor_name(&parts)?;
        self.user(users::rotate(self.state.hub(), &actor, &p.id).await)
            .await
    }

    #[tool(
        description = "Deletes a user and ends their access at once. No restored revision brings them back; to undo it, add them again, with a new config.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn delete_user(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<UserIn>,
    ) -> Result<Json<DeletedOut>, String> {
        let actor = actor_name(&parts)?;
        match users::delete(self.state.hub(), &actor, &p.id).await {
            Ok(()) => Ok(Json(DeletedOut { deleted: p.id })),
            Err(e) => Err(self.error(e).await),
        }
    }

    #[tool(
        description = "Does one thing to several users: add days to their access, add to their quotas, start their quotas again, or delete them. It skips those without an expiry or a quota; `changed` says how many it changed.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = false
        )
    )]
    async fn change_users(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<ChangeUsersIn>,
    ) -> Result<Json<ChangedOut>, String> {
        let actor = actor_name(&parts)?;
        let asked = [
            p.add_days.map(|days| BulkChange::AddDays { days }),
            p.add_quota_bytes
                .map(|bytes| BulkChange::AddQuota { bytes }),
            (p.restart_quota == Some(true)).then_some(BulkChange::RestartQuota),
            (p.delete == Some(true)).then_some(BulkChange::Delete),
        ];
        let mut asked = asked.into_iter().flatten();
        let (Some(change), None) = (asked.next(), asked.next()) else {
            return Err("Give one of add_days, add_quota_bytes, restart_quota and delete".into());
        };
        match users::change_all(self.state.hub(), &actor, &p.ids, change).await {
            Ok(done) => Ok(Json(ChangedOut {
                changed: done.changed,
            })),
            Err(e) => Err(self.error(e).await),
        }
    }

    #[tool(
        description = "Reloads shoes on the live config, for files it reads that the hub doesn't write (rule-set files, PEM files). No revision.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = true
        )
    )]
    async fn reload_shoes(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<ExpectedIn>,
    ) -> Result<Json<WriteOut>, String> {
        let actor = actor_name(&parts)?;
        let st = self.state.clone();
        let exp = expected(p.expected_revision);
        self.apply(async move { service_config::reload(st.hub(), &actor, exp).await })
            .await
    }

    #[tool(
        description = "Past revisions, newest first: who, when, the message and the outcome.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_revisions(
        &self,
        Parameters(p): Parameters<RevisionsIn>,
    ) -> Result<Json<RevisionsOut>, String> {
        let limit = p.limit.unwrap_or(20).clamp(1, 100);
        let mut list = store::list_revisions(&self.state.db, p.before, limit)
            .await
            .map_err(|e| api_error(ApiError::Internal(e)))?;
        let secrets = self.live_secrets().await;
        for r in &mut list {
            scrub_summary(r, &self.state.config.controller_secret);
            reads::mask_summary(r, &secrets);
        }
        Ok(Json(RevisionsOut {
            truncated: list.len() == limit as usize,
            revisions: list
                .iter()
                .filter_map(|r| serde_json::to_value(r).ok())
                .collect(),
        }))
    }

    #[tool(
        description = "One revision: its message, outcome, the YAML editor's text and the panel rows as they were, secrets masked.",
        annotations(
            read_only_hint = true,
            destructive_hint = false,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_revision(
        &self,
        Parameters(p): Parameters<RevisionIn>,
    ) -> Result<Json<RevisionOut>, String> {
        let mut rev = store::get_revision(&self.state.db, p.id)
            .await
            .map_err(|e| api_error(ApiError::Internal(e)))?
            .ok_or("No such revision")?;
        rev.without_users();
        scrub_revision(&mut rev, &self.state.config.controller_secret);
        let secrets = self.live_secrets().await;
        reads::mask_revision(&mut rev, &secrets);
        Ok(Json(RevisionOut {
            revision: serde_json::to_value(&rev).unwrap_or(Value::Null),
        }))
    }

    #[tool(
        description = "Applies an earlier revision's config again, as a new revision. Everything since is replaced; restore another revision to undo it.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = true
        )
    )]
    async fn restore_revision(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(p): Parameters<RestoreIn>,
    ) -> Result<Json<WriteOut>, String> {
        let actor = actor_name(&parts)?;
        let st = self.state.clone();
        let (id, exp) = (p.id, expected(p.expected_revision));
        self.apply(async move { service_config::restore(st.hub(), &actor, id, exp).await })
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_closes() {
        assert!(is_client_close(
            "ERROR 1.2.3.4:5 finished with error: Os { code: 104, kind: ConnectionReset, message: \"x\" }"
        ));
        assert!(!is_client_close(
            "ERROR dial failed: Os { kind: ConnectionRefused }"
        ));
    }
}
