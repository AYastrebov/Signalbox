//! API tokens (spec 30): named, shown once, stored as a SHA-256 hash, read
//! or admin. A token is `shp_` and 32 random bytes in unpadded base64url; the
//! prefix makes a leaked one recognisable. 256 random bits need no KDF, and
//! the lookup is by hash, so there is nothing to compare in a loop.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::accounts::random_bytes;
use crate::db::Db;

pub const PREFIX: &str = "shp_";

/// The scope encoding this build writes and understands. A row with any
/// other version is refused, never read as some scope: a later build that
/// adds a scope can't have its tokens widened by an older one.
pub const SCOPE_VERSION: i64 = 1;

/// How often a token's `last_used_at` is written, at most.
const TOUCH_EVERY_SECS: i64 = 60;

const MAX_NAME_CHARS: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    /// Reads, with the routes that hand out credentials refused.
    Read,
    /// What a signed-in session can do, but managing tokens and the password.
    Admin,
}

impl Scope {
    pub fn as_str(self) -> &'static str {
        match self {
            Scope::Read => "read",
            Scope::Admin => "admin",
        }
    }

    fn parse(s: &str) -> Option<Scope> {
        match s {
            "read" => Some(Scope::Read),
            "admin" => Some(Scope::Admin),
            _ => None,
        }
    }
}

/// A token as listed: never the token or its hash.
#[derive(Debug, Clone, Serialize, utoipa::ToSchema)]
pub struct TokenRow {
    pub id: i64,
    pub name: String,
    pub scope: Scope,
    pub created_at: i64,
    #[schema(required = true)]
    pub last_used_at: Option<i64>,
}

/// The token a request presented.
#[derive(Debug, Clone)]
pub struct TokenAuth {
    pub id: i64,
    pub name: String,
    pub scope: Scope,
}

#[derive(Debug, PartialEq, Eq)]
pub enum CreateError {
    BadName(&'static str),
    Duplicate,
}

impl std::fmt::Display for CreateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CreateError::BadName(why) => f.write_str(why),
            CreateError::Duplicate => f.write_str("A token with that name exists"),
        }
    }
}

/// What a presented token turned out to be.
#[derive(Debug)]
pub enum Lookup {
    Found(TokenAuth),
    /// Not a token of this hub (or revoked).
    Unknown,
    /// A token whose scope this build doesn't know (written by a newer one).
    UnknownScope,
}

fn hash(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

fn generate() -> String {
    format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(random_bytes(32)))
}

/// The name, trimmed, or why it can't be one.
pub fn check_name(name: &str) -> Result<String, CreateError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(CreateError::BadName("Give the token a name"));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(CreateError::BadName(
            "The name is longer than 64 characters",
        ));
    }
    if name.chars().any(char::is_control) {
        return Err(CreateError::BadName("The name holds a control character"));
    }
    Ok(name.to_owned())
}

/// A new token: the plaintext, shown once, and its row.
pub async fn create(
    db: &Db,
    name: &str,
    scope: Scope,
    now: i64,
) -> anyhow::Result<Result<(String, TokenRow), CreateError>> {
    let name = match check_name(name) {
        Ok(n) => n,
        Err(e) => return Ok(Err(e)),
    };
    let token = generate();
    let h = hash(&token);
    let n = name.clone();
    let inserted = db
        .call(move |conn| {
            conn.execute(
                "INSERT INTO api_tokens (name, token_hash, scope, scope_version, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(name) DO NOTHING",
                params![n, h, scope.as_str(), SCOPE_VERSION, now],
            )?;
            Ok(conn.changes() == 1).map(|ok| ok.then(|| conn.last_insert_rowid()))
        })
        .await?;
    Ok(match inserted {
        Some(id) => Ok((
            token,
            TokenRow {
                id,
                name,
                scope,
                created_at: now,
                last_used_at: None,
            },
        )),
        None => Err(CreateError::Duplicate),
    })
}

/// Every token this build can read, oldest first. A row with a scope it
/// doesn't know is listed as read, the narrowest, so it can be revoked.
pub async fn list(db: &Db) -> anyhow::Result<Vec<TokenRow>> {
    db.call(|conn| {
        let mut st = conn.prepare(
            "SELECT id, name, scope, scope_version, created_at, last_used_at \
             FROM api_tokens ORDER BY id",
        )?;
        let rows = st.query_map([], |r| {
            let scope: String = r.get(2)?;
            let version: i64 = r.get(3)?;
            Ok(TokenRow {
                id: r.get(0)?,
                name: r.get(1)?,
                scope: Scope::parse(&scope)
                    .filter(|_| version == SCOPE_VERSION)
                    .unwrap_or(Scope::Read),
                created_at: r.get(4)?,
                last_used_at: r.get(5)?,
            })
        })?;
        rows.collect()
    })
    .await
}

/// Deletes a token; its name if there was one.
pub async fn revoke(db: &Db, id: i64) -> anyhow::Result<Option<String>> {
    db.call(move |conn| {
        conn.query_row(
            "DELETE FROM api_tokens WHERE id = ?1 RETURNING name",
            [id],
            |r| r.get(0),
        )
        .optional()
    })
    .await
}

/// The token a request presented, its `last_used_at` written when it is
/// older than a minute.
pub async fn lookup(db: &Db, token: &str, now: i64) -> anyhow::Result<Lookup> {
    if !token.starts_with(PREFIX) {
        return Ok(Lookup::Unknown);
    }
    let h = hash(token);
    let row = db
        .call(move |conn| {
            let row = conn
                .query_row(
                    "SELECT id, name, scope, scope_version FROM api_tokens WHERE token_hash = ?1",
                    [&h],
                    |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, i64>(3)?,
                        ))
                    },
                )
                .optional()?;
            if let Some((id, ..)) = &row {
                conn.execute(
                    "UPDATE api_tokens SET last_used_at = ?2 WHERE id = ?1 \
                     AND (last_used_at IS NULL OR last_used_at <= ?2 - ?3)",
                    params![id, now, TOUCH_EVERY_SECS],
                )?;
            }
            Ok(row)
        })
        .await?;
    Ok(match row {
        None => Lookup::Unknown,
        Some((id, name, scope, version)) => match Scope::parse(&scope) {
            Some(scope) if version == SCOPE_VERSION => Lookup::Found(TokenAuth { id, name, scope }),
            _ => Lookup::UnknownScope,
        },
    })
}

/// Whether token `id` still exists (an open stream re-checks this).
pub async fn exists(db: &Db, id: i64) -> anyhow::Result<bool> {
    db.call(move |conn| {
        conn.query_row("SELECT 1 FROM api_tokens WHERE id = ?1", [id], |_| Ok(()))
            .optional()
            .map(|r| r.is_some())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn db() -> (tempfile::TempDir, Db) {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(&dir.path().join("admin.db")).unwrap();
        (dir, db)
    }

    #[tokio::test]
    async fn a_token_is_found_by_itself_and_listed_without_it() {
        let (_d, db) = db().await;
        let (token, row) = create(&db, " ci ", Scope::Read, 100)
            .await
            .unwrap()
            .unwrap();
        assert!(token.starts_with(PREFIX) && token.len() == 47, "{token}");
        assert_eq!(row.name, "ci");
        let Lookup::Found(auth) = lookup(&db, &token, 200).await.unwrap() else {
            panic!("not found")
        };
        assert_eq!((auth.id, auth.scope), (row.id, Scope::Read));
        let listed = list(&db).await.unwrap();
        assert_eq!(listed[0].last_used_at, Some(200));
        let json = serde_json::to_string(&listed).unwrap();
        assert!(!json.contains(&token[PREFIX.len()..]), "{json}");
        assert!(matches!(
            lookup(&db, "shp_nope", 200).await.unwrap(),
            Lookup::Unknown
        ));
        assert!(matches!(
            lookup(&db, &token[PREFIX.len()..], 200).await.unwrap(),
            Lookup::Unknown
        ));
    }

    #[tokio::test]
    async fn last_used_is_written_at_most_once_a_minute() {
        let (_d, db) = db().await;
        let (token, _) = create(&db, "a", Scope::Admin, 0).await.unwrap().unwrap();
        lookup(&db, &token, 1000).await.unwrap();
        lookup(&db, &token, 1030).await.unwrap();
        assert_eq!(list(&db).await.unwrap()[0].last_used_at, Some(1000));
        lookup(&db, &token, 1060).await.unwrap();
        assert_eq!(list(&db).await.unwrap()[0].last_used_at, Some(1060));
    }

    #[tokio::test]
    async fn names_are_checked_and_unique() {
        let (_d, db) = db().await;
        create(&db, "a", Scope::Read, 0).await.unwrap().unwrap();
        assert_eq!(
            create(&db, "a", Scope::Admin, 0)
                .await
                .unwrap()
                .unwrap_err(),
            CreateError::Duplicate
        );
        for bad in ["", "  ", "a\nb", &"x".repeat(65)] {
            assert!(matches!(
                create(&db, bad, Scope::Read, 0).await.unwrap(),
                Err(CreateError::BadName(_))
            ));
        }
    }

    #[tokio::test]
    async fn a_scope_this_build_does_not_know_is_refused_not_widened() {
        let (_d, db) = db().await;
        let (token, row) = create(&db, "a", Scope::Admin, 0).await.unwrap().unwrap();
        db.call(move |c| {
            c.execute(
                "UPDATE api_tokens SET scope_version = 2 WHERE id = ?1",
                [row.id],
            )
        })
        .await
        .unwrap();
        assert!(matches!(
            lookup(&db, &token, 0).await.unwrap(),
            Lookup::UnknownScope
        ));
        assert_eq!(list(&db).await.unwrap()[0].scope, Scope::Read);
    }

    #[tokio::test]
    async fn revoking_forgets_the_token() {
        let (_d, db) = db().await;
        let (token, row) = create(&db, "a", Scope::Read, 0).await.unwrap().unwrap();
        assert_eq!(revoke(&db, row.id).await.unwrap().as_deref(), Some("a"));
        assert_eq!(revoke(&db, row.id).await.unwrap(), None);
        assert!(!exists(&db, row.id).await.unwrap());
        assert!(matches!(
            lookup(&db, &token, 0).await.unwrap(),
            Lookup::Unknown
        ));
    }
}
