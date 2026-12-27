-- Where an ad goes (`crate::ads`): between a timeline's posts, as every ad did
-- until now, or in the web client's right sidebar.
ALTER TABLE eunha.ads
    ADD COLUMN placement text NOT NULL DEFAULT 'timeline'
        CHECK (placement IN ('timeline', 'sidebar'));
COMMENT ON COLUMN eunha.ads.timelines IS
    'Of home, local and public; empty for a sidebar ad.';

-- The timeline ads' settings say so, beside `sidebar_ads_enabled`.
UPDATE public.settings SET var = 'timeline_' || var
WHERE var IN ('ads_enabled', 'ads_first_after', 'ads_every');
