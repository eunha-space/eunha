Deliberate divergences
======================

Eunha aims for behavioural parity, so a difference from Mastodon is either a bug
or a decision. The decisions live in `divergences.toml`, one entry each, saying
what Mastodon does, what Eunha does instead, why, and which test would fail if
that stopped being true.

An entry is for the same API request, the same activity from another server or
the same imported database coming out differently than on Mastodon. What the web
client looks like and says, and how the server is run, need none: nothing made
for Mastodon sees them. What the API only has more of, an endpoint, a parameter
or a field, is one line under `additions` in the same file. An added field of an
entity the tests compare is named under `fields` too, or they fail.

They are recorded as data rather than prose because prose is not checked and so
stops being true. `cargo test` reads that file: an entry whose evidence has gone
missing fails, and so does one naming a Mastodon file the tracked release does
not have.

Every entry names under `files` the Mastodon files that do what it differs from.
A divergence that made sense against one release is not automatically right
against the next; upstream may have adopted the same idea, changed what is being
diverged from, or ruled it out. So when adopting a release
`mise run mastodon:changes` prints the entries whose files it changed, and only
those need another look. An entry that names no file is printed every time.

<script setup>
import DivergenceList from "../.vitepress/theme/DivergenceList.vue";
import { data } from "./divergences.data";

const { divergences, additions } = data;
</script>

Every recorded decision is below, read from `divergences.toml` when these
pages are built, so the list cannot drift from the file the tests check.

<DivergenceList :divergences="divergences" />


Additions to the API
--------------------

<ul>
  <li v-for="a in additions" :id="a.id" :key="a.id" v-html="a.what" />
</ul>
