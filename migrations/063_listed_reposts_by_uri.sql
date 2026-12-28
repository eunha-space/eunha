-- Reposts a FASP named (`crate::fasp::workers::PostResponsesWorker`), beside those
-- the post's own server lists: the repost's own URI, which is null for one the
-- server listed. Each source's read replaces only what is its own.
ALTER TABLE eunha.listed_interactions
    ADD COLUMN uri text CHECK (uri IS NULL OR kind = 'share');
