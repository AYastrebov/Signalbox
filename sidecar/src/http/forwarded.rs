//! A reverse proxy in front of the hub's Unix socket (spec 33). Only on the
//! socket does the hub believe what a proxy says of the client: whoever can
//! open it was let into its folder, while a TCP port, even on 127.0.0.1, is
//! open to the proxy's own users, who could then say they're anyone.

use std::convert::Infallible;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};

use axum::extract::{ConnectInfo, FromRequestParts, Request};
use axum::http::HeaderMap;
use axum::http::request::Parts;
use axum::middleware::Next;
use axum::response::Response;

use super::AppState;

/// The browser reached the proxy over HTTPS.
#[derive(Clone, Copy)]
struct Https;

/// The last value of a header a proxy appends to: the one our proxy wrote.
/// Anything before it may be the client's invention.
fn last<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let value = headers.get_all(name).iter().next_back()?.to_str().ok()?;
    value.rsplit(',').next().map(str::trim)
}

/// The client as the proxy names it. Without a usable name every client is
/// 0.0.0.0, so they share one allowance of wrong passwords.
fn client(headers: &HeaderMap) -> IpAddr {
    last(headers, "x-forwarded-for")
        .and_then(|v| v.parse().ok())
        .unwrap_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED))
}

/// Gives the request the client the proxy speaks for. For the socket only.
pub(super) async fn believe_the_proxy(mut req: Request, next: Next) -> Response {
    let client = SocketAddr::new(client(req.headers()), 0);
    let https = last(req.headers(), "x-forwarded-proto")
        .is_some_and(|proto| proto.eq_ignore_ascii_case("https"));
    req.extensions_mut().insert(ConnectInfo(client));
    if https {
        req.extensions_mut().insert(Https);
    }
    next.run(req).await
}

/// Whether the browser is on HTTPS, with the hub or with its proxy, so that
/// its cookie can be `Secure`.
pub(super) struct OverHttps(pub bool);

impl FromRequestParts<AppState> for OverHttps {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Infallible> {
        Ok(OverHttps(
            state.config.uses_tls() || parts.extensions.get::<Https>().is_some(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_client_is_the_last_one_named() {
        let of = |values: &[&str]| {
            let mut h = HeaderMap::new();
            for v in values {
                h.append("x-forwarded-for", v.parse().unwrap());
            }
            client(&h).to_string()
        };
        assert_eq!(of(&["203.0.113.9"]), "203.0.113.9");
        assert_eq!(of(&["1.1.1.1, 203.0.113.9"]), "203.0.113.9");
        assert_eq!(of(&["1.1.1.1", "2001:db8::1"]), "2001:db8::1");
        for none in [&[][..], &[""], &["1.1.1.1,"], &["1.1.1.1, unknown"]] {
            assert_eq!(of(none), "0.0.0.0", "{none:?}");
        }
    }
}
