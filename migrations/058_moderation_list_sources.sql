-- Why a moderation list advises what it does of a domain
-- (crate::moderation::lists): the comment and labels it gives, which
-- Mastodon's `moderation_subscription_advisories` has no place for.
CREATE TABLE eunha.moderation_advisory_reasons (
    advisory_id bigint PRIMARY KEY
        REFERENCES public.moderation_subscription_advisories (id) ON DELETE CASCADE,
    comment text,
    -- The ids (URIs) of FIRES labels, named in `eunha.fires_labels`.
    labels text[] NOT NULL DEFAULT '{}'
);

-- What FIRES labels are called, read from the servers that define them.
CREATE TABLE eunha.fires_labels (
    uri text PRIMARY KEY,
    name text NOT NULL,
    fetched_at timestamptz NOT NULL DEFAULT now()
);

-- The moderation subscriptions an instance's configuration declares
-- (`[[instance.moderation_lists]]`, crate::moderation::declared_lists), so
-- that one it no longer names is removed, and one an administrator made is
-- never mistaken for one.
CREATE TABLE eunha.moderation_declared_subscriptions (
    moderation_subscription_id bigint PRIMARY KEY
        REFERENCES public.moderation_subscriptions (id) ON DELETE CASCADE,
    url text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);
