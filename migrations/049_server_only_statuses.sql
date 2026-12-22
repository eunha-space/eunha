-- A followers-only post kept on this server, for its author's local followers
-- alone, and the author's own boost of one (`crate::server_only`). Its
-- visibility in `statuses` is followers-only, so Mastodon reading the same
-- database still shows it to nobody but followers.
CREATE TABLE eunha.server_only_statuses (
    status_id bigint PRIMARY KEY REFERENCES public.statuses(id) ON DELETE CASCADE,
    account_id bigint NOT NULL,
    -- When it was posted, as `statuses.created_at`: `account_stats` counts
    -- none of these, so its `last_status_at` does not say.
    created_at timestamp without time zone NOT NULL
);

CREATE INDEX server_only_statuses_account ON eunha.server_only_statuses (account_id, created_at);
