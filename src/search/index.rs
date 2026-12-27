//! The index that lets PostgreSQL find a word in the posts without reading
//! every one of them, for an instance without Elasticsearch.
//!
//! It is over the trigrams of a post's text and content warning, which
//! `ILIKE '%…%'` ([`super::statuses`]) reads. It is eunha's own, on
//! Mastodon's table, and named so that the schema check
//! ([`crate::schema_check`]) knows it. It is no migration: it needs the
//! `pg_trgm` extension, which a server may lack or not let the instance's
//! role create, and an instance with Elasticsearch has no use for it.
//!
//! Mastodon: none

use anyhow::{Context, Result};
use sqlx::PgPool;

/// The index's name.
pub const NAME: &str = "eunha_statuses_text_trgm";

/// What [`ensure`] did.
#[derive(Debug, PartialEq, Eq)]
pub enum Ensured {
    /// Nothing: the index is as it should be.
    AsItWas,
    Built,
    Dropped,
    /// It could not be built, and search goes on without it.
    Unavailable(String),
}

/// Builds the index if the instance searches with PostgreSQL (`wanted`), and
/// drops it otherwise. Posts can be written meanwhile (`CONCURRENTLY`).
pub async fn ensure(db: &PgPool, wanted: bool) -> Result<Ensured> {
    // An index whose build was cut short is there, but not valid.
    let valid: Option<bool> = sqlx::query_scalar(
        "SELECT x.indisvalid FROM pg_index x
         JOIN pg_class c ON c.oid = x.indexrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = $1",
    )
    .bind(NAME)
    .fetch_optional(db)
    .await
    .context("looking for the search index")?;
    if wanted && valid == Some(true) || !wanted && valid.is_none() {
        return Ok(Ensured::AsItWas);
    }
    if valid.is_some() {
        execute(db, format!("DROP INDEX CONCURRENTLY public.{NAME}"))
            .await
            .context("dropping the search index")?;
    }
    if !wanted {
        return Ok(Ensured::Dropped);
    }
    match build(db).await {
        Ok(()) => Ok(Ensured::Built),
        Err(error) => Ok(Ensured::Unavailable(error.to_string())),
    }
}

async fn build(db: &PgPool) -> sqlx::Result<()> {
    execute(
        db,
        "CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA eunha".into(),
    )
    .await?;
    // It may have been there already, in another schema.
    let schema: String = sqlx::query_scalar(
        "SELECT quote_ident(n.nspname) FROM pg_extension e
         JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm'",
    )
    .fetch_one(db)
    .await?;
    execute(
        db,
        format!(
            "CREATE INDEX CONCURRENTLY {NAME} ON public.statuses \
             USING gin (text {schema}.gin_trgm_ops, spoiler_text {schema}.gin_trgm_ops) \
             WHERE deleted_at IS NULL AND reblog_of_id IS NULL"
        ),
    )
    .await
}

async fn execute(db: &PgPool, sql: String) -> sqlx::Result<()> {
    sqlx::query(sqlx::AssertSqlSafe(sql)).execute(db).await?;
    Ok(())
}
