-- Mastodon marks the link of a hashtag `class="mention hashtag"`, so a remote
-- post that opened with a hashtag was read as opening with a mention, and,
-- mentioning anyone at all, was left out of the public timelines and of its
-- author's Posts. What the link says tells them apart, as
-- `crate::leading_mention` does: a hashtag's starts with `#`.
--
-- The function is only replaced: nothing is stored or indexed by it, so no
-- table is read, rewritten or locked, and posts already here are read rightly
-- from then on.
CREATE OR REPLACE FUNCTION eunha.opens_with_mention(text text, local boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE WHEN local
        THEN text ~ '^\s*[@＠][[:alnum:]_]'
        ELSE text ~ '^\s*(<p[^>]*>\s*)?(<span[^>]*>\s*)?<a\s[^>]*class="[^"]*\mmention\M'
            AND text !~ '^\s*(<p[^>]*>\s*)?(<span[^>]*>\s*)?<a\s[^>]*>\s*(<[^>]*>\s*)*[#＃]'
    END
$$;
