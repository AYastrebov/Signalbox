//! WireGuard clients (spec 32, stage 2): the peers of WireGuard listeners,
//! with the names the hub keeps for them (`crate::clients`).
//!
//! Adding one has two steps, so it goes through the same review as any other
//! change: [`prepare`] makes the key, keeps it and returns the listener with
//! the new peer, and an ordinary entry edit applies that. [`add`] and
//! [`remove`] do it in one, for callers without a review (MCP). A client's
//! private key is never returned here: its config comes from Share.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::entries::{self, Edit, Source, label, live_matching};
use super::{Error, Hub};
use crate::accounts;
use crate::clients::{
    self as records, Clients, all, canonical_key, key_of, next_address, peers, save, wireguard,
};
use crate::generate::{wireguard_pair, wireguard_public};
use crate::panel_config::ApplyResult;
use crate::panel_config::managed::ManagedEntry;
use crate::users;
use crate::wireguard_conf::strings;

const MAX_NAME_CHARS: usize = 64;
const BAD_KEY: &str = "The public key must be 32 bytes as base64 (44 characters)";

#[derive(Debug, Serialize, utoipa::ToSchema)]
#[schema(as = WireguardClient)]
pub struct ClientRow {
    /// What identifies the client.
    pub public_key: String,
    /// Absent for a peer nobody named.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub name: Option<String>,
    /// Its addresses inside the tunnel.
    pub addresses: Vec<String>,
    /// The hub keeps its private key, so Share has its config.
    pub has_config: bool,
}

/// A WireGuard listener and its clients.
#[derive(Debug, Serialize, utoipa::ToSchema)]
#[schema(as = WireguardListener)]
pub struct ListenerRow {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub id: Option<u32>,
    pub source: Source,
    pub index: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub enabled: Option<bool>,
    pub clients: Vec<ClientRow>,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
#[schema(as = WireguardClientList)]
pub struct ClientList {
    #[schema(required = true)]
    pub live: Option<i64>,
    pub listeners: Vec<ListenerRow>,
}

/// A listener with one more client, to apply as an entry edit.
#[derive(Debug, Serialize, utoipa::ToSchema)]
#[schema(as = PreparedClient)]
pub struct Prepared {
    pub entry: Value,
    /// The new client's.
    pub public_key: String,
}

fn unprocessable(message: &str) -> Error {
    Error::Unprocessable(message.into())
}

fn rows(protocol: &Map<String, Value>, known: &Clients) -> Vec<ClientRow> {
    let row = |peer: &Value| {
        let public_key = key_of(peer)?;
        let client = known.get(&public_key);
        Some(ClientRow {
            name: client.map(|c| c.name.clone()),
            has_config: client.is_some_and(|c| c.private_key.is_some()),
            addresses: strings(peer.get("allowed_ips")),
            public_key,
        })
    };
    peers(protocol).iter().filter_map(row).collect()
}

/// The clients of every WireGuard listener of the panel's rows and the YAML
/// editor's text. Holds no secret.
pub async fn list(hub: Hub<'_>) -> anyhow::Result<ClientList> {
    let known = all(hub.db).await?;
    let list = entries::list(hub).await?;
    let listeners = list
        .rows
        .into_iter()
        .filter(|r| r.source != Source::Main)
        .filter_map(|r| {
            let clients = rows(wireguard(&r.entry)?, &known);
            Some(ListenerRow {
                id: r.id,
                source: r.source,
                index: r.index,
                name: r.name,
                enabled: r.enabled,
                clients,
            })
        })
        .collect();
    Ok(ClientList {
        live: list.live,
        listeners,
    })
}

pub(super) fn check_name(name: &str) -> Result<String, Error> {
    let name = name.trim();
    if name.is_empty() {
        return Err(unprocessable("Give it a name"));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(unprocessable("The name is longer than 64 characters"));
    }
    if name.chars().any(char::is_control) {
        return Err(unprocessable("The name holds a control character"));
    }
    Ok(name.to_owned())
}

/// Refuses a name that one of `clients` has, in any case, as users' names are
/// compared. Only a name someone gives is checked: an import or a restored
/// revision may still bring two alike.
fn check_free(name: &str, clients: &[ClientRow]) -> Result<(), Error> {
    let mut names = clients.iter().filter_map(|c| c.name.as_deref());
    match names.find(|n| n.eq_ignore_ascii_case(name)) {
        Some(n) => Err(Error::Unprocessable(format!(
            "The listener has a client called {n}"
        ))),
        None => Ok(()),
    }
}

/// A key the hub made, or the public key it was given.
struct NewKey {
    public: String,
    private: Option<String>,
}

/// `entry` with a peer for `key`, at the next free address but `taken`.
fn with_client(mut entry: Value, key: &NewKey, taken: &[String]) -> Result<Value, Error> {
    let Some(protocol) = wireguard(&entry) else {
        return Err(unprocessable("Only a WireGuard listener has clients"));
    };
    if peers(protocol)
        .iter()
        .any(|p| key_of(p).as_ref() == Some(&key.public))
    {
        return Err(unprocessable("The listener has a client with this key"));
    }
    let Some(address) = next_address(protocol, taken) else {
        return Err(unprocessable(
            "The listener's IPv4 network has no free address",
        ));
    };
    let mut peer = json!({ "public_key": key.public });
    if key.private.is_some() {
        peer["pre_shared_key"] = STANDARD.encode(accounts::random_bytes(32)).into();
    }
    peer["allowed_ips"] = json!([address]);
    let list = &mut entry["protocol"]["peers"];
    if !list.is_array() {
        *list = json!([]);
    }
    if let Some(list) = list.as_array_mut() {
        list.push(peer);
    }
    Ok(entry)
}

/// Makes a client named `name` for the listener `entry`, as it is or as a
/// form is about to write it: a key pair and a pre-shared key, or no secret
/// when the client's own public key is given. Keeps the name and the private
/// key; nothing is applied. The name is new among the entry's own peers, so a
/// call sent again after the change went through adds no second client, and a
/// review given up doesn't keep its name.
pub async fn prepare(
    hub: Hub<'_>,
    entry: Value,
    name: &str,
    public_key: Option<&str>,
) -> Result<Prepared, Error> {
    let name = check_name(name)?;
    if let Some(protocol) = wireguard(&entry) {
        check_free(&name, &rows(protocol, &all(hub.db).await?))?;
    }
    let key = match public_key {
        Some(k) => NewKey {
            public: canonical_key(k).ok_or_else(|| unprocessable(BAD_KEY))?,
            private: None,
        },
        None => {
            let (private, public) = wireguard_pair();
            NewKey {
                public,
                private: Some(private),
            }
        }
    };
    // The entry doesn't say which listener it is: every user's address is taken.
    let grants = users::access(hub.db).await?.peers;
    if let Some(g) = grants.iter().find(|g| g.public_key == key.public) {
        return Err(Error::Unprocessable(format!(
            "This is the key of the user {}",
            g.user_name
        )));
    }
    let taken: Vec<String> = grants.iter().flat_map(|g| g.addresses()).collect();
    let entry = with_client(entry, &key, &taken)?;
    users::unrevoke(hub.db, &key.public).await?;
    let now = accounts::now_secs();
    save(hub.db, &key.public, &name, key.private.as_deref(), now).await?;
    Ok(Prepared {
        entry,
        public_key: key.public,
    })
}

/// A client of a server that is about to become a listener here.
// No `Debug`: it may hold a private key.
#[derive(Deserialize, utoipa::ToSchema)]
pub struct ImportedClient {
    pub public_key: String,
    pub name: String,
    /// From the client's own config: with it, Share has the config again.
    pub private_key: Option<String>,
}

/// Remembers the clients of a server moving here, before the listener with
/// them as peers is added. A client the hub knows keeps its name. Like
/// [`prepare`]'s, a record nothing applies is dropped in a day.
pub async fn import(hub: Hub<'_>, clients: Vec<ImportedClient>) -> Result<(), Error> {
    let mut checked = Vec::with_capacity(clients.len());
    for c in clients {
        let key = canonical_key(&c.public_key).ok_or_else(|| unprocessable(BAD_KEY))?;
        let private = c.private_key.as_deref().map(str::trim);
        if private.is_some_and(|p| wireguard_public(p).as_ref() != Some(&key)) {
            return Err(unprocessable(
                "A client's private key isn't the one of its public key",
            ));
        }
        checked.push((key, check_name(&c.name)?, private.map(str::to_owned)));
    }
    let now = accounts::now_secs();
    for (key, name, private) in checked {
        records::import(hub.db, &key, &name, private.as_deref(), now).await?;
    }
    Ok(())
}

/// Names the client `public_key` of a live listener, as no other client there
/// is called.
pub async fn rename(hub: Hub<'_>, actor: &str, public_key: &str, name: &str) -> Result<(), Error> {
    let name = check_name(name)?;
    let key = canonical_key(public_key).ok_or(Error::NotFound)?;
    let mut found = false;
    for mut listener in list(hub).await?.listeners {
        let before = listener.clients.len();
        listener.clients.retain(|c| c.public_key != key);
        if listener.clients.len() < before {
            found = true;
            check_free(&name, &listener.clients)?;
        }
    }
    if !found {
        return Err(Error::NotFound);
    }
    let now = accounts::now_secs();
    save(hub.db, &key, &name, None, now).await?;
    accounts::audit(hub.db, actor, "client_renamed", &name, now).await?;
    Ok(())
}

async fn row(hub: Hub<'_>, expected: Option<i64>, id: u32) -> Result<ManagedEntry, Error> {
    let live = live_matching(hub, expected).await?;
    let row = live.rows.into_iter().find(|r| r.id == id);
    row.ok_or(Error::NotFound)
}

fn replace(row: &ManagedEntry, entry: Value, message: String) -> Edit {
    Edit::Replace {
        id: row.id,
        entry,
        note: None,
        enabled: None,
        message: Some(message),
    }
}

fn listener(row: &ManagedEntry) -> String {
    label(&row.entry, format!("entry {}", row.id))
}

/// Adds a client to the panel row `id` and applies it.
pub async fn add(
    hub: Hub<'_>,
    actor: &str,
    expected: Option<i64>,
    id: u32,
    name: &str,
    public_key: Option<&str>,
) -> Result<ApplyResult, Error> {
    let row = row(hub, expected, id).await?;
    let prepared = prepare(hub, row.entry.clone(), name, public_key).await?;
    let message = format!("Add client {} to {}", name.trim(), listener(&row));
    let edit = replace(&row, prepared.entry, message);
    entries::edit(hub, actor, expected, edit).await
}

/// Removes the client `public_key` from the panel row `id` and applies it.
pub async fn remove(
    hub: Hub<'_>,
    actor: &str,
    expected: Option<i64>,
    id: u32,
    public_key: &str,
) -> Result<ApplyResult, Error> {
    let row = row(hub, expected, id).await?;
    let key = canonical_key(public_key).ok_or(Error::NotFound)?;
    let mut entry = row.entry.clone();
    if wireguard(&entry).is_none() {
        return Err(unprocessable("Only a WireGuard listener has clients"));
    }
    let Some(list) = entry["protocol"]["peers"].as_array_mut() else {
        return Err(Error::NotFound);
    };
    let before = list.len();
    list.retain(|p| key_of(p).as_ref() != Some(&key));
    if list.len() == before {
        return Err(Error::NotFound);
    }
    // A listener shared with users runs on theirs.
    if list.is_empty() && row.users.is_none() {
        return Err(unprocessable(
            "It is the listener's last client, and shoes runs no WireGuard listener without one: disable or delete the listener instead",
        ));
    }
    let known = all(hub.db).await?;
    let name = match known.get(&key) {
        Some(c) => format!("client {}", c.name),
        None => "a client".into(),
    };
    let message = format!("Remove {name} from {}", listener(&row));
    entries::edit(hub, actor, expected, replace(&row, entry, message)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_checked() {
        assert_eq!(check_name("  phone ").unwrap(), "phone");
        for bad in ["", "   ", "a\nb", &"x".repeat(65)] {
            assert!(check_name(bad).is_err(), "{bad:?}");
        }
    }
}
