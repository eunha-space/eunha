//! The moderation checks a sign-up passes: `UserEmailValidator`,
//! `EmailMxValidator`, `UnreservedUsernameValidator`, and the IP, email
//! domain and username blocks that put a sign-up in the approval queue
//! (`User#requires_approval?`).
//!
//! Mastodon: app/validators/user_email_validator.rb
//! Mastodon: app/validators/email_mx_validator.rb
//! Mastodon: app/validators/unreserved_username_validator.rb
//! Mastodon: app/models/user.rb

use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::state::AppState;

static SKIP_MX_CHECK: AtomicBool = AtomicBool::new(false);

/// `User.skip_mx_check?`, which Mastodon answers yes to in development and
/// test: no DNS lookups for sign-up emails.
pub fn skip_mx_check() {
    SKIP_MX_CHECK.store(true, Ordering::Relaxed);
}

/// Whether [`skip_mx_check`] was called.
pub fn mx_check_skipped() -> bool {
    SKIP_MX_CHECK.load(Ordering::Relaxed)
}

/// `DomainMaterializable.domain_variants`: the domain and each parent.
pub fn domain_variants(domain: &str) -> Vec<String> {
    let labels: Vec<&str> = domain.split('.').collect();
    (0..labels.len()).map(|i| labels[i..].join(".")).collect()
}

/// The domain part of an email, normalized (`TagManager#normalize_domain`).
pub fn email_domain(email: &str) -> Option<String> {
    let (_, domain) = email.split_once('@')?;
    let domain = domain.trim().to_lowercase();
    if domain.is_empty() || domain.contains("..") {
        return None;
    }
    url::Url::parse(&format!("https://{domain}/"))
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
}

/// `EmailDomainBlock::Matcher#match?`: any of `domains`, or a parent of one,
/// is blocked with `allow_with_approval` as given; a domain that cannot be
/// read counts as blocked. Each matching block counts the attempt from
/// `attempt_ip` in its history.
pub async fn email_domain_blocked(
    state: &AppState,
    domains: &[String],
    allow_with_approval: bool,
    attempt_ip: Option<IpAddr>,
) -> bool {
    let mut variants = vec![];
    for domain in domains {
        let Some(normalized) = (if domain.contains('@') {
            email_domain(domain)
        } else {
            email_domain(&format!("x@{domain}"))
        }) else {
            return !allow_with_approval;
        };
        variants.extend(domain_variants(&normalized));
    }
    variants.sort();
    variants.dedup();
    let blocks: Vec<i64> = sqlx::query_scalar!(
        "SELECT id FROM email_domain_blocks WHERE domain = ANY($1) AND allow_with_approval = $2",
        &variants,
        allow_with_approval,
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();
    if let Some(ip) = attempt_ip {
        for id in &blocks {
            super::history::add(state, "email_domain_blocks", *id, &ip.to_string()).await;
        }
    }
    !blocks.is_empty()
}

/// `CanonicalEmail.canonicalize_email`: lowercased, the local part without
/// dots or a `+tag`, and the domain as `canonical_domain` writes it. An
/// address without an `@` keeps one at its end, as Ruby's `join` gives.
pub fn canonicalize_email(email: &str) -> String {
    let email = email.to_lowercase();
    let (local, domain) = match email.split_once('@') {
        Some((local, domain)) => (local, canonical_domain(domain)),
        None => (email.as_str(), String::new()),
    };
    let local: String = local.chars().filter(|c| *c != '.').collect();
    let local = local.split('+').next().unwrap_or("");
    format!("{local}@{domain}")
}

/// `CanonicalEmail.canonical_domain`, Mastodon 5.0.3:
/// `Addressable::URI.new(host: domain).normalized_host`. The host is
/// stripped and percent-decoded once, each label under 64 characters goes
/// through IDNA to ASCII, a single trailing dot is dropped, and what is
/// left outside a registered name's characters is percent-encoded. A host
/// IDNA rejects stays as it was written, lowercased. Addressable raises on
/// a host with a space or one of `<>{}/\?#@"`; such a domain is left as
/// it is here, since no address with one gets this far.
///
/// Mastodon's IDNA is libidn's IDNA2003; this is UTS #46 with IDNA2003's
/// mappings for `ß`, `ς` and the zero-width joiners, which gives the same
/// name for every domain that resolves.
fn canonical_domain(domain: &str) -> String {
    if domain
        .chars()
        .any(|c| c.is_whitespace() || "<>{}/\\?#@\"".contains(c))
    {
        return domain.to_owned();
    }
    let host = domain.trim().to_ascii_lowercase();
    if host.is_empty() {
        return host;
    }
    let decoded = percent_decode(&host);
    let mut result = match String::from_utf8(decoded) {
        Ok(unencoded) => idna_to_ascii(&unencoded.to_lowercase())
            .map(|ascii| ascii.replace('%', "%25"))
            .unwrap_or_else(|| host.clone()),
        Err(_) => host.clone(),
    };
    if result.len() >= 2 && result.ends_with('.') && !result[..result.len() - 1].ends_with('.') {
        result.pop();
    }
    let ip_literal = host.starts_with('[') && host.ends_with(']');
    normalize_host_component(&result, ip_literal)
}

/// `Addressable::IDNA.to_ascii`: label by label, an empty label stays
/// empty and one of 64 characters or more is left as it is.
fn idna_to_ascii(host: &str) -> Option<String> {
    use idna::uts46::{AsciiDenyList, DnsLength, Hyphens, Uts46};
    let uts46 = Uts46::new();
    let labels = host.split('.').map(|label| {
        let count = label.chars().count();
        if label.is_empty() || count >= 64 || label.contains('\0') {
            return Some(label.to_owned());
        }
        let label: String = label
            .chars()
            .filter(|c| !matches!(c, '\u{200C}' | '\u{200D}'))
            .flat_map(|c| match c {
                'ß' => vec!['s', 's'],
                'ς' => vec!['σ'],
                c => vec![c],
            })
            .collect();
        uts46
            .to_ascii(
                label.as_bytes(),
                AsciiDenyList::EMPTY,
                Hyphens::Allow,
                DnsLength::Ignore,
            )
            .ok()
            .map(|ascii| ascii.into_owned())
    });
    labels
        .collect::<Option<Vec<_>>>()
        .map(|labels| labels.join("."))
}

fn percent_decode(value: &str) -> Vec<u8> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && bytes[i + 1].is_ascii_hexdigit()
            && bytes[i + 2].is_ascii_hexdigit()
        {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("00");
            out.push(u8::from_str_radix(hex, 16).unwrap_or(0));
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    out
}

/// `Addressable::URI.normalize_component` with the `REG_NAME` class, or
/// `HOST` for an IP literal: decoded once, then every byte outside the
/// unreserved and sub-delims characters (and `[`, `:`, `]` for an IP
/// literal) written as an uppercase percent triplet.
fn normalize_host_component(value: &str, ip_literal: bool) -> String {
    use std::fmt::Write;
    let decoded = percent_decode(value);
    let mut out = String::with_capacity(decoded.len());
    for byte in decoded {
        let kept = byte.is_ascii_alphanumeric()
            || b"-._~!$&'()*+,;=".contains(&byte)
            || (ip_literal && b"[:]".contains(&byte));
        if kept {
            out.push(byte as char);
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

/// `CanonicalEmailBlock.block?`.
pub async fn canonical_email_blocked(state: &AppState, email: &str) -> bool {
    use sha2::{Digest, Sha256};
    let hash = hex::encode(Sha256::digest(canonicalize_email(email).as_bytes()));
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM canonical_email_blocks WHERE canonical_email_hash = $1) AS "e!""#,
        hash,
    )
    .fetch_one(&state.db)
    .await
    .unwrap_or(false)
}

/// `UsernameBlock`'s `normalized_username`: lowercased, with digits read as
/// the letters they pass for.
pub fn normalize_username(username: &str) -> String {
    username
        .to_lowercase()
        .chars()
        .map(|c| match c {
            '1' => 'i',
            '2' => 'z',
            '3' => 'e',
            '4' => 'a',
            '5' => 's',
            '7' => 't',
            '8' => 'b',
            '9' => 'g',
            '0' => 'o',
            c => c,
        })
        .collect()
}

/// `UsernameBlock.matches?(username, allow_with_approval:)`: an exact block
/// equal to it, or a partial one it contains, once both are normalized. The
/// partial match is Arel's `matches`, which is `ILIKE` on PostgreSQL, with the
/// block's own `%` and `_` left as wildcards as upstream leaves them.
pub async fn username_blocked(state: &AppState, username: &str, allow_with_approval: bool) -> bool {
    // Hyphens read as underscores on both sides, as they are when eunha asks
    // whether a username is taken, so blocking `foo_bar` blocks `foo-bar`.
    let normalized = normalize_username(username).replace('-', "_");
    sqlx::query_scalar!(
        r#"SELECT EXISTS (
             SELECT 1 FROM username_blocks
             WHERE allow_with_approval = $2
               AND ((exact AND replace(normalized_username, '-', '_') = $1)
                    OR (NOT exact AND $1 ILIKE '%' || replace(normalized_username, '-', '_') || '%'))
           ) AS "e!""#,
        normalized,
        allow_with_approval,
    )
    .fetch_one(&state.db)
    .await
    .unwrap_or(false)
}

/// What `EmailMxValidator` found for a domain: the addresses it and its mail
/// exchangers resolve to, and the exchangers' names.
pub struct Mx {
    pub ips: Vec<IpAddr>,
    pub records: Vec<String>,
}

/// `EmailMxValidator#resolve_mx`.
pub async fn resolve_mx(domain: &str) -> Mx {
    use hickory_resolver::TokioResolver;
    let Ok(builder) = TokioResolver::builder_tokio() else {
        return Mx {
            ips: vec![],
            records: vec![],
        };
    };
    let resolver = builder.build();
    let mut records: Vec<String> = match resolver.mx_lookup(domain).await {
        Ok(mx) => mx
            .iter()
            .map(|r| r.exchange().to_utf8().trim_end_matches('.').to_owned())
            .collect(),
        Err(_) => vec![],
    };
    // `next if records == ['']`: a null MX says the domain takes no mail.
    if records.len() == 1 && records[0].is_empty() {
        return Mx {
            ips: vec![],
            records,
        };
    }
    let mut ips = vec![];
    let mut hosts = vec![domain.to_owned()];
    hosts.append(&mut records.clone());
    hosts.dedup();
    for host in hosts {
        if let Ok(found) = resolver.lookup_ip(host.as_str()).await {
            ips.extend(found.iter());
        }
    }
    records.dedup();
    Mx { ips, records }
}

/// Why a sign-up is refused, as the validation error Mastodon would give.
#[derive(Debug)]
pub enum Refusal {
    UsernameReserved,
    EmailBlocked,
    EmailTaken,
    EmailUnreachable,
    EmailInvalid,
}

impl Refusal {
    /// The validation error, as `(details key, attribute name in the full
    /// message, error key, message)`: what `ValidationErrorFormatter` files
    /// it under.
    pub fn detail(&self) -> (&'static str, &'static str, &'static str, &'static str) {
        match self {
            Refusal::UsernameReserved => ("username", "Username", "reserved", "is reserved"),
            Refusal::EmailBlocked => (
                "email",
                "E-mail address",
                "blocked",
                "uses a disallowed e-mail provider",
            ),
            Refusal::EmailTaken => ("email", "E-mail address", "taken", "has already been taken"),
            Refusal::EmailUnreachable => (
                "email",
                "E-mail address",
                "unreachable",
                "does not seem to exist",
            ),
            Refusal::EmailInvalid => ("email", "E-mail address", "invalid", "is invalid"),
        }
    }

    pub fn message(&self) -> &'static str {
        match self {
            Refusal::UsernameReserved => "Validation failed: Username is reserved",
            Refusal::EmailBlocked => {
                "Validation failed: Email is using a disallowed e-mail provider"
            }
            Refusal::EmailTaken => "Validation failed: Email has already been taken",
            Refusal::EmailUnreachable => "Validation failed: Email does not seem to exist",
            Refusal::EmailInvalid => "Validation failed: Email is invalid",
        }
    }
}

/// `EmailMxValidator`: the address's domain resolves to a mail server, and
/// neither it nor its mail servers are blocked. Returns the MX hosts.
async fn email_mx(
    state: &AppState,
    domain: &str,
    sign_up_ip: Option<IpAddr>,
) -> Result<Vec<String>, Refusal> {
    if SKIP_MX_CHECK.load(Ordering::Relaxed) {
        return Ok(vec![]);
    }
    let mx = resolve_mx(domain).await;
    if mx.ips.is_empty() {
        return Err(Refusal::EmailUnreachable);
    }
    let mut domains = vec![domain.to_owned()];
    domains.extend(mx.records.iter().cloned());
    if email_domain_blocked(state, &domains, false, sign_up_ip).await {
        return Err(Refusal::EmailBlocked);
    }
    Ok(mx.records)
}

/// `UserEmailValidator`: the address's domain is not blocked, nor the address
/// itself (`CanonicalEmailBlock`); both may be wrong at once.
async fn user_email(
    state: &AppState,
    email: &str,
    domain: &str,
    sign_up_ip: Option<IpAddr>,
) -> Vec<Refusal> {
    let mut refusals = Vec::new();
    if email_domain_blocked(state, &[domain.to_owned()], false, sign_up_ip).await {
        refusals.push(Refusal::EmailBlocked);
    }
    if canonical_email_blocked(state, email).await {
        refusals.push(Refusal::EmailTaken);
    }
    refusals
}

/// What the address's moderation validations found: each refusal, in the
/// order `EmailMxValidator` and `UserEmailValidator` add them, and the
/// address's mail servers, which [`approval_required`] weighs.
pub struct EmailRefusals {
    pub refusals: Vec<Refusal>,
    pub mx_records: Vec<String>,
}

/// `EmailMxValidator` and, unless the sign-up holds an invite good for use,
/// `UserEmailValidator`, all of whose errors stand together.
pub async fn email_refusals(
    state: &AppState,
    email: &str,
    sign_up_ip: Option<IpAddr>,
    valid_invitation: bool,
) -> EmailRefusals {
    let Some(domain) = email_domain(email) else {
        return EmailRefusals {
            refusals: vec![Refusal::EmailInvalid],
            mx_records: vec![],
        };
    };
    let mut refusals = Vec::new();
    let mx_records = match email_mx(state, &domain, sign_up_ip).await {
        Ok(records) => records,
        Err(refusal) => {
            refusals.push(refusal);
            vec![]
        }
    };
    if !valid_invitation {
        refusals.extend(user_email(state, email, &domain, sign_up_ip).await);
    }
    EmailRefusals {
        refusals,
        mx_records,
    }
}

/// `User#requires_approval?`: an IP, email domain (or mail server) or
/// username block that lets the sign-up through only into the approval queue.
pub async fn approval_required(
    state: &AppState,
    username: &str,
    email: &str,
    mx_records: Vec<String>,
    sign_up_ip: Option<IpAddr>,
) -> bool {
    let mut domains = mx_records;
    if let Some(domain) = email_domain(email) {
        domains.push(domain);
    }
    crate::http::remote_ip::sign_up_requires_approval(state, sign_up_ip).await
        || email_domain_blocked(state, &domains, true, sign_up_ip).await
        || username_blocked(state, username, true).await
}

/// The email validations a user made outside the sign-up flow still meets —
/// `tootctl accounts create`'s, which bypasses the registration checks:
/// `EmailMxValidator` always, and `UserEmailValidator` while the user is
/// unconfirmed.
pub async fn check_email(state: &AppState, email: &str, confirmed: bool) -> Result<(), Refusal> {
    let domain = email_domain(email).ok_or(Refusal::EmailInvalid)?;
    email_mx(state, &domain, None).await?;
    if !confirmed {
        if let Some(refusal) = user_email(state, email, &domain, None)
            .await
            .into_iter()
            .next()
        {
            return Err(refusal);
        }
    }
    Ok(())
}

/// `User#requires_approval?` alone, asked again when a confirmed sign-up
/// becomes an account (the attempt was counted when it was made).
pub async fn requires_approval(
    state: &AppState,
    username: &str,
    email: &str,
    sign_up_ip: Option<IpAddr>,
) -> bool {
    let Some(domain) = email_domain(email) else {
        return true;
    };
    let mut domains = if SKIP_MX_CHECK.load(Ordering::Relaxed) {
        vec![]
    } else {
        resolve_mx(&domain).await.records
    };
    domains.push(domain);
    crate::http::remote_ip::sign_up_requires_approval(state, sign_up_ip).await
        || email_domain_blocked(state, &domains, true, None).await
        || username_blocked(state, username, true).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_email() {
        assert_eq!(
            canonicalize_email("Jo.Hn+spam@Example.com"),
            "john@example.com"
        );
    }

    #[test]
    fn canonical_email_domain() {
        assert_eq!(canonicalize_email("john@Example.com."), "john@example.com");
        assert_eq!(
            canonicalize_email("john@ｅｘａｍｐｌｅ.com"),
            "john@example.com"
        );
        assert_eq!(
            canonicalize_email("john@bücher.example"),
            "john@xn--bcher-kva.example"
        );
        assert_eq!(
            canonicalize_email("john@stra%C3%9Fe.example"),
            "john@strasse.example"
        );
        assert_eq!(
            canonicalize_email("john@example..com."),
            "john@example..com"
        );
        assert_eq!(
            canonicalize_email("john@example.com.."),
            "john@example.com.."
        );
        assert_eq!(canonicalize_email("john"), "john@");
        assert_eq!(canonicalize_email("john@"), "john@");
    }

    #[test]
    fn normalized_username() {
        assert_eq!(normalize_username("Adm1n"), "admin");
    }

    #[test]
    fn variants() {
        assert_eq!(
            domain_variants("mail.example.com"),
            vec!["mail.example.com", "example.com", "com"]
        );
    }
}
