-- The favourites, reactions among them, and boosts a protected account made
-- of other people's posts, which only it and its followers see
-- (`crate::statuses::protected_interactions`). They are in no count of
-- `status_stats`. One stays so once the account is no longer protected, as a
-- post for followers does.
CREATE TABLE eunha.protected_favourites (
    favourite_id bigint PRIMARY KEY REFERENCES public.favourites(id) ON DELETE CASCADE,
    -- The post's author followed the account, so was notified of it or sent
    -- its `Like`, and is sent the `Undo`.
    author_told boolean NOT NULL
);

CREATE TABLE eunha.protected_reblogs (
    reblog_id bigint PRIMARY KEY REFERENCES public.statuses(id) ON DELETE CASCADE,
    author_told boolean NOT NULL
);
