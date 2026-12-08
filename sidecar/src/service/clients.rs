//! WireGuard clients (spec 32, stage 2): the peers of WireGuard listeners,
//! with the names the hub keeps for them (`crate::clients`).
//!
//! Adding one has two steps, so it goes through the same review as any other
//! change: [`prepare`] makes the key, keeps it and returns the listener with
//! the new peer, and an ordinary entry edit applies that. [`add`] and
//! [`remove`] do it in one, for callers without a review (MCP). A client's
//! private key is never returned here: its config comes from Share.

use std::net::Ipv4Addr;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::entries::{self, Edit, Source, label, live_matching};
use super::{Error, Hub};
use crate::accounts;
use crate::clients::{self as records, Clients, all, canonical_key, save};
use crate::generate::{wireguard_pair, wireguard_public};
use crate::panel_config::ApplyResult;
use crate::panel_config::managed::ManagedEntry;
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

/// The `protocol` of a WireGuard listener.
fn wireguard(entry: &Value) -> Option<&Map<String, Value>> {
    let p = entry.get("protocol")?.as_object()?;
    (p.get("type")?.as_str()? == "wireguard" && entry.get("address").is_some()).then_some(p)
}

fn peers(protocol: &Map<String, Value>) -> &[Value] {
    let peers = protocol.get("peers").and_then(Value::as_array);
    peers.map_or(&[], Vec::as_slice)
}

fn key_of(peer: &Value) -> Option<String> {
    canonical_key(peer.get("public_key")?.as_str()?)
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

fn check_name(name: &str) -> Result<String, Error> {
    let name = name.trim();
    if name.is_empty() {
        return Err(unprocessable("Give the client a name"));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(unprocessable("The name is longer than 64 characters"));
    }
    if name.chars().any(char::is_control) {
        return Err(unprocessable("The name holds a control character"));
    }
    Ok(name.to_owned())
}

/// `10.0.0.1/24` as its address and prefix; `None` for IPv6 and anything else.
fn cidr(text: &str) -> Option<(u32, u32)> {
    let (ip, prefix) = text.split_once('/').unwrap_or((text, "32"));
    let ip: Ipv4Addr = ip.parse().ok()?;
    let prefix = prefix.parse().ok().filter(|p| *p <= 32)?;
    Some((u32::from(ip), prefix))
}

/// The first and last address of a network.
fn span((ip, prefix): (u32, u32)) -> (u32, u32) {
    let hosts = u32::MAX.checked_shr(prefix).unwrap_or(0);
    (ip & !hosts, ip | hosts)
}

/// The first address of the listener's IPv4 network that neither it nor a
/// client uses.
fn next_address(protocol: &Map<String, Value>) -> Option<String> {
    let own: Vec<_> = strings(protocol.get("addresses"))
        .iter()
        .filter_map(|a| cidr(a))
        .collect();
    let net = *own.iter().find(|(_, prefix)| *prefix < 31)?;
    let mut used: Vec<(u32, u32)> = peers(protocol)
        .iter()
        .flat_map(|p| strings(p.get("allowed_ips")))
        .filter_map(|a| cidr(&a).map(span))
        .collect();
    used.extend(own.iter().map(|(ip, _)| (*ip, *ip)));
    let (first, last) = span(net);
    // Between the network and broadcast addresses; a used range is skipped whole.
    let mut at = first + 1;
    while at < last {
        match used.iter().find(|(a, b)| (*a..=*b).contains(&at)) {
            Some((_, b)) => at = b.checked_add(1)?,
            None => return Some(format!("{}/32", Ipv4Addr::from(at))),
        }
    }
    None
}

/// A key the hub made, or the public key it was given.
struct NewKey {
    public: String,
    private: Option<String>,
}

/// `entry` with a peer for `key`, at the next free address.
fn with_client(mut entry: Value, key: &NewKey) -> Result<Value, Error> {
    let Some(protocol) = wireguard(&entry) else {
        return Err(unprocessable("Only a WireGuard listener has clients"));
    };
    if peers(protocol)
        .iter()
        .any(|p| key_of(p).as_ref() == Some(&key.public))
    {
        return Err(unprocessable("The listener has a client with this key"));
    }
    let Some(address) = next_address(protocol) else {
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
/// key; nothing is applied.
pub async fn prepare(
    hub: Hub<'_>,
    entry: Value,
    name: &str,
    public_key: Option<&str>,
) -> Result<Prepared, Error> {
    let name = check_name(name)?;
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
    let entry = with_client(entry, &key)?;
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

/// Names the client `public_key` of a live listener.
pub async fn rename(hub: Hub<'_>, actor: &str, public_key: &str, name: &str) -> Result<(), Error> {
    let name = check_name(name)?;
    let key = canonical_key(public_key).ok_or(Error::NotFound)?;
    let list = list(hub).await?;
    let mut clients = list.listeners.iter().flat_map(|l| &l.clients);
    if !clients.any(|c| c.public_key == key) {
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
    if list.is_empty() {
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

    fn next(addresses: Value, used: &[&str]) -> Option<String> {
        let peers: Vec<Value> = used.iter().map(|a| json!({ "allowed_ips": [a] })).collect();
        let p = json!({ "addresses": addresses, "peers": peers });
        next_address(p.as_object().unwrap())
    }

    #[test]
    fn a_client_gets_the_first_free_address() {
        let at = |s: &str| Some(s.to_owned());
        assert_eq!(next(json!(["10.0.0.1/24"]), &[]), at("10.0.0.2/32"));
        assert_eq!(
            next(json!(["10.0.0.1/24"]), &["10.0.0.2/32", "10.0.0.4/32"]),
            at("10.0.0.3/32")
        );
        // The listener's own address needn't be the first.
        assert_eq!(next(json!(["10.0.0.254/24"]), &[]), at("10.0.0.1/32"));
        // A client with a whole range.
        assert_eq!(
            next(json!(["10.0.0.1/24"]), &["10.0.0.0/25"]),
            at("10.0.0.128/32")
        );
        assert_eq!(
            next(json!(["fd00::1/64", "10.0.0.1/24"]), &["fd00::2/128"]),
            at("10.0.0.2/32")
        );
    }

    #[test]
    fn a_full_or_missing_network_has_none() {
        assert_eq!(next(json!(["10.0.0.1/30"]), &["10.0.0.2/32"]), None);
        assert_eq!(next(json!(["10.0.0.1/32"]), &[]), None);
        assert_eq!(next(json!(["fd00::1/64"]), &[]), None);
        assert_eq!(next(json!(["10.0.0.1/24"]), &["0.0.0.0/0"]), None);
        assert_eq!(next(json!([]), &[]), None);
    }

    #[test]
    fn names_are_checked() {
        assert_eq!(check_name("  phone ").unwrap(), "phone");
        for bad in ["", "   ", "a\nb", &"x".repeat(65)] {
            assert!(check_name(bad).is_err(), "{bad:?}");
        }
    }
}
