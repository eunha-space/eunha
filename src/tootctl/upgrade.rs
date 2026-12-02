//! `tootctl upgrade storage-schema`: move the files of records stored before
//! Paperclip's storage schema 1 to where schema 1 keeps them, and record the
//! new schema. Schema 1 put the copies of what other servers have under
//! `cache/`; a local record's files stay where they are and only its schema
//! is recorded.
//!
//! eunha keeps no copies of remote media (see the divergence
//! `remote-account-images-not-downloaded`), so the files moved are ones a
//! Mastodon once kept and a Mastodon sharing the database still reads.
//!
//! Mastodon: lib/mastodon/cli/upgrade.rb

use super::console::{dry_run_suffix, Console};
use crate::state::AppState;

/// `Mastodon::CLI::Upgrade::CURRENT_STORAGE_SCHEMA_VERSION`.
const CURRENT_STORAGE_SCHEMA_VERSION: i32 = 1;

#[derive(clap::Subcommand, Debug)]
pub enum Command {
    /// Move every file attachment stored under an older storage schema to
    /// where the current one keeps it, as `tootctl upgrade storage-schema`
    /// does. Most likely takes a long time.
    #[command(name = "storage-schema", alias = "storage_schema")]
    StorageSchema {
        /// Say what would be moved, moving and recording nothing.
        #[arg(long)]
        dry_run: bool,
        /// Name each file as it is moved.
        #[arg(short, long)]
        verbose: bool,
    },
}

// The SQL below is assembled from the constant names in `ATTACHMENTS` alone.

/// One Paperclip attachment of one model: its table, its columns' prefix,
/// the path segment Paperclip names it by, and its styles.
struct Attachment {
    table: &'static str,
    /// `<column>_file_name` and `<column>_storage_schema_version`.
    column: &'static str,
    /// `:class/:attachment`.
    path: &'static str,
    /// When a record of `table` is local (`local?`), as SQL; `false` for a
    /// model whose every record is another server's.
    local: &'static str,
    styles: fn(&str) -> Vec<(&'static str, String)>,
}

/// `original` alone.
fn original(name: &str) -> Vec<(&'static str, String)> {
    vec![("original", name.to_owned())]
}

fn stem(name: &str) -> &str {
    name.rsplit_once('.').map_or(name, |(stem, _)| stem)
}

/// `original`, and `static`, a PNG beside it.
fn with_static(name: &str) -> Vec<(&'static str, String)> {
    vec![
        ("original", name.to_owned()),
        ("static", format!("{}.png", stem(name))),
    ]
}

/// `original`, and `small`, kept under the original's name or, for a GIF or
/// a video, a PNG's, and for a converted image a JPEG's.
fn with_small(name: &str) -> Vec<(&'static str, String)> {
    let mut styles = vec![("original", name.to_owned()), ("small", name.to_owned())];
    for format in ["png", "jpeg"] {
        let small = format!("{}.{format}", stem(name));
        if small != name {
            styles.push(("small", small));
        }
    }
    styles
}

/// `klasses` and their `attachment_definitions`.
const ATTACHMENTS: &[Attachment] = &[
    Attachment {
        table: "accounts",
        column: "avatar",
        path: "accounts/avatars",
        local: "domain IS NULL",
        styles: with_static,
    },
    Attachment {
        table: "accounts",
        column: "header",
        path: "accounts/headers",
        local: "domain IS NULL",
        styles: with_static,
    },
    Attachment {
        table: "custom_emojis",
        column: "image",
        path: "custom_emojis/images",
        local: "domain IS NULL",
        styles: with_static,
    },
    Attachment {
        table: "media_attachments",
        column: "file",
        path: "media_attachments/files",
        local: "COALESCE(remote_url, '') = ''",
        styles: with_small,
    },
    Attachment {
        table: "media_attachments",
        column: "thumbnail",
        path: "media_attachments/thumbnails",
        local: "COALESCE(remote_url, '') = ''",
        styles: original,
    },
    Attachment {
        table: "preview_cards",
        column: "image",
        path: "preview_cards/images",
        local: "false",
        styles: original,
    },
];

impl Command {
    pub async fn run(self, state: &AppState, console: &dyn Console) -> anyhow::Result<()> {
        match self {
            Self::StorageSchema { dry_run, verbose } => {
                let records = storage_schema(state, console, dry_run, verbose).await?;
                console.say(&format!(
                    "Upgraded storage schema of {records} records{}",
                    dry_run_suffix(dry_run)
                ));
                Ok(())
            }
        }
    }
}

/// Whether `key` is stored.
async fn exists(state: &AppState, key: &str) -> anyhow::Result<bool> {
    Ok(state
        .storage
        .list(key, None)
        .await?
        .first()
        .is_some_and(|(found, _)| found == key))
}

/// `upgrade_storage_s3` for one style: move the object from where the old
/// schema keeps it to where the current one does, if it is there. `false`
/// when the move failed.
async fn move_style(
    state: &AppState,
    console: &dyn Console,
    from: &str,
    to: &str,
    dry_run: bool,
    verbose: bool,
) -> bool {
    match exists(state, from).await {
        Ok(true) => {}
        Ok(false) => return true,
        Err(error) => {
            console.say(&format!("Error processing {from}: {error}"));
            return false;
        }
    }
    if verbose {
        console.say(&format!("Moving {from} to {to}"));
    }
    if dry_run {
        return true;
    }
    let moved = async {
        let bytes = state.storage.get(from).await?;
        let content_type = mime_guess::from_path(to)
            .first_or_octet_stream()
            .to_string();
        state.storage.store(&bytes, to, &content_type).await?;
        state.storage.delete(from).await?;
        anyhow::Ok(())
    }
    .await;
    match moved {
        Ok(()) => true,
        Err(error) => {
            console.say(&format!("Error processing {from}: {error}"));
            false
        }
    }
}

/// Upgrade every record, and say how many changed.
async fn storage_schema(
    state: &AppState,
    console: &dyn Console,
    dry_run: bool,
    verbose: bool,
) -> anyhow::Result<u64> {
    use std::collections::BTreeSet;

    // A record counts once however many of its attachments changed.
    let mut changed: BTreeSet<(&'static str, i64)> = BTreeSet::new();
    for attachment in ATTACHMENTS {
        let mut after = i64::MIN;
        loop {
            let rows: Vec<(i64, String, bool)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
                "SELECT id, {column}_file_name, {local} FROM {table}
                  WHERE id > $1 AND COALESCE({column}_file_name, '') <> ''
                    AND COALESCE({column}_storage_schema_version, 0) < $2
                  ORDER BY id LIMIT $3",
                column = attachment.column,
                local = attachment.local,
                table = attachment.table,
            )))
            .bind(after)
            .bind(CURRENT_STORAGE_SCHEMA_VERSION)
            .bind(super::BATCH)
            .fetch_all(&state.db)
            .await?;
            let Some(&(last, _, _)) = rows.last() else {
                break;
            };
            after = last;
            for (id, name, local) in rows {
                let partition = crate::media::int_to_path(id);
                let mut upgraded = false;
                for (style, file) in (attachment.styles)(&name) {
                    let key = format!("{}/{partition}/{style}/{file}", attachment.path);
                    // `:prefix_path`: `cache/` for another server's, once
                    // the schema is 1.
                    let success = local
                        || move_style(
                            state,
                            console,
                            &key,
                            &format!("cache/{key}"),
                            dry_run,
                            verbose,
                        )
                        .await;
                    if style == "original" && success {
                        upgraded = true;
                    }
                }
                if upgraded {
                    if !dry_run {
                        sqlx::query(sqlx::AssertSqlSafe(format!(
                            "UPDATE {table} SET {column}_storage_schema_version = $2 WHERE id = $1",
                            table = attachment.table,
                            column = attachment.column,
                        )))
                        .bind(id)
                        .bind(CURRENT_STORAGE_SCHEMA_VERSION)
                        .execute(&state.db)
                        .await?;
                    }
                    changed.insert((attachment.table, id));
                }
            }
        }
    }
    Ok(changed.len() as u64)
}

#[cfg(test)]
mod tests {
    use super::{with_small, with_static};

    #[test]
    fn styles_are_named_as_paperclip_names_them() {
        assert_eq!(
            with_static("a.gif"),
            vec![
                ("original", "a.gif".to_owned()),
                ("static", "a.png".to_owned())
            ]
        );
        assert_eq!(
            with_small("a.mp4"),
            vec![
                ("original", "a.mp4".to_owned()),
                ("small", "a.mp4".to_owned()),
                ("small", "a.png".to_owned()),
                ("small", "a.jpeg".to_owned()),
            ]
        );
        assert_eq!(with_small("a.png").len(), 3);
    }
}
