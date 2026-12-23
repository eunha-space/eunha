//! What an administrator can do to make the instance look like its own,
//! beyond Mastodon's palette and custom stylesheet: an accent colour of their
//! own (`theme_color = custom` with `accent_color`), the page's background
//! colour in each theme (`background_color`, `background_color_dark`), the
//! font (`font_family`), and links of their own in the navigation
//! (`sidebar_links`). The web app's page carries them: the colours and the
//! font as a `<style>` in its head, the links as a `<meta>` it reads, and the
//! background again as the `theme-color` an installed app's system bars take.
//!
//! Mastodon: app/helpers/theme_helper.rb

use crate::settings::{hex_colour, Snapshot};

/// The fonts `font_family` names, each with its stack. eunha serves no font
/// files: each stack is the reader's own, so nothing is fetched from anyone.
/// `default` is eunha's, the system's sans-serif.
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
        r#"ui-monospace, "SF Mono", "Cascadia Mono", "Roboto Mono", "D2Coding", Menlo, Consolas, monospace"#,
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
        crate::palettes::or_default(&settings.string("theme_color"))
    }
}

/// The site's accent as hex, for what reads only that (nodeinfo's
/// `themeColor`).
pub fn site_accent(settings: &Snapshot) -> String {
    custom_accent(settings)
        .unwrap_or_else(|| crate::palettes::accent(&settings.string("theme_color")).to_owned())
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
    }
    if css.is_empty() {
        return css;
    }
    format!(r#"<style id="site-look">{css}</style>"#)
}

/// `sidebar_links` as the JSON the web app reads, or `None` when there are
/// none, or the setting no longer reads (it is checked when saved).
pub fn links_json(settings: &Snapshot) -> Option<String> {
    let links = parse_links(&settings.string("sidebar_links")).ok()?;
    (!links.is_empty()).then(|| serde_json::to_string(&links).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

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
