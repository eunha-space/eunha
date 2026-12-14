//! The six-digit code mailed beside each link that proves an address: an
//! account's confirmation (a new account's address, or the one awaiting
//! confirmation after a change), a password reset, and an email subscription.
//! Mastodon mails only the link. eunha mails both, so the address can be
//! proven by typing the code where the person already is, in another browser
//! or on another device than the one that opens their mail.
//!
//! A code is kept as a keyed digest in `eunha.email_codes`, one per purpose
//! and subject, and is good for as long as the link beside it. Six digits are
//! a million values, so guessing is held back three ways: five wrong entries
//! spend a code, twenty in a day against one subject stop every code for it
//! until the day is out (asking for a new code does not reset that count), and
//! `throttle_email_codes/ip` limits each address's entries. The link keeps
//! working throughout, so the limits never lock the owner out.
//!
//! Mastodon: none

use rand::RngExt as _;
use sqlx::Row as _;

use crate::state::AppState;

/// What a code proves.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
    /// An account's address: a new account's, or the one awaiting
    /// confirmation in `unconfirmed_email`. The subject is `users.id`.
    Confirmation,
    /// The subject is `users.id`.
    PasswordReset,
    /// The subject is `email_subscriptions.id`.
    EmailSubscription,
}

impl Purpose {
    fn as_str(self) -> &'static str {
        match self {
            Self::Confirmation => "confirmation",
            Self::PasswordReset => "password_reset",
            Self::EmailSubscription => "email_subscription",
        }
    }

    /// How long a code is good for: as long as the link mailed beside it.
    fn lifetime_seconds(self) -> f64 {
        let hours = match self {
            Self::Confirmation => 24 * i64::from(crate::accounts::CONFIRM_WITHIN_DAYS),
            Self::PasswordReset => i64::from(crate::accounts::RESET_PASSWORD_WITHIN_HOURS),
            Self::EmailSubscription => 24 * crate::email_subscriptions::UNCONFIRMED_MAX_AGE_DAYS,
        };
        (hours * 3600) as f64
    }
}

/// Wrong entries that spend a code.
pub const MAX_FAILURES: i32 = 5;
/// Wrong entries against one subject, across its codes, within
/// [`WINDOW_SECONDS`], after which no code for it is taken until the window
/// is out.
pub const MAX_WINDOW_FAILURES: i32 = 20;
const WINDOW_SECONDS: f64 = 24.0 * 3600.0;

/// A new code: six decimal digits, each as likely as any other.
fn generate() -> String {
    format!("{:06}", rand::rng().random_range(0..1_000_000u32))
}

/// How a mail shows a code: `123 456`, easier to read off and type.
pub fn display(code: &str) -> String {
    match code.len() {
        6 => format!("{} {}", &code[..3], &code[3..]),
        _ => code.to_owned(),
    }
}

/// What was typed, as a code: its digits, so `123 456` and `123-456` count.
/// `None` when that is not six digits.
fn normalize(attempt: &str) -> Option<String> {
    let digits: String = attempt
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    (digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_digit())).then_some(digits)
}

/// The digest a code is kept as. The key is derived from the instance's VAPID
/// private key, which every instance has, under a name of its own for each
/// purpose.
fn digest(state: &AppState, purpose: Purpose, code: &str) -> Vec<u8> {
    crate::crypto::keyed_digest(
        &state.instance.vapid_private_key,
        format!("email_codes/{}", purpose.as_str()).as_bytes(),
        code.as_bytes(),
    )
}

/// A new code for `subject_id`, mailed to `email`, which replaces any code it
/// had. The count of wrong entries within the window carries over.
pub async fn issue(
    state: &AppState,
    purpose: Purpose,
    subject_id: i64,
    email: &str,
) -> sqlx::Result<String> {
    let code = generate();
    sqlx::query(
        "INSERT INTO eunha.email_codes (purpose, subject_id, email, digest)
         VALUES ($1, $2, lower(btrim($3)), $4)
         ON CONFLICT (purpose, subject_id) DO UPDATE SET
           email = EXCLUDED.email,
           digest = EXCLUDED.digest,
           sent_at = now(),
           failures = 0,
           window_failures = CASE
             WHEN email_codes.window_started_at > now() - make_interval(secs => $5)
             THEN email_codes.window_failures ELSE 0 END,
           window_started_at = CASE
             WHEN email_codes.window_started_at > now() - make_interval(secs => $5)
             THEN email_codes.window_started_at ELSE now() END",
    )
    .bind(purpose.as_str())
    .bind(subject_id)
    .bind(email)
    .bind(digest(state, purpose, &code))
    .bind(WINDOW_SECONDS)
    .execute(&state.db)
    .await?;
    Ok(code)
}

/// What checking a code found.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The code was right, and is now spent. `email` is the address it was
    /// mailed to, for the caller to hold against the address the subject
    /// awaits now.
    Good { subject_id: i64, email: String },
    /// Wrong, spent, expired, or no code at all: the same answer for each.
    Wrong,
    /// Too many wrong entries against this subject lately.
    Locked,
}

/// Check `attempt` against the code `subject_id` was mailed for `purpose`.
pub async fn check(
    state: &AppState,
    purpose: Purpose,
    subject_id: i64,
    attempt: &str,
) -> sqlx::Result<Outcome> {
    let mut tx = state.db.begin().await?;
    let row = sqlx::query(
        "SELECT email, digest, failures, window_failures,
                window_started_at > now() - make_interval(secs => $3) AS window_live,
                sent_at > now() - make_interval(secs => $4) AS fresh
           FROM eunha.email_codes
          WHERE purpose = $1 AND subject_id = $2
          FOR UPDATE",
    )
    .bind(purpose.as_str())
    .bind(subject_id)
    .bind(WINDOW_SECONDS)
    .bind(purpose.lifetime_seconds())
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row else {
        return Ok(Outcome::Wrong);
    };
    let window_live: bool = row.get("window_live");
    let window_failures: i32 = if window_live {
        row.get("window_failures")
    } else {
        0
    };
    if window_failures >= MAX_WINDOW_FAILURES {
        return Ok(Outcome::Locked);
    }
    let failures: i32 = row.get("failures");
    let fresh: bool = row.get("fresh");
    let stored: Vec<u8> = row.get("digest");
    let right = normalize(attempt).is_some_and(|code| {
        let given = digest(state, purpose, &code);
        crate::api::mastodon::oauth_client::secure_compare(
            &hex::encode(given),
            &hex::encode(&stored),
        )
    });
    if right && fresh && failures < MAX_FAILURES {
        sqlx::query("DELETE FROM eunha.email_codes WHERE purpose = $1 AND subject_id = $2")
            .bind(purpose.as_str())
            .bind(subject_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(Outcome::Good {
            subject_id,
            email: row.get("email"),
        });
    }
    sqlx::query(
        "UPDATE eunha.email_codes SET
           failures = failures + 1,
           window_failures = CASE WHEN $3 THEN window_failures + 1 ELSE 1 END,
           window_started_at = CASE WHEN $3 THEN window_started_at ELSE now() END
         WHERE purpose = $1 AND subject_id = $2",
    )
    .bind(purpose.as_str())
    .bind(subject_id)
    .bind(window_live)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Outcome::Wrong)
}

/// Check `attempt` against the newest code mailed to `email` for `purpose`,
/// for a form that knows the address and not the subject.
pub async fn check_by_email(
    state: &AppState,
    purpose: Purpose,
    email: &str,
    attempt: &str,
) -> sqlx::Result<Outcome> {
    let subject: Option<i64> = sqlx::query_scalar(
        "SELECT subject_id FROM eunha.email_codes
          WHERE purpose = $1 AND email = lower(btrim($2))
          ORDER BY sent_at DESC LIMIT 1",
    )
    .bind(purpose.as_str())
    .bind(email)
    .fetch_optional(&state.db)
    .await?;
    match subject {
        Some(subject_id) => check(state, purpose, subject_id, attempt).await,
        None => Ok(Outcome::Wrong),
    }
}

/// Drop the code for `subject_id`, once the link beside it has done its work.
pub async fn clear<'e, E: sqlx::PgExecutor<'e>>(
    executor: E,
    purpose: Purpose,
    subject_id: i64,
) -> sqlx::Result<()> {
    sqlx::query("DELETE FROM eunha.email_codes WHERE purpose = $1 AND subject_id = $2")
        .bind(purpose.as_str())
        .bind(subject_id)
        .execute(executor)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_are_six_digits() {
        for _ in 0..1000 {
            let code = generate();
            assert_eq!(code.len(), 6);
            assert!(code.bytes().all(|b| b.is_ascii_digit()));
        }
    }

    #[test]
    fn a_code_reads_with_or_without_its_space() {
        assert_eq!(display("012345"), "012 345");
        assert_eq!(normalize("012 345").as_deref(), Some("012345"));
        assert_eq!(normalize(" 012-345 ").as_deref(), Some("012345"));
        assert_eq!(normalize("12345"), None);
        assert_eq!(normalize("12345a"), None);
        assert_eq!(normalize("１２３４５６"), None);
    }
}
