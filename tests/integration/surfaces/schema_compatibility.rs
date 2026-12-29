//! The claim eunha is built on: that its database is one a Mastodon could be
//! pointed at.
//!
//! Every test context runs the migrations against a fresh database, so one of
//! them can be read back and compared against a reference: the structure of a
//! database that Mastodon's own ActiveRecord built from its `db/schema.rb`,
//! recorded by `scripts/build_mastodon_schema.sh`.
//!
//! Recorded rather than parsed, so that nothing of ours stands between the
//! comparison and the truth — and recorded rather than rebuilt, so this needs
//! neither Ruby nor the network. That the vendored `schema.rb` still matches
//! upstream is what `mise run mastodon:status` answers.

use crate::helpers::TestContext;

/// A migrated database is structurally the schema upstream builds — every
/// table, column, type, nullability, index and foreign key the checker knows
/// how to compare.
#[tokio::test]
async fn test_migrations_produce_the_tracked_mastodon_schema() {
    let ctx = TestContext::new("schema-compat").await;

    let live = eunha::mastodon::schema_check::introspect(&ctx.db)
        .await
        .expect("introspect the migrated database");
    let expected = eunha::mastodon::upstream::reference_schema();

    let findings = eunha::mastodon::schema_check::diff(&live, &expected);
    assert!(
        findings.is_empty(),
        "migrations drifted from Mastodon {}:\n{}",
        eunha::version::MASTODON,
        findings
            .iter()
            .map(|f| format!("  {f}"))
            .collect::<Vec<_>>()
            .join("\n")
    );
}

/// The recorded reference is a whole Mastodon schema, not a truncated or empty
/// one — which is what a comparison against it would otherwise silently pass.
#[tokio::test]
async fn test_the_reference_is_a_whole_schema() {
    let reference = eunha::mastodon::upstream::reference_schema();
    assert!(
        reference.tables.len() > 100,
        "the recorded reference looks truncated: {} tables",
        reference.tables.len()
    );
    assert!(
        reference.constraints.len() > 500,
        "the recorded reference has only {} constraints",
        reference.constraints.len()
    );
    assert!(
        reference.constraints.iter().any(|c| c.kind == "f"),
        "no foreign keys were recorded"
    );
    assert!(
        reference.constraints.iter().any(|c| c.kind == "n"),
        "no not-null constraints were recorded"
    );
    assert!(
        !reference.views.is_empty(),
        "Mastodon's views were not recorded"
    );
    // Recorded from a real database, so defaults and index definitions came
    // with it; a reference missing those would compare on less than it claims.
    let accounts = reference.tables.get("accounts").expect("accounts");
    assert!(
        accounts.columns.values().any(|c| c.default.is_some()),
        "no column defaults were recorded"
    );
    assert!(
        accounts.indexes.values().all(|i| !i.definition.is_empty()),
        "an index was recorded without its definition"
    );
}

/// `public.schema_migrations` names the Mastodon migrations this schema was
/// built by, so a database can say what it is without being interrogated —
/// and so a Mastodon booted on it does not try to re-run them.
#[tokio::test]
async fn test_the_database_reports_the_schema_version_it_is_at() {
    let ctx = TestContext::new("schema-version").await;

    let max: Option<String> =
        sqlx::query_scalar("SELECT max(version) FROM public.schema_migrations")
            .fetch_one(&ctx.db)
            .await
            .unwrap();
    assert_eq!(
        max.as_deref(),
        Some(eunha::version::MASTODON_SCHEMA),
        "the ledger should end at the release eunha tracks"
    );

    let environment: Option<String> = sqlx::query_scalar(
        "SELECT value FROM public.ar_internal_metadata WHERE key = 'environment'",
    )
    .fetch_optional(&ctx.db)
    .await
    .unwrap()
    .flatten();
    assert!(
        environment.is_some(),
        "Rails checks ar_internal_metadata before it will touch a database"
    );
}

/// A Mastodon database that grew by migration does not keep its columns in
/// the order `schema.rb` lists them, and eunha has to read it all the same.
///
/// The queries sqlx checks at compile time read their columns by position, so
/// a `SELECT *` against a table whose columns sit in another order reads one
/// column as the next: seoul.earth answered a request with a 500 when a NULL
/// arrived where `accounts.inbox_url` was expected. Moving a column to the end
/// of each table, as dropping and adding it back does, is that database in
/// miniature.
#[tokio::test]
async fn test_columns_in_another_order_read_the_same() {
    let ctx = TestContext::new("column-order").await;

    for statement in [
        "ALTER TABLE accounts DROP COLUMN header_remote_url",
        "ALTER TABLE accounts ADD COLUMN header_remote_url character varying DEFAULT ''::character varying NOT NULL",
        "ALTER TABLE statuses DROP COLUMN spoiler_text",
        "ALTER TABLE statuses ADD COLUMN spoiler_text text DEFAULT ''::text NOT NULL",
    ] {
        sqlx::query(statement).execute(&ctx.db).await.unwrap();
    }

    let me = ctx
        .api
        .get("/api/v1/accounts/verify_credentials", Some(&ctx.bob_token))
        .await;
    assert_eq!(me.status().as_u16(), 200);
    let me: serde_json::Value = me.json().await.unwrap();
    assert_eq!(me["id"], ctx.bob_id.as_str());
    assert_eq!(me["username"], "bob");

    let alice = ctx
        .api
        .get(&format!("/api/v1/accounts/{}", ctx.alice_id), None)
        .await;
    assert_eq!(alice.status().as_u16(), 200);
    let alice: serde_json::Value = alice.json().await.unwrap();
    assert_eq!(alice["username"], "alice");

    let posted = ctx
        .api
        .post_json(
            "/api/v1/statuses",
            Some(&ctx.bob_token),
            &serde_json::json!({
                "status": "read back whole",
                "spoiler_text": "a warning",
                "visibility": "public",
            }),
        )
        .await;
    assert_eq!(posted.status().as_u16(), 200);
    let posted: serde_json::Value = posted.json().await.unwrap();

    let read = ctx
        .api
        .get(
            &format!("/api/v1/statuses/{}", posted["id"].as_str().unwrap()),
            None,
        )
        .await;
    assert_eq!(read.status().as_u16(), 200);
    let read: serde_json::Value = read.json().await.unwrap();
    assert_eq!(read["spoiler_text"], "a warning");
    assert_eq!(read["account"]["username"], "bob");
    assert!(read["content"]
        .as_str()
        .unwrap()
        .contains("read back whole"));
}
