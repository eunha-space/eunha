-- Whether a sidebar ad also goes between a timeline's posts where the web
-- client has no right sidebar, as on a phone (`crate::ads`).
ALTER TABLE eunha.ads
    ADD COLUMN in_timelines boolean NOT NULL DEFAULT false
        CHECK (NOT in_timelines OR placement = 'sidebar');
