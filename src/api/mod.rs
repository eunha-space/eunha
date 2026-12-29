//! The HTTP surfaces eunha serves, apart from ojak's.
//!
//! Mastodon: none

pub mod account;
pub mod ap;
pub mod eunha;
pub mod mastodon;

#[cfg(test)]
mod tests {
    use std::path::Path;

    /// What jobs, federation and commands share with the Mastodon API lives
    /// outside it, so nothing but the pages and the router names it.
    #[test]
    fn nothing_beneath_the_api_reaches_into_it() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let allowed = ["api", "web", "web.rs", "lib.rs"].map(|name| root.join(name));
        let mut pending = vec![root];
        let mut found = vec![];
        while let Some(path) = pending.pop() {
            if allowed.contains(&path) {
                continue;
            }
            if path.is_dir() {
                pending.extend(
                    std::fs::read_dir(&path)
                        .unwrap()
                        .map(|entry| entry.unwrap().path()),
                );
            } else if path.extension().is_some_and(|extension| extension == "rs") {
                let source = std::fs::read_to_string(&path).unwrap();
                found.extend(
                    source
                        .lines()
                        .filter(|line| !line.trim_start().starts_with("//"))
                        .filter(|line| line.contains("api::mastodon"))
                        .map(|line| format!("{}: {}", path.display(), line.trim())),
                );
            }
        }
        assert!(found.is_empty(), "{found:#?}");
    }
}
