//! Cookie sign-in: login/logout/me/password, the `Session` extractor, the
//! per-IP login rate limiter and the same-origin guard for mutating requests.

use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, SocketAddr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::Json;
use axum::body::HttpBody as _;
use axum::extract::rejection::JsonRejection;
use axum::extract::{ConnectInfo, FromRequestParts, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;

use super::AppState;
use super::forwarded::OverHttps;
use super::openapi::ErrorBody;
use crate::accounts;
use crate::error::ApiError;
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

pub const COOKIE_NAME: &str = "signalbox_session";
const MAX_FAILURES: usize = 5;
const WINDOW: Duration = Duration::from_secs(15 * 60);
const MIN_PASSWORD_CHARS: usize = 12;
/// How much of a submitted username the login audit keeps.
const MAX_AUDIT_USERNAME_CHARS: usize = 64;

/// In-memory sliding-window limiter: 5 failures per IP per 15 minutes.
#[derive(Default)]
pub struct LoginLimiter {
    failures: Mutex<HashMap<IpAddr, VecDeque<Instant>>>,
}

impl LoginLimiter {
    fn prune(q: &mut VecDeque<Instant>, now: Instant) {
        while q.front().is_some_and(|t| now.duration_since(*t) >= WINDOW) {
            q.pop_front();
        }
    }

    /// Atomically reserve an attempt: records it when under the limit; when
    /// limited, records nothing and errs with how long until there's room. The
    /// entry stays on a wrong password; success calls `clear`.
    pub fn try_acquire(&self, ip: IpAddr, now: Instant) -> Result<(), Duration> {
        let mut map = self.failures.lock().unwrap_or_else(|e| e.into_inner());
        let q = map.entry(ip).or_default();
        Self::prune(q, now);
        if q.len() >= MAX_FAILURES {
            let oldest = q.front().copied().unwrap_or(now);
            return Err(WINDOW.saturating_sub(now.duration_since(oldest)));
        }
        q.push_back(now);
        Ok(())
    }

    /// Forget one IP's failures (after a successful sign-in).
    pub fn clear(&self, ip: IpAddr) {
        let mut map = self.failures.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&ip);
    }
}

fn limited(wait: Duration) -> ApiError {
    ApiError::TooManyRequests(wait.as_secs().max(1))
}

fn token_from_headers(headers: &HeaderMap) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .find(|(k, _)| *k == COOKIE_NAME)
        .map(|(_, v)| v.to_string())
        .filter(|v| !v.is_empty())
}

/// A signed-in account, resolved from the session cookie.
#[derive(Debug, Clone)]
pub struct Session {
    pub account_id: i64,
    pub username: String,
    pub raw_token: String,
}

impl FromRequestParts<AppState> for Session {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        // A token request never falls back to the cookie (spec 30).
        if parts.headers.contains_key(header::AUTHORIZATION) {
            return Err(ApiError::Forbidden(
                "This needs a signed-in session, not an API token".into(),
            ));
        }
        let raw_token = token_from_headers(&parts.headers).ok_or(ApiError::Unauthorized)?;
        let (account_id, username) =
            accounts::session_account(&state.db, &raw_token, accounts::now_secs())
                .await?
                .ok_or(ApiError::Unauthorized)?;
        Ok(Session {
            account_id,
            username,
            raw_token,
        })
    }
}

fn cookie(state: &AppState, https: OverHttps, value: &str, max_age: u64) -> HeaderValue {
    let mut c = format!(
        "{COOKIE_NAME}={value}; HttpOnly; SameSite=Strict; Path=/{}/; Max-Age={max_age}",
        state.config.panel_path
    );
    if https.0 {
        c.push_str("; Secure");
    }
    HeaderValue::from_str(&c).expect("cookie is ascii")
}

/// The first `max` characters of `s` (never splitting a character).
fn truncate_chars(s: &str, max: usize) -> &str {
    s.char_indices().nth(max).map_or(s, |(i, _)| &s[..i])
}

fn json_body<T>(r: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    r.map(|Json(v)| v)
        .map_err(|_| ApiError::BadRequest("Invalid request body".into()))
}

#[derive(Deserialize, utoipa::ToSchema)]
struct LoginBody {
    username: String,
    password: String,
}

#[utoipa::path(
    post,
    path = "/auth/login",
    tag = "auth",
    request_body = LoginBody,
    responses(
        (status = 204, description = "Signed in; the session cookie is set"),
        (status = 401, description = "Wrong username or password", body = ErrorBody),
        (status = 429, description = "Too many attempts from this address", body = ErrorBody)
    ),
    security(())
)]
async fn login(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    https: OverHttps,
    body: Result<Json<LoginBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let body = json_body(body)?;
    let ip = peer.ip();
    state
        .login_limiter
        .try_acquire(ip, Instant::now())
        .map_err(limited)?;
    let now = accounts::now_secs();
    let verified = accounts::verify_login(&state.db, &body.username, &body.password).await?;
    // The session is only created if the password is still the one just
    // verified: a change or reset committing in between makes this a failure.
    let token = match verified {
        Some(v) => accounts::create_session_if_unchanged(&state.db, &v, now).await?,
        None => None,
    };
    // Whatever was typed is stored, so only a bounded prefix of it.
    let actor = truncate_chars(&body.username, MAX_AUDIT_USERNAME_CHARS);
    let Some(token) = token else {
        accounts::audit(&state.db, actor, "login_failed", &ip.to_string(), now).await?;
        return Err(ApiError::WrongCredentials(
            "Wrong username or password".into(),
        ));
    };
    state.login_limiter.clear(ip);
    accounts::audit(&state.db, actor, "login", &ip.to_string(), now).await?;
    Ok((
        StatusCode::NO_CONTENT,
        [(
            header::SET_COOKIE,
            cookie(&state, https, &token, accounts::SESSION_TTL_SECS as u64),
        )],
    )
        .into_response())
}

#[utoipa::path(
    post,
    path = "/auth/logout",
    tag = "auth",
    responses(
        (status = 204, description = "Signed out; the cookie is cleared")
    ),
    security(())
)]
async fn logout(
    State(state): State<AppState>,
    https: OverHttps,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if let Some(token) = token_from_headers(&headers) {
        accounts::delete_session(&state.db, &token).await?;
    }
    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, cookie(&state, https, "", 0))],
    )
        .into_response())
}

/// Whether this browser is signed in, as a 200 either way: the panel asks on
/// every load, and a 401 would sit in the browser's console as an error.
#[derive(serde::Serialize, utoipa::ToSchema)]
struct SessionState {
    /// The signed-in account; null when the cookie names no live session.
    #[schema(required = true)]
    username: Option<String>,
}

#[utoipa::path(
    get,
    path = "/auth/session",
    tag = "auth",
    responses(
        (status = 200, description = "The signed-in account, or null", body = SessionState)
    ),
    security(())
)]
async fn session_state(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let username = match token_from_headers(&headers) {
        Some(token) => accounts::session_account(&state.db, &token, accounts::now_secs())
            .await?
            .map(|(_, name)| name),
        None => None,
    };
    let mut res = Json(SessionState { username }).into_response();
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(res)
}

#[utoipa::path(
    get,
    path = "/auth/me",
    tag = "auth",
    responses(
        (status = 200, description = "The signed-in account", body = MeBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody)
    ),
    security(("session" = []))
)]
async fn me(session: Session) -> Json<MeBody> {
    Json(MeBody {
        username: session.username,
    })
}

#[derive(serde::Serialize, utoipa::ToSchema)]
struct MeBody {
    username: String,
}

#[derive(Deserialize, utoipa::ToSchema)]
struct PasswordBody {
    current: String,
    new: String,
}

#[utoipa::path(
    post,
    path = "/auth/password",
    tag = "auth",
    request_body = PasswordBody,
    responses(
        (status = 204, description = "Changed; other sessions are signed out"),
        (status = 400, description = "The new password is too short", body = ErrorBody),
        (status = 401, description = "Not signed in, or a bad token", body = ErrorBody), (status = 403, description = "The token's scope doesn't allow it, or a cross-origin request", body = ErrorBody),
        (status = 429, description = "Too many wrong passwords from this address", body = ErrorBody)
    ),
    security(("session" = []))
)]
async fn change_password(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    session: Session,
    body: Result<Json<PasswordBody>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let body = json_body(body)?;
    // Wrong current passwords count against the same per-IP limit as logins.
    let ip = peer.ip();
    state
        .login_limiter
        .try_acquire(ip, Instant::now())
        .map_err(limited)?;
    let Some(login) = accounts::verify_login(&state.db, &session.username, &body.current).await?
    else {
        accounts::audit(
            &state.db,
            &session.username,
            "password_change_failed",
            &ip.to_string(),
            accounts::now_secs(),
        )
        .await?;
        return Err(ApiError::WrongCredentials(
            "Current password is wrong".into(),
        ));
    };
    state.login_limiter.clear(ip);
    if body.new.chars().count() < MIN_PASSWORD_CHARS {
        return Err(ApiError::BadRequest(format!(
            "New password must be at least {MIN_PASSWORD_CHARS} characters"
        )));
    }
    // Another session changed the password (ending this one) after we
    // verified it: report this session as signed out.
    if !accounts::change_password_if_unchanged(&state.db, &login, &body.new, &session.raw_token)
        .await?
    {
        return Err(ApiError::Unauthorized);
    }
    accounts::audit(
        &state.db,
        &session.username,
        "password_changed",
        "",
        accounts::now_secs(),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(login))
        .routes(routes!(logout))
        .routes(routes!(me))
        .routes(routes!(session_state))
        .routes(routes!(change_password))
}

/// Lowercase host[:port] with default ports (80/443) dropped.
fn normalize_authority(a: &str) -> String {
    let a = a.trim().to_ascii_lowercase();
    a.strip_suffix(":80")
        .or_else(|| a.strip_suffix(":443"))
        .map(str::to_string)
        .unwrap_or(a)
}

pub(super) fn origin_matches_host(origin: &str, host: Option<&str>) -> bool {
    let Some(host) = host else { return false };
    let Some((_, authority)) = origin.split_once("://") else {
        return false; // "null" and garbage
    };
    let authority = authority.split('/').next().unwrap_or("");
    !authority.is_empty() && normalize_authority(authority) == normalize_authority(host)
}

/// Whether the request carries a body. HTTP/1 announces one in its headers;
/// an HTTP/2 body may come without Content-Length, so the body itself counts
/// too unless it is known to be empty.
fn has_body(req: &Request) -> bool {
    let h = req.headers();
    if h.contains_key(header::TRANSFER_ENCODING)
        || h.get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse::<u64>().ok())
            .is_some_and(|n| n > 0)
    {
        return true;
    }
    let body = req.body();
    !body.is_end_stream() && body.size_hint().upper() != Some(0)
}

/// A browser's `Sec-Fetch-Site: cross-site`. Absent (older browsers, curl) or
/// any other value leaves the decision to the Origin check.
fn is_cross_site(headers: &HeaderMap) -> bool {
    headers
        .get("sec-fetch-site")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("cross-site"))
}

fn is_json(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|m| m.trim().eq_ignore_ascii_case("application/json"))
}

/// CSRF defence in depth (on top of SameSite=Strict): mutating requests under
/// `/<p>/api/` must be same-origin (an Origin, when sent, matching the host,
/// and no `Sec-Fetch-Site: cross-site`) and, when they carry a body, be JSON.
pub async fn same_origin_guard(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let api_prefix = format!("/{}/api/", state.config.panel_path);
    let mutating = !matches!(*req.method(), Method::GET | Method::HEAD);
    if mutating && req.uri().path().starts_with(&api_prefix) {
        let h = req.headers();
        // HTTP/2 carries the host as :authority (exposed via the URI), not Host.
        let uri_authority = req.uri().authority().map(|a| a.as_str());
        let host = uri_authority.or_else(|| h.get(header::HOST).and_then(|v| v.to_str().ok()));
        let origin_bad = h
            .get(header::ORIGIN)
            .is_some_and(|o| !o.to_str().is_ok_and(|o| origin_matches_host(o, host)));
        if origin_bad || is_cross_site(h) || (has_body(&req) && !is_json(h)) {
            return ApiError::Forbidden("Cross-origin request refused".into()).into_response();
        }
    }
    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limiter_blocks_after_five_and_ages_out() {
        let l = LoginLimiter::default();
        let ip: IpAddr = "10.0.0.1".parse().unwrap();
        let t0 = Instant::now();
        for i in 0..5 {
            assert!(l.try_acquire(ip, t0 + Duration::from_secs(i * 60)).is_ok());
        }
        assert!(l.try_acquire(ip, t0 + Duration::from_secs(600)).is_err());
        assert_eq!(
            l.try_acquire(ip, t0 + Duration::from_secs(600)),
            Err(WINDOW - Duration::from_secs(600))
        );
        // The oldest attempt ages out at t0 + 15 min, freeing one slot.
        assert!(
            l.try_acquire(ip, t0 + WINDOW - Duration::from_secs(1))
                .is_err()
        );
        assert!(l.try_acquire(ip, t0 + WINDOW).is_ok());
        assert!(l.try_acquire(ip, t0 + WINDOW).is_err());
        assert!(l.try_acquire("10.0.0.2".parse().unwrap(), t0).is_ok());
        // A success clears the IP.
        l.clear(ip);
        assert!(l.try_acquire(ip, t0 + WINDOW).is_ok());
    }

    #[test]
    fn truncate_keeps_whole_characters() {
        assert_eq!(truncate_chars("admin", 64), "admin");
        assert_eq!(truncate_chars("ééé", 2), "éé");
        assert_eq!(truncate_chars("", 3), "");
    }
}
