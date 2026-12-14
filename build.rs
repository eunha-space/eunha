//! Keeps `Cargo.toml`'s version metadata and `mastodon.toml` in agreement, and
//! exports both halves of the version to the crate.
//!
//! eunha's releases are tagged `v<semver>+mastodon.<mastodon version>`, e.g.
//! `v0.2.0+mastodon.4.7.0`. The build metadata after `+` names the Mastodon
//! release whose schema and API this build implements; it is not part of the
//! semver ordering, so eunha's own version bumps freely between Mastodon
//! releases. Tags mirror `Cargo.toml`'s `version`, which mirrors this file's
//! check against `mastodon.toml`.

use std::path::Path;

fn main() {
    println!("cargo:rerun-if-changed=mastodon.toml");
    println!("cargo:rerun-if-changed=build.rs");
    // `sqlx::migrate!` reads `migrations/` at compile time, but on stable Rust
    // it cannot tell cargo about the directory, so a new migration would not
    // reach the binary until something else forced a rebuild. Watching the
    // directory here reruns this script, and so recompiles the crate, whenever
    // a migration is added, edited or removed.
    println!("cargo:rerun-if-changed=migrations");

    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR");
    let manifest_path = Path::new(&manifest_dir).join("mastodon.toml");
    let manifest = std::fs::read_to_string(&manifest_path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", manifest_path.display()));

    let mastodon_version = field(&manifest, "version");
    let schema_version = field(&manifest, "schema_version");

    // `0.2.0+mastodon.4.7.0` -> ("0.2.0", "mastodon.4.7.0")
    let full = std::env::var("CARGO_PKG_VERSION").expect("CARGO_PKG_VERSION");
    let (semver, metadata) = full.split_once('+').unwrap_or_else(|| {
        panic!(
            "Cargo.toml version `{full}` is missing its `+mastodon.<version>` build metadata; \
             expected `{full}+mastodon.{mastodon_version}`"
        )
    });

    let expected = format!("mastodon.{mastodon_version}");
    assert_eq!(
        metadata, expected,
        "Cargo.toml version metadata `+{metadata}` disagrees with mastodon.toml \
         (`version = \"{mastodon_version}\"`); expected `+{expected}`"
    );

    println!("cargo:rustc-env=EUNHA_VERSION={semver}");
    println!("cargo:rustc-env=EUNHA_MASTODON_VERSION={mastodon_version}");
    println!("cargo:rustc-env=EUNHA_MASTODON_SCHEMA_VERSION={schema_version}");

    embed_frontend(Path::new(&manifest_dir));
}

/// Writes `frontend_dist.rs` into `OUT_DIR`: the built web frontend as a table
/// of `(path, bytes)`, sorted by path, for `web.rs` to serve when no
/// *frontend/dist* sits beside the running executable.
///
/// Two builds fill the table: one from the crates.io package, and one with
/// `EUNHA_EMBED_FRONTEND=1`, as CI's release and download builds set, so
/// what they ship is the executable alone. `cargo package` always writes
/// *Cargo.toml.orig*, so its presence tells the package's build apart from one
/// in the repository, which otherwise keeps an empty table: there the frontend
/// is served from disk as before, and rebuilding it never recompiles the
/// crate. A build that embeds has to have *frontend/dist*, so one without it
/// fails here, during `cargo publish`'s own verification build or CI's build,
/// instead of shipping an executable with no web frontend.
fn embed_frontend(manifest_dir: &Path) {
    let out = Path::new(&std::env::var("OUT_DIR").expect("OUT_DIR")).join("frontend_dist.rs");
    println!("cargo:rerun-if-env-changed=EUNHA_EMBED_FRONTEND");
    let packaged = manifest_dir.join("Cargo.toml.orig").is_file();
    let requested = std::env::var("EUNHA_EMBED_FRONTEND").is_ok_and(|value| value == "1");
    let dist = manifest_dir.join("frontend").join("dist");

    let mut files = Vec::new();
    if packaged || requested {
        println!("cargo:rerun-if-changed=frontend/dist");
        assert!(
            dist.join("index.html").is_file(),
            "{}",
            if packaged {
                "this package has no built web frontend in frontend/dist; \
                 publish with `mise run crate:publish`, which builds it first"
            } else {
                "EUNHA_EMBED_FRONTEND=1 needs the built web frontend in frontend/dist; \
                 build it first with `mise run frontend`"
            }
        );
        collect(&dist, &dist, &mut files);
        files.sort();
    }

    let mut table = String::from("&[\n");
    for (relative, absolute) in &files {
        table.push_str(&format!(
            "    ({relative:?}, include_bytes!({:?}).as_slice()),\n",
            absolute.display().to_string()
        ));
    }
    table.push_str("]\n");
    std::fs::write(&out, table)
        .unwrap_or_else(|e| panic!("failed to write {}: {e}", out.display()));
}

/// Every file under `dir`, as its `/`-separated path below `root` and its
/// absolute path.
fn collect(root: &Path, dir: &Path, files: &mut Vec<(String, std::path::PathBuf)>) {
    let entries =
        std::fs::read_dir(dir).unwrap_or_else(|e| panic!("failed to read {}: {e}", dir.display()));
    for entry in entries {
        let path = entry.expect("directory entry").path();
        if path.is_dir() {
            collect(root, &path, files);
        } else {
            let relative = path
                .strip_prefix(root)
                .expect("under root")
                .components()
                .map(|c| c.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            files.push((relative, path));
        }
    }
}

/// Pull a bare `key = "value"` out of `mastodon.toml`.
///
/// The manifest is deliberately small and flat so that the build script needs
/// no TOML dependency.
fn field(manifest: &str, key: &str) -> String {
    manifest
        .lines()
        .map(str::trim)
        .filter(|line| !line.starts_with('#'))
        .find_map(|line| {
            let (found, value) = line.split_once('=')?;
            (found.trim() == key).then(|| value.trim().trim_matches('"').to_string())
        })
        .unwrap_or_else(|| panic!("mastodon.toml is missing `{key}`"))
}
