-- eunha now keeps Mastodon's `account_reach_filters` (crate::account_reach_filter),
-- so its own exact sets of hosts go. `eunha migrate` has already made a filter of
-- each history that would still have narrowed a deletion.
DROP TRIGGER IF EXISTS initialize_account_reach ON public.accounts;
DROP FUNCTION IF EXISTS eunha.initialize_account_reach();
DROP TABLE IF EXISTS eunha.account_reach;
