//! `eunha ip_blocks`, `eunha email_domain_blocks`, `eunha
//! canonical_email_blocks` and `eunha upgrade`, which are `tootctl`'s.

use eunha::tootctl::{blocks, upgrade, Recorder};

use crate::helpers::TestContext;

async fn ip_blocks(ctx: &TestContext) -> Vec<(String, i32, String)> {
    sqlx::query_as(
        "SELECT host(ip) || '/' || masklen(ip), severity, comment FROM ip_blocks ORDER BY ip",
    )
    .fetch_all(&ctx.db)
    .await
    .unwrap()
}

#[tokio::test]
async fn ip_blocks_are_added_removed_and_exported() {
    let ctx = TestContext::new("tootctl-ip-blocks").await;
    let console = Recorder::answering(Vec::<String>::new());
    blocks::IpBlocksCommand::Add {
        addresses: vec!["192.0.2.1".into(), "198.51.100.7/24".into(), "nope".into()],
        severity: "no_access".into(),
        comment: Some("spam".into()),
        duration: None,
        force: false,
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(
        ip_blocks(&ctx).await,
        vec![
            ("192.0.2.1/32".into(), 9999, "spam".into()),
            // `IPAddr.new` masks a range's host bits.
            ("198.51.100.0/24".into(), 9999, "spam".into()),
        ]
    );
    assert_eq!(
        console.lines(),
        vec!["nope is invalid", "Added 2, skipped 0, failed 1"]
    );

    // An existing block is kept, unless forced.
    let console = Recorder::answering(Vec::<String>::new());
    blocks::IpBlocksCommand::Add {
        addresses: vec!["192.0.2.1".into()],
        severity: "sign_up_block".into(),
        comment: None,
        duration: Some(3600),
        force: false,
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(
        console.lines(),
        vec![
            "192.0.2.1 is already blocked",
            "Added 0, skipped 1, failed 0"
        ]
    );
    blocks::IpBlocksCommand::Add {
        addresses: vec!["192.0.2.1".into()],
        severity: "sign_up_block".into(),
        comment: None,
        duration: Some(3600),
        force: true,
    }
    .run(&ctx.state, &Recorder::answering(Vec::<String>::new()))
    .await
    .unwrap();
    let (severity, comment, expires): (i32, String, bool) = sqlx::query_as(
        "SELECT severity, comment, expires_at > now() FROM ip_blocks WHERE ip = '192.0.2.1'",
    )
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    assert_eq!((severity, comment.as_str(), expires), (5500, "spam", true));

    // Only `no_access` blocks are exported.
    let console = Recorder::answering(Vec::<String>::new());
    blocks::IpBlocksCommand::Export {
        format: Some("nginx".into()),
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(console.lines(), vec!["deny 198.51.100.0/24;"]);

    // An address inside a range removes nothing without `--force`.
    let console = Recorder::answering(Vec::<String>::new());
    blocks::IpBlocksCommand::Remove {
        addresses: vec!["198.51.100.9".into()],
        force: false,
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(
        console.lines(),
        vec!["198.51.100.9 is not yet blocked", "Removed 0, skipped 1"]
    );
    let console = Recorder::answering(Vec::<String>::new());
    blocks::IpBlocksCommand::Remove {
        addresses: vec!["198.51.100.9".into(), "192.0.2.1".into()],
        force: true,
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(console.lines(), vec!["Removed 2, skipped 0"]);
    assert!(ip_blocks(&ctx).await.is_empty());
}

#[tokio::test]
async fn email_domain_blocks_are_listed_added_and_removed() {
    let ctx = TestContext::new("tootctl-email-blocks").await;
    let console = Recorder::answering(Vec::<String>::new());
    blocks::EmailDomainBlocksCommand::Add {
        domains: vec!["spam.example".into(), "Slow.Example".into()],
        with_dns_records: false,
        allow_with_approval: false,
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(console.lines(), vec!["Added 2, skipped 0"]);
    // A mail server blocked with its domain.
    let parent: i64 =
        sqlx::query_scalar("SELECT id FROM email_domain_blocks WHERE domain = 'spam.example'")
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    sqlx::query(
        "INSERT INTO email_domain_blocks (domain, parent_id, created_at, updated_at)
         VALUES ('mx.spam.example', $1, now(), now())",
    )
    .bind(parent)
    .execute(&ctx.db)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE email_domain_blocks SET allow_with_approval = true WHERE domain = 'slow.example'",
    )
    .execute(&ctx.db)
    .await
    .unwrap();

    let console = Recorder::answering(Vec::<String>::new());
    blocks::EmailDomainBlocksCommand::List {
        only_blocked: false,
        only_with_approval: false,
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(
        console.lines(),
        vec!["spam.example", "  mx.spam.example", "slow.example"]
    );
    let console = Recorder::answering(Vec::<String>::new());
    blocks::EmailDomainBlocksCommand::List {
        only_blocked: false,
        only_with_approval: true,
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(console.lines(), vec!["slow.example"]);
    assert!(blocks::EmailDomainBlocksCommand::List {
        only_blocked: true,
        only_with_approval: true,
    }
    .run(&ctx.state, &Recorder::answering(Vec::<String>::new()))
    .await
    .is_err());

    let console = Recorder::answering(Vec::<String>::new());
    blocks::EmailDomainBlocksCommand::Add {
        domains: vec!["spam.example".into()],
        with_dns_records: false,
        allow_with_approval: false,
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(
        console.lines(),
        vec!["spam.example is already blocked.", "Added 0, skipped 1"]
    );

    // Removing a domain removes its mail servers' blocks.
    let console = Recorder::answering(Vec::<String>::new());
    blocks::EmailDomainBlocksCommand::Remove {
        domains: vec!["spam.example".into(), "other.example".into()],
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(
        console.lines(),
        vec![
            "other.example is not yet blocked.",
            "Removed 2, skipped 1, failed 0"
        ]
    );
    let left: Vec<String> = sqlx::query_scalar("SELECT domain FROM email_domain_blocks")
        .fetch_all(&ctx.db)
        .await
        .unwrap();
    assert_eq!(left, vec!["slow.example"]);
}

#[tokio::test]
async fn canonical_email_blocks_are_found_and_removed() {
    let ctx = TestContext::new("tootctl-canonical-blocks").await;
    // As a suspension stores it: the address in canonical form, hashed.
    let hash = {
        use sha2::{Digest, Sha256};
        hex::encode(Sha256::digest(
            eunha::moderation::signup::canonicalize_email("Some.One+tag@example.com").as_bytes(),
        ))
    };
    sqlx::query(
        "INSERT INTO canonical_email_blocks (canonical_email_hash, created_at, updated_at)
         VALUES ($1, now(), now())",
    )
    .bind(&hash)
    .execute(&ctx.db)
    .await
    .unwrap();

    let console = Recorder::answering(Vec::<String>::new());
    for email in ["someone@example.com", "other@example.com"] {
        blocks::CanonicalEmailBlocksCommand::Find {
            email: email.into(),
        }
        .run(&ctx.state, &console)
        .await
        .unwrap();
    }
    blocks::CanonicalEmailBlocksCommand::Remove {
        email: "Some.One@example.com".into(),
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    blocks::CanonicalEmailBlocksCommand::Find {
        email: "someone@example.com".into(),
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(
        console.lines(),
        vec![
            "someone@example.com is blocked",
            "other@example.com is not blocked",
            "Unblocked Some.One@example.com",
            "someone@example.com is not blocked",
        ]
    );
}

#[tokio::test]
async fn storage_schema_moves_other_servers_files_under_cache() {
    let ctx = TestContext::new("tootctl-upgrade").await;
    let remote: i64 = sqlx::query_scalar(
        r#"INSERT INTO accounts (id, username, domain, display_name, note, url, uri, protocol,
                                 avatar_file_name, created_at, updated_at)
           VALUES ($1, 'far', 'far.example', '', '', '', 'https://far.example/users/far', 1,
                   'a.gif', now(), now())
           RETURNING id"#,
    )
    .bind(eunha::db::snowflake::next_id())
    .fetch_one(&ctx.db)
    .await
    .unwrap();
    let local: i64 = ctx.alice_id.parse().unwrap();
    sqlx::query("UPDATE accounts SET avatar_file_name = 'b.png', avatar_storage_schema_version = NULL WHERE id = $1")
        .bind(local)
        .execute(&ctx.db)
        .await
        .unwrap();
    let partition = eunha::media::int_to_path(remote);
    let original = format!("accounts/avatars/{partition}/original/a.gif");
    let static_png = format!("accounts/avatars/{partition}/static/a.png");
    for key in [&original, &static_png] {
        ctx.state
            .storage
            .store(b"gif", key, "image/gif")
            .await
            .unwrap();
    }
    let local_key = format!(
        "accounts/avatars/{}/original/b.png",
        eunha::media::int_to_path(local)
    );
    ctx.state
        .storage
        .store(b"png", &local_key, "image/png")
        .await
        .unwrap();

    let version = |id: i64| {
        let db = ctx.db.clone();
        async move {
            sqlx::query_scalar::<_, Option<i32>>(
                "SELECT avatar_storage_schema_version FROM accounts WHERE id = $1",
            )
            .bind(id)
            .fetch_one(&db)
            .await
            .unwrap()
        }
    };

    // A dry run moves and records nothing.
    let console = Recorder::answering(Vec::<String>::new());
    upgrade::Command::StorageSchema {
        dry_run: true,
        verbose: true,
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    let lines = console.lines();
    assert!(
        lines.contains(&format!("Moving {original} to cache/{original}")),
        "{lines:?}"
    );
    assert_eq!(
        lines.last().unwrap(),
        "Upgraded storage schema of 2 records (DRY RUN)"
    );
    assert_eq!(version(remote).await, None);
    assert_eq!(ctx.state.storage.get(&original).await.unwrap(), b"gif");

    let console = Recorder::answering(Vec::<String>::new());
    upgrade::Command::StorageSchema {
        dry_run: false,
        verbose: false,
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(
        console.lines(),
        vec!["Upgraded storage schema of 2 records"]
    );
    assert_eq!(version(remote).await, Some(1));
    assert_eq!(version(local).await, Some(1));
    // The remote account's styles are under `cache/` now; the local
    // account's file stays where it was.
    for key in [&original, &static_png] {
        let listed = ctx.state.storage.list(key, None).await.unwrap();
        assert!(listed.iter().all(|(found, _)| found != key), "{key}");
        assert_eq!(
            ctx.state
                .storage
                .get(&format!("cache/{key}"))
                .await
                .unwrap(),
            b"gif"
        );
    }
    assert_eq!(ctx.state.storage.get(&local_key).await.unwrap(), b"png");

    // Nothing is left to upgrade.
    let console = Recorder::answering(Vec::<String>::new());
    upgrade::Command::StorageSchema {
        dry_run: false,
        verbose: false,
    }
    .run(&ctx.state, &console)
    .await
    .unwrap();
    assert_eq!(
        console.lines(),
        vec!["Upgraded storage schema of 0 records"]
    );
}
