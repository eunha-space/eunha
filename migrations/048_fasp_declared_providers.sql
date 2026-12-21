-- The FASPs an instance's configuration declares (`[[instance.fasp.providers]]`,
-- crate::fasp::declared), so that one the configuration no longer names is
-- removed, and one an administrator registered is never mistaken for one. The
-- provider itself is a Mastodon `fasp_providers` row like any other.
CREATE TABLE eunha.fasp_declared_providers (
    fasp_provider_id bigint PRIMARY KEY
        REFERENCES public.fasp_providers (id) ON DELETE CASCADE,
    -- The base URL as the configuration gives it, without a trailing slash.
    base_url text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);
