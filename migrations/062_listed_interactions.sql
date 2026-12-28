-- Who liked, reacted to or boosted a remote post, as the post's own server
-- lists them (`crate::federation::interactions`). Mastodon keeps a remote
-- post's likes only when its own members made them, and its boosts only when
-- somebody here follows the booster, so the rest are known only as a count.
--
-- Kept apart from `favourites` and `statuses`, which feeds, counts, profiles,
-- notifications and trends are made of: these are names in a list, on another
-- server's word, and nothing else. Each read of a list replaces the last.
CREATE TABLE eunha.listed_interactions (
    -- In the order the server listed them.
    id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
    status_id bigint NOT NULL REFERENCES public.statuses(id) ON DELETE CASCADE,
    account_id bigint NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('like', 'share')),
    -- A like that is an emoji reaction: the Unicode emoji, or a custom emoji's
    -- shortcode without its colons. Null for a plain like and for a share.
    name text CHECK (char_length(name) BETWEEN 1 AND 128),
    -- An emoji that is removed takes the row with it, until the next read.
    custom_emoji_id bigint REFERENCES public.custom_emojis(id) ON DELETE CASCADE,
    UNIQUE (status_id, kind, account_id)
);

CREATE INDEX listed_interactions_account_id ON eunha.listed_interactions (account_id);
CREATE INDEX listed_interactions_custom_emoji_id
    ON eunha.listed_interactions (custom_emoji_id) WHERE custom_emoji_id IS NOT NULL;
