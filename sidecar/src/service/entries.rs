//! Form-managed rows, Adopt and Edit as YAML, below HTTP.
//!
//! Each edit reads the live revision, builds the next desired state (the
//! managed rows and the custom text) and applies it through the pipeline, so
//! it answers exactly like an apply of the editor's text. Kinds without a
//! form are refused (see [`require_form_kind`]).
//!
//! Share (spec 29) is the one read that isn't a list: a listener's links from
//! the hub's builder (`share.rs`). A link is a credential, so nothing about
//! the request or its answer is logged or audited here, and callers mustn't
//! either.

use serde::Serialize;
use serde_json::{Value, json};

use super::apply::{Audit, record, scrub, scrub_check};
use super::{Error, Hub};
use crate::certificates;
use crate::panel_config::adopt::{append_item, take_item};
use crate::panel_config::managed::{ManagedEntry, UserPorts, entry_kind, kind_noun, yaml_items};
use crate::panel_config::names::own_names;
use crate::panel_config::pipeline::{ApplyRequest, Urgency};
use crate::panel_config::{ApplyResult, CheckResult, store};
use crate::share::{ShareError, ShareRequest, Shared};
use crate::user_listeners::{self, Way, placement, way};
use crate::users;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = EntrySource)]
pub enum Source {
    Panel,
    Custom,
    Main,
}

/// One entry shoes runs, from whichever source holds it.
#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct EntryRow {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub id: Option<u32>,
    pub source: Source,
    pub index: u32,
    pub kind: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub protocol_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub note: Option<String>,
    /// How many users have access to it now; absent unless it is shared with
    /// users.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub users: Option<usize>,
    /// The ports for users' copies of it, when it is shared that way. A
    /// shared listener that has none and isn't WireGuard's gives each user a
    /// path of its WebSocket.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub user_ports: Option<UserPorts>,
    pub entry: Value,
}

impl EntryRow {
    fn new(source: Source, index: usize, entry: Value) -> EntryRow {
        let kind = if entry.is_object() {
            entry_kind(&entry)
        } else {
            "unknown"
        };
        EntryRow {
            id: None,
            source,
            index: index as u32,
            kind: kind.to_string(),
            protocol_type: entry
                .pointer("/protocol/type")
                .and_then(Value::as_str)
                .map(str::to_owned),
            name: own_names(&entry).into_iter().next().map(|(_, n)| n),
            enabled: None,
            note: None,
            users: None,
            user_ports: None,
            entry,
        }
    }
}

/// Every entry, with the live revision the list was read from.
#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct EntryList {
    #[schema(required = true)]
    pub live: Option<i64>,
    pub rows: Vec<EntryRow>,
}

/// Belt and braces over `redact_main_yaml`: any string holding the secret.
fn scrub_value(v: &mut Value, secret: &str) {
    match v {
        Value::String(s) if !secret.is_empty() && s.contains(secret) => {
            *s = scrub(s, secret);
        }
        Value::Array(a) => a.iter_mut().for_each(|v| scrub_value(v, secret)),
        Value::Object(m) => m.values_mut().for_each(|v| scrub_value(v, secret)),
        _ => {}
    }
}

/// Every entry from the panel's rows, the YAML editor's text and `main.yaml`
/// (its controller secret redacted).
pub async fn list(hub: Hub<'_>) -> anyhow::Result<EntryList> {
    let view = hub.pipeline.view().await?;
    let access = users::access(hub.db).await?;
    let users: Vec<_> = view.managed.iter().map(|r| access.running_on(r)).collect();
    let mut rows = rows_of(view.managed, &view.custom_yaml);
    for (row, users) in rows.iter_mut().zip(users) {
        row.users = users;
    }
    rows.extend(main_rows(hub, &view.main_yaml));
    Ok(EntryList {
        live: view.live.map(|l| l.id),
        rows,
    })
}

/// The panel's rows, then the YAML editor's.
fn rows_of(managed: Vec<ManagedEntry>, custom: &str) -> Vec<EntryRow> {
    let managed = managed.into_iter().enumerate().map(|(i, row)| {
        let mut r = EntryRow::new(Source::Panel, i, row.entry);
        r.id = Some(row.id);
        r.enabled = Some(row.enabled);
        r.note = Some(row.note);
        r.user_ports = row.user_ports;
        r
    });
    let custom = yaml_items(custom).into_iter().enumerate();
    managed
        .chain(custom.map(|(i, entry)| EntryRow::new(Source::Custom, i, entry)))
        .collect()
}

/// `main.yaml`'s, from the view's text, which is redacted already.
fn main_rows(hub: Hub<'_>, main: &str) -> Vec<EntryRow> {
    let mut entries = yaml_items(main);
    for entry in &mut entries {
        scrub_value(entry, hub.controller_secret);
    }
    let rows = entries.into_iter().enumerate();
    rows.map(|(i, entry)| EntryRow::new(Source::Main, i, entry))
        .collect()
}

fn unprocessable(message: impl Into<String>) -> Error {
    Error::Unprocessable(message.into())
}

/// Forms exist for server entries and TUNs (the Listeners page, stage 2),
/// client groups (the Exits page, stage 3), and rule groups, rule-set groups,
/// DNS groups, certificate sources, PEMs, `global_settings` and
/// `cache_file_path` (the Routing, Certificates and Global pages, stage 4 and
/// spec 28). The controller entry stays the installer's, in main.yaml. A
/// `global_limits` entry is refused: shoes 0.3.7 still reads it, as the old
/// name of `global_settings` (src/config/types/groups.rs:712-730), but warns
/// that it is going, so nothing is written with it; Adopt renames it.
fn require_form_kind(entry: &Value) -> Result<(), Error> {
    if !entry.is_object() {
        return Err(unprocessable("The entry must be a JSON object"));
    }
    if entry.get("global_limits").is_some() {
        return Err(unprocessable(
            "Write `global_settings`: `global_limits` is its old name",
        ));
    }
    match entry_kind(entry) {
        "server" | "tun" | "client_group" | "rule_source_group" | "rule_group" | "dns_group"
        | "certificate_source" | "pem" | "global_settings" | "cache_file" => Ok(()),
        "clash_api" => Err(unprocessable("The controller is defined in main.yaml")),
        kind => Err(unprocessable(format!(
            "Forms for {kind} entries come in a later stage"
        ))),
    }
}

/// An adopted `global_limits` entry under its 0.3.7 name, `global_settings`,
/// with its value and its place among the keys kept; `true` if it renamed.
/// Any other entry is returned as it was.
fn rename_global_limits(entry: Value) -> (Value, bool) {
    match entry {
        Value::Object(map) if map.contains_key("global_limits") => {
            let renamed = map
                .into_iter()
                .map(|(k, v)| match k.as_str() {
                    "global_limits" => ("global_settings".to_string(), v),
                    _ => (k, v),
                })
                .collect();
            (Value::Object(renamed), true)
        }
        other => (other, false),
    }
}

/// How default revision messages name an entry: a named one by kind and name,
/// a singleton by its kind, otherwise `fallback`.
pub(super) fn label(entry: &Value, fallback: String) -> String {
    match kind_noun(entry) {
        (kind, None) => kind.to_string(),
        (kind, Some(key)) => match entry.get(key).and_then(Value::as_str) {
            Some(name) => format!("{kind} {name}"),
            None => fallback,
        },
    }
}

/// What an unnamed new entry is called in its revision message.
fn new_label(entry: &Value) -> String {
    kind_noun(entry).0.to_string()
}

fn message_or(given: Option<String>, default: String) -> String {
    given.filter(|m| !m.trim().is_empty()).unwrap_or(default)
}

fn next_id(rows: &[ManagedEntry]) -> u32 {
    rows.iter().map(|r| r.id).max().unwrap_or(0) + 1
}

fn find(rows: &[ManagedEntry], id: u32) -> Result<usize, Error> {
    rows.iter().position(|r| r.id == id).ok_or(Error::NotFound)
}

/// The live desired state an edit is based on.
pub(super) struct Live {
    id: Option<i64>,
    custom: String,
    pub(super) rows: Vec<ManagedEntry>,
}

async fn read_live(hub: Hub<'_>) -> Result<Live, Error> {
    let live = store::live_revision(hub.db).await?;
    Ok(match live {
        Some(r) => Live {
            id: Some(r.summary.id),
            custom: r.custom_yaml,
            rows: r.managed,
        },
        None => Live {
            id: None,
            custom: String::new(),
            rows: Vec::new(),
        },
    })
}

/// The live state, if it is `expected`; stale otherwise, before anything (a
/// row id, an item index) is looked up in it.
pub(super) async fn live_matching(hub: Hub<'_>, expected: Option<i64>) -> Result<Live, Error> {
    let live = read_live(hub).await?;
    if live.id != expected {
        return Err(Error::Stale { live: live.id });
    }
    Ok(live)
}

/// The live managed rows.
pub(super) async fn live_rows(hub: Hub<'_>) -> Result<Vec<ManagedEntry>, Error> {
    Ok(read_live(hub).await?.rows)
}

/// A row turned off or on for [`check`], or a new one.
pub async fn check(
    hub: Hub<'_>,
    entry: Value,
    id: Option<u32>,
    enabled: Option<bool>,
) -> Result<CheckResult, Error> {
    require_form_kind(&entry)?;
    let live = read_live(hub).await?;
    let mut rows = live.rows;
    match id {
        Some(id) => {
            let at = find(&rows, id)?;
            rows[at].entry = entry;
            // Checked as it would run, even while the row is disabled, unless the
            // check is for turning it off.
            rows[at].enabled = enabled.unwrap_or(true);
        }
        None => rows.push(ManagedEntry {
            user_ports: None,
            users: None,
            id: next_id(&rows),
            enabled: true,
            note: String::new(),
            entry,
        }),
    }
    check_state(hub, &live.custom, rows).await
}

/// The YAML editor's text, beside the live rows.
pub async fn check_custom(hub: Hub<'_>, custom: &str) -> Result<CheckResult, Error> {
    let rows = read_live(hub).await?.rows;
    check_state(hub, custom, rows).await
}

async fn check_state(
    hub: Hub<'_>,
    custom: &str,
    rows: Vec<ManagedEntry>,
) -> Result<CheckResult, Error> {
    let mut result = hub.pipeline.check(custom, Some(rows.clone())).await?;
    scrub_check(&mut result, hub.controller_secret);
    if result.ok {
        let live = hub.pipeline.view().await?;
        let before = rows_of(live.managed, &live.custom_yaml);
        let mut after = rows_of(rows, custom);
        after.extend(main_rows(hub, &live.main_yaml));
        let dir = hub.pipeline.config_dir();
        result.certificates = certificates::out_of_date(&before, &after, dir).await?;
    }
    Ok(result)
}

/// One change to the entries. `message` is the revision's; each has a default.
#[derive(Debug)]
pub enum Edit {
    Add {
        entry: Value,
        note: Option<String>,
        position: Option<usize>,
        message: Option<String>,
    },
    Replace {
        id: u32,
        entry: Value,
        note: Option<String>,
        enabled: Option<bool>,
        message: Option<String>,
    },
    Remove {
        id: u32,
        message: Option<String>,
    },
    Move {
        id: u32,
        position: usize,
        message: Option<String>,
    },
    /// Item `index` of the YAML editor's text becomes a panel row.
    Adopt {
        index: usize,
        message: Option<String>,
    },
    /// A listener shared with users, or not any more (`service::users`).
    Share {
        id: u32,
        entry: Value,
        users: Option<String>,
        user_ports: Option<UserPorts>,
        reload_grace: bool,
        message: String,
    },
    /// A panel row goes back to the YAML editor's text.
    ToYaml {
        id: u32,
        message: Option<String>,
    },
}

/// How long shoes keeps a replaced listener's connections once users share
/// one: a day. Its own default is five minutes.
const RELOAD_GRACE_SECS: u32 = 86400;

/// Sets the reload grace, unless the operator did.
fn set_reload_grace(rows: &mut Vec<ManagedEntry>) {
    let global = rows
        .iter_mut()
        .filter(|r| r.enabled)
        .find_map(|r| r.entry.get_mut("global_settings")?.as_object_mut());
    match global {
        Some(g) => {
            g.entry("reload_grace_secs")
                .or_insert(RELOAD_GRACE_SECS.into());
        }
        None => rows.push(ManagedEntry {
            user_ports: None,
            users: None,
            id: next_id(rows),
            enabled: true,
            note: String::new(),
            entry: json!({ "global_settings": { "reload_grace_secs": RELOAD_GRACE_SECS } }),
        }),
    }
}

/// The next desired state, its revision message and its audit action.
struct Planned {
    custom: String,
    rows: Vec<ManagedEntry>,
    message: String,
    action: &'static str,
}

fn plan(live: Live, edit: Edit) -> Result<Planned, Error> {
    let mut rows = live.rows;
    let mut custom = live.custom;
    let (message, action) = match edit {
        Edit::Add {
            entry,
            note,
            position,
            message,
        } => {
            require_form_kind(&entry)?;
            let id = next_id(&rows);
            let position = position.unwrap_or(rows.len());
            if position > rows.len() {
                return Err(unprocessable(format!(
                    "Position {position} is out of range (0 to {})",
                    rows.len()
                )));
            }
            let message = message_or(message, format!("Add {}", label(&entry, new_label(&entry))));
            rows.insert(
                position,
                ManagedEntry {
                    user_ports: None,
                    users: None,
                    id,
                    enabled: true,
                    note: note.unwrap_or_default(),
                    entry,
                },
            );
            (message, "entry_added")
        }
        Edit::Replace {
            id,
            entry,
            note,
            enabled,
            message,
        } => {
            require_form_kind(&entry)?;
            let at = find(&rows, id)?;
            let row = &mut rows[at];
            let was = way(row);
            let verb = match enabled {
                Some(false) if row.enabled => "Disable",
                Some(true) if !row.enabled => "Enable",
                // A singleton has no name to edit: "Change global settings".
                _ if kind_noun(&entry).1.is_none() => "Change",
                _ => "Edit",
            };
            let message = message_or(
                message,
                format!("{verb} {}", label(&entry, format!("entry {id}"))),
            );
            // Its users would lose it, and it would run as it is written.
            if row.users.is_some() && placement(&entry) != placement(&row.entry) {
                return Err(unprocessable(match placement(&entry) {
                    Err(why) => format!("The listener is shared with users. {why}"),
                    Ok(_) => "The listener is shared with users; stop sharing it before making it another kind".into(),
                }));
            }
            row.entry = entry;
            if way(row) != was {
                return Err(unprocessable(
                    "The listener is shared with users, who have a path each. That takes a WebSocket with one target and no other way in: stop sharing it first",
                ));
            }
            if let Some(note) = note {
                row.note = note;
            }
            if let Some(enabled) = enabled {
                row.enabled = enabled;
            }
            (message, "entry_updated")
        }
        Edit::Remove { id, message } => {
            let row = rows.remove(find(&rows, id)?);
            let message = message_or(
                message,
                format!("Delete {}", label(&row.entry, format!("entry {id}"))),
            );
            (message, "entry_deleted")
        }
        Edit::Move {
            id,
            position,
            message,
        } => {
            let at = find(&rows, id)?;
            if position >= rows.len() {
                return Err(unprocessable(format!(
                    "Position {position} is out of range (0 to {})",
                    rows.len() - 1
                )));
            }
            let row = rows.remove(at);
            let message = message_or(
                message,
                format!("Move {}", label(&row.entry, format!("entry {id}"))),
            );
            rows.insert(position, row);
            (message, "entry_moved")
        }
        Edit::Adopt { index, message } => {
            let (rest, entry) = take_item(&custom, index).map_err(Error::Invalid)?;
            let (entry, renamed) = rename_global_limits(entry);
            require_form_kind(&entry)?;
            let id = next_id(&rows);
            let adopted = label(&entry, format!("entry {index}"));
            let message = message_or(
                message,
                if renamed {
                    format!("Adopt {adopted}, renaming global_limits to global_settings")
                } else {
                    format!("Adopt {adopted}")
                },
            );
            // Last among the panel rows: entry order doesn't change what shoes
            // 0.3.7 runs (spec 27, Adopt step 3).
            rows.push(ManagedEntry {
                user_ports: None,
                users: None,
                id,
                enabled: true,
                note: String::new(),
                entry,
            });
            custom = rest;
            (message, "entry_adopted")
        }
        Edit::Share {
            id,
            entry,
            users,
            user_ports,
            reload_grace,
            message,
        } => {
            let at = find(&rows, id)?;
            rows[at].entry = entry;
            rows[at].users = users;
            rows[at].user_ports = user_ports;
            let global = |v: &Value| v.is_object() && entry_kind(v) == "global_settings";
            // shoes takes one; the panel doesn't edit the YAML editor's.
            if reload_grace && !yaml_items(&custom).iter().any(global) {
                set_reload_grace(&mut rows);
            }
            (message, "entry_shared")
        }
        Edit::ToYaml { id, message } => {
            let at = find(&rows, id)?;
            if rows[at].users.is_some() {
                return Err(unprocessable(
                    "The listener is shared with users; stop sharing it before moving it to YAML",
                ));
            }
            if !rows[at].enabled {
                // The YAML editor has no off switch: the entry would start running.
                return Err(unprocessable(format!(
                    "Entry {id} is disabled; enable it before moving it to YAML"
                )));
            }
            let row = rows.remove(at);
            let message = message_or(
                message,
                format!("Move {} to YAML", label(&row.entry, format!("entry {id}"))),
            );
            custom = append_item(&custom, &row.entry);
            (message, "entry_to_yaml")
        }
    };
    Ok(Planned {
        custom,
        rows,
        message,
        action,
    })
}

/// Applies `edit` on top of revision `expected` (`None`: no live revision),
/// audited as `actor`. The worker refuses it as stale if another apply came
/// first.
pub async fn edit(
    hub: Hub<'_>,
    actor: &str,
    expected: Option<i64>,
    edit: Edit,
) -> Result<ApplyResult, Error> {
    let live = live_matching(hub, expected).await?;
    let base = live.id;
    let planned = plan(live, edit)?;
    let result = hub
        .pipeline
        .apply(ApplyRequest {
            custom_yaml: planned.custom,
            message: planned.message,
            actor: actor.to_owned(),
            expected_live: base,
            urgency: Urgency::Now,
            restored_from: None,
            managed: Some(planned.rows),
        })
        .await;
    record(hub, actor, Audit::OnApplied(planned.action), result).await
}

/// Whose links to make.
#[derive(Debug, Clone)]
pub enum ShareTarget {
    /// An enabled panel row.
    Row(u32),
    /// Item `index` of the YAML editor's text, read at revision `expected`,
    /// so a moved text can't answer for another item. It runs as written (the
    /// editor has no off switch). `main.yaml` entries aren't served: the
    /// panel never reads that file's secrets back.
    Custom { index: usize, expected: Option<i64> },
    /// What the user `user` has on the panel row `id`, shared with users.
    User { id: u32, user: String },
}

/// A disabled row isn't running: there is nothing to connect to.
async fn enabled_row(hub: Hub<'_>, id: u32) -> Result<ManagedEntry, Error> {
    let rows = live_rows(hub).await?;
    let row = rows.into_iter().find(|r| r.id == id && r.enabled);
    row.ok_or(Error::NotFound)
}

/// Whether the user `user` is on, and `row` as they have it: their copy, with
/// their path alone, or with them as its only peer, whom `clients` then knows.
fn user_entry(
    row: ManagedEntry,
    user: &str,
    access: users::Access,
    clients: &mut crate::clients::Clients,
) -> Result<(bool, Value), Error> {
    let mark = row.users.as_deref().ok_or(Error::NotFound)?;
    if matches!(way(&row), Some(Way::Ports(_) | Way::Paths)) {
        let mut seats = access.seats.into_iter();
        let seat = seats.find(|s| s.user_id == user && s.template == mark && s.allowed);
        let seat = seat.ok_or(Error::NotFound)?;
        let mut own = user_listeners::own(&row, &seat).ok_or(Error::NotFound)?;
        // The client app shows it: the listener's name, not the copy's.
        match row.entry.get("name") {
            Some(name) => own["name"] = name.clone(),
            None => {
                own.as_object_mut().map(|o| o.remove("name"));
            }
        }
        return Ok((seat.enabled, own));
    }
    let mut peers = access.peers.into_iter();
    let grant = peers.find(|g| g.user_id == user && g.template == mark && g.allowed);
    let grant = grant.ok_or(Error::NotFound)?;
    let mut entry = row.entry;
    entry["protocol"]["peers"] = json!([grant.peer]);
    clients.insert(
        grant.public_key,
        crate::clients::Client {
            name: grant.user_name,
            private_key: grant.private_key,
        },
    );
    Ok((grant.enabled, entry))
}

/// A listener's share links. Changes nothing, logs nothing.
pub async fn share(hub: Hub<'_>, target: ShareTarget, req: &ShareRequest) -> Result<Shared, Error> {
    let mut clients = crate::clients::all(hub.db).await?;
    let entry = match target {
        ShareTarget::Row(id) => {
            let row = enabled_row(hub, id).await?;
            if matches!(way(&row), Some(Way::Ports(_) | Way::Paths)) {
                return Err(unprocessable(
                    "The listener is shared with users: each has a link of their own",
                ));
            }
            row.entry
        }
        ShareTarget::User { id, user } => {
            let row = enabled_row(hub, id).await?;
            let access = users::access(hub.db).await?;
            let (enabled, entry) = user_entry(row, &user, access, &mut clients)?;
            if !enabled {
                return Err(unprocessable("The user is disabled"));
            }
            entry
        }
        ShareTarget::Custom { index, expected } => {
            let live = live_matching(hub, expected).await?;
            yaml_items(&live.custom)
                .into_iter()
                .nth(index)
                .filter(|v| !v.is_null())
                .ok_or(Error::NotFound)?
        }
    };
    crate::share::share(&entry, req, &clients).map_err(|e| match e {
        ShareError::NoClient => Error::NotFound,
        ShareError::NotServer | ShareError::BadHost | ShareError::NoPort => {
            unprocessable(e.to_string())
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: u32, enabled: bool, entry: Value) -> ManagedEntry {
        ManagedEntry {
            user_ports: None,
            users: None,
            id,
            enabled,
            note: String::new(),
            entry,
        }
    }

    fn live(rows: Vec<ManagedEntry>, custom: &str) -> Live {
        Live {
            id: Some(7),
            custom: custom.to_owned(),
            rows,
        }
    }

    fn group(name: &str) -> Value {
        json!({ "client_group": name, "client_chains": [{ "chain": ["direct"] }] })
    }

    #[test]
    fn add_names_the_entry_and_takes_the_next_id() {
        let p = plan(
            live(vec![row(4, true, group("a"))], ""),
            Edit::Add {
                entry: group("b"),
                note: None,
                position: Some(0),
                message: None,
            },
        )
        .unwrap();
        assert_eq!(p.action, "entry_added");
        assert_eq!(p.rows[0].id, 5);
        assert!(p.message.ends_with(" b"), "{}", p.message);
    }

    #[test]
    fn positions_past_the_end_are_refused() {
        let add = plan(
            live(vec![], ""),
            Edit::Add {
                entry: group("a"),
                note: None,
                position: Some(1),
                message: None,
            },
        );
        assert!(matches!(add, Err(Error::Unprocessable(m)) if m.contains("out of range")));
        let mv = plan(
            live(vec![row(1, true, group("a"))], ""),
            Edit::Move {
                id: 1,
                position: 1,
                message: None,
            },
        );
        assert!(matches!(mv, Err(Error::Unprocessable(_))));
    }

    #[test]
    fn replace_says_disable_and_enable() {
        let off = plan(
            live(vec![row(1, true, group("a"))], ""),
            Edit::Replace {
                id: 1,
                entry: group("a"),
                note: None,
                enabled: Some(false),
                message: None,
            },
        )
        .unwrap();
        assert!(off.message.starts_with("Disable "), "{}", off.message);
        assert!(!off.rows[0].enabled);
    }

    #[test]
    fn kinds_without_a_form_and_old_names_are_refused() {
        for entry in [
            json!({ "clash_api_address": "127.0.0.1:9090" }),
            json!({ "global_limits": {} }),
            json!("a string"),
        ] {
            let p = plan(
                live(vec![], ""),
                Edit::Add {
                    entry,
                    note: None,
                    position: None,
                    message: None,
                },
            );
            assert!(matches!(p, Err(Error::Unprocessable(_))));
        }
    }

    #[test]
    fn adopt_renames_global_limits_and_takes_the_item() {
        let p = plan(
            live(vec![], "- global_limits:\n    max_connections: 10\n"),
            Edit::Adopt {
                index: 0,
                message: None,
            },
        )
        .unwrap();
        assert!(p.rows[0].entry.get("global_settings").is_some());
        assert!(
            p.message.contains("renaming global_limits"),
            "{}",
            p.message
        );
        assert!(!p.custom.contains("global_limits"), "{}", p.custom);
    }

    #[test]
    fn a_disabled_row_stays_out_of_the_yaml_editor() {
        let p = plan(
            live(vec![row(1, false, group("a"))], ""),
            Edit::ToYaml {
                id: 1,
                message: None,
            },
        );
        assert!(matches!(p, Err(Error::Unprocessable(m)) if m.contains("disabled")));
    }

    #[test]
    fn an_unknown_row_is_not_found_and_a_given_message_wins() {
        let missing = plan(
            live(vec![], ""),
            Edit::Remove {
                id: 9,
                message: None,
            },
        );
        assert!(matches!(missing, Err(Error::NotFound)));
        let p = plan(
            live(vec![row(1, true, group("a"))], ""),
            Edit::Remove {
                id: 1,
                message: Some("cleanup".into()),
            },
        )
        .unwrap();
        assert_eq!(p.message, "cleanup");
        assert!(p.rows.is_empty());
    }
}
