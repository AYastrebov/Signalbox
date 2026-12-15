//! Users (spec 31): the people who use the proxy, and the listeners shared
//! with them.
//!
//! A change of users is stored and answered at once; the pipeline applies it
//! in the background, with no revision (`UserList::apply` says how that
//! went). Sharing a listener is an entry edit like any other ([`set_shared`]).
//! No answer here holds a key: a user's config comes from Share.

use std::collections::HashSet;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::apply::scrub;
use super::entries::{self, Edit, label, live_matching, live_rows};
use super::{Error, Hub, clients, reads};
use crate::accounts::{self, now_secs};
use crate::clients::{all as known_clients, canonical_key, key_of, peers, wireguard};
use crate::panel_config::managed::{ManagedEntry, UserPorts};
use crate::panel_config::names::own_names;
use crate::panel_config::pipeline::{Pipeline, Urgency};
use crate::panel_config::{ApplyOutcome, ApplyResult, UsersApply};
use crate::secrets::scrub_values;
use crate::user_listeners::{Placement, Way, is_udp, placement, takes_paths, way};
use crate::users::{self, Access, Batch, Disabled, NewFromClient, Quota, Reset, User};
use crate::wireguard_conf::strings;

const MAX_NOTE_CHARS: usize = 1000;

/// How often expiries are checked, and an apply that failed is tried again.
const CHECK_EVERY: Duration = Duration::from_secs(60);
/// How often quotas are.
const QUOTAS_EVERY: Duration = Duration::from_secs(10);

/// As much as a browser's numbers are exact for.
const MAX_QUOTA: u64 = 1 << 53;
const MAX_DAYS: u32 = 3650;
const DAY: i64 = 24 * 60 * 60;

/// What a user has on a shared listener: a WireGuard key and addresses, a
/// port, or a path, which is a secret and so isn't here.
#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct UserListener {
    /// The listener's panel row.
    pub id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub name: Option<String>,
    /// Their WireGuard key.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub public_key: Option<String>,
    /// Their addresses inside the WireGuard tunnel.
    pub addresses: Vec<String>,
    /// The port of the copy of the listener that is theirs.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub port: Option<u16>,
    /// Which target of the listener's WebSocket is theirs, when each user has
    /// a path: shoes names it by this in their connections.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub position: Option<u16>,
    /// Share has their link or config. It hasn't when the hub doesn't know
    /// their WireGuard private key.
    pub has_config: bool,
}

/// How much a user may move, up and down together.
#[derive(Debug, Serialize, utoipa::ToSchema)]
#[schema(as = Quota)]
pub struct QuotaRow {
    pub bytes: u64,
    /// How often it starts again, at midnight UTC: weekly on Mondays, monthly
    /// on the 1st. `null` for never.
    #[schema(required = true)]
    pub reset: Option<Reset>,
    /// The bytes of it that are used.
    pub used: u64,
    /// When it starts again by itself, in Unix seconds; `null` for never.
    #[schema(required = true)]
    pub resets_at: Option<i64>,
}

impl QuotaRow {
    fn new(q: &Quota, now: i64) -> Self {
        QuotaRow {
            bytes: q.bytes,
            reset: q.reset,
            used: q.used_at(now),
            resets_at: q.reset.map(|r| r.cycle(now).1),
        }
    }
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
#[schema(as = User)]
pub struct UserRow {
    pub id: String,
    pub name: String,
    pub note: String,
    pub enabled: bool,
    /// Why they are turned off; absent while enabled.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub disabled: Option<Disabled>,
    /// Unix seconds; `null` for never.
    #[schema(required = true)]
    pub expires_at: Option<i64>,
    pub created_at: i64,
    /// The shared listeners they may use (panel rows); `null` for every one,
    /// later ones too.
    #[schema(required = true)]
    pub access: Option<Vec<u32>>,
    /// `null` for no limit.
    #[schema(required = true)]
    pub quota: Option<QuotaRow>,
    pub listeners: Vec<UserListener>,
}

/// A listener shared with users.
#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct SharedListener {
    /// Its panel row.
    pub id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub name: Option<String>,
    pub enabled: bool,
    /// The ports for users, when each has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub ports: Option<UserPorts>,
    /// Each user has a path of its WebSocket, on its one port.
    pub paths: bool,
    /// How many users have no access to it because it has no port, or no
    /// address, left for them.
    pub left_out: usize,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct UserList {
    /// Whether shoes runs the users as they are here.
    pub apply: UsersApply,
    pub listeners: Vec<SharedListener>,
    /// Oldest first.
    pub users: Vec<UserRow>,
}

/// How much a user may move, as the operator says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, utoipa::ToSchema)]
pub struct QuotaLimit {
    /// Up and down together.
    pub bytes: u64,
    /// How often it starts again, at midnight UTC: weekly on Mondays, monthly
    /// on the 1st. Without it, never.
    pub reset: Option<Reset>,
}

/// What the operator says about a user.
#[derive(Debug)]
pub struct Details {
    pub name: String,
    pub note: String,
    /// `false` turns them off until this is `true`. Someone else whose quota
    /// is used up is off until it isn't.
    pub enabled: bool,
    pub expires_at: Option<i64>,
    /// The shared listeners (panel rows) they may use; `None` for every one.
    pub access: Option<Vec<u32>>,
    pub quota: Option<QuotaLimit>,
}

fn unprocessable(message: &str) -> Error {
    Error::Unprocessable(message.into())
}

pub(super) fn name_of(entry: &Value) -> Option<String> {
    own_names(entry).into_iter().next().map(|(_, n)| n)
}

fn listener_of(r: &ManagedEntry, user: &User, access: &Access) -> Option<UserListener> {
    let template = r.users.as_ref()?;
    let listener = UserListener {
        id: r.id,
        name: name_of(&r.entry),
        public_key: None,
        addresses: Vec::new(),
        port: None,
        position: None,
        has_config: true,
    };
    let seat = || {
        let mut seats = access.seats.iter();
        seats.find(|s| s.user_id == user.id && s.template == *template && s.allowed)
    };
    match way(r)? {
        Way::Peers => {}
        Way::Ports(ports) => {
            return Some(UserListener {
                port: Some(ports.port(seat()?.slot)?),
                ..listener
            });
        }
        Way::Paths => {
            return Some(UserListener {
                position: Some(seat()?.slot),
                ..listener
            });
        }
    }
    let mut peers = access.peers.iter();
    let g = peers.find(|g| g.user_id == user.id && g.template == *template && g.allowed)?;
    Some(UserListener {
        public_key: Some(g.public_key.clone()),
        addresses: g.addresses(),
        has_config: g.private_key.is_some(),
        ..listener
    })
}

fn row(user: User, rows: &[ManagedEntry], access: &Access) -> UserRow {
    let now = now_secs();
    let listeners = rows
        .iter()
        .filter_map(|r| listener_of(r, &user, access))
        .collect();
    let narrowed = user.access.as_ref().map(|marks| {
        rows.iter()
            .filter(|r| r.users.as_ref().is_some_and(|t| marks.contains(t)))
            .map(|r| r.id)
            .collect()
    });
    UserRow {
        id: user.id,
        name: user.name,
        note: user.note,
        enabled: user.disabled.is_none(),
        disabled: user.disabled,
        expires_at: user.expires_at,
        created_at: user.created_at,
        access: narrowed,
        quota: user.quota.map(|q| QuotaRow::new(&q, now)),
        listeners,
    }
}

fn shared_listener(r: &ManagedEntry, users: &[UserRow]) -> Option<SharedListener> {
    let way = way(r)?;
    let left_out = |u: &&UserRow| {
        u.access.as_ref().is_none_or(|ids| ids.contains(&r.id))
            && u.listeners.iter().all(|l| l.id != r.id)
    };
    Some(SharedListener {
        id: r.id,
        name: name_of(&r.entry),
        enabled: r.enabled,
        ports: r.user_ports,
        paths: way == Way::Paths,
        left_out: users.iter().filter(left_out).count(),
    })
}

/// Every user. Holds no secret.
pub async fn list(hub: Hub<'_>) -> Result<UserList, Error> {
    let rows = live_rows(hub).await?;
    let access = users::access(hub.db).await?;
    let mut apply = hub.pipeline.users_apply();
    if let Some(m) = &mut apply.message {
        let secrets = reads::live_secrets(hub).await?;
        *m = scrub_values(&scrub(m, hub.controller_secret), &secrets);
    }
    let users: Vec<UserRow> = users::all(hub.db)
        .await?
        .into_iter()
        .map(|u| row(u, &rows, &access))
        .collect();
    Ok(UserList {
        apply,
        listeners: rows
            .iter()
            .filter_map(|r| shared_listener(r, &users))
            .collect(),
        users,
    })
}

pub async fn get(hub: Hub<'_>, id: &str) -> Result<UserRow, Error> {
    let user = users::get(hub.db, id).await?.ok_or(Error::NotFound)?;
    let rows = live_rows(hub).await?;
    let access = users::access(hub.db).await?;
    Ok(row(user, &rows, &access))
}

/// The marks of the shared rows `ids`.
fn marks(ids: Option<&[u32]>, rows: &[ManagedEntry]) -> Result<Option<Vec<String>>, Error> {
    let Some(ids) = ids else { return Ok(None) };
    let mark = |id: &u32| {
        let mut of = rows.iter().filter(|r| r.id == *id);
        of.find_map(|r| r.users.clone())
            .ok_or_else(|| Error::Unprocessable(format!("Listener {id} isn't shared with users")))
    };
    ids.iter().map(mark).collect::<Result<_, _>>().map(Some)
}

fn check(d: &Details, now: i64) -> Result<(String, String), Error> {
    let name = clients::check_name(&d.name)?;
    let note = d.note.trim();
    if note.chars().count() > MAX_NOTE_CHARS {
        return Err(unprocessable("The note is longer than 1000 characters"));
    }
    if d.enabled && d.expires_at.is_some_and(|at| at <= now) {
        return Err(unprocessable("The expiry has passed: give a later one"));
    }
    if d.quota.is_some_and(|q| q.bytes == 0 || q.bytes > MAX_QUOTA) {
        return Err(unprocessable("The quota must be from 1 byte to 8 PiB"));
    }
    Ok((name, note.to_owned()))
}

const NAME_TAKEN: &str = "There is a user with this name";

/// The change is stored: a failed audit row must not turn it into an error.
async fn audit(hub: Hub<'_>, actor: &str, action: &str, name: &str) {
    if let Err(e) = accounts::audit(hub.db, actor, action, name, now_secs()).await {
        eprintln!("audit write failed for {action}: {e:#}");
    }
}

/// The quota `limit`, with what was used of `old`.
fn quota(limit: QuotaLimit, old: Option<&Quota>, now: i64) -> Quota {
    Quota {
        bytes: limit.bytes,
        reset: limit.reset,
        used: old.map_or(0, |q| q.used),
        since: old.map_or(now, |q| q.since),
    }
}

/// Why someone is off whom the operator lets in.
fn still_off(user: &User, now: i64) -> Option<Disabled> {
    user.is_over(now).then_some(Disabled::Quota)
}

/// Adds a user.
pub async fn add(hub: Hub<'_>, actor: &str, details: Details) -> Result<UserRow, Error> {
    let now = now_secs();
    let (name, note) = check(&details, now)?;
    let rows = live_rows(hub).await?;
    let user = User {
        id: users::new_id(),
        name: name.clone(),
        note,
        disabled: (!details.enabled).then_some(Disabled::Admin),
        expires_at: details.expires_at,
        created_at: now,
        access: marks(details.access.as_deref(), &rows)?,
        quota: details.quota.map(|q| quota(q, None, now)),
    };
    let id = user.id.clone();
    if !users::add(hub.db, user).await? {
        return Err(unprocessable(NAME_TAKEN));
    }
    audit(hub, actor, "user_added", &name).await;
    // Now, so that their config is there to share before shoes reloads.
    users::grant_missing(hub.db, &rows).await?;
    hub.pipeline.sync_users(Urgency::Batched);
    get(hub, &id).await
}

pub async fn update(
    hub: Hub<'_>,
    actor: &str,
    id: &str,
    details: Details,
) -> Result<UserRow, Error> {
    let now = now_secs();
    let (name, note) = check(&details, now)?;
    let old = users::get(hub.db, id).await?.ok_or(Error::NotFound)?;
    let rows = live_rows(hub).await?;
    let access = marks(details.access.as_deref(), &rows)?;
    let mut user = User {
        name: name.clone(),
        note,
        expires_at: details.expires_at,
        access: access.clone(),
        quota: details.quota.map(|q| quota(q, old.quota.as_ref(), now)),
        ..old.clone()
    };
    user.disabled = match (details.enabled, old.disabled) {
        (true, _) => still_off(&user, now),
        (false, Some(Disabled::Expired)) => Some(Disabled::Expired),
        (false, _) => Some(Disabled::Admin),
    };
    let disabled = user.disabled;
    if !users::update(hub.db, user).await? {
        return Err(unprocessable(NAME_TAKEN));
    }
    let action = match (old.disabled, disabled) {
        (None | Some(Disabled::Quota), Some(Disabled::Admin)) => "user_disabled",
        (None, Some(_)) => "user_over_quota",
        (Some(_), None) => "user_enabled",
        _ => "user_updated",
    };
    audit(hub, actor, action, &name).await;
    let has = |access: &Option<Vec<String>>, mark: &String| {
        access.as_ref().is_none_or(|marks| marks.contains(mark))
    };
    let mut shared = rows.iter().filter_map(|r| r.users.as_ref());
    let loses = shared.any(|m| has(&old.access, m) && !has(&access, m));
    if (old.disabled.is_none() && disabled.is_some()) || loses {
        // Cutting someone off doesn't wait for others' changes.
        hub.pipeline.sync_users(Urgency::Now);
    } else if action == "user_enabled" || old.access != access {
        users::grant_missing(hub.db, &rows).await?;
        hub.pipeline.sync_users(Urgency::Batched);
    }
    get(hub, id).await
}

/// New keys and passwords for a user, everywhere: what they had stops working.
pub async fn rotate(hub: Hub<'_>, actor: &str, id: &str) -> Result<UserRow, Error> {
    let user = users::get(hub.db, id).await?.ok_or(Error::NotFound)?;
    let rows = live_rows(hub).await?;
    users::rotate(hub.db, id, &rows).await?;
    users::grant_missing(hub.db, &rows).await?;
    audit(hub, actor, "user_rotated", &user.name).await;
    hub.pipeline.sync_users(Urgency::Now);
    get(hub, id).await
}

pub async fn delete(hub: Hub<'_>, actor: &str, id: &str) -> Result<(), Error> {
    let user = users::get(hub.db, id).await?.ok_or(Error::NotFound)?;
    if !users::delete(hub.db, id).await? {
        return Err(Error::NotFound);
    }
    audit(hub, actor, "user_deleted", &user.name).await;
    hub.pipeline.sync_users(Urgency::Now);
    Ok(())
}

/// What to do to several users.
#[derive(Debug, Clone, Copy, Deserialize, utoipa::ToSchema)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum BulkChange {
    /// Moves the expiry of those who have one; of someone expired, from now.
    AddDays {
        days: u32,
    },
    /// Raises the quota of those who have one, for good.
    AddQuota {
        bytes: u64,
    },
    /// Starts the quota again of those who have one.
    RestartQuota,
    Delete,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct BulkResult {
    /// How many users it changed.
    pub changed: usize,
}

/// `user` after `change`, and what that is in the audit log; `None` if it
/// doesn't change them.
fn after(user: &User, change: BulkChange, now: i64) -> Option<(User, &'static str)> {
    let mut new = user.clone();
    let (action, lifted) = match change {
        BulkChange::AddDays { days } => {
            let from = new.expires_at?.max(now);
            new.expires_at = Some(from + i64::from(days) * DAY);
            ("user_updated", Disabled::Expired)
        }
        BulkChange::AddQuota { bytes } => {
            let q = new.quota.as_mut()?;
            q.bytes = q.bytes.saturating_add(bytes).min(MAX_QUOTA);
            ("user_updated", Disabled::Quota)
        }
        BulkChange::RestartQuota => {
            let q = new.quota.as_mut()?;
            (q.used, q.since) = (0, now);
            ("user_quota_restarted", Disabled::Quota)
        }
        BulkChange::Delete => return Some((new, "user_deleted")),
    };
    if new.disabled == Some(lifted) {
        new.disabled = still_off(&new, now);
    }
    Some((new, action))
}

/// Does `change` to the users `ids`, or to none of them.
pub async fn change_all(
    hub: Hub<'_>,
    actor: &str,
    ids: &[String],
    change: BulkChange,
) -> Result<BulkResult, Error> {
    match change {
        BulkChange::AddDays { days } if days == 0 || days > MAX_DAYS => {
            return Err(unprocessable("Add from 1 to 3650 days"));
        }
        BulkChange::AddQuota { bytes } if bytes == 0 || bytes > MAX_QUOTA => {
            return Err(unprocessable("Add from 1 byte to 8 PiB"));
        }
        _ => {}
    }
    let now = now_secs();
    let ids: HashSet<&String> = ids.iter().collect();
    let mut chosen = users::all(hub.db).await?;
    chosen.retain(|u| ids.contains(&u.id));
    if chosen.len() < ids.len() {
        return Err(Error::NotFound);
    }
    let mut batch = Batch::default();
    let mut audits = Vec::new();
    let mut let_in = false;
    for old in &chosen {
        let Some((user, action)) = after(old, change, now) else {
            continue;
        };
        let_in |= old.disabled.is_some() && user.disabled.is_none();
        audits.push((action, user.name.clone()));
        match change {
            BulkChange::Delete => {
                batch.gone.push(user.id);
                continue;
            }
            BulkChange::RestartQuota => batch.restarted.push(user.id.clone()),
            _ => {}
        }
        batch.changed.push(user);
    }
    let deletes = !batch.gone.is_empty();
    users::update_all(hub.db, batch, now).await?;
    for (action, name) in &audits {
        audit(hub, actor, action, name).await;
    }
    if deletes {
        hub.pipeline.sync_users(Urgency::Now);
    } else if let_in {
        users::grant_missing(hub.db, &live_rows(hub).await?).await?;
        hub.pipeline.sync_users(Urgency::Batched);
    }
    Ok(BulkResult {
        changed: audits.len(),
    })
}

/// A change of a listener's sharing.
#[derive(Debug)]
pub struct Sharing {
    /// Whether it is shared with users.
    pub shared: bool,
    /// Its WireGuard clients (their public keys) to make users of.
    pub clients: Vec<String>,
    /// The ports for users, if it isn't a WireGuard listener. Without it, the
    /// ones it has, or a path each if it has a WebSocket for that.
    pub ports: Option<UserPorts>,
    /// Have shoes keep the connections of replaced listeners for a day, as
    /// each change of users is a reload.
    pub reload_grace: bool,
}

/// More would be a slip: shoes runs a listener per user.
const MAX_PORTS: u16 = 1000;

fn check_ports(ports: UserPorts, row: &ManagedEntry, others: &[ManagedEntry]) -> Result<(), Error> {
    if ports.first == 0 || ports.first > ports.last {
        return Err(unprocessable(
            "The ports for users must run from a lower one to a higher one",
        ));
    }
    if ports.count() > MAX_PORTS {
        return Err(Error::Unprocessable(format!(
            "The ports for users are more than {MAX_PORTS}"
        )));
    }
    let udp = is_udp(&row.entry);
    let taken = others.iter().find(|r| {
        r.users.is_some()
            && r.user_ports.is_some_and(|p| p.overlaps(ports))
            && is_udp(&r.entry) == udp
    });
    match taken {
        Some(r) => Err(Error::Unprocessable(format!(
            "Some of these ports are for users of {}",
            label(&r.entry, format!("entry {}", r.id))
        ))),
        None => Ok(()),
    }
}

/// Shares the panel row `id` with users, or stops, and applies it. Its
/// clients in `clients` become users, with the keys they have.
pub async fn set_shared(
    hub: Hub<'_>,
    actor: &str,
    expected: Option<i64>,
    id: u32,
    sharing: Sharing,
) -> Result<ApplyResult, Error> {
    let live = live_matching(hub, expected).await?;
    let (row, others): (Vec<_>, Vec<_>) = live.rows.into_iter().partition(|r| r.id == id);
    let row = row.into_iter().next().ok_or(Error::NotFound)?;
    let what = label(&row.entry, format!("entry {id}"));
    if !sharing.shared {
        if !sharing.clients.is_empty() {
            return Err(unprocessable("Clients become users of a shared listener"));
        }
        if wireguard(&row.entry).is_some_and(|p| peers(p).is_empty()) {
            return Err(unprocessable(
                "The listener has no clients of its own, and shoes runs no WireGuard listener without one: disable or delete it instead",
            ));
        }
        let edit = Edit::Share {
            id,
            entry: row.entry.clone(),
            users: None,
            user_ports: None,
            reload_grace: false,
            message: format!("Stop sharing {what} with users"),
        };
        return entries::edit(hub, actor, expected, edit).await;
    }
    let placement = placement(&row.entry).map_err(Error::Unprocessable)?;
    if placement == Placement::Copy {
        if !sharing.clients.is_empty() {
            return Err(unprocessable("Only a WireGuard listener has clients"));
        }
        let ports = sharing.ports.or(row.user_ports);
        match ports {
            Some(_) if way(&row) == Some(Way::Paths) => {
                return Err(unprocessable(
                    "The listener's users have a path each: stop sharing it to give them a port each",
                ));
            }
            Some(ports) => check_ports(ports, &row, &others)?,
            None if takes_paths(&row.entry) => {}
            None => return Err(unprocessable("Give the ports for users")),
        }
        let edit = Edit::Share {
            id,
            entry: row.entry.clone(),
            message: match row.users {
                Some(_) if ports.is_none() => format!("Change the sharing of {what}"),
                Some(_) => format!("Change the ports for users of {what}"),
                None => format!("Share {what} with users"),
            },
            users: Some(row.users.clone().unwrap_or_else(users::new_id)),
            user_ports: ports,
            reload_grace: sharing.reload_grace,
        };
        return entries::edit(hub, actor, expected, edit).await;
    }
    if sharing.ports.is_some() {
        return Err(unprocessable("Users share a WireGuard listener's port"));
    }
    let known = known_clients(hub.db).await?;
    let mut entry = row.entry.clone();
    let mut becoming = Vec::with_capacity(sharing.clients.len());
    for key in &sharing.clients {
        let key = canonical_key(key).ok_or(Error::NotFound)?;
        let list = entry["protocol"]["peers"].as_array_mut();
        let list = list.ok_or(Error::NotFound)?;
        let at = list.iter().position(|p| key_of(p).as_ref() == Some(&key));
        let Value::Object(peer) = list.remove(at.ok_or(Error::NotFound)?) else {
            return Err(Error::NotFound);
        };
        let client = known.get(&key);
        becoming.push(NewFromClient {
            name: match client {
                Some(c) => c.name.clone(),
                None => strings(peer.get("allowed_ips"))
                    .into_iter()
                    .next()
                    .unwrap_or_else(|| key.clone()),
            },
            private_key: client.and_then(|c| c.private_key.clone()),
            public_key: key,
            peer,
        });
    }
    let message = match (row.users.is_some(), becoming.len()) {
        (false, _) => format!("Share {what} with users"),
        (true, 1) => format!("Make a client of {what} a user"),
        (true, n) => format!("Make {n} clients of {what} users"),
    };
    let template = row.users.clone().unwrap_or_else(users::new_id);
    let count = becoming.len();
    let added = users::add_from_clients(hub.db, &template, becoming).await?;
    let edit = Edit::Share {
        id,
        entry,
        users: Some(template),
        user_ports: None,
        reload_grace: sharing.reload_grace,
        message,
    };
    let result = entries::edit(hub, actor, expected, edit).await;
    let runs = result.as_ref().is_ok_and(|r| {
        matches!(
            r.outcome,
            ApplyOutcome::Applied | ApplyOutcome::Unconfirmed | ApplyOutcome::Unchanged
        )
    });
    if !runs {
        // Still clients.
        users::forget(hub.db, added).await?;
    } else if count > 0 {
        audit(hub, actor, "user_added", &format!("{count} from clients")).await;
    }
    result
}

/// Turns users off and on as their time and their quotas say, and applies
/// what isn't running yet. Never returns.
pub async fn keep(db: crate::db::Db, pipeline: Pipeline) {
    loop {
        check_now(&db, &pipeline).await;
        let checked = Instant::now();
        while checked.elapsed() < CHECK_EVERY {
            tokio::time::sleep(QUOTAS_EVERY).await;
            if users::any_over(&db).await.unwrap_or(false) {
                break;
            }
        }
    }
}

/// One check of [`keep`].
pub async fn check_now(db: &crate::db::Db, pipeline: &Pipeline) {
    let now = now_secs();
    match users::limit(db, now).await {
        Ok(limited) => {
            for (action, names) in [
                ("user_expired", limited.expired),
                ("user_over_quota", limited.over_quota),
                ("user_enabled", limited.back),
            ] {
                for name in names {
                    if let Err(e) = accounts::audit(db, "system", action, &name, now).await {
                        eprintln!("audit write failed for {action}: {e:#}");
                    }
                }
            }
        }
        Err(e) => eprintln!("checking users' limits: {e:#}"),
    }
    pipeline.retry_users().await;
}
