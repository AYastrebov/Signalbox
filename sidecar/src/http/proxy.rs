//! `ANY /api/v1/hosts/local/controller/{*path}`: the shoes controller proxy.
//!
//! The browser talks to the sidecar with its session cookie; the sidecar talks
//! to shoes with `Authorization: Bearer <controller_secret>`. Nothing else from
//! the browser crosses over: shoes refuses any `Origin` outside its
//! `cors_origins`, and the cookie and any client token must never reach it.

use std::future::Future;
use std::time::Duration;

use axum::body::Body;
use axum::body::HttpBody as _;
use axum::extract::ws::rejection::WebSocketUpgradeRejection;
use axum::extract::ws::{self, CloseFrame, WebSocket, WebSocketUpgrade};
use axum::extract::{OriginalUri, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use http_body_util::{BodyExt, LengthLimitError, Limited};
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;
use tokio_tungstenite::tungstenite;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

use super::{AppState, Session, auth};
use crate::accounts;
use crate::db::Db;
use crate::error::ApiError;

/// Shared HTTP client for the controller, with the proxy's timing.
#[derive(Clone)]
pub struct HttpClient {
    client: Client<HttpConnector, Body>,
    response_timeout: Duration,
}

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// How long a REST request waits for the controller's response headers.
/// The body is not timed: /logs, /connections and /traffic stream for as
/// long as the browser keeps them open.
pub const RESPONSE_TIMEOUT: Duration = Duration::from_secs(30);
const TIMED_OUT: &str = "shoes controller did not answer in time";
/// Same cap shoes' controller applies to request bodies.
const MAX_BODY: usize = 64 * 1024;
const UNREACHABLE: &str = "shoes controller unreachable";
/// How long to wait for a close handshake before dropping the sockets.
const CLOSE_GRACE: Duration = Duration::from_secs(2);
/// WebSocket close code for a relay ended by sign-out / expiry (policy violation).
const SESSION_ENDED_CODE: u16 = 1008;
const SESSION_ENDED: &str = "session ended";

/// Build the controller client: 5 s to connect, [`RESPONSE_TIMEOUT`] for
/// the response headers, and no overall timeout so streaming responses can
/// stay open.
pub fn controller_client() -> HttpClient {
    controller_client_with(RESPONSE_TIMEOUT)
}

/// [`controller_client`] with another response-header timeout (tests).
pub fn controller_client_with(response_timeout: Duration) -> HttpClient {
    let mut connector = HttpConnector::new();
    connector.set_connect_timeout(Some(CONNECT_TIMEOUT));
    HttpClient {
        client: Client::builder(TokioExecutor::new()).build(connector),
        response_timeout,
    }
}

fn json_error(status: StatusCode, message: &str) -> Response {
    (
        status,
        axum::Json(serde_json::json!({ "message": message })),
    )
        .into_response()
}

fn bearer(secret: &str) -> Result<HeaderValue, ApiError> {
    HeaderValue::from_str(&format!("Bearer {secret}"))
        .map_err(|_| ApiError::Internal(anyhow::anyhow!("controller secret is not a header value")))
}

/// Form-style percent-decoding (`+` is a space), for comparing query keys.
fn percent_decode(s: &str) -> Vec<u8> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = match b.get(i + 1..i + 3) {
            Some(&[h, l]) if b[i] == b'%' && h.is_ascii_hexdigit() && l.is_ascii_hexdigit() => {
                std::str::from_utf8(&[h, l])
                    .ok()
                    .and_then(|h| u8::from_str_radix(h, 16).ok())
            }
            _ => None,
        };
        match hex {
            Some(v) => {
                out.push(v);
                i += 3;
                continue;
            }
            None if b[i] == b'+' => out.push(b' '),
            None => out.push(b[i]),
        }
        i += 1;
    }
    out
}

/// The query minus every `token` parameter (however its key is encoded); the
/// rest is kept byte for byte, in order.
fn strip_token(query: Option<&str>) -> String {
    let kept: Vec<&str> = query
        .unwrap_or("")
        .split('&')
        .filter(|kv| !kv.is_empty())
        .filter(|kv| percent_decode(kv.split('=').next().unwrap_or("")) != b"token")
        .collect();
    if kept.is_empty() {
        String::new()
    } else {
        format!("?{}", kept.join("&"))
    }
}

/// `/<path>?<query>` to send upstream, from the browser's full URI. The path
/// stays percent-encoded exactly as the browser sent it.
fn upstream_target(state: &AppState, uri: &Uri) -> Option<String> {
    let prefix = format!(
        "/{}/api/v1/hosts/local/controller/",
        state.config.panel_path
    );
    let rest = uri.path().strip_prefix(&prefix)?;
    Some(format!("/{rest}{}", strip_token(uri.query())))
}

fn is_upgrade(headers: &HeaderMap) -> bool {
    headers
        .get(header::UPGRADE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
}

/// Resolves once `raw_token` no longer names a live session (signed out,
/// password changed, expired), checking every `every`. A failed lookup keeps
/// the stream and checks again next time. Lazy: nothing runs until polled.
async fn session_ended(db: Db, raw_token: String, every: Duration) {
    let start = tokio::time::Instant::now() + every;
    let mut tick = tokio::time::interval_at(start, every);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        if let Ok(None) = accounts::session_account(&db, &raw_token, accounts::now_secs()).await {
            return;
        }
    }
}

pub async fn controller(
    session: Session,
    State(state): State<AppState>,
    OriginalUri(original): OriginalUri,
    ws: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
    req: Request,
) -> Response {
    let Some(target) = upstream_target(&state, &original) else {
        return ApiError::NotFound.into_response();
    };
    let ended = session_ended(state.db.clone(), session.raw_token, state.session_recheck);
    match ws {
        Ok(ws) => websocket(state, target, ws, &original, req.headers(), ended).await,
        // A malformed upgrade gets axum's rejection, not a REST forward.
        Err(rejection) if is_upgrade(req.headers()) => rejection.into_response(),
        Err(_) => rest(state, target, req, ended)
            .await
            .unwrap_or_else(IntoResponse::into_response),
    }
}

async fn rest(
    state: AppState,
    target: String,
    req: Request,
    ended: impl Future<Output = ()> + Send + 'static,
) -> Result<Response, ApiError> {
    let (parts, body) = req.into_parts();
    let body = match Limited::new(body, MAX_BODY).collect().await {
        Ok(c) => c.to_bytes(),
        Err(e) if e.downcast_ref::<LengthLimitError>().is_some() => {
            return Ok(json_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Request body too large",
            ));
        }
        Err(_) => return Err(ApiError::BadRequest("Invalid request body".into())),
    };

    let mut out = axum::http::Request::builder()
        .method(parts.method)
        .uri(format!("http://{}{target}", state.config.controller_addr));
    // Allow-list: only these client headers cross over. hyper sets Host from
    // the URI and Content-Length from the body.
    for name in [header::CONTENT_TYPE, header::ACCEPT] {
        if let Some(v) = parts.headers.get(&name) {
            out = out.header(name, v);
        }
    }
    let out = out
        .header(
            header::AUTHORIZATION,
            bearer(&state.config.controller_secret)?,
        )
        .body(Body::from(body))
        .map_err(|e| ApiError::Internal(e.into()))?;

    // Only the wait for the response headers is timed (a hung controller
    // would otherwise hold the request forever); the body streams freely.
    let upstream =
        match tokio::time::timeout(state.http.response_timeout, state.http.client.request(out))
            .await
        {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => return Err(ApiError::Upstream(UNREACHABLE.into())),
            Err(_) => return Err(ApiError::GatewayTimeout(TIMED_OUT.into())),
        };
    // Status, Content-Type and the body as a stream; every other upstream
    // header (hop-by-hop, Set-Cookie, …) is dropped.
    let (up, up_body) = upstream.into_parts();
    // A body of unknown length (NDJSON /logs, /connections…) can stay open
    // indefinitely; it ends once the session does. Sized bodies pass as is.
    let body = if up_body.size_hint().exact().is_some() {
        Body::new(up_body)
    } else {
        Body::from_stream(up_body.into_data_stream().take_until(ended))
    };
    let mut res = Response::new(body);
    *res.status_mut() = up.status;
    if let Some(ct) = up.headers.get(header::CONTENT_TYPE) {
        res.headers_mut().insert(header::CONTENT_TYPE, ct.clone());
    }
    Ok(res)
}

async fn websocket(
    state: AppState,
    target: String,
    ws: WebSocketUpgrade,
    uri: &Uri,
    headers: &HeaderMap,
    ended: impl Future<Output = ()> + Send + 'static,
) -> Response {
    // Cross-site WebSocket hijacking: SameSite=Strict already keeps the cookie
    // off cross-site handshakes; refuse a foreign Origin as well.
    if let Some(origin) = headers.get(header::ORIGIN) {
        // HTTP/2 carries the host as :authority (in the URI), not Host.
        let host = uri
            .authority()
            .map(|a| a.as_str())
            .or_else(|| headers.get(header::HOST).and_then(|v| v.to_str().ok()));
        if !origin
            .to_str()
            .is_ok_and(|o| auth::origin_matches_host(o, host))
        {
            return ApiError::Forbidden("Cross-origin request refused".into()).into_response();
        }
    }
    let bearer = match bearer(&state.config.controller_secret) {
        Ok(b) => b,
        Err(e) => return e.into_response(),
    };
    let url = format!("ws://{}{target}", state.config.controller_addr);
    // Dial first: a down controller fails the browser's handshake with a 502
    // (so its reconnect backoff grows) instead of a 101 that closes at once.
    let upstream = match dial(&url, bearer).await {
        Ok(u) => u,
        Err(reason) => return json_error(StatusCode::BAD_GATEWAY, reason),
    };
    ws.on_upgrade(move |browser| relay(browser, upstream, ended))
}

type Upstream =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// Dial the controller's stream with only the handshake headers tungstenite
/// generates plus the Bearer token (no Origin, no cookie).
async fn dial(url: &str, bearer: HeaderValue) -> Result<Upstream, &'static str> {
    let mut req = url.into_client_request().map_err(|_| UNREACHABLE)?;
    req.headers_mut().insert(header::AUTHORIZATION, bearer);
    match tokio::time::timeout(CONNECT_TIMEOUT, tokio_tungstenite::connect_async(req)).await {
        Ok(Ok((s, _))) => Ok(s),
        Ok(Err(tungstenite::Error::Http(_))) => Err("shoes controller refused the stream"),
        _ => Err(UNREACHABLE),
    }
}

fn to_upstream(m: ws::Message) -> tungstenite::Message {
    use tungstenite::protocol::CloseFrame as TFrame;
    match m {
        ws::Message::Text(t) => tungstenite::Message::Text(t.as_str().into()),
        ws::Message::Binary(b) => tungstenite::Message::Binary(b),
        ws::Message::Ping(b) => tungstenite::Message::Ping(b),
        ws::Message::Pong(b) => tungstenite::Message::Pong(b),
        ws::Message::Close(f) => tungstenite::Message::Close(f.map(|f| TFrame {
            code: f.code.into(),
            reason: f.reason.as_str().into(),
        })),
    }
}

fn to_browser(m: tungstenite::Message) -> Option<ws::Message> {
    Some(match m {
        tungstenite::Message::Text(t) => ws::Message::Text(t.as_str().into()),
        tungstenite::Message::Binary(b) => ws::Message::Binary(b),
        tungstenite::Message::Ping(b) => ws::Message::Ping(b),
        tungstenite::Message::Pong(b) => ws::Message::Pong(b),
        tungstenite::Message::Close(f) => ws::Message::Close(f.map(|f| CloseFrame {
            code: f.code.into(),
            reason: f.reason.as_str().into(),
        })),
        tungstenite::Message::Frame(_) => return None,
    })
}

/// Relay frames both ways until either side closes or errors, or the session
/// ends (the browser then gets close 1008 "session ended"), then close what is
/// still open. Runs inside the upgrade task and spawns nothing, so both
/// sockets are dropped when it returns.
async fn relay(browser: WebSocket, upstream: Upstream, ended: impl Future<Output = ()>) {
    let (mut b_tx, mut b_rx) = browser.split();
    let (mut u_tx, mut u_rx) = upstream.split();

    let browser_to_upstream = async {
        while let Some(Ok(m)) = b_rx.next().await {
            let close = matches!(m, ws::Message::Close(_));
            if u_tx.send(to_upstream(m)).await.is_err() || close {
                break;
            }
        }
    };
    let upstream_to_browser = async {
        while let Some(Ok(m)) = u_rx.next().await {
            let close = m.is_close();
            let Some(m) = to_browser(m) else { continue };
            if b_tx.send(m).await.is_err() || close {
                break;
            }
        }
    };
    let session_gone = tokio::select! {
        _ = browser_to_upstream => false,
        _ = upstream_to_browser => false,
        _ = ended => true,
    };
    if session_gone {
        let frame = CloseFrame {
            code: SESSION_ENDED_CODE,
            reason: SESSION_ENDED.into(),
        };
        let _ = tokio::time::timeout(CLOSE_GRACE, b_tx.send(ws::Message::Close(Some(frame)))).await;
    }
    // Close whichever side is still open (a no-op error on the closed one).
    let _ = tokio::time::timeout(CLOSE_GRACE, async {
        let _ = u_tx.close().await;
        let _ = b_tx.close().await;
    })
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_stripped_and_the_rest_kept_verbatim() {
        assert_eq!(strip_token(None), "");
        assert_eq!(strip_token(Some("token=x")), "");
        assert_eq!(
            strip_token(Some("a=1&token=x&b=%2F+c&%74oken=y&tok%65n&")),
            "?a=1&b=%2F+c"
        );
        assert_eq!(
            strip_token(Some("tokens=1&level=debug")),
            "?tokens=1&level=debug"
        );
    }

    #[test]
    fn decode_handles_bad_escapes() {
        assert_eq!(percent_decode("%7"), b"%7");
        assert_eq!(percent_decode("%zz+%41"), b"%zz A");
        assert_eq!(percent_decode("%+f"), b"% f");
    }
}
