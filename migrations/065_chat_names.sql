-- What the people in a group chat call it (`crate::statuses::chat_names`),
-- which Mastodon has nowhere to keep. A chat is its people, so they are the
-- key: every one of them, the lowest id first.

-- The name a group was started with, everyone's. It never changes.
CREATE TABLE eunha.chat_names (
    account_ids bigint[] PRIMARY KEY,
    name text NOT NULL
);
CREATE INDEX index_chat_names_on_account_ids ON eunha.chat_names USING gin (account_ids);

-- What one member calls a group, which nobody else is told.
CREATE TABLE eunha.own_chat_names (
    account_id bigint NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
    account_ids bigint[] NOT NULL,
    name text NOT NULL,
    PRIMARY KEY (account_id, account_ids)
);
CREATE INDEX index_own_chat_names_on_account_ids ON eunha.own_chat_names USING gin (account_ids);
