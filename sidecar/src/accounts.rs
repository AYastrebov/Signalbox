//! Admin accounts, sessions and the audit log.

use std::sync::OnceLock;

use anyhow::{Context, anyhow};
use argon2::password_hash::phc::PasswordHash;
use argon2::{Argon2, PasswordHasher, PasswordVerifier};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rand::TryRng;
use rand::rngs::SysRng;
use rusqlite::{OptionalExtension, params};
use sha2::{Digest, Sha256};

use crate::db::Db;

/// Absolute session lifetime: 7 days.
pub const SESSION_TTL_SECS: i64 = 604_800;

const ALNUM: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/// `n` bytes from the operating system RNG.
pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut buf = vec![0u8; n];
    SysRng
        .try_fill_bytes(&mut buf)
        .expect("operating system RNG failed");
    buf
}

/// `len` characters drawn uniformly from `alphabet` (rejection sampling, no modulo bias).
pub fn random_string(alphabet: &[u8], len: usize) -> String {
    let limit = 256 - (256 % alphabet.len());
    let mut out = String::with_capacity(len);
    while out.len() < len {
        for b in random_bytes(len * 2) {
            if (b as usize) < limit && out.len() < len {
                out.push(alphabet[b as usize % alphabet.len()] as char);
            }
        }
    }
    out
}

/// A fresh 20-character `[A-Za-z0-9]` password.
pub fn generate_password() -> String {
    random_string(ALNUM, 20)
}

fn hash_password(password: &str) -> anyhow::Result<String> {
    let hash: PasswordHash = Argon2::default()
        .hash_password(password.as_bytes())
        .map_err(|e| anyhow!("hashing password: {e}"))?;
    Ok(hash.to_string())
}

fn check_password(password: &str, stored: &str) -> bool {
    match stored.parse::<PasswordHash>() {
        Ok(parsed) => Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok(),
        Err(_) => false,
    }
}

static DUMMY_HASH: OnceLock<String> = OnceLock::new();

/// A valid hash of a random password, verified against when the user is
/// missing so that login takes the same time either way.
fn dummy_hash() -> &'static str {
    DUMMY_HASH.get_or_init(|| hash_password(&generate_password()).expect("hashing dummy password"))
}

/// Build the dummy hash now (it is slow, so on a blocking thread), so the
/// first sign-in with an unknown username isn't slower than one with a
/// known username.
pub fn warm_dummy_hash() {
    dummy_hash();
}

fn token_hash(raw: &str) -> Vec<u8> {
    Sha256::digest(raw.as_bytes()).to_vec()
}

pub async fn create_account(db: &Db, username: &str, password: &str) -> anyhow::Result<i64> {
    let hash = hash_blocking(password).await?;
    let username = username.to_owned();
    let name = username.clone();
    let id = db
        .call(move |conn| {
            let now = now_secs();
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM accounts WHERE username = ?1)",
                [&username],
                |r| r.get(0),
            )?;
            if exists {
                return Ok(None);
            }
            conn.execute(
                "INSERT INTO accounts (username, password_hash, created_at, updated_at) \
                 VALUES (?1, ?2, ?3, ?3)",
                params![username, hash, now],
            )?;
            Ok(Some(conn.last_insert_rowid()))
        })
        .await?;
    id.ok_or_else(|| anyhow!("account {name} already exists"))
}

/// Sets the password and ends all of the account's sessions.
pub async fn set_password(db: &Db, account_id: i64, password: &str) -> anyhow::Result<()> {
    let hash = hash_blocking(password).await?;
    let changed = db
        .call(move |conn| {
            let tx = conn.transaction()?;
            let n = tx.execute(
                "UPDATE accounts SET password_hash = ?1, updated_at = ?2 WHERE id = ?3",
                params![hash, now_secs(), account_id],
            )?;
            tx.execute("DELETE FROM sessions WHERE account_id = ?1", [account_id])?;
            tx.commit()?;
            Ok(n)
        })
        .await?;
    if changed == 0 {
        return Err(anyhow!("no such account"));
    }
    Ok(())
}

/// Changes the password from a verified login, keeping only the session for
/// `keep_raw_token`. Compare-and-swap: nothing changes (`Ok(false)`) when the
/// password is no longer the one `login` matched or that session has ended,
/// so of two concurrent changes from different sessions only the first wins.
pub async fn change_password_if_unchanged(
    db: &Db,
    login: &VerifiedLogin,
    new_password: &str,
    keep_raw_token: &str,
) -> anyhow::Result<bool> {
    let hash = hash_blocking(new_password).await?;
    let (id, expected) = (login.account_id, login.password_hash.clone());
    let keep = token_hash(keep_raw_token);
    db.call(move |conn| {
        let tx = conn.transaction()?;
        let n = tx.execute(
            "UPDATE accounts SET password_hash = ?1, updated_at = ?2 \
             WHERE id = ?3 AND password_hash = ?4 AND EXISTS \
             (SELECT 1 FROM sessions WHERE account_id = ?3 AND token_hash = ?5)",
            params![hash, now_secs(), id, expected, keep],
        )?;
        if n == 1 {
            tx.execute(
                "DELETE FROM sessions WHERE account_id = ?1 AND token_hash IS NOT ?2",
                params![id, keep],
            )?;
        }
        tx.commit()?;
        Ok(n == 1)
    })
    .await
}

/// Credentials that checked out, pinned to the password hash they matched so a
/// session is only minted while that password is still current.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedLogin {
    pub account_id: i64,
    password_hash: String,
}

/// Returns the account (and the hash it matched) when the credentials are right.
pub async fn verify_login(
    db: &Db,
    username: &str,
    password: &str,
) -> anyhow::Result<Option<VerifiedLogin>> {
    let name = username.to_owned();
    let row: Option<(i64, String)> = db
        .call(move |conn| {
            conn.query_row(
                "SELECT id, password_hash FROM accounts WHERE username = ?1",
                [&name],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
        })
        .await?;
    let password = password.to_owned();
    tokio::task::spawn_blocking(move || match row {
        Some((account_id, stored)) => check_password(&password, &stored).then_some(VerifiedLogin {
            account_id,
            password_hash: stored,
        }),
        None => {
            check_password(&password, dummy_hash());
            None
        }
    })
    .await
    .context("password check failed")
}

/// Creates a session and returns the raw token; only its SHA-256 is stored.
pub async fn create_session(db: &Db, account_id: i64, now: i64) -> anyhow::Result<String> {
    let raw = URL_SAFE_NO_PAD.encode(random_bytes(32));
    let hash = token_hash(&raw);
    db.call(move |conn| {
        conn.execute(
            "INSERT INTO sessions (token_hash, account_id, created_at, expires_at) \
             VALUES (?1, ?2, ?3, ?4)",
            params![hash, account_id, now, now + SESSION_TTL_SECS],
        )
    })
    .await?;
    Ok(raw)
}

/// Creates a session for a verified login, atomically and only if the
/// account's password is still the one that was verified. `None` when a
/// password change or reset committed in between.
pub async fn create_session_if_unchanged(
    db: &Db,
    login: &VerifiedLogin,
    now: i64,
) -> anyhow::Result<Option<String>> {
    let raw = URL_SAFE_NO_PAD.encode(random_bytes(32));
    let hash = token_hash(&raw);
    let (id, pw) = (login.account_id, login.password_hash.clone());
    let n = db
        .call(move |conn| {
            conn.execute(
                "INSERT INTO sessions (token_hash, account_id, created_at, expires_at) \
                 SELECT ?1, id, ?3, ?4 FROM accounts WHERE id = ?2 AND password_hash = ?5",
                params![hash, id, now, now + SESSION_TTL_SECS, pw],
            )
        })
        .await?;
    Ok((n == 1).then_some(raw))
}

/// (account id, username) for a live session.
pub async fn session_account(
    db: &Db,
    raw_token: &str,
    now: i64,
) -> anyhow::Result<Option<(i64, String)>> {
    let hash = token_hash(raw_token);
    db.call(move |conn| {
        conn.query_row(
            "SELECT a.id, a.username FROM sessions s JOIN accounts a ON a.id = s.account_id \
             WHERE s.token_hash = ?1 AND s.expires_at > ?2",
            params![hash, now],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
    })
    .await
}

pub async fn delete_session(db: &Db, raw_token: &str) -> anyhow::Result<()> {
    let hash = token_hash(raw_token);
    db.call(move |conn| conn.execute("DELETE FROM sessions WHERE token_hash = ?1", [hash]))
        .await?;
    Ok(())
}

pub async fn delete_other_sessions(
    db: &Db,
    account_id: i64,
    keep_raw_token: &str,
) -> anyhow::Result<()> {
    let keep = token_hash(keep_raw_token);
    db.call(move |conn| {
        conn.execute(
            "DELETE FROM sessions WHERE account_id = ?1 AND token_hash != ?2",
            params![account_id, keep],
        )
    })
    .await?;
    Ok(())
}

pub async fn audit(
    db: &Db,
    actor: &str,
    action: &str,
    detail: &str,
    now: i64,
) -> anyhow::Result<()> {
    let (actor, action, detail) = (actor.to_owned(), action.to_owned(), detail.to_owned());
    db.call(move |conn| {
        conn.execute(
            "INSERT INTO audit_log (at, actor, action, detail) VALUES (?1, ?2, ?3, ?4)",
            params![now, actor, action, detail],
        )
    })
    .await?;
    Ok(())
}

async fn hash_blocking(password: &str) -> anyhow::Result<String> {
    let password = password.to_owned();
    tokio::task::spawn_blocking(move || hash_password(&password))
        .await
        .context("password hashing failed")?
}

pub fn now_secs() -> i64 {
    now_millis() / 1000
}

pub fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn db_with_admin() -> (Db, i64) {
        let db = Db::open_in_memory().unwrap();
        let id = create_account(&db, "admin", "hunter2hunter2")
            .await
            .unwrap();
        (db, id)
    }

    #[tokio::test]
    async fn verify_login_accepts_correct_rejects_wrong() {
        let (db, id) = db_with_admin().await;
        assert_eq!(
            verify_login(&db, "admin", "hunter2hunter2")
                .await
                .unwrap()
                .map(|v| v.account_id),
            Some(id)
        );
        assert_eq!(verify_login(&db, "admin", "nope").await.unwrap(), None);
    }

    #[test]
    fn warming_builds_a_valid_dummy_hash() {
        warm_dummy_hash();
        let hash = DUMMY_HASH.get().expect("built by warm_dummy_hash");
        assert!(hash.parse::<PasswordHash>().is_ok());
        assert!(!check_password("anything", hash));
    }

    #[tokio::test]
    async fn verify_login_unknown_user_returns_none() {
        let (db, _) = db_with_admin().await;
        assert_eq!(
            verify_login(&db, "ghost", "hunter2hunter2").await.unwrap(),
            None
        );
    }

    #[tokio::test]
    async fn duplicate_username_errors() {
        let (db, _) = db_with_admin().await;
        assert!(create_account(&db, "admin", "x").await.is_err());
    }

    #[tokio::test]
    async fn session_expires_after_seven_days() {
        let (db, id) = db_with_admin().await;
        let token = create_session(&db, id, 1000).await.unwrap();
        assert_eq!(
            session_account(&db, &token, 1000).await.unwrap(),
            Some((id, "admin".to_string()))
        );
        assert!(
            session_account(&db, &token, 1000 + 604_800 - 1)
                .await
                .unwrap()
                .is_some()
        );
        // Expired at exactly created + 604800 s, both session kinds.
        assert_eq!(
            session_account(&db, &token, 1000 + 604_800).await.unwrap(),
            None
        );
        let login = verify_login(&db, "admin", "hunter2hunter2")
            .await
            .unwrap()
            .unwrap();
        create_session_if_unchanged(&db, &login, 2000)
            .await
            .unwrap()
            .unwrap();
        let expiries: Vec<(i64, i64)> = db
            .call(|c| {
                let mut st =
                    c.prepare("SELECT created_at, expires_at FROM sessions ORDER BY created_at")?;
                st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
            })
            .await
            .unwrap();
        assert_eq!(expiries, [(1000, 1000 + 604_800), (2000, 2000 + 604_800)]);
        assert_eq!(session_account(&db, "bogus", 1000).await.unwrap(), None);
    }

    #[tokio::test]
    async fn token_is_stored_hashed() {
        let (db, id) = db_with_admin().await;
        let token = create_session(&db, id, 1).await.unwrap();
        let stored: Vec<u8> = db
            .call(|c| c.query_row("SELECT token_hash FROM sessions", [], |r| r.get(0)))
            .await
            .unwrap();
        assert_ne!(stored, token.as_bytes());
        assert_eq!(stored.len(), 32);
    }

    #[tokio::test]
    async fn set_password_ends_all_sessions() {
        let (db, id) = db_with_admin().await;
        let t1 = create_session(&db, id, 1).await.unwrap();
        let t2 = create_session(&db, id, 1).await.unwrap();
        set_password(&db, id, "brand-new-password").await.unwrap();
        assert_eq!(session_account(&db, &t1, 2).await.unwrap(), None);
        assert_eq!(session_account(&db, &t2, 2).await.unwrap(), None);
        assert_eq!(
            verify_login(&db, "admin", "brand-new-password")
                .await
                .unwrap()
                .map(|v| v.account_id),
            Some(id)
        );
        assert_eq!(
            verify_login(&db, "admin", "hunter2hunter2").await.unwrap(),
            None
        );
    }

    #[tokio::test]
    async fn delete_other_sessions_keeps_current() {
        let (db, id) = db_with_admin().await;
        let keep = create_session(&db, id, 1).await.unwrap();
        let other = create_session(&db, id, 1).await.unwrap();
        delete_other_sessions(&db, id, &keep).await.unwrap();
        assert!(session_account(&db, &keep, 2).await.unwrap().is_some());
        assert_eq!(session_account(&db, &other, 2).await.unwrap(), None);
    }

    #[tokio::test]
    async fn change_password_keeps_own_session_ends_others() {
        let (db, id) = db_with_admin().await;
        let now = now_secs();
        let keep = create_session(&db, id, now).await.unwrap();
        let other = create_session(&db, id, now).await.unwrap();
        let login = verify_login(&db, "admin", "hunter2hunter2")
            .await
            .unwrap()
            .unwrap();
        assert!(
            change_password_if_unchanged(&db, &login, "new-pass-123", &keep)
                .await
                .unwrap()
        );
        assert!(session_account(&db, &keep, now).await.unwrap().is_some());
        assert_eq!(session_account(&db, &other, now).await.unwrap(), None);
        assert!(
            verify_login(&db, "admin", "new-pass-123")
                .await
                .unwrap()
                .is_some()
        );
    }

    #[tokio::test]
    async fn concurrent_password_changes_only_first_wins() {
        let (db, id) = db_with_admin().await;
        let now = now_secs();
        let a = create_session(&db, id, now).await.unwrap();
        let b = create_session(&db, id, now).await.unwrap();
        // Both sessions verify the same current password before either writes.
        let la = verify_login(&db, "admin", "hunter2hunter2")
            .await
            .unwrap()
            .unwrap();
        let lb = verify_login(&db, "admin", "hunter2hunter2")
            .await
            .unwrap()
            .unwrap();
        assert!(
            change_password_if_unchanged(&db, &la, "from-a-1234", &a)
                .await
                .unwrap()
        );
        assert!(
            !change_password_if_unchanged(&db, &lb, "from-b-1234", &b)
                .await
                .unwrap()
        );
        assert!(
            verify_login(&db, "admin", "from-a-1234")
                .await
                .unwrap()
                .is_some()
        );
        assert!(
            verify_login(&db, "admin", "from-b-1234")
                .await
                .unwrap()
                .is_none()
        );
        assert!(session_account(&db, &a, now).await.unwrap().is_some());
        assert_eq!(session_account(&db, &b, now).await.unwrap(), None);
    }

    #[tokio::test]
    async fn delete_session_removes_it_and_audit_writes() {
        let (db, id) = db_with_admin().await;
        let t = create_session(&db, id, 1).await.unwrap();
        delete_session(&db, &t).await.unwrap();
        assert_eq!(session_account(&db, &t, 2).await.unwrap(), None);
        audit(&db, "admin", "login", "ip=1.2.3.4", 5).await.unwrap();
        let n: i64 = db
            .call(|c| {
                c.query_row("SELECT COUNT(*) FROM audit_log WHERE at = 5", [], |r| {
                    r.get(0)
                })
            })
            .await
            .unwrap();
        assert_eq!(n, 1);
    }

    async fn session_count(db: &Db) -> i64 {
        db.call(|c| c.query_row("SELECT COUNT(*) FROM sessions", [], |r| r.get(0)))
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn session_from_verified_login_while_password_unchanged() {
        let (db, id) = db_with_admin().await;
        let v = verify_login(&db, "admin", "hunter2hunter2")
            .await
            .unwrap()
            .unwrap();
        let token = create_session_if_unchanged(&db, &v, 1)
            .await
            .unwrap()
            .expect("password unchanged: session created");
        assert_eq!(
            session_account(&db, &token, 2).await.unwrap(),
            Some((id, "admin".to_string()))
        );
    }

    #[tokio::test]
    async fn no_session_when_password_changed_after_verify() {
        let (db, id) = db_with_admin().await;
        let v = verify_login(&db, "admin", "hunter2hunter2")
            .await
            .unwrap()
            .unwrap();
        // A password change commits between the check and the session insert.
        set_password(&db, id, "brand-new-password").await.unwrap();
        assert_eq!(create_session_if_unchanged(&db, &v, 1).await.unwrap(), None);
        assert_eq!(session_count(&db).await, 0);
    }

    #[test]
    fn generate_password_is_20_alnum() {
        let a = generate_password();
        assert_eq!(a.len(), 20);
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric()));
        assert_ne!(a, generate_password());
    }
}
