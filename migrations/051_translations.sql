-- Translations already made (`crate::translation`), which are paid for, so
-- kept here rather than in Redis. Found by a digest of the texts, not by the
-- post they came from, and removed 30 days after they were last read.
CREATE TABLE eunha.translations (
    id bigserial PRIMARY KEY,
    source_digest text NOT NULL,
    target_language text NOT NULL,
    -- What was asked: `deepl`, `libretranslate`, or the Claude model.
    service text NOT NULL,
    provider text NOT NULL,
    -- What answered, for Claude: another model may for one that declined.
    model text,
    effort text,
    translation jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    last_read_at timestamp with time zone NOT NULL DEFAULT now(),
    UNIQUE (source_digest, target_language, service)
);

CREATE INDEX translations_last_read_at ON eunha.translations (last_read_at);
