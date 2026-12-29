Where to pick this up
=====================

As of 23 December 2026, Eunha tracks Mastodon 5.0.4. 1,686 integration tests
pass, and 607 unit tests. Both live harnesses run against that release in CI,
on every push: [differential](../mastodon/differential-testing.md) and
[federation](../mastodon/federation-testing.md), whose forty-five checks
between the two servers and thirty-seven with a third all pass. Look at the
run rather than believe this paragraph; it has been wrong before (see the end).

Three harnesses verify parity, described in
[Mastodon compatibility](../mastodon/tracking.md) and in each script's header.
Read those headers before believing a failure — most of what they report first
is the harness or the reference, not Eunha.


What is unfinished
------------------

What Eunha leaves out of Mastodon on purpose, and what an operator should check
before moving, is in [outstanding from 5.0.4](../mastodon/5.0.4.md); every
difference that is known has an entry in *divergences.toml*
([how it works](../mastodon/divergences.md)).

**A private post in the shared inbox** was the open question here. It reaches
its audience and nobody else: the integration test looks for one everywhere a
reader could come across it, as a follower, as someone who is not, and signed
out.

**Eunha needs ojak 0.2.0,** which is not released yet: *Cargo.toml* asks for it,
and *src/api/ap/serving.rs* and *src/federation/delivery.rs* are written for its
API. Until there is a release, build against the ojak repository with a
`[patch.crates-io]`; after it, `cargo update` the `ojak` crates so that
*Cargo.lock* names them.


Where bugs have actually been
-----------------------------

Thirty were found in the work leading here, and they clustered:

 -  **Guard clauses.** `return if direct_visibility?`,
    `if in_reply_to_id.present? && distributable?`, `return unless accepted?`.
    Unconditional logic was nearly always already right; the conditions are
    what a reimplementation drops. When reading upstream for a rule, read the
    first three lines of the method.
 -  **The ActivityPub ingest paths.** Eunha's own API maintained counters that
    its inbox handlers did not — six bugs of one shape, because Mastodon gets
    this from model callbacks that fire however a record came to exist.
    `src/accounts/counters.rs` now owns those rules; keep new paths calling it
    rather than writing their own.
 -  **Sub-resources of the second URI scheme.** A local actor is served under
    `/users/{username}` or `/ap/users/{id}`, and every sub-resource is the actor
    URI with a suffix. The numeric block mirrored `followers` and `following`
    and stopped, while a comment above it said it mirrored the lot — so
    `featured` and `collections` were advertised at URLs with no handler. When a
    scheme is added, the question is which suffixes it owes, and the answer is
    all of them.
 -  **Values that are the right type.** `voted` false where Mastodon says true,
    `noindex` derived from an unrelated column, a limit advertised as 1500
    instead of 10000. A shape comparison passes all of these.


Things worth doing
------------------

1.  **Run the harnesses against the deployed build**, not a local one. Nothing
    checks that production matches what the tests claim. The differential
    harness *writes*, so point it at an instance nobody uses.
2.  **Group more than three accounts.** `SAMPLE_ACCOUNTS_SIZE` is 8, and no
    fixture has more than three — so the sample being *capped* at eight, and
    what a group of twenty reports, is still untested.
3.  **Make the federation gate cheaper.** It is the slowest job in CI at about
    sixteen minutes, twice the next one, and most of that is a release build
    of Eunha inside Docker. Caching the image's layers would spare it.
4.  **Federate live with something other than Mastodon.** ojak's own
    *scripts/interop* does so with GoToSocial, Misskey and Lemmy, for a small
    group rather than for Eunha; its compose file is a place to start.


How not to be fooled
--------------------

Nine failures in this work were the tooling rather than Eunha, and each cost
real time:

 -  A commit shipped tests without the definitions they needed, because a
    keyword heuristic quietly reverted work while separating it from `cargo fmt`
    churn. Run the suite *after* cleaning up, not before.
 -  The federation harness passed by hand for hours and failed from a clean
    checkout, because a scratch directory had accumulated fixes the repository
    never received. Tooling is not real until it runs from `git clone`.
 -  The same thing then happened in reverse, and is what hid the ten findings'
    real cause. The
    federation work grew TLS proxies onto the compose file the *differential*
    harness shared, mounting certificates generated into that scratch directory
    — so `differential_test.sh`, which runs its compose file in place, could no
    longer bring the stack up at all. The two now have a compose file each. A
    harness that another harness can break by editing is one harness.
 -  Ten differences were attributed to Eunha for weeks because the reference was
    broken in a way that only ever made *Eunha* look wrong. Before believing a
    finding, check that the thing you are comparing against is actually running.
 -  A deploy reported success having shipped nothing, because the push went to a
    branch that did not have the commits. Check the deployed *behaviour*, not
    the deploy's exit code — the 0.81s build was the tell.
 -  The federation harness had never worked from a clean checkout either, and
    for a reason no amount of re-reading would have found: Eunha ran on the
    host, `mastodon.test` is a container-network alias, and a host process
    cannot resolve one. Eunha could not fetch an actor's public key, so it
    rejected every inbound activity with a 401 — which reads as a signature bug.
    A commit message said it passed every check; what passed was a laptop with
    state nobody wrote down. Both servers live in the network now.
 -  **`grep -q` under `set -o pipefail` reports failure when it succeeds.** It
    exits on the first match and SIGPIPEs whatever feeds it, so the pipeline's
    status is the writer's death, not the match. A new check called itself a
    failure while four of the deliveries it was looking for sat in the log —
    and the obvious reading was that the feature was broken. `grep -c` and
    compare the number.
 -  **Mastodon rate-limits, and a throttled reference invents findings.** Three
    runs back to back against the same container answered 429, and the run
    before them reported a follow group of 3 against 2 — which looked like a
    real grouping difference and was a rate limit eating one follow. If a run
    disagrees in a way that looks almost right, `down -v` the stack and run it
    once before believing anything.
 -  This file claimed six green CI gates while CI had been red on `main` for at
    least two commits, because nobody had opened the Actions tab. The failures
    were *stacked*: CI ran `postgres:16`, which cannot execute
    `001_initial.sql` — its `pg_dump` preamble sets `transaction_timeout`, a
    parameter Postgres 17 introduced — so the first step died and hid a clippy
    error behind it. Development and production both run 18; CI was the only
    Postgres anywhere that was not. A red first gate means every gate after it
    has told you nothing.

The general form: a passing check is not evidence until you have seen it fail.
Disable the fix and confirm the test notices.
