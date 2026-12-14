-- A six-digit code mailed beside each verification link, so the address can be
-- proven by typing the code where the person already is (`crate::email_codes`).
-- The link's token stays in Mastodon's columns; the code lives here, because
-- those columns are unique and a million codes would collide between users.
CREATE TABLE eunha.email_codes (
    -- `confirmation` (an account's address, or the one awaiting confirmation),
    -- `password_reset`, or `email_subscription`.
    purpose text NOT NULL,
    -- `users.id`, or `email_subscriptions.id` for a subscription.
    subject_id bigint NOT NULL,
    -- The address the code was mailed to, lowercased: the code proves only it.
    email text NOT NULL,
    -- HMAC-SHA256 of the code, keyed by the instance's secret and the purpose.
    digest bytea NOT NULL,
    sent_at timestamptz NOT NULL DEFAULT now(),
    -- Wrong entries against this code; five spend it.
    failures integer NOT NULL DEFAULT 0,
    -- Wrong entries against any code for this subject since
    -- `window_started_at`, kept when a new code replaces the old, so that
    -- asking again does not buy more guesses.
    window_failures integer NOT NULL DEFAULT 0,
    window_started_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (purpose, subject_id),
    CHECK (purpose IN ('confirmation', 'password_reset', 'email_subscription'))
);

CREATE INDEX email_codes_email ON eunha.email_codes (purpose, email);
