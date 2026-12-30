//! The client's address, as Rails' `ActionDispatch::RemoteIp` works it out,
//! and Mastodon's `IpBlock` checks on it.
//!
//! Proxies are trusted when they are loopback or private addresses, as Rails'
//! defaults have it, or listed in `TRUSTED_PROXY_IP` (comma-separated
//! addresses or CIDR ranges), as Mastodon's configuration adds.
//!
//! Mastodon: lib/action_dispatch/remote_ip_extensions.rb
//! Mastodon: app/models/ip_block.rb

use std::net::{IpAddr, SocketAddr};
use std::sync::OnceLock;

use axum::{
    extract::{ConnectInfo, Request},
    http::StatusCode,
    middleware::Next,
    response::{IntoResponse, Response},
};

use ipnet::IpNet;

use crate::state::AppState;

/// The client address of a request, when one could be told.
#[derive(Debug, Clone, Copy)]
pub struct ClientIp(pub Option<IpAddr>);

/// An address range in CIDR notation, or an address alone, as a range of one.
/// A prefix longer than the address is the whole address.
pub fn parse_range(s: &str) -> Option<IpNet> {
    let (addr, prefix) = match s.trim().split_once('/') {
        Some((addr, prefix)) => (addr.parse::<IpAddr>().ok()?, prefix.parse::<u8>().ok()?),
        None => (s.trim().parse::<IpAddr>().ok()?, u8::MAX),
    };
    let max = if addr.is_ipv4() { 32 } else { 128 };
    IpNet::new(addr, prefix.min(max)).ok()
}

/// Whether `ip` is in `range`, an IPv4 address written as IPv6 being the IPv4
/// one.
pub fn in_range(range: &IpNet, ip: IpAddr) -> bool {
    match (range, ip) {
        (IpNet::V4(range), IpAddr::V6(ip)) => {
            ip.to_ipv4_mapped().is_some_and(|ip| range.contains(&ip))
        }
        _ => range.contains(&ip),
    }
}

/// `ActionDispatch::RemoteIp::TRUSTED_PROXIES`, and `TRUSTED_PROXY_IP`.
fn trusted_proxies() -> &'static [IpNet] {
    static TRUSTED: OnceLock<Vec<IpNet>> = OnceLock::new();
    TRUSTED.get_or_init(|| {
        let mut trusted: Vec<IpNet> = [
            "127.0.0.0/8",
            "::1/128",
            "fc00::/7",
            "10.0.0.0/8",
            "172.16.0.0/12",
            "192.168.0.0/16",
            "169.254.0.0/16",
            "fe80::/10",
        ]
        .iter()
        .filter_map(|c| parse_range(c))
        .collect();
        if let Ok(extra) = std::env::var("TRUSTED_PROXY_IP") {
            trusted.extend(extra.split(',').filter_map(parse_range));
        }
        trusted
    })
}

fn trusted(ip: IpAddr) -> bool {
    trusted_proxies().iter().any(|range| in_range(range, ip))
}

/// `ActionDispatch::RemoteIp::GetIp#calculate_ip`: of the peer and the
/// addresses `X-Forwarded-For` lists, the nearest one that is not a trusted
/// proxy; or, if all are, the farthest.
pub fn calculate(peer: Option<IpAddr>, forwarded_for: Option<&str>) -> Option<IpAddr> {
    let forwarded: Vec<IpAddr> = forwarded_for
        .map(|v| {
            v.split(',')
                .filter_map(|s| s.trim().parse::<IpAddr>().ok())
                .collect()
        })
        .unwrap_or_default();
    // Nearest first: the peer, then the forwarded chain from its right end.
    let chain: Vec<IpAddr> = peer
        .into_iter()
        .chain(forwarded.iter().rev().copied())
        .collect();
    chain
        .iter()
        .copied()
        .find(|ip| !trusted(*ip))
        .or_else(|| chain.last().copied())
}

/// Put the [`ClientIp`] on every request.
pub async fn layer(mut req: Request, next: Next) -> Response {
    let peer = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ConnectInfo(addr)| addr.ip());
    let forwarded = req
        .headers()
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok());
    let ip = calculate(peer, forwarded);
    req.extensions_mut().insert(ClientIp(ip));
    next.run(req).await
}

/// `IpBlock` severities, read with their expiry.
async fn blocked_with(state: &AppState, ip: IpAddr, severity: i32) -> bool {
    sqlx::query_scalar!(
        r#"SELECT EXISTS (
             SELECT 1 FROM ip_blocks
             WHERE severity = $2 AND $1::inet <<= ip
               AND (expires_at IS NULL OR expires_at > now())
           ) AS "e!""#,
        ip.to_string() as _,
        severity,
    )
    .fetch_one(&state.db)
    .await
    .unwrap_or(false)
}

/// `IpBlock.severity_sign_up_block.containing(ip).exists?`.
pub async fn sign_up_blocked(state: &AppState, ip: Option<IpAddr>) -> bool {
    match ip {
        Some(ip) => blocked_with(state, ip, crate::db::models::ip_severity::SIGN_UP_BLOCK).await,
        None => false,
    }
}

/// `IpBlock.severity_sign_up_requires_approval.containing(ip).exists?`.
pub async fn sign_up_requires_approval(state: &AppState, ip: Option<IpAddr>) -> bool {
    match ip {
        Some(ip) => {
            blocked_with(
                state,
                ip,
                crate::db::models::ip_severity::SIGN_UP_REQUIRES_APPROVAL,
            )
            .await
        }
        None => false,
    }
}

/// `IpBlock.blocked?`: the `no_access` ranges, kept for a few seconds per
/// instance as Mastodon keeps them in its cache, so the check costs nothing
/// on most requests.
async fn no_access(state: &AppState, ip: IpAddr) -> bool {
    let ranges = match state.caches.ip_blocks() {
        Some(ranges) => ranges,
        None => {
            let rows = sqlx::query!(
                r#"SELECT host(ip) AS "addr!", masklen(ip) AS "prefix!" FROM ip_blocks
                   WHERE severity = $1 AND (expires_at IS NULL OR expires_at > now())"#,
                crate::db::models::ip_severity::NO_ACCESS,
            )
            .fetch_all(&state.db)
            .await
            .unwrap_or_default();
            let ranges = std::sync::Arc::new(
                rows.into_iter()
                    .filter_map(|r| parse_range(&format!("{}/{}", r.addr, r.prefix)))
                    .collect::<Vec<_>>(),
            );
            state.caches.put_ip_blocks(ranges.clone());
            ranges
        }
    };
    ranges.iter().any(|range| in_range(range, ip))
}

/// Rack::Attack's `deny from blocklist`: an address under a `no_access` block
/// gets a plain 403 for everything — but Eunha's own health check, which says
/// nothing to hide. Looking the blocks up first made each check two queries in
/// a row, and so two connections, on instances nobody uses.
pub async fn deny_blocked(req: Request, next: Next) -> Response {
    if req.uri().path() == crate::api::eunha::HEALTH_PATH {
        return next.run(req).await;
    }
    let ip = req.extensions().get::<ClientIp>().and_then(|c| c.0);
    let state = req.extensions().get::<AppState>().cloned();
    if let (Some(ip), Some(state)) = (ip, state) {
        if no_access(&state, ip).await {
            return (StatusCode::FORBIDDEN, "Forbidden\n").into_response();
        }
    }
    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn ranges_contain() {
        let net = parse_range("192.0.2.0/24").unwrap();
        assert!(in_range(&net, ip("192.0.2.9")));
        assert!(!in_range(&net, ip("192.0.3.9")));
        assert!(in_range(&net, ip("::ffff:192.0.2.9")));
        let host = parse_range("2001:db8::1").unwrap();
        assert!(in_range(&host, ip("2001:db8::1")));
        assert!(!in_range(&host, ip("2001:db8::2")));
        assert!(!in_range(&host, ip("192.0.2.9")));
        assert_eq!(
            parse_range("192.0.2.1/99").unwrap().to_string(),
            "192.0.2.1/32"
        );
        assert_eq!(parse_range("192.0.2.1/x"), None);
    }

    #[test]
    fn remote_ip_skips_trusted_proxies() {
        // Behind a local proxy, the client is the nearest untrusted address.
        assert_eq!(
            calculate(Some(ip("127.0.0.1")), Some("203.0.113.5, 10.0.0.2")),
            Some(ip("203.0.113.5"))
        );
        // A forged header beyond an untrusted peer is ignored.
        assert_eq!(
            calculate(Some(ip("198.51.100.7")), Some("203.0.113.5")),
            Some(ip("198.51.100.7"))
        );
        // All trusted: the farthest.
        assert_eq!(
            calculate(Some(ip("127.0.0.1")), Some("10.0.0.3")),
            Some(ip("10.0.0.3"))
        );
        assert_eq!(calculate(None, None), None);
    }
}
