-- What members report ads for (`crate::ad_reports`): unlike the day's totals,
-- who and why, for the staff to look at and resolve.
CREATE TABLE eunha.ad_reports (
    id bigserial PRIMARY KEY,
    ad_id bigint NOT NULL REFERENCES eunha.ads(id) ON DELETE CASCADE,
    account_id bigint NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
    category text NOT NULL DEFAULT 'other'
        CHECK (category IN ('misleading', 'inappropriate', 'legal', 'other')),
    comment text NOT NULL DEFAULT '',
    -- When it was resolved, and by whom.
    action_taken_at timestamp with time zone,
    action_taken_by_account_id bigint REFERENCES public.accounts(id) ON DELETE SET NULL,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    updated_at timestamp with time zone NOT NULL DEFAULT now()
);
-- A member has one open report of an ad: another changes what it says.
CREATE UNIQUE INDEX index_ad_reports_open ON eunha.ad_reports (ad_id, account_id)
    WHERE action_taken_at IS NULL;
CREATE INDEX index_ad_reports_on_account_id ON eunha.ad_reports (account_id);
CREATE INDEX index_ad_reports_on_action_taken_by_account_id
    ON eunha.ad_reports (action_taken_by_account_id);
