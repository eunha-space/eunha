//! The cookies a browser sends, and those the pages Eunha draws set.
//!
//! Mastodon: none

use axum::http::{header, HeaderMap, HeaderValue};
use cookie::{time::Duration, Cookie, SameSite};

/// The value of the cookie `name` the browser sent. HTTP/2 lets it send its
/// cookies in several headers.
pub fn get(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(Cookie::split_parse)
        .filter_map(Result::ok)
        .find(|cookie| cookie.name() == name)
        .map(|cookie| cookie.value().to_owned())
}

/// A cookie for the whole site, kept from scripts and from other sites'
/// requests, that lasts until the browser is closed.
pub fn new(name: &'static str, value: impl Into<String>) -> Cookie<'static> {
    Cookie::build((name, value.into()))
        .http_only(true)
        .secure(true)
        .same_site(SameSite::Lax)
        .path("/")
        .build()
}

/// What makes the browser drop the cookie [`new`] made.
pub fn expired(name: &'static str) -> Cookie<'static> {
    let mut cookie = new(name, "");
    cookie.set_max_age(Duration::ZERO);
    cookie
}

/// Set `cookie` with a response, besides those it sets already.
pub fn append(headers: &mut HeaderMap, cookie: &Cookie<'_>) {
    if let Ok(value) = HeaderValue::from_str(&cookie.to_string()) {
        headers.append(header::SET_COOKIE, value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cookie_is_found_in_any_header() {
        let mut headers = HeaderMap::new();
        headers.append(header::COOKIE, HeaderValue::from_static("a=1; ab=2;c=x=y"));
        headers.append(header::COOKIE, HeaderValue::from_static("junk; d=k%2F|z"));
        assert_eq!(get(&headers, "a").as_deref(), Some("1"));
        assert_eq!(get(&headers, "ab").as_deref(), Some("2"));
        assert_eq!(get(&headers, "c").as_deref(), Some("x=y"));
        assert_eq!(get(&headers, "d").as_deref(), Some("k%2F|z"));
        assert_eq!(get(&headers, "junk"), None);
    }

    #[test]
    fn cookies_are_kept_from_scripts_and_other_sites() {
        let mut headers = HeaderMap::new();
        append(&mut headers, &new("a", "1"));
        append(&mut headers, &expired("b"));
        let set: Vec<_> = headers.get_all(header::SET_COOKIE).iter().collect();
        assert_eq!(set[0], "a=1; HttpOnly; SameSite=Lax; Secure; Path=/");
        assert_eq!(
            set[1],
            "b=; HttpOnly; SameSite=Lax; Secure; Path=/; Max-Age=0"
        );
    }
}
