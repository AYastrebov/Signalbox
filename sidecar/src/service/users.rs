//! Users (spec 31): the people who use the proxy, and the listeners shared
//! with them.
//!
//! A change of users is stored and answered at once; the pipeline applies it
//! in the background, with no revision (`UserList::apply` says how that
//! went). Sharing a listener is an entry edit like any other ([`set_shared`]).
//! No answer here holds a key: a user's config comes from Share.

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use super::apply::scrub;
use super::entries::{self, Edit, label, live_matching, live_rows};
use super::{Error, Hub, clients, reads};
use crate::accounts::{self, now_secs};
use crate::clients::{all as known_clients, canonical_key, key_of, peers, wireguard};
use crate::panel_config::managed::ManagedEntry;
use crate::panel_config::names::own_names;
use crate::panel_config::pipeline::{Pipeline, Urgency};
use crate::panel_config::{ApplyOutcome, ApplyResult, UsersApply};
use crate::secrets::scrub_values;
use crate::users::{self, Disabled, Grant, NewFromClient, User};
use crate::wireguard_conf::strings;

const MAX_NOTE_CHARS: usize = 1000;

/// How often expiries are checked, and an apply that failed is tried again.
const CHECK_EVERY: Duration = Duration::from_secs(60);

/// What a user has on a shared listener.
#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct UserListener {
    /// The listener's panel row.
    pub id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub name: Option<String>,
    pub public_key: String,
    /// Their addresses inside the tunnel.
    pub addresses: Vec<String>,
    /// The hub keeps their private key, so Share has their config.
    pub has_config: bool,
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
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct UserList {
    /// Whether shoes runs the users as they are here.
    pub apply: UsersApply,
    pub listeners: Vec<SharedListener>,
    /// Oldest first.
    pub users: Vec<UserRow>,
}

/// What the operator says about a user.
#[derive(Debug)]
pub struct Details {
    pub name: String,
    pub note: String,
    pub enabled: bool,
    pub expires_at: Option<i64>,
}

fn unprocessable(message: &str) -> Error {
    Error::Unprocessable(message.into())
}

fn name_of(entry: &Value) -> Option<String> {
    own_names(entry).into_iter().next().map(|(_, n)| n)
}

fn row(user: User, rows: &[ManagedEntry], grants: &[Grant]) -> UserRow {
    let listeners = rows
        .iter()
        .filter_map(|r| {
            let template = r.users.as_ref()?;
            wireguard(&r.entry)?;
            let g = grants
                .iter()
                .find(|g| g.user_id == user.id && g.template == *template)?;
            Some(UserListener {
                id: r.id,
                name: name_of(&r.entry),
                public_key: g.public_key.clone(),
                addresses: g.addresses(),
                has_config: g.private_key.is_some(),
            })
        })
        .collect();
    UserRow {
        id: user.id,
        name: user.name,
        note: user.note,
        enabled: user.disabled.is_none(),
        disabled: user.disabled,
        expires_at: user.expires_at,
        created_at: user.created_at,
        listeners,
    }
}

/// Every user. Holds no secret.
pub async fn list(hub: Hub<'_>) -> Result<UserList, Error> {
    let rows = live_rows(hub).await?;
    let grants = users::grants(hub.db).await?;
    let mut apply = hub.pipeline.users_apply();
    if let Some(m) = &mut apply.message {
        let secrets = reads::live_secrets(hub).await?;
        *m = scrub_values(&scrub(m, hub.controller_secret), &secrets);
    }
    Ok(UserList {
        apply,
        listeners: rows
            .iter()
            .filter(|r| r.users.is_some() && wireguard(&r.entry).is_some())
            .map(|r| SharedListener {
                id: r.id,
                name: name_of(&r.entry),
                enabled: r.enabled,
            })
            .collect(),
        users: users::all(hub.db)
            .await?
            .into_iter()
            .map(|u| row(u, &rows, &grants))
            .collect(),
    })
}

pub async fn get(hub: Hub<'_>, id: &str) -> Result<UserRow, Error> {
    let user = users::get(hub.db, id).await?.ok_or(Error::NotFound)?;
    let rows = live_rows(hub).await?;
    let grants = users::grants(hub.db).await?;
    Ok(row(user, &rows, &grants))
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
    Ok((name, note.to_owned()))
}

const NAME_TAKEN: &str = "There is a user with this name";

/// The change is stored: a failed audit row must not turn it into an error.
async fn audit(hub: Hub<'_>, actor: &str, action: &str, name: &str) {
    if let Err(e) = accounts::audit(hub.db, actor, action, name, now_secs()).await {
        eprintln!("audit write failed for {action}: {e:#}");
    }
}

/// Adds a user, with access to every shared listener.
pub async fn add(hub: Hub<'_>, actor: &str, details: Details) -> Result<UserRow, Error> {
    let now = now_secs();
    let (name, note) = check(&details, now)?;
    let user = User {
        id: users::new_id(),
        name: name.clone(),
        note,
        disabled: (!details.enabled).then_some(Disabled::Admin),
        expires_at: details.expires_at,
        created_at: now,
    };
    let id = user.id.clone();
    if !users::add(hub.db, user).await? {
        return Err(unprocessable(NAME_TAKEN));
    }
    audit(hub, actor, "user_added", &name).await;
    // Now, so that their config is there to share before shoes reloads.
    users::grant_missing(hub.db, &live_rows(hub).await?).await?;
    hub.pipeline.sync_users(Urgency::Batched);
    get(hub, &id).await
}

pub async fn update(
    hub: Hub<'_>,
    actor: &str,
    id: &str,
    details: Details,
) -> Result<UserRow, Error> {
    let (name, note) = check(&details, now_secs())?;
    let old = users::get(hub.db, id).await?.ok_or(Error::NotFound)?;
    let disabled = match (details.enabled, old.disabled) {
        (true, _) => None,
        (false, Some(why)) => Some(why),
        (false, None) => Some(Disabled::Admin),
    };
    let user = User {
        name: name.clone(),
        note,
        disabled,
        expires_at: details.expires_at,
        ..old.clone()
    };
    if !users::update(hub.db, user).await? {
        return Err(unprocessable(NAME_TAKEN));
    }
    let action = match (old.disabled, disabled) {
        (None, Some(_)) => "user_disabled",
        (Some(_), None) => "user_enabled",
        _ => "user_updated",
    };
    audit(hub, actor, action, &name).await;
    match action {
        // Cutting someone off doesn't wait for others' changes.
        "user_disabled" => hub.pipeline.sync_users(Urgency::Now),
        "user_enabled" => hub.pipeline.sync_users(Urgency::Batched),
        _ => {}
    }
    get(hub, id).await
}

/// New keys for a user, everywhere: what they had stops working.
pub async fn rotate(hub: Hub<'_>, actor: &str, id: &str) -> Result<UserRow, Error> {
    let user = users::get(hub.db, id).await?.ok_or(Error::NotFound)?;
    users::rotate(hub.db, id).await?;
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

/// A change of a listener's sharing.
#[derive(Debug)]
pub struct Sharing {
    /// Whether it is shared with users.
    pub shared: bool,
    /// Its clients (their public keys) to make users of.
    pub clients: Vec<String>,
    /// Have shoes keep the connections of replaced listeners for a day, as
    /// each change of users is a reload.
    pub reload_grace: bool,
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
    let row = live.rows.into_iter().find(|r| r.id == id);
    let row = row.ok_or(Error::NotFound)?;
    let Some(protocol) = wireguard(&row.entry) else {
        return Err(unprocessable(
            "Only a WireGuard or AmneziaWG listener can be shared with users",
        ));
    };
    let what = label(&row.entry, format!("entry {id}"));
    if !sharing.shared {
        if !sharing.clients.is_empty() {
            return Err(unprocessable("Clients become users of a shared listener"));
        }
        if peers(protocol).is_empty() {
            return Err(unprocessable(
                "The listener has no clients of its own, and shoes runs no WireGuard listener without one: disable or delete it instead",
            ));
        }
        let edit = Edit::Share {
            id,
            entry: row.entry.clone(),
            users: None,
            reload_grace: false,
            message: format!("Stop sharing {what} with users"),
        };
        return entries::edit(hub, actor, expected, edit).await;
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

/// Turns off users whose time is up, and applies what isn't running yet.
/// Never returns.
pub async fn keep(db: crate::db::Db, pipeline: Pipeline) {
    loop {
        check_now(&db, &pipeline).await;
        tokio::time::sleep(CHECK_EVERY).await;
    }
}

/// One check of [`keep`].
pub async fn check_now(db: &crate::db::Db, pipeline: &Pipeline) {
    let now = now_secs();
    match users::expire(db, now).await {
        Ok(names) => {
            for name in names {
                if let Err(e) = accounts::audit(db, "system", "user_expired", &name, now).await {
                    eprintln!("audit write failed for user_expired: {e:#}");
                }
            }
        }
        Err(e) => eprintln!("checking users' expiry: {e:#}"),
    }
    pipeline.retry_users().await;
}
