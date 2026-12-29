//! eunha's colour palettes, which Mastodon's `theme_color` names: the site's
//! `Setting.theme_color` and a member's `web.theme_color`. Mastodon's are the
//! accent colours of its default theme (`indigo`, `lime`, …, from
//! *config/themes.yml*); eunha's are its own, drawn from its logo. A value
//! that is not one of them, such as a Mastodon colour left by an imported
//! database, reads as the first, as Mastodon's `ThemeHelper#theme_color`
//! falls back to the first colour its theme has.
//!
//! Mastodon: app/lib/themes.rb
//! Mastodon: app/helpers/theme_helper.rb

/// Each palette's name, and its accent as the light theme draws it
/// (*frontend/src/styles.css*), written as hex for what reads only that.
pub const PALETTES: &[(&str, &str)] = &[
    ("mint", "#197a68"),
    ("lilac", "#6b48a9"),
    ("ocean", "#0062ac"),
    ("rose", "#a3314d"),
    ("amber", "#845011"),
];

/// `name` when it is one of eunha's palettes.
pub fn known(name: &str) -> Option<&'static str> {
    PALETTES
        .iter()
        .find(|(palette, _)| *palette == name)
        .map(|(palette, _)| *palette)
}

/// The palette `name` is, or the first.
pub fn or_default(name: &str) -> &'static str {
    known(name).unwrap_or(PALETTES[0].0)
}

/// The accent of the palette `name` is, or of the first.
pub fn accent(name: &str) -> &'static str {
    let name = or_default(name);
    PALETTES
        .iter()
        .find(|(palette, _)| *palette == name)
        .map_or(PALETTES[0].1, |(_, accent)| accent)
}

#[cfg(test)]
mod tests {
    use crate::site::palettes::*;

    #[test]
    fn an_unknown_colour_reads_as_the_first_palette() {
        assert_eq!(or_default("lilac"), "lilac");
        assert_eq!(or_default("indigo"), "mint");
        assert_eq!(accent("indigo"), "#197a68");
        assert_eq!(accent("ocean"), "#0062ac");
        assert_eq!(known("indigo"), None);
    }
}
