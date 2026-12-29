//! How many of a process's instances may be in use at once, so that each has
//! to reserve only one database connection while nobody uses it.
//!
//! Without `process_awake_tenants` every instance reserves its whole pool and
//! nothing here holds anything back. With it, a process admits instances by
//! [`reserved`], and once that many are in use, what would wake another waits
//! until the pools have room for it.
//!
//! It is not a hard limit: two instances can find the same room, and one that
//! is not in use can still open its whole pool for a moment.
//!
//! Mastodon: none

use std::{
    collections::HashMap,
    sync::{Arc, PoisonError, RwLock},
    time::Duration,
};

use crate::{jobs::background::QueueWakes, state::AppState};

/// How long a request to an instance past the limit waits for room before it
/// is refused.
const REQUEST_WAIT: Duration = Duration::from_secs(2);
const REQUEST_LOOK: Duration = Duration::from_millis(50);
/// How often a timed task that is waiting for room looks again.
const TASK_LOOK: Duration = Duration::from_secs(5);

/// `process_awake_tenants`, and the `process_database_connections` it divides.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub awake: usize,
    pub connections: u64,
}

struct Held {
    db: sqlx::PgPool,
    queues: Arc<QueueWakes>,
    max_connections: u64,
}

/// The instances one process runs, and the limits it holds them to.
#[derive(Default)]
pub struct Capacity {
    limits: RwLock<Option<Limits>>,
    tenants: RwLock<HashMap<String, Held>>,
}

/// The connections pools of these sizes reserve between them: all of them, or
/// with a limit on how many are in use at once, one each and the rest of the
/// largest that many.
pub fn reserved(pools: impl IntoIterator<Item = u64>, awake: Option<usize>) -> u64 {
    let mut pools = pools.into_iter().collect::<Vec<_>>();
    let Some(awake) = awake else {
        return pools.iter().sum();
    };
    pools.sort_unstable_by(|a, b| b.cmp(a));
    let rest = pools.iter().take(awake).map(|pool| pool.saturating_sub(1));
    pools.len() as u64 + rest.sum::<u64>()
}

/// Whether a request is a check that the instance answers, which is never held
/// back: refused, it would report a full process as a broken instance.
fn is_health_check(path: &str) -> bool {
    path == crate::api::eunha::HEALTH_PATH || matches!(path, "/health" | "/api/v1/streaming/health")
}

impl Capacity {
    pub fn set_limits(&self, limits: Option<Limits>) {
        *self.limits.write().unwrap_or_else(PoisonError::into_inner) = limits;
    }

    /// Count an instance from now on, until [`Capacity::remove`].
    pub fn insert(self: &Arc<Self>, host: &str, state: &AppState) {
        state.queues.count_in(self);
        self.tenants
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(
                host.to_owned(),
                Held {
                    db: state.db.clone(),
                    queues: state.queues.clone(),
                    max_connections: state.config.database_pool.max_connections.into(),
                },
            );
    }

    /// Forget an instance that is stopping, and with it its pool, which closes
    /// once nothing holds it.
    pub fn remove(&self, host: &str) {
        self.tenants
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(host);
    }

    /// How many instances are in use.
    pub fn awake(&self) -> usize {
        self.tenants
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .values()
            .filter(|held| !held.queues.asleep())
            .count()
    }

    /// Whether the instance these are the wake-ups of may be in use now:
    /// fewer others than the limit are, or its whole pool fits beside what
    /// every pool has open.
    fn has_room(&self, queues: &Arc<QueueWakes>) -> bool {
        let Some(limits) = *self.limits.read().unwrap_or_else(PoisonError::into_inner) else {
            return true;
        };
        let tenants = self.tenants.read().unwrap_or_else(PoisonError::into_inner);
        let (mut others_awake, mut wanted) = (0, 0);
        for held in tenants.values() {
            if Arc::ptr_eq(&held.queues, queues) {
                wanted += held.max_connections;
            } else {
                others_awake += usize::from(!held.queues.asleep());
                wanted += u64::from(held.db.size());
            }
        }
        others_awake < limits.awake || wanted <= limits.connections
    }

    /// Whether to serve a request now. One to an instance in use always is; one
    /// that would wake another past the limit waits up to [`REQUEST_WAIT`] for
    /// room. An inbox delivery does not wait, since its server tries again.
    pub async fn admit(&self, state: &AppState, path: &str) -> bool {
        if !state.queues.asleep() || is_health_check(path) || self.has_room(&state.queues) {
            return true;
        }
        if path.ends_with("/inbox") {
            return false;
        }
        let until = tokio::time::Instant::now() + REQUEST_WAIT;
        while tokio::time::Instant::now() < until {
            tokio::time::sleep(REQUEST_LOOK).await;
            if !state.queues.asleep() || self.has_room(&state.queues) {
                return true;
            }
        }
        false
    }
}

/// Wait until a timed task of this instance may run: at once, unless the
/// process is past its limit and has no room. Returns early when the instance
/// is stopped.
pub async fn timed_task_turn(state: &AppState) {
    while !state.stop.is_cancelled() {
        // Dropped before resting, so as not to keep a process's registry.
        let room = state
            .queues
            .capacity()
            .is_none_or(|capacity| capacity.has_room(&state.queues));
        if room {
            return;
        }
        crate::jobs::background::rest(&state.stop, TASK_LOOK).await;
    }
}

#[cfg(test)]
mod tests {
    use crate::tenants::capacity::*;

    #[test]
    fn a_limit_on_use_reserves_one_connection_each_and_the_rest_of_the_largest() {
        assert_eq!(reserved([2, 2, 3], None), 7);
        assert_eq!(reserved([2, 2, 3], Some(1)), 5);
        assert_eq!(reserved([2, 2, 3], Some(2)), 6);
        // More than there are reserves no more than the pools hold.
        assert_eq!(reserved([2, 2, 3], Some(9)), 7);
        assert_eq!(reserved(std::iter::repeat_n(3, 175), Some(25)), 225);
    }

    fn held(max: u32) -> (Held, Arc<QueueWakes>) {
        let queues = Arc::<QueueWakes>::default();
        let db = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://127.0.0.1:1/unused")
            .unwrap();
        let held = Held {
            db,
            queues: queues.clone(),
            max_connections: max.into(),
        };
        (held, queues)
    }

    #[tokio::test]
    async fn past_the_limit_an_instance_needs_room_for_its_pool() {
        let capacity = Capacity::default();
        let (a, a_queues) = held(2);
        let (b, b_queues) = held(2);
        capacity.tenants.write().unwrap().insert("a".into(), a);
        capacity.tenants.write().unwrap().insert("b".into(), b);
        a_queues.mark_in_use();
        assert_eq!(capacity.awake(), 1);
        assert!(capacity.has_room(&b_queues), "no limit is set");

        let limit = |awake, connections| capacity.set_limits(Some(Limits { awake, connections }));
        limit(2, 1);
        assert!(capacity.has_room(&b_queues), "under the limit");
        limit(1, 2);
        assert!(capacity.has_room(&b_queues), "its pool of two fits");
        limit(1, 1);
        assert!(!capacity.has_room(&b_queues));
        assert!(capacity.has_room(&a_queues), "the one in use stays so");
    }

    #[test]
    fn health_checks_are_told_from_other_requests() {
        assert!(is_health_check("/api/eunha/v1/health"));
        assert!(!is_health_check("/api/v2/instance"));
        assert!(!is_health_check("/inbox"));
    }
}
