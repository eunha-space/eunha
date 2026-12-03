-- An emoji reaction is a favourite with an emoji, as Misskey has it: one per
-- account and post, sent and received as a `Like` whose `content` is the
-- emoji (Misskey's `_misskey_reaction`), or received as an `EmojiReact`
-- (Pleroma's and Akkoma's). Taking the favourite away takes the reaction with
-- it; a Mastodon server sees only the favourite (`crate::reactions`).
CREATE TABLE eunha.favourite_reactions (
    favourite_id bigint PRIMARY KEY REFERENCES public.favourites(id) ON DELETE CASCADE,
    -- The Unicode emoji, or a custom emoji's shortcode without its colons.
    name text NOT NULL,
    -- The custom emoji, local or the reactor's server's; null for Unicode.
    -- An emoji that is removed takes its reactions with it, and leaves the
    -- favourites.
    custom_emoji_id bigint REFERENCES public.custom_emojis(id) ON DELETE CASCADE,
    -- The activity that brought a remote reaction, for its `Undo`.
    uri text,
    -- The favourite exists only because of an `EmojiReact`, and goes when the
    -- reaction is undone; a `Like`'s favourite stays.
    from_emoji_react boolean NOT NULL DEFAULT false,
    CHECK (char_length(name) BETWEEN 1 AND 128)
);

CREATE INDEX favourite_reactions_uri ON eunha.favourite_reactions (uri) WHERE uri IS NOT NULL;
