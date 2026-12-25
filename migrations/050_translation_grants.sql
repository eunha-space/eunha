-- Who may have something translated anew where `[instance.translation]` is
-- `restricted` (`crate::translation`). Anyone may read a translation already
-- made. A grant without an end lasts until it is taken back.
CREATE TABLE eunha.translation_grants (
    user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
    expires_at timestamp with time zone,
    updated_at timestamp with time zone NOT NULL DEFAULT now()
);
