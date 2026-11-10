//! `/api/v1/entries*`: form-managed rows, Adopt and Edit as YAML.
//!
//! Each mutation reads the live revision, builds the next desired state (the
//! managed rows and the custom text) and applies it through the pipeline, so
//! it answers exactly like `PUT config`. Kinds without a form are refused
//! with a 422 (see [`require_form_kind`]).
//!
//! `POST entries/{id}/share` (spec 29) is the one read here that isn't a
//! list: a listener's share links from the hub's builder (`share.rs`). A link
//! is a credential, so nothing about the request or its answer is logged or
//! audited, and the answer is `no-store`. `POST entries/share` does the same
//! for a listener written in the YAML editor, named by its item index as
//! Adopt names it, with `If-Match` so a moved text can't answer for another
//! item.

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, JsonRejection, PathRejection};
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use saphyr::YamlOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::apply_response::{
    Audit, BODY_LIMIT, bad_request, finish, if_match, invalid, json_body, no_store,
    optional_json_body, scrub, scrub_check, stale,
};
use super::{AppState, Session};
use crate::error::ApiError;
use crate::panel_config::adopt::{append_item, take_item};
use crate::panel_config::managed::{
    ManagedEntry, entry_kind, kind_noun, load_yaml, odd_anchors_by_item, yaml_to_json,
};
use crate::panel_config::names::own_names;
use crate::panel_config::pipeline::{ApplyRequest, Urgency};
use crate::panel_config::store;
use crate::share::{ShareError, ShareRequest};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/entries", get(list).post(add))
        .route("/entries/check", post(check))
        .route("/entries/adopt", post(adopt))
        .route("/entries/share", post(share_custom))
        .route("/entries/{id}", put(replace).delete(remove))
        .route("/entries/{id}/move", post(move_to))
        .route("/entries/{id}/to-yaml", post(to_yaml))
        .route("/entries/{id}/share", post(share))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum Source {
    Panel,
    Custom,
    Main,
}

#[derive(Debug, Serialize)]
struct EntryRow {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<u32>,
    source: Source,
    index: u32,
    kind: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    protocol_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
    entry: Value,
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
            entry,
        }
    }
}

/// The items of a YAML list, as JSON; an item JSON can't hold, or whose
/// anchors libyaml would read differently, is `null` (it can't be adopted).
/// Text that isn't a list yields nothing.
fn yaml_items(text: &str) -> Vec<Value> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let odd = odd_anchors_by_item(text);
    match load_yaml(text).as_deref() {
        Ok([YamlOwned::Sequence(items), ..]) => items
            .iter()
            .enumerate()
            .map(|(n, i)| match odd.get(n) {
                Some(Some(_)) => Value::Null,
                _ => yaml_to_json(i).unwrap_or(Value::Null),
            })
            .collect(),
        _ => Vec::new(),
    }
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

async fn list(_s: Session, State(state): State<AppState>) -> Result<Response, ApiError> {
    let view = state.pipeline.view().await?;
    let secret = &state.config.controller_secret;
    let mut rows = Vec::new();
    for (i, row) in view.managed.into_iter().enumerate() {
        let mut r = EntryRow::new(Source::Panel, i, row.entry);
        r.id = Some(row.id);
        r.enabled = Some(row.enabled);
        r.note = Some(row.note);
        rows.push(r);
    }
    for (i, entry) in yaml_items(&view.custom_yaml).into_iter().enumerate() {
        rows.push(EntryRow::new(Source::Custom, i, entry));
    }
    // `view.main_yaml` is already redacted.
    for (i, mut entry) in yaml_items(&view.main_yaml).into_iter().enumerate() {
        scrub_value(&mut entry, secret);
        rows.push(EntryRow::new(Source::Main, i, entry));
    }
    let live = view.live.map(|l| l.id);
    let mut res = Json(json!({ "live": live, "rows": rows })).into_response();
    if let Ok(v) = HeaderValue::from_str(&format!("\"{}\"", live.unwrap_or(0))) {
        res.headers_mut().insert(header::ETAG, v);
    }
    Ok(no_store(res))
}

fn unprocessable(message: impl Into<String>) -> ApiError {
    ApiError::Unprocessable(json!({ "message": message.into() }))
}

/// Forms exist for server entries and TUNs (the Listeners page, stage 2),
/// client groups (the Exits page, stage 3), and rule groups, rule-set groups,
/// DNS groups, certificate sources, PEMs, `global_settings` and
/// `cache_file_path` (the Routing, Certificates and Global pages, stage 4 and
/// spec 28). The controller entry stays the installer's, in main.yaml. A
/// `global_limits` entry is refused: shoes 0.3.7 still reads it, as the old
/// name of `global_settings` (src/config/types/groups.rs:712-730), but warns
/// that it is going, so nothing is written with it; Adopt renames it.
fn require_form_kind(entry: &Value) -> Result<(), ApiError> {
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
fn label(entry: &Value, fallback: String) -> String {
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

fn find(rows: &[ManagedEntry], id: u32) -> Result<usize, ApiError> {
    rows.iter()
        .position(|r| r.id == id)
        .ok_or(ApiError::ApiNotFound)
}

/// The live desired state an edit is based on.
struct Live {
    id: Option<i64>,
    custom: String,
    rows: Vec<ManagedEntry>,
}

async fn read_live(state: &AppState) -> Result<Live, ApiError> {
    let live = store::live_revision(&state.db).await?;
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

/// The live state, if it is the one `If-Match` names; 412 otherwise, before
/// anything (a row id, an item index) is looked up in it.
async fn live_matching(state: &AppState, headers: &HeaderMap) -> Result<Live, ApiError> {
    let expected = if_match(headers)?;
    let live = read_live(state).await?;
    if live.id != expected {
        return Err(stale(live.id));
    }
    Ok(live)
}

/// Applies the next desired state. `expected_live` is the revision it was
/// built from; the worker refuses it as stale if another apply came first.
async fn submit(
    state: &AppState,
    session: &Session,
    base: Option<i64>,
    custom: String,
    rows: Vec<ManagedEntry>,
    message: String,
    action: &'static str,
) -> Result<Response, ApiError> {
    let result = state
        .pipeline
        .apply(ApplyRequest {
            custom_yaml: custom,
            message,
            actor: session.username.clone(),
            expected_live: base,
            urgency: Urgency::Now,
            restored_from: None,
            managed: Some(rows),
        })
        .await;
    finish(state, &session.username, Audit::OnApplied(action), result).await
}

#[derive(Deserialize)]
struct CheckBody {
    entry: Value,
    id: Option<u32>,
    /// With `id`, `false` checks the row turned off (the Disable review's impact).
    enabled: Option<bool>,
}

async fn check(
    _s: Session,
    State(state): State<AppState>,
    body: Result<Json<CheckBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let body = json_body(body)?;
    require_form_kind(&body.entry)?;
    let live = read_live(&state).await?;
    let mut rows = live.rows;
    match body.id {
        Some(id) => {
            let at = find(&rows, id)?;
            rows[at].entry = body.entry;
            // Checked as it would run, even while the row is disabled, unless the
            // check is for turning it off.
            rows[at].enabled = body.enabled.unwrap_or(true);
        }
        None => rows.push(ManagedEntry {
            id: next_id(&rows),
            enabled: true,
            note: String::new(),
            entry: body.entry,
        }),
    }
    let mut result = state.pipeline.check(&live.custom, Some(rows)).await?;
    scrub_check(&mut result, &state.config.controller_secret);
    Ok(no_store(Json(result).into_response()))
}

#[derive(Deserialize)]
struct AddBody {
    entry: Value,
    note: Option<String>,
    position: Option<usize>,
    message: Option<String>,
}

async fn add(
    session: Session,
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<AddBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let body = json_body(body)?;
    let live = live_matching(&state, &headers).await?;
    require_form_kind(&body.entry)?;
    let mut rows = live.rows;
    let id = next_id(&rows);
    let position = body.position.unwrap_or(rows.len());
    if position > rows.len() {
        return Err(unprocessable(format!(
            "Position {position} is out of range (0 to {})",
            rows.len()
        )));
    }
    let message = message_or(
        body.message,
        format!("Add {}", label(&body.entry, new_label(&body.entry))),
    );
    rows.insert(
        position,
        ManagedEntry {
            id,
            enabled: true,
            note: body.note.unwrap_or_default(),
            entry: body.entry,
        },
    );
    submit(
        &state,
        &session,
        live.id,
        live.custom,
        rows,
        message,
        "entry_added",
    )
    .await
}

#[derive(Deserialize)]
struct ReplaceBody {
    entry: Value,
    note: Option<String>,
    enabled: Option<bool>,
    message: Option<String>,
}

fn row_id(id: Result<Path<u32>, PathRejection>) -> Result<u32, ApiError> {
    id.map(|Path(id)| id).map_err(bad_request)
}

async fn replace(
    session: Session,
    State(state): State<AppState>,
    id: Result<Path<u32>, PathRejection>,
    headers: HeaderMap,
    body: Result<Json<ReplaceBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let id = row_id(id)?;
    let body = json_body(body)?;
    let live = live_matching(&state, &headers).await?;
    require_form_kind(&body.entry)?;
    let mut rows = live.rows;
    let at = find(&rows, id)?;
    let row = &mut rows[at];
    let verb = match body.enabled {
        Some(false) if row.enabled => "Disable",
        Some(true) if !row.enabled => "Enable",
        // A singleton has no name to edit: "Change global settings".
        _ if kind_noun(&body.entry).1.is_none() => "Change",
        _ => "Edit",
    };
    let message = message_or(
        body.message,
        format!("{verb} {}", label(&body.entry, format!("entry {id}"))),
    );
    row.entry = body.entry;
    if let Some(note) = body.note {
        row.note = note;
    }
    if let Some(enabled) = body.enabled {
        row.enabled = enabled;
    }
    submit(
        &state,
        &session,
        live.id,
        live.custom,
        rows,
        message,
        "entry_updated",
    )
    .await
}

#[derive(Deserialize, Default)]
struct MessageBody {
    message: Option<String>,
}

async fn remove(
    session: Session,
    State(state): State<AppState>,
    id: Result<Path<u32>, PathRejection>,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> Result<Response, ApiError> {
    let id = row_id(id)?;
    let body: MessageBody = optional_json_body(body)?;
    let live = live_matching(&state, &headers).await?;
    let mut rows = live.rows;
    let row = rows.remove(find(&rows, id)?);
    let message = message_or(
        body.message,
        format!("Delete {}", label(&row.entry, format!("entry {id}"))),
    );
    submit(
        &state,
        &session,
        live.id,
        live.custom,
        rows,
        message,
        "entry_deleted",
    )
    .await
}

#[derive(Deserialize)]
struct MoveBody {
    position: usize,
    message: Option<String>,
}

async fn move_to(
    session: Session,
    State(state): State<AppState>,
    id: Result<Path<u32>, PathRejection>,
    headers: HeaderMap,
    body: Result<Json<MoveBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let id = row_id(id)?;
    let body = json_body(body)?;
    let live = live_matching(&state, &headers).await?;
    let mut rows = live.rows;
    let at = find(&rows, id)?;
    if body.position >= rows.len() {
        return Err(unprocessable(format!(
            "Position {} is out of range (0 to {})",
            body.position,
            rows.len() - 1
        )));
    }
    let row = rows.remove(at);
    let message = message_or(
        body.message,
        format!("Move {}", label(&row.entry, format!("entry {id}"))),
    );
    rows.insert(body.position, row);
    submit(
        &state,
        &session,
        live.id,
        live.custom,
        rows,
        message,
        "entry_moved",
    )
    .await
}

#[derive(Deserialize)]
struct AdoptBody {
    index: usize,
    message: Option<String>,
}

async fn adopt(
    session: Session,
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<AdoptBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let body = json_body(body)?;
    let live = live_matching(&state, &headers).await?;
    let (custom, entry) = take_item(&live.custom, body.index).map_err(invalid)?;
    let (entry, renamed) = rename_global_limits(entry);
    require_form_kind(&entry)?;
    let mut rows = live.rows;
    let id = next_id(&rows);
    let adopted = label(&entry, format!("entry {}", body.index));
    let message = message_or(
        body.message,
        if renamed {
            format!("Adopt {adopted}, renaming global_limits to global_settings")
        } else {
            format!("Adopt {adopted}")
        },
    );
    // Last among the panel rows: entry order doesn't change what shoes 0.3.7
    // runs (spec 27, Adopt step 3).
    rows.push(ManagedEntry {
        id,
        enabled: true,
        note: String::new(),
        entry,
    });
    submit(
        &state,
        &session,
        live.id,
        custom,
        rows,
        message,
        "entry_adopted",
    )
    .await
}

async fn to_yaml(
    session: Session,
    State(state): State<AppState>,
    id: Result<Path<u32>, PathRejection>,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> Result<Response, ApiError> {
    let id = row_id(id)?;
    let body: MessageBody = optional_json_body(body)?;
    let live = live_matching(&state, &headers).await?;
    let mut rows = live.rows;
    let at = find(&rows, id)?;
    if !rows[at].enabled {
        // The YAML editor has no off switch: the entry would start running.
        return Err(unprocessable(format!(
            "Entry {id} is disabled; enable it before moving it to YAML"
        )));
    }
    let row = rows.remove(at);
    let message = message_or(
        body.message,
        format!("Move {} to YAML", label(&row.entry, format!("entry {id}"))),
    );
    let custom = append_item(&live.custom, &row.entry);
    submit(
        &state,
        &session,
        live.id,
        custom,
        rows,
        message,
        "entry_to_yaml",
    )
    .await
}

#[derive(Debug, Deserialize)]
struct ShareBody {
    host: String,
    port: Option<u16>,
    #[serde(default)]
    insecure: bool,
}

/// The share links of an enabled panel row that is a listener. A POST, so the
/// address and the links stay out of URLs; it changes nothing.
async fn share(
    _s: Session,
    State(state): State<AppState>,
    id: Result<Path<u32>, PathRejection>,
    body: Result<Json<ShareBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let id = row_id(id)?;
    let body = json_body(body)?;
    let live = read_live(&state).await?;
    let row = &live.rows[find(&live.rows, id)?];
    // A disabled row isn't running: there is nothing to connect to.
    if !row.enabled {
        return Err(ApiError::ApiNotFound);
    }
    let req = ShareRequest {
        host: body.host,
        port: body.port,
        insecure: body.insecure,
    };
    shared(&row.entry, &req)
}

fn shared(entry: &Value, req: &ShareRequest) -> Result<Response, ApiError> {
    let shared = crate::share::share(entry, req).map_err(|e| match e {
        ShareError::NotServer | ShareError::BadHost | ShareError::NoPort => {
            unprocessable(e.to_string())
        }
    })?;
    Ok(no_store(Json(shared).into_response()))
}

#[derive(Debug, Deserialize)]
struct ShareCustomBody {
    /// The item's index in the YAML editor's text, as the list and Adopt
    /// number it.
    index: usize,
    #[serde(flatten)]
    share: ShareBody,
}

/// The share links of a listener written in the YAML editor. It runs as
/// written (the editor has no off switch), so there is nothing to enable.
/// `main.yaml` entries aren't served: the panel never reads that file's
/// secrets back.
async fn share_custom(
    _s: Session,
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<ShareCustomBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let body = json_body(body)?;
    let live = live_matching(&state, &headers).await?;
    let items = yaml_items(&live.custom);
    let entry = items
        .get(body.index)
        .filter(|v| !v.is_null())
        .ok_or(ApiError::ApiNotFound)?;
    let req = ShareRequest {
        host: body.share.host,
        port: body.share.port,
        insecure: body.share.insecure,
    };
    shared(entry, &req)
}
