-- What someone in a group chat last renamed it to for everyone
-- (`crate::statuses::chat_names`), one row for each who did. The newest is the
-- chat's name, before the one it was started with (`eunha.chat_names`); the
-- others are kept for whoever has blocked the one who gave it.
CREATE TABLE eunha.chat_renames (
    account_ids bigint[] NOT NULL,
    account_id bigint NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
    name text NOT NULL,
    named_at timestamp without time zone NOT NULL,
    -- The message that says so, while there is one.
    status_id bigint REFERENCES public.statuses(id) ON DELETE SET NULL,
    PRIMARY KEY (account_ids, account_id)
);
CREATE INDEX index_chat_renames_on_account_ids ON eunha.chat_renames USING gin (account_ids);
CREATE INDEX index_chat_renames_on_account_id ON eunha.chat_renames (account_id);
CREATE UNIQUE INDEX index_chat_renames_on_status_id ON eunha.chat_renames (status_id);
