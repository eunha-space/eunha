//! What an instance keeps in memory between requests instead of asking its
//! database each time, as Mastodon keeps it in `Rails.cache`.
//!
//! Each instance has its own, on its [`AppState`](crate::state::AppState), so
//! that a process serving several never hands one instance another's values,
//! and one instance's entries go when it is stopped.
//!
//! Mastodon: app/models/setting.rb, app/presenters/instance_presenter.rb, app/models/ip_block.rb

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The stored site settings, by `var`, as [`crate::settings::Snapshot`]
/// reads them.
pub type SettingRows = std::collections::HashMap<String, Option<String>>;

/// How long the stored settings are kept. A save in any process serving the
/// instance forgets them at once ([`crate::settings::changed`]); this only
/// bounds how long a change made outside eunha, or a notice lost while Redis
/// was unreachable, goes unseen.
pub const SETTINGS_FRESH: Duration = Duration::from_secs(60);

/// How long the instance's user, post and domain counts are kept: Mastodon's
/// `InstancePresenter` keeps them in `Rails.cache`, whose entries expire after
/// ten minutes (`Mastodon::RedisConfiguration#cache`).
pub const STATS_FRESH: Duration = Duration::from_secs(600);

/// How long the `no_access` IP blocks are kept.
pub const IP_BLOCKS_FRESH: Duration = Duration::from_secs(10);

/// One value, kept for a while.
#[derive(Debug)]
pub struct Cached<T> {
    fresh: Duration,
    entry: Mutex<Option<(Instant, T)>>,
}

impl<T: Clone> Cached<T> {
    pub fn new(fresh: Duration) -> Self {
        Self {
            fresh,
            entry: Mutex::new(None),
        }
    }

    /// The value, if one was kept and is still fresh.
    pub fn get(&self) -> Option<T> {
        let entry = self.entry.lock().ok()?;
        entry
            .as_ref()
            .filter(|(at, _)| at.elapsed() < self.fresh)
            .map(|(_, value)| value.clone())
    }

    pub fn put(&self, value: T) {
        if let Ok(mut entry) = self.entry.lock() {
            *entry = Some((Instant::now(), value));
        }
    }

    pub fn forget(&self) {
        if let Ok(mut entry) = self.entry.lock() {
            *entry = None;
        }
    }
}

/// An instance's cached values.
#[derive(Debug)]
pub struct Caches {
    on: AtomicBool,
    settings: Cached<Arc<SettingRows>>,
    stats: Cached<(i64, i64, i64)>,
    ip_blocks: Cached<Arc<Vec<crate::http::remote_ip::Cidr>>>,
}

impl Default for Caches {
    fn default() -> Self {
        Self {
            on: AtomicBool::new(true),
            settings: Cached::new(SETTINGS_FRESH),
            stats: Cached::new(STATS_FRESH),
            ip_blocks: Cached::new(IP_BLOCKS_FRESH),
        }
    }
}

impl Caches {
    /// Keep nothing from now on: every read goes to the database. For tests
    /// that write to the database directly and read the result straight
    /// back through the API.
    pub fn disable(&self) {
        self.on.store(false, Ordering::Release);
        self.forget_settings();
        self.stats.forget();
        self.ip_blocks.forget();
    }

    fn on(&self) -> bool {
        self.on.load(Ordering::Acquire)
    }

    pub fn settings(&self) -> Option<Arc<SettingRows>> {
        self.on().then(|| self.settings.get()).flatten()
    }

    pub fn put_settings(&self, rows: Arc<SettingRows>) {
        if self.on() {
            self.settings.put(rows);
        }
    }

    pub fn forget_settings(&self) {
        self.settings.forget();
    }

    /// The user, local post and domain counts of `/api/v1/instance`.
    pub fn stats(&self) -> Option<(i64, i64, i64)> {
        self.on().then(|| self.stats.get()).flatten()
    }

    pub fn put_stats(&self, stats: (i64, i64, i64)) {
        if self.on() {
            self.stats.put(stats);
        }
    }

    pub fn ip_blocks(&self) -> Option<Arc<Vec<crate::http::remote_ip::Cidr>>> {
        self.on().then(|| self.ip_blocks.get()).flatten()
    }

    pub fn put_ip_blocks(&self, ranges: Arc<Vec<crate::http::remote_ip::Cidr>>) {
        if self.on() {
            self.ip_blocks.put(ranges);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_is_kept_until_it_goes_stale_or_is_forgotten() {
        let kept = Cached::new(Duration::from_secs(60));
        assert_eq!(kept.get(), None);
        kept.put(1);
        assert_eq!(kept.get(), Some(1));
        kept.forget();
        assert_eq!(kept.get(), None);

        let stale = Cached::new(Duration::ZERO);
        stale.put(1);
        assert_eq!(stale.get(), None);
    }

    #[test]
    fn disabled_caches_keep_nothing() {
        let caches = Caches::default();
        caches.put_stats((1, 2, 3));
        assert_eq!(caches.stats(), Some((1, 2, 3)));
        caches.disable();
        assert_eq!(caches.stats(), None);
        caches.put_stats((1, 2, 3));
        assert_eq!(caches.stats(), None);
    }
}
