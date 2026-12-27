-- A sidebar ad may stay up all day (`crate::ads`): it keeps to its own place,
-- where a timeline ad without a limit would come up again and again between
-- posts.
ALTER TABLE eunha.ads
    ALTER COLUMN daily_per_member DROP NOT NULL,
    ADD CONSTRAINT ads_timeline_daily_limit
        CHECK (daily_per_member IS NOT NULL OR placement = 'sidebar');
COMMENT ON COLUMN eunha.ads.daily_per_member IS
    'Times one browser shows it a day, counted in the browser; NULL for no limit, which only a sidebar ad may have.';
