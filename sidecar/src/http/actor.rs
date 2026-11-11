//! Who is calling (spec 30): a signed-in session or an API token.
//!
//! A request with an `Authorization` header is a token request, judged by
//! that header alone: the cookie is never looked at. Without one, the
//! session cookie decides, as before. Each route says what it needs by the
//! extractor it takes:
//!
//! - [`Reads`]: a session, or any token;
//! - [`ReadsSecrets`]: a session, or an admin token. Routes that hand out
//!   credentials or text that holds them (entries, the config text,
//!   revisions, checks, Share, the generators);
//! - [`Writes`]: a session, or an admin token;
//! - [`Session`](super::Session): a session only (the password, tokens).
//!
//! Failed tokens are throttled per IP, apart from sign-ins. Loopback is
//! exempt: behind a reverse proxy every client is 127.0.0.1, and the
//! throttle would let anyone lock everyone out. The token's 256 bits guard
//! that path.

use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, SocketAddr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::request::Parts;
use axum::http::{HeaderMap, header};

use super::{AppState, Session};
use crate::accounts;
use crate::error::ApiError;
use crate::tokens::{self, Lookup, Scope, TokenAuth};

const MAX_TOKEN_FAILURES: usize = 20;
const TOKEN_WINDOW: Duration = Duration::from_secs(60);
/// How often a token with an unknown scope is logged, at most.
const UNKNOWN_SCOPE_LOG_EVERY: Duration = Duration::from_secs(60);

/// Per-IP sliding window over failed tokens: 20 a minute.
#[derive(Default)]
pub struct TokenLimiter {
    failures: Mutex<HashMap<IpAddr, VecDeque<Instant>>>,
    unknown_scope_logged: Mutex<Option<Instant>>,
}

impl TokenLimiter {
    /// Seconds until `ip` may try again, if it is blocked now.
    pub fn blocked(&self, ip: IpAddr, now: Instant) -> Option<u64> {
        let mut map = self.failures.lock().unwrap_or_else(|e| e.into_inner());
        let q = map.get_mut(&ip)?;
        while q
            .front()
            .is_some_and(|t| now.duration_since(*t) >= TOKEN_WINDOW)
        {
            q.pop_front();
        }
        if q.len() < MAX_TOKEN_FAILURES {
            return None;
        }
        let oldest = *q.front()?;
        let left = TOKEN_WINDOW.saturating_sub(now.duration_since(oldest));
        Some(left.as_secs().max(1))
    }

    pub fn failed(&self, ip: IpAddr, now: Instant) {
        let mut map = self.failures.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(ip).or_default().push_back(now);
    }

    fn log_unknown_scope(&self, name: &str) {
        let mut last = self
            .unknown_scope_logged
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        if last.is_none_or(|t| now.duration_since(t) >= UNKNOWN_SCOPE_LOG_EVERY) {
            *last = Some(now);
            eprintln!("shoes-admin: refused a token whose scope this build doesn't know ({name})");
        }
    }
}

/// The token in the request's `Authorization` header, if it has one.
/// Exactly one header, scheme `Bearer` (any case), a token after it.
pub(super) fn bearer(headers: &HeaderMap) -> Result<Option<String>, ApiError> {
    let mut all = headers.get_all(header::AUTHORIZATION).iter();
    let Some(value) = all.next() else {
        return Ok(None);
    };
    let bad = || ApiError::BadToken("Send one header: Authorization: Bearer <token>".into());
    if all.next().is_some() {
        return Err(bad());
    }
    let value = value.to_str().map_err(|_| bad())?.trim();
    let (scheme, token) = value.split_once(' ').ok_or_else(bad)?;
    let token = token.trim();
    if !scheme.eq_ignore_ascii_case("bearer") || token.is_empty() || token.contains(' ') {
        return Err(bad());
    }
    Ok(Some(token.to_owned()))
}

/// A session or a token, before any scope is required.
#[derive(Debug, Clone)]
pub enum Actor {
    Session(Session),
    Token(TokenAuth),
}

/// What a route needs from its caller.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Need {
    Read,
    ReadSecrets,
    Write,
}

impl Actor {
    pub fn require(&self, need: Need) -> Result<(), ApiError> {
        match self {
            Actor::Session(_) => Ok(()),
            Actor::Token(t) => match (t.scope, need) {
                (Scope::Admin, _) | (Scope::Read, Need::Read) => Ok(()),
                (Scope::Read, _) => Err(ApiError::Forbidden(format!(
                    "The token {} is read-only; this needs an admin token",
                    t.name
                ))),
            },
        }
    }

    /// Whether the caller may read secrets: a session or an admin token. A
    /// read token gets entries, config text and revisions masked.
    pub fn sees_secrets(&self) -> bool {
        match self {
            Actor::Session(_) => true,
            Actor::Token(t) => t.scope == Scope::Admin,
        }
    }

    /// Who the audit log and revisions name: the username, or `token:<name>`.
    pub fn audit_name(&self) -> String {
        match self {
            Actor::Session(s) => s.username.clone(),
            Actor::Token(t) => format!("token:{}", t.name),
        }
    }
}

impl FromRequestParts<AppState> for Actor {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let Some(token) = bearer(&parts.headers)? else {
            return Ok(Actor::Session(
                Session::from_request_parts(parts, state).await?,
            ));
        };
        let ip = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|c| c.0.ip())
            .filter(|ip| !ip.is_loopback());
        let limiter = &state.token_limiter;
        if let Some(wait) = ip.and_then(|ip| limiter.blocked(ip, Instant::now())) {
            return Err(ApiError::Throttled(wait));
        }
        match tokens::lookup(&state.db, &token, accounts::now_secs()).await? {
            Lookup::Found(t) => Ok(Actor::Token(t)),
            Lookup::Unknown => {
                if let Some(ip) = ip {
                    limiter.failed(ip, Instant::now());
                }
                Err(ApiError::BadToken("Invalid API token".into()))
            }
            Lookup::UnknownScope => {
                limiter.log_unknown_scope(&token[..tokens::PREFIX.len().min(token.len())]);
                Err(ApiError::BadToken(
                    "This token was made by a newer shoes-admin; make a new one".into(),
                ))
            }
        }
    }
}

macro_rules! needs {
    ($(#[$doc:meta])* $name:ident, $need:expr) => {
        $(#[$doc])*
        #[derive(Debug, Clone)]
        pub struct $name(pub Actor);

        impl FromRequestParts<AppState> for $name {
            type Rejection = ApiError;

            async fn from_request_parts(
                parts: &mut Parts,
                state: &AppState,
            ) -> Result<Self, Self::Rejection> {
                let actor = Actor::from_request_parts(parts, state).await?;
                actor.require($need)?;
                Ok($name(actor))
            }
        }

        impl std::ops::Deref for $name {
            type Target = Actor;
            fn deref(&self) -> &Actor {
                &self.0
            }
        }
    };
}

needs!(
    /// A caller that may read: a session or any token.
    Reads,
    Need::Read
);
needs!(
    /// A caller that may read credentials: a session or an admin token.
    ReadsSecrets,
    Need::ReadSecrets
);
needs!(
    /// A caller that may change the hub: a session or an admin token.
    Writes,
    Need::Write
);

#[cfg(test)]
mod tests {
    use axum::http::HeaderValue;

    use super::*;

    fn headers(values: &[&str]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for v in values {
            h.append(header::AUTHORIZATION, HeaderValue::from_str(v).unwrap());
        }
        h
    }

    #[test]
    fn one_bearer_header_with_a_token() {
        assert_eq!(bearer(&headers(&[])).unwrap(), None);
        assert_eq!(
            bearer(&headers(&["bEaReR shp_x"])).unwrap().as_deref(),
            Some("shp_x")
        );
        for bad in [
            &["Bearer"][..],
            &["Bearer "],
            &["Basic YTpi"],
            &["Bearer a b"],
            &["Bearer a", "Bearer b"],
        ] {
            assert!(
                matches!(bearer(&headers(bad)), Err(ApiError::BadToken(_))),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn twenty_failures_a_minute_then_a_wait() {
        let l = TokenLimiter::default();
        let ip: IpAddr = "203.0.113.9".parse().unwrap();
        let t0 = Instant::now();
        for _ in 0..MAX_TOKEN_FAILURES {
            assert_eq!(l.blocked(ip, t0), None);
            l.failed(ip, t0);
        }
        assert_eq!(l.blocked(ip, t0 + Duration::from_secs(1)), Some(59));
        assert_eq!(l.blocked(ip, t0 + TOKEN_WINDOW), None);
        assert_eq!(l.blocked("203.0.113.10".parse().unwrap(), t0), None);
    }

    #[test]
    fn a_read_token_reads_and_nothing_more() {
        let t = |scope| {
            Actor::Token(TokenAuth {
                id: 1,
                name: "ci".into(),
                scope,
            })
        };
        let read = t(Scope::Read);
        assert!(read.require(Need::Read).is_ok());
        assert!(matches!(
            read.require(Need::ReadSecrets),
            Err(ApiError::Forbidden(_))
        ));
        assert!(matches!(
            read.require(Need::Write),
            Err(ApiError::Forbidden(_))
        ));
        let admin = t(Scope::Admin);
        assert!(admin.require(Need::Write).is_ok());
        assert_eq!(admin.audit_name(), "token:ci");
    }
}
