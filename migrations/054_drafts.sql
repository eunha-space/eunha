-- The posts a member saved in the composer to finish later (`crate::api::eunha::drafts`),
-- which Mastodon has nowhere to keep. Nobody else ever sees one.
CREATE TABLE eunha.drafts (
    id bigserial PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
    text text NOT NULL DEFAULT '',
    -- The content warning, when it is turned on.
    spoiler_text text,
    -- Whom it was being written to, so that it never goes out wider.
    visibility text,
    sensitive boolean,
    -- `options`, `expires_in` and `multiple`, as the composer has them.
    poll jsonb,
    -- When it was to be published. Nothing publishes a draft by itself.
    scheduled_at timestamp with time zone,
    -- The posts it answers and quotes, which may be deleted meanwhile.
    in_reply_to_id bigint,
    quoted_status_id bigint,
    -- Its uploads, in order. The vacuums spare them while the draft is kept.
    media_ids bigint[] NOT NULL DEFAULT '{}',
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    updated_at timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX index_drafts_on_account_id_and_updated_at ON eunha.drafts (account_id, updated_at DESC);
CREATE INDEX index_drafts_on_media_ids ON eunha.drafts USING gin (media_ids);
