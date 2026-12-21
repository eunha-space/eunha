//! The server-rendered pages' templates, compiled once.
//!
//! Every page extends *_layout.html*, which draws the header, the language
//! switcher and the footer around it. A page that can be reloaded where it
//! stands passes `lang_url` (see [`crate::locale::switch_url`]) to get the
//! switcher; one rendered in answer to a form has no address to reload and
//! goes without.
//!
//! Mastodon: none

use minijinja::{Environment, State, Value};
use once_cell::sync::Lazy;

use crate::locale::Locale;

macro_rules! templates {
    ($($name:literal),* $(,)?) => {
        &[$(($name, include_str!(concat!("templates/", $name)))),*]
    };
}

const TEMPLATES: &[(&str, &str)] = templates![
    "_layout.html",
    "authorize.html",
    "authorize_reauth.html",
    "authorize_consent.html",
    "unknown_host.html",
    "signup.html",
    "account_login.html",
    "account_home.html",
    "account_password.html",
    "auth_setup.html",
    "email_code.html",
    "account_delete.html",
    "email_subscription.html",
    "two_factor.html",
    "password_reset.html",
];

/// The page's locale, from the `lang` it was rendered with.
fn page_locale(state: &State) -> Locale {
    state
        .lookup("lang")
        .and_then(|lang| lang.as_str().and_then(Locale::parse))
        .unwrap_or(Locale::En)
}

static ENV: Lazy<Environment<'static>> = Lazy::new(|| {
    let mut env = Environment::new();
    for (name, source) in TEMPLATES {
        env.add_template(name, source)
            .unwrap_or_else(|e| panic!("{name} template is invalid: {e}"));
    }
    // `t("key")`: the layout's own words, in the page's locale.
    env.add_function("t", |state: &State, key: &str| -> String {
        page_locale(state).t(key).to_owned()
    });
    // `url | with_lang("ko")`: the address a language's link falls back to.
    env.add_filter("with_lang", |url: &str, code: &str| -> String {
        crate::locale::with_lang(url, code)
    });
    env
});

pub fn render(name: &str, ctx: Value) -> String {
    ENV.get_template(name)
        .and_then(|t| t.render(ctx))
        .unwrap_or_else(|e| format!("Template error: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_template_compiles() {
        for (name, _) in TEMPLATES {
            ENV.get_template(name).unwrap();
        }
    }

    #[test]
    fn the_switcher_marks_the_current_language_and_links_the_other() {
        let html = render(
            "account_login.html",
            minijinja::context! {
                lang => "ko",
                domain => "example.com",
                lang_url => "/account/login",
            },
        );
        assert!(html.contains(r#"<html lang="ko""#), "{html}");
        // minijinja writes `/` in an attribute as `&#x2f;`.
        assert!(html.contains(r#"login?lang=en" hreflang="en""#), "{html}");
        assert!(
            html.contains(r#"data-lang="ko" aria-current="true""#),
            "{html}"
        );
        assert!(html.contains("언어"), "{html}");
    }

    #[test]
    fn a_page_answering_a_form_has_no_switcher() {
        let html = render(
            "account_login.html",
            minijinja::context! { lang => "en", domain => "example.com" },
        );
        assert!(!html.contains(r#"class="lang-switch""#), "{html}");
    }
}
