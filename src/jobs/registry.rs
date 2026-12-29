//! Every worker a queued job may name, by its class name.
//!
//! Mastodon: none

use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Duration;

use super::{Discard, Exhausted, Job, Perform};

pub(crate) struct Entry {
    pub kind: &'static str,
    pub perform: Perform,
    pub retry_in: fn(u32) -> Option<Duration>,
    pub exhausted: Exhausted,
}

fn entry<J: Job>() -> Entry {
    Entry {
        kind: J::KIND,
        perform: |state, args| {
            Box::pin(async move {
                let job: J = serde_json::from_value(args).map_err(|e| {
                    anyhow::Error::new(Discard(format!("its arguments do not parse: {e}")))
                })?;
                job.perform(&state).await
            })
        },
        retry_in: J::retry_in,
        exhausted: |state, args, error| {
            Box::pin(async move {
                if let Ok(job) = serde_json::from_value::<J>(args) {
                    job.retries_exhausted(&state, &error).await;
                }
            })
        },
    }
}

/// The workers, in no particular order.
fn workers() -> Vec<Entry> {
    vec![
        entry::<super::Probe>(),
        entry::<super::UniqueProbe>(),
        entry::<crate::email::MailDeliveryJob>(),
        entry::<crate::email::admin_digest::AdminDigestJob>(),
        entry::<crate::email::notifications::NotificationMailJob>(),
        entry::<crate::statuses::remove::RemovalWorker>(),
        entry::<crate::statuses::polls::PollExpirationNotifyWorker>(),
        entry::<crate::accounts::WelcomeMailJob>(),
        entry::<crate::tootctl::accounts::UpdateDistributionWorker>(),
        entry::<crate::email::subscriptions::EmailDistributionWorker>(),
        entry::<crate::fasp::workers::AnnounceAccountLifecycleEventWorker>(),
        entry::<crate::fasp::workers::AnnounceContentLifecycleEventWorker>(),
        entry::<crate::fasp::workers::AnnounceTrendWorker>(),
        entry::<crate::fasp::workers::BackfillWorker>(),
        entry::<crate::fasp::workers::AccountSearchWorker>(),
        entry::<crate::fasp::workers::PostSearchWorker>(),
        entry::<crate::fasp::workers::PostResponsesWorker>(),
        entry::<crate::fasp::workers::FollowRecommendationWorker>(),
        entry::<crate::fasp::declared::DeclaredProvidersWorker>(),
        entry::<crate::moderation::declared_lists::DeclaredListsWorker>(),
        entry::<crate::federation::process_account::AccountRefreshWorker>(),
        entry::<crate::federation::process_account::RemoteAccountRefreshWorker>(),
        entry::<crate::federation::process_account::RefollowWorker>(),
        entry::<crate::federation::process_account::AccountMergingWorker>(),
        entry::<crate::federation::backfill::BackfillOutboxWorker>(),
        entry::<crate::federation::featured::SynchronizeFeaturedCollectionWorker>(),
        entry::<crate::federation::featured::SynchronizeFeaturedTagsCollectionWorker>(),
        entry::<crate::federation::featured::SynchronizeFeaturedCollectionsCollectionWorker>(),
        entry::<crate::federation::featured_collections::ProcessFeaturedItemWorker>(),
        entry::<crate::federation::featured_collections::VerifyFeaturedItemWorker>(),
        entry::<crate::accounts::link_verification::VerifyAccountLinksWorker>(),
        entry::<crate::federation::inbox::ProcessingWorker>(),
        entry::<crate::federation::inbox::quote::RefetchAndVerifyQuoteWorker>(),
        entry::<crate::federation::replies::FetchAllRepliesWorker>(),
        entry::<crate::federation::replies::FetchRepliesWorker>(),
        entry::<crate::federation::replies::FetchReplyWorker>(),
        entry::<crate::federation::replies::FetchAncestorsWorker>(),
        entry::<crate::federation::interactions::FetchInteractionsWorker>(),
        entry::<crate::moderation::webhooks::TriggerWebhookWorker>(),
        entry::<crate::moderation::webhooks::DeliveryWorker>(),
        entry::<crate::moderation::suspension::SuspensionWorker>(),
        entry::<crate::moderation::suspension::UnsuspensionWorker>(),
        entry::<crate::preview_card::LinkCrawlWorker>(),
        entry::<crate::preview_card::attribution::UpdateLinkCardAttributionWorker>(),
        entry::<crate::federation::tagged_collections::TaggedCollectionResolveWorker>(),
        entry::<crate::federation::followers_synchronization::FollowersSynchronizationWorker>(),
        entry::<crate::site::announcements::PublishScheduledAnnouncementWorker>(),
        entry::<crate::site::announcements::PublishAnnouncementReactionWorker>(),
        entry::<crate::portability::import::BulkImportWorker>(),
        entry::<crate::portability::import::RowWorker>(),
        entry::<crate::feed::home::RegenerationWorker>(),
        entry::<crate::accounts::mutes_blocks::BlockWorker>(),
        entry::<crate::accounts::relationships::AuthorizeFollowWorker>(),
        entry::<crate::accounts::mutes_blocks::MuteWorker>(),
        entry::<crate::accounts::mutes_blocks::DeleteMuteWorker>(),
        entry::<crate::accounts::relationships::MuteReblogsWorker>(),
        entry::<crate::feed::home::MergeWorker>(),
        entry::<crate::feed::home::UnmergeWorker>(),
        entry::<crate::feed::home::MultiMergeIntoOwnHomeWorker>(),
        entry::<crate::tags::TagUnmergeWorker>(),
        entry::<crate::accounts::moves::MoveWorker>(),
        entry::<crate::accounts::moves::UnfollowMigratedWorker>(),
        entry::<crate::push::PushNotificationWorker>(),
        entry::<crate::federation::inbox::create::ThreadResolveWorker>(),
        entry::<crate::federation::inbox::create::MentionResolveWorker>(),
        entry::<crate::federation::inbox::create::DistributePollUpdateWorker>(),
        entry::<crate::accounts::deletion::AccountDeletionWorker>(),
        entry::<crate::accounts::deletion::AdminAccountDeletionWorker>(),
        entry::<crate::moderation::domain_block::DomainBlockWorker>(),
        entry::<crate::moderation::domain_block::AfterUnallowDomainWorker>(),
        entry::<crate::moderation::domain_purge::DomainPurgeWorker>(),
        entry::<crate::site::terms_of_service::DistributeNotificationWorker>(),
        entry::<crate::push::requests::UnfilterNotificationsWorker>(),
        entry::<crate::site::announcements::mail::DistributeAnnouncementNotificationWorker>(),
    ]
}

static REGISTRY: LazyLock<HashMap<&'static str, Entry>> =
    LazyLock::new(|| workers().into_iter().map(|e| (e.kind, e)).collect());

pub(crate) fn get(kind: &str) -> Option<&'static Entry> {
    REGISTRY.get(kind)
}

#[cfg(test)]
pub(crate) fn check_unique() {
    let all = workers();
    assert_eq!(all.len(), REGISTRY.len(), "two workers share a name");
}
