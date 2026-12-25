-- Ads an administrator places in the web client's timelines (`crate::ads`).
-- Only the web client draws them: apps and other servers never see them,
-- because nothing there would label them.
CREATE TABLE eunha.ads (
    id bigserial PRIMARY KEY,
    -- Who the ad is for, as members see it beside the label.
    advertiser text NOT NULL,
    text text NOT NULL DEFAULT '',
    link_url text NOT NULL,
    link_title text NOT NULL,
    link_description text NOT NULL DEFAULT '',
    -- The picture, stored as `eunha/ads/:id_partition/:file`, 1.91:1.
    image_file_name text,
    image_blurhash text,
    image_description text NOT NULL DEFAULT '',
    -- Of `home`, `local` and `public`.
    timelines text[] NOT NULL DEFAULT '{home,local}',
    -- The interface language it is shown in; any when NULL.
    language text,
    -- Whether visitors who are not signed in see it too.
    signed_out boolean NOT NULL DEFAULT false,
    starts_at timestamp with time zone,
    ends_at timestamp with time zone,
    -- Times one browser shows it a day; counted in the browser.
    daily_per_member integer NOT NULL DEFAULT 2,
    -- Times it is shown in all, after which it stops; none when NULL.
    max_impressions bigint,
    paused boolean NOT NULL DEFAULT false,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    updated_at timestamp with time zone NOT NULL DEFAULT now()
);

-- The day's totals of each ad, and nothing about who: what the admin's Ads
-- page shows, and what `max_impressions` is counted against.
CREATE TABLE eunha.ad_counts (
    ad_id bigint NOT NULL REFERENCES eunha.ads(id) ON DELETE CASCADE,
    day date NOT NULL,
    shown bigint NOT NULL DEFAULT 0,
    clicked bigint NOT NULL DEFAULT 0,
    hidden bigint NOT NULL DEFAULT 0,
    reported bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (ad_id, day)
);

-- The ads a member hid, so they stay hidden on every device.
CREATE TABLE eunha.ad_hides (
    account_id bigint NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
    ad_id bigint NOT NULL REFERENCES eunha.ads(id) ON DELETE CASCADE,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, ad_id)
);
CREATE INDEX index_ad_hides_on_ad_id ON eunha.ad_hides (ad_id);
