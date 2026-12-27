-- The hashtags a moderator made trend whatever their score
-- (`crate::trends::promote_tag`), which Mastodon has no way to do. Accounts
-- need no table: promoting one names it in `bootstrap_timeline_accounts`.
CREATE TABLE eunha.promoted_tags (
    tag_id bigint PRIMARY KEY REFERENCES public.tags(id) ON DELETE CASCADE,
    -- Who promoted it, while their account is here.
    account_id bigint REFERENCES public.accounts(id) ON DELETE SET NULL,
    created_at timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX index_promoted_tags_on_account_id ON eunha.promoted_tags (account_id);
