//! `tootctl ip_blocks`, `tootctl email_domain_blocks` and `tootctl
//! canonical_email_blocks`: the sign-up and access blocks in bulk, from the
//! command line. Like upstream's, they write no audit log entry.
//!
//! Mastodon: lib/mastodon/cli/ip_blocks.rb
//! Mastodon: lib/mastodon/cli/email_domain_blocks.rb
//! Mastodon: lib/mastodon/cli/canonical_email_blocks.rb

use anyhow::bail;

use super::console::Console;
use crate::db::models::ip_severity;
use crate::remote_ip::Cidr;
use crate::state::AppState;

/// `tootctl ip_blocks`.
#[derive(clap::Subcommand, Debug)]
pub enum IpBlocksCommand {
    /// Add one or more IP blocks, as `tootctl ip_blocks add` does.
    ///
    /// CIDR ranges are blocked whole. An address that is already blocked is
    /// skipped unless `--force` overwrites its block.
    Add {
        #[arg(value_name = "IP")]
        addresses: Vec<String>,
        /// `sign_up_requires_approval`, `sign_up_block` or `no_access`.
        #[arg(long, value_parser = ["sign_up_requires_approval", "sign_up_block", "no_access"])]
        severity: String,
        #[arg(short, long)]
        comment: Option<String>,
        /// How long the block lasts, in seconds; for good without it.
        #[arg(short, long)]
        duration: Option<i64>,
        /// Overwrite existing blocks.
        #[arg(short, long)]
        force: bool,
    },
    /// Remove one or more IP blocks, as `tootctl ip_blocks remove` does.
    ///
    /// Only the blocks within each address are removed, unless `--force`
    /// also removes those of ranges that cover it.
    Remove {
        #[arg(value_name = "IP")]
        addresses: Vec<String>,
        #[arg(short, long)]
        force: bool,
    },
    /// Print the `no_access` blocks, as `tootctl ip_blocks export` does.
    Export {
        /// `plain` (CIDR per line) or `nginx` (`deny` rules).
        #[arg(short, long, value_parser = ["plain", "nginx"])]
        format: Option<String>,
    },
}

/// `tootctl email_domain_blocks`.
#[derive(clap::Subcommand, Debug)]
pub enum EmailDomainBlocksCommand {
    /// List blocked e-mail domains with the mail servers blocked with them,
    /// as `tootctl email_domain_blocks list` does.
    List {
        /// Only domains that cannot sign up at all.
        #[arg(long)]
        only_blocked: bool,
        /// Only domains whose sign-ups wait for approval.
        #[arg(long)]
        only_with_approval: bool,
    },
    /// Block e-mail domains, as `tootctl email_domain_blocks add` does.
    Add {
        #[arg(value_name = "DOMAIN")]
        domains: Vec<String>,
        /// Block the domains' mail servers (MX records) as well.
        #[arg(long)]
        with_dns_records: bool,
        /// Let them sign up, to be approved by hand.
        #[arg(long)]
        allow_with_approval: bool,
    },
    /// Remove e-mail domain blocks, and those of their mail servers, as
    /// `tootctl email_domain_blocks remove` does.
    Remove {
        #[arg(value_name = "DOMAIN")]
        domains: Vec<String>,
    },
}

/// `tootctl canonical_email_blocks`.
#[derive(clap::Subcommand, Debug)]
pub enum CanonicalEmailBlocksCommand {
    /// Say whether an address is among the canonical e-mail blocks, as
    /// `tootctl canonical_email_blocks find` does.
    ///
    /// Suspending a local account blocks a hash of its address in canonical
    /// form, so that it cannot sign up again.
    Find { email: String },
    /// Remove an address's canonical e-mail block, as `tootctl
    /// canonical_email_blocks remove` does.
    Remove { email: String },
}

/// `IPAddr.new`: an address, or a range in CIDR notation, as the database
/// keeps it.
fn cidr(address: &str) -> Option<String> {
    if address.contains('/') {
        let (_, prefix) = address.split_once('/')?;
        let prefix: u8 = prefix.parse().ok()?;
        let parsed = Cidr::parse(address)?;
        let max = if parsed.addr.is_ipv4() { 32 } else { 128 };
        if prefix > max {
            return None;
        }
    }
    Cidr::parse(address).map(|c| format!("{}/{}", c.addr, c.prefix))
}

impl IpBlocksCommand {
    pub async fn run(self, state: &AppState, console: &dyn Console) -> anyhow::Result<()> {
        match self {
            Self::Add {
                addresses,
                severity,
                comment,
                duration,
                force,
            } => {
                add_ip_blocks(
                    state,
                    console,
                    &addresses,
                    &severity,
                    comment.as_deref(),
                    duration,
                    force,
                )
                .await
            }
            Self::Remove { addresses, force } => {
                remove_ip_blocks(state, console, &addresses, force).await
            }
            Self::Export { format } => export_ip_blocks(state, console, format.as_deref()).await,
        }
    }
}

async fn add_ip_blocks(
    state: &AppState,
    console: &dyn Console,
    addresses: &[String],
    severity: &str,
    comment: Option<&str>,
    duration: Option<i64>,
    force: bool,
) -> anyhow::Result<()> {
    if addresses.is_empty() {
        bail!("No IP(s) given");
    }
    let Some(severity) = ip_severity::parse(severity) else {
        bail!("Unknown severity {severity}");
    };
    let comment = comment.filter(|comment| !comment.is_empty());
    // `Expireable#expires_in=`.
    let expires_at =
        duration.map(|seconds| chrono::Utc::now().naive_utc() + chrono::Duration::seconds(seconds));
    let (mut processed, mut skipped, mut failed) = (0, 0, 0);
    for address in addresses {
        let Some(ip) = cidr(address) else {
            console.say(&format!("{address} is invalid"));
            failed += 1;
            continue;
        };
        let existing: Option<i64> =
            // `IPAddr.new` masks a range's host bits away.
            sqlx::query_scalar("SELECT id FROM ip_blocks WHERE ip = network($1::inet)::inet")
                .bind(&ip)
                .fetch_optional(&state.db)
                .await?;
        let saved = match existing {
            Some(_) if !force => {
                console.say(&format!("{address} is already blocked"));
                skipped += 1;
                continue;
            }
            // `ip_block.comment = options[:comment] if options[:comment].present?`.
            Some(id) => sqlx::query(
                "UPDATE ip_blocks SET severity = $2, comment = COALESCE($3, comment),
                        expires_at = $4, updated_at = now()
                  WHERE id = $1",
            )
            .bind(id)
            .bind(severity)
            .bind(comment)
            .bind(expires_at)
            .execute(&state.db)
            .await
            .map(|_| ()),
            None => sqlx::query(
                "INSERT INTO ip_blocks (ip, severity, comment, expires_at, created_at, updated_at)
                 VALUES (network($1::inet)::inet, $2, $3, $4, now(), now())",
            )
            .bind(&ip)
            .bind(severity)
            .bind(comment.unwrap_or_default())
            .bind(expires_at)
            .execute(&state.db)
            .await
            .map(|_| ()),
        };
        if saved.is_ok() {
            processed += 1;
        } else {
            console.say(&format!("{address} could not be saved"));
            failed += 1;
        }
    }
    console.say(&format!(
        "Added {processed}, skipped {skipped}, failed {failed}"
    ));
    Ok(())
}

async fn remove_ip_blocks(
    state: &AppState,
    console: &dyn Console,
    addresses: &[String],
    force: bool,
) -> anyhow::Result<()> {
    if addresses.is_empty() {
        bail!("No IP(s) given");
    }
    let (mut processed, mut skipped) = (0, 0);
    for address in addresses {
        let Some(ip) = cidr(address) else {
            console.say(&format!("{address} is invalid"));
            skipped += 1;
            continue;
        };
        // `IpBlock.containing` with `--force`, else `IpBlock.contained_by`.
        let sql = if force {
            "DELETE FROM ip_blocks WHERE ip >>= $1::inet"
        } else {
            "DELETE FROM ip_blocks WHERE ip <<= $1::inet"
        };
        let removed = sqlx::query(sql).bind(&ip).execute(&state.db).await?;
        if removed.rows_affected() == 0 {
            console.say(&format!("{address} is not yet blocked"));
            skipped += 1;
            continue;
        }
        processed += 1;
    }
    console.say(&format!("Removed {processed}, skipped {skipped}"));
    Ok(())
}

async fn export_ip_blocks(
    state: &AppState,
    console: &dyn Console,
    format: Option<&str>,
) -> anyhow::Result<()> {
    // `IpBlock.severity_no_access.find_each`, each `to_cidr`.
    let ranges: Vec<String> = sqlx::query_scalar(
        "SELECT host(ip) || '/' || masklen(ip) FROM ip_blocks WHERE severity = $1 ORDER BY id",
    )
    .bind(ip_severity::NO_ACCESS)
    .fetch_all(&state.db)
    .await?;
    for range in ranges {
        console.say(&match format {
            Some("nginx") => format!("deny {range};"),
            _ => range,
        });
    }
    Ok(())
}

impl EmailDomainBlocksCommand {
    pub async fn run(self, state: &AppState, console: &dyn Console) -> anyhow::Result<()> {
        match self {
            Self::List {
                only_blocked,
                only_with_approval,
            } => list_email_domain_blocks(state, console, only_blocked, only_with_approval).await,
            Self::Add {
                domains,
                with_dns_records,
                allow_with_approval,
            } => {
                add_email_domain_blocks(
                    state,
                    console,
                    &domains,
                    with_dns_records,
                    allow_with_approval,
                )
                .await
            }
            Self::Remove { domains } => remove_email_domain_blocks(state, console, &domains).await,
        }
    }
}

async fn list_email_domain_blocks(
    state: &AppState,
    console: &dyn Console,
    only_blocked: bool,
    only_with_approval: bool,
) -> anyhow::Result<()> {
    if only_blocked && only_with_approval {
        bail!("Cannot specify both --only-blocked and --only-with-approval");
    }
    let approval: Option<bool> = if only_blocked {
        Some(false)
    } else if only_with_approval {
        Some(true)
    } else {
        None
    };
    let parents: Vec<(i64, String)> = sqlx::query_as(
        "SELECT id, domain FROM email_domain_blocks
          WHERE parent_id IS NULL AND ($1::boolean IS NULL OR allow_with_approval = $1)
          ORDER BY id",
    )
    .bind(approval)
    .fetch_all(&state.db)
    .await?;
    for (id, domain) in parents {
        console.say(&domain);
        let children: Vec<String> = sqlx::query_scalar(
            "SELECT domain FROM email_domain_blocks WHERE parent_id = $1 ORDER BY id",
        )
        .bind(id)
        .fetch_all(&state.db)
        .await?;
        for child in children {
            console.say(&format!("  {child}"));
        }
    }
    Ok(())
}

async fn email_domain_blocked(state: &AppState, domain: &str) -> anyhow::Result<bool> {
    Ok(
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM email_domain_blocks WHERE domain = $1)")
            .bind(domain)
            .fetch_one(&state.db)
            .await?,
    )
}

async fn add_email_domain_blocks(
    state: &AppState,
    console: &dyn Console,
    domains: &[String],
    with_dns_records: bool,
    allow_with_approval: bool,
) -> anyhow::Result<()> {
    if domains.is_empty() {
        bail!("No domain(s) given");
    }
    let (mut processed, mut skipped) = (0, 0);
    for given in domains {
        if email_domain_blocked(state, given).await? {
            console.say(&format!("{given} is already blocked."));
            skipped += 1;
            continue;
        }
        // `DomainNormalizable`, and `save!`'s validation of the domain.
        let Some(domain) = crate::moderation::signup::email_domain(&format!("x@{given}")) else {
            bail!("Validation failed: Domain is invalid ({given})");
        };
        // `DomainResource#mx`: the mail servers' names.
        let other_domains: Vec<String> = if with_dns_records {
            crate::moderation::signup::resolve_mx(&domain)
                .await
                .records
                .into_iter()
                .filter(|record| !record.is_empty())
                .collect()
        } else {
            vec![]
        };
        let parent: i64 = sqlx::query_scalar(
            "INSERT INTO email_domain_blocks (domain, allow_with_approval, created_at, updated_at)
             VALUES ($1, $2, now(), now()) RETURNING id",
        )
        .bind(&domain)
        .bind(allow_with_approval)
        .fetch_one(&state.db)
        .await?;
        processed += 1;

        let mut seen = std::collections::HashSet::new();
        for hostname in other_domains {
            if !seen.insert(hostname.clone()) {
                continue;
            }
            if email_domain_blocked(state, &hostname).await? {
                console.say(&format!("{hostname} is already blocked."));
                skipped += 1;
                continue;
            }
            sqlx::query(
                "INSERT INTO email_domain_blocks
                   (domain, parent_id, allow_with_approval, created_at, updated_at)
                 VALUES ($1, $2, $3, now(), now())",
            )
            .bind(&hostname)
            .bind(parent)
            .bind(allow_with_approval)
            .execute(&state.db)
            .await?;
            processed += 1;
        }
    }
    console.say(&format!("Added {processed}, skipped {skipped}"));
    Ok(())
}

async fn remove_email_domain_blocks(
    state: &AppState,
    console: &dyn Console,
    domains: &[String],
) -> anyhow::Result<()> {
    if domains.is_empty() {
        bail!("No domain(s) given");
    }
    let (mut processed, mut skipped) = (0, 0);
    for domain in domains {
        let entry: Option<i64> =
            sqlx::query_scalar("SELECT id FROM email_domain_blocks WHERE domain = $1")
                .bind(domain)
                .fetch_optional(&state.db)
                .await?;
        let Some(id) = entry else {
            console.say(&format!("{domain} is not yet blocked."));
            skipped += 1;
            continue;
        };
        // `has_many :children, dependent: :destroy`.
        let removed =
            sqlx::query("DELETE FROM email_domain_blocks WHERE id = $1 OR parent_id = $1")
                .bind(id)
                .execute(&state.db)
                .await?;
        processed += removed.rows_affected();
    }
    console.say(&format!("Removed {processed}, skipped {skipped}, failed 0"));
    Ok(())
}

/// `CanonicalEmailBlock.email_to_canonical_email_hash`.
fn canonical_hash(email: &str) -> String {
    crate::api::mastodon::admin::sha256_hex(&crate::moderation::signup::canonicalize_email(email))
}

impl CanonicalEmailBlocksCommand {
    pub async fn run(self, state: &AppState, console: &dyn Console) -> anyhow::Result<()> {
        match self {
            Self::Find { email } => {
                let blocked: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM canonical_email_blocks
                                     WHERE canonical_email_hash = $1)",
                )
                .bind(canonical_hash(&email))
                .fetch_one(&state.db)
                .await?;
                console.say(&if blocked {
                    format!("{email} is blocked")
                } else {
                    format!("{email} is not blocked")
                });
            }
            Self::Remove { email } => {
                let removed = sqlx::query(
                    "DELETE FROM canonical_email_blocks WHERE canonical_email_hash = $1",
                )
                .bind(canonical_hash(&email))
                .execute(&state.db)
                .await?;
                console.say(&if removed.rows_affected() == 0 {
                    format!("{email} is not blocked")
                } else {
                    format!("Unblocked {email}")
                });
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::cidr;

    #[test]
    fn addresses_and_ranges_are_read_as_ipaddr_reads_them() {
        assert_eq!(cidr("192.0.2.1").as_deref(), Some("192.0.2.1/32"));
        assert_eq!(cidr("192.0.2.0/24").as_deref(), Some("192.0.2.0/24"));
        assert_eq!(cidr("2001:db8::/32").as_deref(), Some("2001:db8::/32"));
        assert_eq!(cidr("192.0.2.0/33"), None);
        assert_eq!(cidr("example.com"), None);
    }
}
