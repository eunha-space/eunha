//! Mastodon's Snowflake ids, as `Mastodon::Snowflake` makes them.
//!
//! Mastodon: lib/mastodon/snowflake.rb

// Mastodon-compatible Snowflake ID: 48-bit millisecond timestamp in the
// upper bits, 16 random bits in the lower bits.  Matches Mastodon's Ruby
// implementation exactly (SecureRandom.random_number(0x10000)).
pub fn next_id() -> i64 {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let random = rand::random::<u16>() as u64;
    ((ms << 16) | random) as i64
}

/// `Mastodon::Snowflake.id_at(timestamp, with_random: false)`: the id of
/// the whole second `at` falls in, its sequence bits zero.
pub fn id_at(at: chrono::DateTime<chrono::Utc>) -> i64 {
    (at.timestamp() * 1000) << 16
}

/// `Mastodon::Snowflake.id_at(timestamp)`, with its random part: the
/// second `at` falls in, a random millisecond of it, and random sequence
/// bits. What `Mastodon::Snowflake::Callbacks` gives a record created with a
/// `created_at` in the past.
pub fn id_at_random(at: chrono::DateTime<chrono::Utc>) -> i64 {
    let ms = at.timestamp() * 1000 + rand::random_range(0..1000);
    (ms << 16) + i64::from(rand::random::<u16>())
}

/// The id `Mastodon::Snowflake::Callbacks.around_create` gives a status
/// created at `created_at`: one of now unless `override_timestamps` (a status
/// delivered to us, which belongs at the top of the timelines) is unset and
/// `created_at` is in the past, when the id is of that time, so a status
/// fetched long after it was written sorts among its own day's.
pub fn status_id(created_at: chrono::NaiveDateTime, override_timestamps: bool) -> i64 {
    let now = chrono::Utc::now();
    let at = created_at.and_utc();
    if override_timestamps || at >= now {
        next_id()
    } else {
        id_at_random(at)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fetched_status_takes_an_id_of_its_own_time() {
        let written = chrono::DateTime::parse_from_rfc3339("2025-01-22T00:43:29Z")
            .unwrap()
            .naive_utc();
        let id = status_id(written, false);
        let ms = id >> 16;
        assert!((written.and_utc().timestamp_millis()
            ..written.and_utc().timestamp_millis() + 1000)
            .contains(&ms));
        // Delivered, the same status is filed at the time it arrived.
        assert!(status_id(written, true) > id_at(chrono::Utc::now()) - (1 << 26));
    }

    #[test]
    fn a_status_dated_ahead_takes_an_id_of_now() {
        let ahead = (chrono::Utc::now() + chrono::Duration::days(1)).naive_utc();
        assert!(status_id(ahead, false) < id_at(chrono::Utc::now() + chrono::Duration::hours(1)));
    }
}
