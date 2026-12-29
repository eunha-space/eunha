//! What an administrator can do to make the instance look like its own,
//! beyond Mastodon's palette and custom stylesheet: an accent colour of their
//! own (`theme_color = custom` with `accent_color`), the page's background
//! colour in each theme (`background_color`, `background_color_dark`), the
//! font (`font_family`), and links of their own in the navigation
//! (`sidebar_links`). The web app's page carries them: the colours and the
//! font as a `<style>` in its head, the links as a `<meta>` it reads, and the
//! background again as the `theme-color` an installed app's system bars take.
//! The pages the server draws itself carry the same, with the instance's
//! icons and background, which the web app fetches for itself ([`PageLook`]).
//!
//! Mastodon: app/helpers/theme_helper.rb

use crate::{
    settings::{focal_point, hex_colour, Snapshot},
    state::AppState,
};
use serde::Serialize;

/// The fonts `font_family` names, each with its stack. All but `mono` are the
/// reader's own. `mono` is JetBrains Mono, which eunha serves itself
/// (*frontend/public/assets/*), so nothing is fetched from anyone else; what it
/// has no letters for, Korean among them, is drawn in the system's sans-serif,
/// since a browser's own `monospace` may be a dated face there. `default` is
/// eunha's, the system's sans-serif.
pub const FONTS: &[(&str, &str)] = &[
    ("default", ""),
    (
        "serif",
        r#"ui-serif, "Iowan Old Style", "Apple Garamond", Georgia, "Noto Serif", "Noto Serif KR", "Noto Serif CJK KR", serif"#,
    ),
    (
        "rounded",
        r#"ui-rounded, "SF Pro Rounded", "Hiragino Maru Gothic ProN", "Nunito", "Varela Round", system-ui, sans-serif"#,
    ),
    (
        "mono",
        r#""JetBrains Mono", ui-monospace, Menlo, Consolas, system-ui, sans-serif"#,
    ),
];

/// How many links `sidebar_links` may hold, and how long a label may be.
pub const MAX_LINKS: usize = 8;
pub const MAX_LABEL: usize = 40;

/// One of `sidebar_links`: a label and where it goes.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct SidebarLink {
    pub label: String,
    pub url: String,
}

/// `sidebar_links`, one link a line, `Label | https://example.com`. Blank
/// lines are skipped; any other line that does not read so is an error, its
/// line number given.
pub fn parse_links(text: &str) -> Result<Vec<SidebarLink>, String> {
    let mut links = vec![];
    for (index, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let number = index + 1;
        let Some((label, url)) = line.rsplit_once('|') else {
            return Err(format!(
                "line {number} has no `|` between its label and link"
            ));
        };
        let (label, url) = (label.trim(), url.trim());
        if label.is_empty() {
            return Err(format!("line {number} has no label"));
        }
        if label.chars().count() > MAX_LABEL {
            return Err(format!(
                "line {number}'s label is too long (maximum is {MAX_LABEL} characters)"
            ));
        }
        let parsed =
            url::Url::parse(url).map_err(|_| format!("line {number}'s link is invalid"))?;
        if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
            return Err(format!(
                "line {number}'s link is not an http or https address"
            ));
        }
        links.push(SidebarLink {
            label: label.to_owned(),
            url: parsed.to_string(),
        });
    }
    if links.len() > MAX_LINKS {
        return Err(format!("has too many links (maximum is {MAX_LINKS})"));
    }
    Ok(links)
}

/// The site's palette, for `data-site-palette`: `custom` while `theme_color`
/// says so and `accent_color` holds a colour, else one of eunha's.
pub fn site_palette(settings: &Snapshot) -> &'static str {
    if custom_accent(settings).is_some() {
        "custom"
    } else {
        crate::site::palettes::or_default(&settings.string("theme_color"))
    }
}

/// The site's accent as hex, for what reads only that (nodeinfo's
/// `themeColor`).
pub fn site_accent(settings: &Snapshot) -> String {
    custom_accent(settings).unwrap_or_else(|| {
        crate::site::palettes::accent(&settings.string("theme_color")).to_owned()
    })
}

fn custom_accent(settings: &Snapshot) -> Option<String> {
    let accent = settings.string("accent_color");
    (settings.string("theme_color") == "custom" && hex_colour(accent.trim()))
        .then(|| accent.trim().to_owned())
}

fn colour(settings: &Snapshot, key: &str) -> Option<String> {
    let value = settings.string(key);
    hex_colour(value.trim()).then(|| value.trim().to_owned())
}

/// eunha's own grounds, `--brand-cream` and `--brand-navy` in styles.css, as
/// hex for what cannot read `oklch()`.
pub const CREAM: &str = "#f8f4eb";
pub const NAVY: &str = "#00102a";

/// The page's ground in the light and the dark theme: the administrator's
/// `background_color` and `background_color_dark`, else eunha's cream and
/// navy.
pub fn grounds(settings: &Snapshot) -> (String, String) {
    (
        colour(settings, "background_color").unwrap_or_else(|| CREAM.to_owned()),
        colour(settings, "background_color_dark").unwrap_or_else(|| NAVY.to_owned()),
    )
}

/// Mastodon's `theme_color_tags`: a `theme-color` for each colour scheme,
/// which an installed app's status bar takes on. Here they are the page's
/// own ground rather than a fixed colour, so the bar runs into the page; the
/// web app then keeps one tag in step with the theme the reader picked
/// (frontend/src/lib/system-bars.ts).
pub fn theme_color_tags(settings: &Snapshot) -> String {
    let (light, dark) = grounds(settings);
    format!(
        r#"<meta name="theme-color" content="{light}" media="(prefers-color-scheme: light)" /><meta name="theme-color" content="{dark}" media="(prefers-color-scheme: dark)" />"#
    )
}

/// The `<style>` the page's head carries for these settings, or nothing when
/// none is set. Every value in it is a checked hex colour or one of
/// [`FONTS`]' stacks, so nothing an administrator typed reaches it raw.
pub fn style(settings: &Snapshot) -> String {
    let mut css = String::new();
    // The accent as a palette of its own (styles.css's `--palette-*`): in the
    // light theme no lighter than will carry the cream text on it, in the
    // dark one no darker than will carry the navy, so whatever is picked
    // stays legible on its buttons. The complement turns the hue halfway.
    if let Some(accent) = custom_accent(settings) {
        css.push_str(&format!(
            ":root[data-palette=\"custom\"]{{\
             --palette-light:oklch(from {accent} min(l, 0.52) c h);\
             --palette-dark:oklch(from {accent} max(l, 0.78) c h);\
             --palette-complement-light:oklch(from {accent} min(l, 0.52) c calc(h + 150));\
             --palette-complement-dark:oklch(from {accent} max(l, 0.78) c calc(h + 150))}}"
        ));
    }
    // The page's ground, and the surfaces drawn from it: cards a little
    // lighter, the muted panels, the sidebar, borders and fields a little
    // darker in the light theme and lighter in the dark one, as eunha's own
    // cream and navy are. A token left out here stays cream or navy: the
    // composer writing a message is drawn on `--secondary`.
    if let Some(ground) = colour(settings, "background_color") {
        css.push_str(&format!(
            ":root:not(.dark){{--background:{ground};\
             --card:color-mix(in oklab, {ground} 70%, white);\
             --popover:color-mix(in oklab, {ground} 70%, white);\
             --secondary:color-mix(in oklab, {ground} 95%, black);\
             --muted:color-mix(in oklab, {ground} 95%, black);\
             --accent:color-mix(in oklab, {ground} 92%, black);\
             --border:color-mix(in oklab, {ground} 90%, black);\
             --input:color-mix(in oklab, {ground} 84%, black);\
             --sidebar:color-mix(in oklab, {ground} 95%, black);\
             --sidebar-accent:color-mix(in oklab, {ground} 92%, black);\
             --sidebar-border:color-mix(in oklab, {ground} 90%, black)}}"
        ));
    }
    // Near black, equal steps of lightness are far smaller to the eye (12%
    // white in #000000 is #060606), so in the dark theme each surface is also
    // no darker than its token on eunha's own navy (styles.css's `.dark`).
    if let Some(ground) = colour(settings, "background_color_dark") {
        css.push_str(&format!(
            ":root.dark{{--background:{ground};\
             --card:oklch(from color-mix(in oklab, {ground} 94%, white) max(l, 0.207) c h);\
             --popover:oklch(from color-mix(in oklab, {ground} 94%, white) max(l, 0.207) c h);\
             --secondary:oklch(from color-mix(in oklab, {ground} 92%, white) max(l, 0.225) c h);\
             --muted:oklch(from color-mix(in oklab, {ground} 92%, white) max(l, 0.225) c h);\
             --accent:oklch(from color-mix(in oklab, {ground} 88%, white) max(l, 0.271) c h);\
             --border:oklch(from color-mix(in oklab, {ground} 88%, white) max(l, 0.271) c h);\
             --input:oklch(from color-mix(in oklab, {ground} 81%, white) max(l, 0.334) c h);\
             --sidebar:oklch(from color-mix(in oklab, {ground} 94%, white) max(l, 0.207) c h);\
             --sidebar-accent:oklch(from color-mix(in oklab, {ground} 88%, white) max(l, 0.271) c h);\
             --sidebar-border:oklch(from color-mix(in oklab, {ground} 88%, white) max(l, 0.271) c h)}}"
        ));
    }
    let font = settings.string("font_family");
    if let Some((_, stack)) = FONTS
        .iter()
        .find(|(name, stack)| *name == font && !stack.is_empty())
    {
        css.push_str(&format!(
            ":root{{--font-sans:{stack}}}html{{font-family:{stack}}}"
        ));
        // JetBrains Mono would join a post's `!=` or `->` into one symbol.
        if font == "mono" {
            css.push_str("html{font-variant-ligatures:none}");
        }
    }
    if css.is_empty() {
        return css;
    }
    format!(r#"<style id="site-look">{css}</style>"#)
}

/// The custom stylesheet's `<link>`, named by its digest as Mastodon's
/// `custom_stylesheet` names it, or nothing while there is none.
pub fn custom_css_link(settings: &Snapshot) -> String {
    use sha2::{Digest, Sha256};
    let css = settings.string("custom_css");
    if css.trim().is_empty() {
        return String::new();
    }
    let digest = hex::encode(Sha256::digest(css.as_bytes()));
    format!(
        r#"<link rel="stylesheet" media="all" href="/css/custom-{}.css" />"#,
        &digest[..8]
    )
}

/// The instance's look as the server-rendered pages take it: what
/// *templates/_layout.html* adds for sign-in, sign-up and the rest, so that
/// they are drawn as the web app is. Nothing in it is a secret, and a visitor
/// who has not signed in sees all of it.
#[derive(Debug, Default, serde::Serialize)]
pub struct PageLook {
    /// `data-site-palette` ([`site_palette`]).
    pub palette: &'static str,
    /// [`theme_color_tags`], ahead of the script that picks the theme.
    pub theme_color: String,
    /// The icons, [`style`], the background's properties, and the custom
    /// stylesheet, which comes last so that it can override the others.
    pub head: String,
    /// `background_phones`, while there is a background to draw.
    pub background: Option<String>,
    /// What names this build's own stylesheet, */auth.css*, in its link
    /// ([`crate::web::auth_css_digest`]).
    pub auth_css: Option<String>,
}

impl PageLook {
    pub async fn load(state: &AppState) -> Self {
        let settings = Snapshot::load(state).await;
        let uploads = crate::site::uploads::all(state).await.unwrap_or_default();
        let url = |var: &str, style: &str| {
            uploads
                .iter()
                .find(|upload| upload.var == var)
                .and_then(|upload| upload.url(state, style))
        };

        let mut head = crate::web::icon_links(
            &state.urls.web_domain,
            |size| url("favicon", &size.to_string()),
            |size| url("app_icon", &size.to_string()),
        );
        // The symbols *index.html* names, unless a favicon stands alone.
        if uploads.iter().all(|upload| upload.var != "favicon") {
            head.push_str(concat!(
                r#"<link rel="icon" type="image/svg+xml" href="/eunha-symbol-light.svg" media="(prefers-color-scheme: light)" />"#,
                r#"<link rel="icon" type="image/svg+xml" href="/eunha-symbol-dark.svg" media="(prefers-color-scheme: dark)" />"#,
            ));
        }
        head.push_str(&style(&settings));
        let mut background = None;
        if let Some(image) = url("background", "original") {
            let options = BackgroundOptions::read(
                &settings,
                url("background_dark", "original"),
                url("background_portrait", "original"),
            );
            head.push_str(&background_style(&image, &options));
            background = Some(options.phones);
        }
        head.push_str(&custom_css_link(&settings));

        Self {
            palette: site_palette(&settings),
            theme_color: theme_color_tags(&settings),
            head,
            background,
            auth_css: crate::web::auth_css_digest().await,
        }
    }
}

/// `backgroundProperties` in frontend/src/lib/site-background.ts, as a
/// `<style>`: how `.site-background-layer` draws `image`. Keep the two in
/// step.
fn background_style(image: &str, options: &BackgroundOptions) -> String {
    let size = match (options.fit.as_str(), options.tile_width) {
        ("tile", Some(width)) => format!("{width}px auto"),
        ("tile" | "original", _) => "auto".to_owned(),
        ("contain", _) => "contain".to_owned(),
        ("stretch", _) => "100% 100%".to_owned(),
        _ => "cover".to_owned(),
    };
    let repeat = if options.fit == "tile" {
        "repeat"
    } else {
        "no-repeat"
    };
    let [x, y] = options.focal_point;
    let mut css = format!(
        "--sb-image:{};--sb-size:{size};--sb-position:{x}% {y}%;--sb-repeat:{repeat};\
         --sb-fade:{}%;--sb-fade-dark:{}%;--sb-blur:{}px",
        css_url(image),
        options.fade,
        options.dark_fade,
        options.blur,
    );
    if let Some(fill) = &options.fill {
        css.push_str(&format!(";--sb-fill:{fill}"));
    }
    if let Some(dark) = &options.dark {
        css.push_str(&format!(";--sb-image-dark:{}", css_url(dark)));
    }
    if let Some(portrait) = &options.portrait {
        css.push_str(&format!(";--sb-image-portrait:{}", css_url(portrait)));
    }
    format!(r#"<style id="site-background">:root{{{css}}}</style>"#)
}

/// `url("…")`, with whatever could end the string or the `<style>` around it
/// written as a CSS escape.
fn css_url(url: &str) -> String {
    let mut css = String::from("url(\"");
    for c in url.chars() {
        if matches!(c, '"' | '\\' | '<' | '>') || c.is_control() {
            css.push_str(&format!("\\{:x} ", c as u32));
        } else {
            css.push(c);
        }
    }
    css.push_str("\")");
    css
}

/// `sidebar_links` as the JSON the web app reads, or `None` when there are
/// none, or the setting no longer reads (it is checked when saved).
pub fn links_json(settings: &Snapshot) -> Option<String> {
    let links = parse_links(&settings.string("sidebar_links")).ok()?;
    (!links.is_empty()).then(|| serde_json::to_string(&links).unwrap_or_default())
}

/// The `background_*` settings, read for the web client.
#[derive(Debug, Serialize)]
pub struct BackgroundOptions {
    /// `cover`, `contain`, `tile`, `stretch` or `original`.
    pub fit: String,
    /// The point of the picture kept in view, in percent from its left and
    /// top edges.
    pub focal_point: [u8; 2],
    /// A tile's width in CSS pixels; its own width when absent.
    pub tile_width: Option<i64>,
    /// `#rrggbb` behind the picture; the page's own colour when absent.
    pub fill: Option<String>,
    /// How far the picture is faded into the page's colour, in percent.
    pub fade: i64,
    /// The same in the dark theme.
    pub dark_fade: i64,
    /// Its blur, in CSS pixels.
    pub blur: i64,
    /// The picture for the dark theme, if one was uploaded.
    pub dark: Option<String>,
    /// The picture for a window taller than it is wide, if one was uploaded.
    pub portrait: Option<String>,
    /// `none`, or `drawer`: behind the navigation drawer on a phone, where
    /// the reading column hides the page's own background.
    pub phones: String,
}

impl BackgroundOptions {
    pub(crate) fn read(
        snapshot: &Snapshot,
        dark: Option<String>,
        portrait: Option<String>,
    ) -> Self {
        let pick = |key: &str, allowed: &[&str], fallback: &str| {
            let value = snapshot.string(key);
            if allowed.contains(&value.as_str()) {
                value
            } else {
                fallback.to_owned()
            }
        };
        let fade = snapshot
            .integer("background_fade")
            .unwrap_or(0)
            .clamp(0, 90);
        Self {
            fit: pick(
                "background_fit",
                &["cover", "contain", "tile", "stretch", "original"],
                "cover",
            ),
            focal_point: focal_point(&snapshot.string("background_focal_point"))
                .map_or([50, 50], |(x, y)| [x, y]),
            tile_width: snapshot
                .integer("background_tile_width")
                .map(|w| w.clamp(16, 4000)),
            fill: Some(snapshot.string("background_fill"))
                .map(|f| f.trim().to_owned())
                .filter(|f| hex_colour(f)),
            fade,
            dark_fade: snapshot
                .integer("background_dark_fade")
                .map_or(fade, |f| f.clamp(0, 90)),
            blur: snapshot
                .integer("background_blur")
                .unwrap_or(0)
                .clamp(0, 20),
            dark,
            portrait,
            phones: pick("background_phones", &["none", "drawer"], "drawer"),
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::site::look::*;

    #[test]
    fn links_read_one_a_line() {
        let links =
            parse_links("Blog | https://blog.example/\n\n Rules|https://example.com/rules ")
                .unwrap();
        assert_eq!(
            links,
            vec![
                SidebarLink {
                    label: "Blog".into(),
                    url: "https://blog.example/".into()
                },
                SidebarLink {
                    label: "Rules".into(),
                    url: "https://example.com/rules".into()
                },
            ]
        );
        // The last `|` divides them, so a label may carry one.
        assert_eq!(
            parse_links("A | B | https://x.example/").unwrap()[0].label,
            "A | B"
        );
    }

    /// The stack names the font the web client's code and the sign-in pages'
    /// codes are drawn in, and the files both stylesheets load are there.
    #[test]
    fn monospace_is_the_font_eunha_serves() {
        let stack = FONTS.iter().find(|(name, _)| *name == "mono").unwrap().1;
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("frontend");
        let read = |path: &str| std::fs::read_to_string(root.join(path)).unwrap();
        let app = read("src/styles.css");
        assert!(app.contains(&format!("--font-mono: {stack};")));
        let faces = "assets/jetbrains-mono-6.0.1/index.css";
        assert!(app.contains(&format!("@import \"../public/{faces}\";")));
        assert!(read("public/auth.css").contains(&format!("@import url('/{faces}');")));
        let faces = read(&format!("public/{faces}"));
        let files: Vec<_> = faces
            .split("url(/")
            .skip(1)
            .map(|rest| rest.split_once(')').unwrap().0)
            .collect();
        assert_eq!(files.len(), 14);
        for file in files {
            assert!(root.join("public").join(file).is_file(), "{file}");
        }
    }

    #[test]
    fn the_background_is_drawn_as_the_web_app_draws_it() {
        let mut options = BackgroundOptions {
            fit: "cover".into(),
            focal_point: [20, 80],
            tile_width: Some(120),
            fill: None,
            fade: 30,
            dark_fade: 40,
            blur: 4,
            dark: None,
            portrait: None,
            phones: "drawer".into(),
        };
        assert_eq!(
            background_style("https://media.example/a.png", &options),
            concat!(
                r#"<style id="site-background">:root{--sb-image:url("https://media.example/a.png");"#,
                "--sb-size:cover;--sb-position:20% 80%;--sb-repeat:no-repeat;",
                "--sb-fade:30%;--sb-fade-dark:40%;--sb-blur:4px}</style>"
            )
        );

        options.fit = "tile".into();
        options.fill = Some("#14224a".into());
        options.dark = Some("https://media.example/dark.png".into());
        let css = background_style("https://media.example/a.png", &options);
        assert!(css.contains("--sb-size:120px auto;"), "{css}");
        assert!(css.contains("--sb-repeat:repeat;"), "{css}");
        assert!(css.contains(";--sb-fill:#14224a;"), "{css}");
        assert!(
            css.contains(r#";--sb-image-dark:url("https://media.example/dark.png")}"#),
            "{css}"
        );
    }

    #[test]
    fn a_url_cannot_leave_its_style() {
        assert_eq!(
            css_url(r#"/a"b\c</style>.png"#),
            r#"url("/a\22 b\5c c\3c /style\3e .png")"#
        );
    }

    #[test]
    fn links_refuse_what_does_not_read() {
        assert!(parse_links("no bar here").unwrap_err().contains("line 1"));
        assert!(parse_links("Bad | javascript:alert(1)").is_err());
        assert!(parse_links("Bad | ftp://example.com/").is_err());
        assert!(parse_links(" | https://example.com/").is_err());
        let many = (0..=MAX_LINKS)
            .map(|i| format!("L{i} | https://e.example/{i}"))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(parse_links(&many).is_err());
    }
}
