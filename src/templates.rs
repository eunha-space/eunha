//! The server-rendered pages' templates, compiled once.
//!
//! Every page extends *_layout.html*, which draws the header, the language
//! switcher and the footer around it. A page that can be reloaded where it
//! stands passes `lang_url` (see [`crate::i18n::locale::switch_url`]) to get the
//! switcher; one rendered in answer to a form has no address to reload and
//! goes without.
//!
//! [`page`] also gives the layout the instance's own look
//! ([`crate::site::look::PageLook`]): its colours, font, icons, background and
//! custom stylesheet, as the web app's page carries them.
//!
//! Mastodon: none

use minijinja::{Environment, State, Value};
use std::sync::LazyLock;

use crate::i18n::locale::Locale;
use crate::site::look::PageLook;
use crate::state::AppState;

macro_rules! templates {
    ($($name:literal),* $(,)?) => {
        &[$(($name, include_str!(concat!("templates/", $name)))),*]
    };
}

const TEMPLATES: &[(&str, &str)] = templates![
    "_layout.html",
    "_providers.html",
    "authorize.html",
    "authorize_reauth.html",
    "authorize_consent.html",
    "authorize_native.html",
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
    "self_destruct.html",
    "redirect.html",
];

/// The page's locale, from the `lang` it was rendered with.
fn page_locale(state: &State) -> Locale {
    state
        .lookup("lang")
        .and_then(|lang| lang.as_str().and_then(Locale::parse))
        .unwrap_or(Locale::En)
}

static ENV: LazyLock<Environment<'static>> = LazyLock::new(|| {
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
        crate::i18n::locale::with_lang(url, code)
    });
    env
});

/// The page `name`, drawn with `ctx` in the instance's own look.
pub async fn page(state: &AppState, name: &str, ctx: Value) -> String {
    let look = PageLook::load(state).await;
    render(name, ctx, &look)
}

fn render(name: &str, ctx: Value, look: &PageLook) -> String {
    ENV.get_template(name)
        .and_then(|t| {
            t.render(minijinja::context! { look => minijinja::value::Serde(look), ..ctx })
        })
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
            &PageLook::default(),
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
            &PageLook::default(),
        );
        assert!(!html.contains(r#"class="lang-switch""#), "{html}");
    }

    /// Every page in the layout carries the instance's look, its custom
    /// stylesheet after eunha's own.
    #[test]
    fn pages_carry_the_instances_look() {
        let look = PageLook {
            palette: "custom",
            theme_color: r##"<meta name="theme-color" content="#fdf6e3" />"##.into(),
            head: concat!(
                r#"<style id="site-look">:root{--font-sans:serif}</style>"#,
                r#"<link rel="stylesheet" media="all" href="/css/custom-0a1b2c3d.css" />"#
            )
            .into(),
            background: Some("none".into()),
            auth_css: Some("4e5f6a7b".into()),
        };
        for (name, source) in TEMPLATES {
            // A piece of a page (`_`), and the host's own page, for a domain with
            // no instance to look like.
            if !name.starts_with('_') && *name != "unknown_host.html" {
                assert!(
                    source.starts_with(r#"{% extends "_layout.html" %}"#),
                    "{name}"
                );
            }
        }
        // One that adds to the head itself.
        let html = render(
            "account_login.html",
            minijinja::context! { lang => "en" },
            &look,
        );
        assert!(html.contains(r#"data-site-palette="custom""#), "{html}");
        assert!(html.contains(&look.theme_color), "{html}");
        assert!(
            html.contains(r#"data-site-background-phones="none""#),
            "{html}"
        );
        assert!(
            html.contains(r#"<div class="site-background-layer""#),
            "{html}"
        );
        let own = html.find(&look.head).unwrap();
        assert!(
            html.find(r#""/auth.css?v=4e5f6a7b""#).unwrap() < own,
            "{html}"
        );
        assert!(own < html.find("</head>").unwrap(), "{html}");

        // With nothing set, only eunha's own.
        let plain = render(
            "account_login.html",
            minijinja::context! { lang => "en" },
            &PageLook::default(),
        );
        assert!(!plain.contains("data-site-"), "{plain}");
        assert!(!plain.contains("site-background-layer"), "{plain}");
        assert!(plain.contains(r#"href="/auth.css">"#), "{plain}");
    }
}
