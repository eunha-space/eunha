Protocol extension
==================

This file records design decisions for an ActivityPub extension aimed at the
places the protocol scales badly. It is a design record, not a description of
what Eunha does today: most of what follows is unbuilt, and the sections say
which is which. Nothing here is a divergence from Mastodon in the
`divergences.toml` sense — those are behavioural differences inside the API
Eunha reproduces, whereas this is a layer above it that degrades to plain
ActivityPub for peers that ignore it.

The rule the rest of the file follows: an extension must be invisible to a peer
that does not implement it. Every mechanism below is an optimisation two
consenting servers can take, never a requirement for federation to work.


The problem
-----------

When an account with a large following boosts a post from a small instance, the
small instance is hit by the rest of the network at once. The mechanism is worth
stating precisely, because the expensive part is not where it is usually
assumed to be.

An `Announce` carries the *URI* of the boosted object, not the object itself
(`src/federation/activity.rs`, and Mastodon does the same). Receivers verify the
HTTP Signature against the *booster's* key, which never touches the origin. What
touches the origin is the dereference: every instance that does not already hold
that status fetches it.

Two corrections to the usual telling:

 -  The amplification is *per instance*, not per follower. Two hundred thousand
    followers spread over eight thousand instances is eight thousand fetches,
    and `sharedInbox` has already collapsed the delivery side.
 -  The object fetch is cheap; media is not. Mastodon downloads and re-hosts
    every attachment it sees, so one four-megabyte image boosted across eight
    thousand instances is some thirty gigabytes of egress from a server that
    has no reason to be provisioned for it. Signature verification is a
    rounding error beside it.

The root cause of the dereference is that an ActivityPub object does not
authenticate itself. An HTTP Signature authenticates the *connection an activity
arrived over*, which says nothing about a copy that was relayed, so a receiver
that wants to know bob wrote something has no choice but to ask bob's server.

Two further problems come from the same direction and are worth naming, because
a fix for the first does not touch them:

 -  **No backfill and no reconciliation.** There is no way to ask for everything
    an actor published since a point in time, and no way to detect that you have
    silently diverged. This is why a thread looks different on every instance
    and why replies go missing. In practice it hurts users more than raw load
    does.
 -  **Cost scales with the union of what an instance's users follow**, not with
    its user count. A five-user instance following widely pays a
    disproportionate share, which pushes the network toward consolidation. This
    one is economic rather than technical and no protocol change fixes it.


What already helps
------------------

Some of the cost is Mastodon's architecture rather than ActivityPub's design,
and Eunha already avoids parts of it. These exist today.

 -  **Remote media is not re-hosted.** Ingest stores `remote_url` and serves the
    origin's URL to clients (`src/federation/inbox/create.rs`). Mastodon
    downloads every attachment it federates. This is the single largest
    difference in running cost, and it trades many server-side downloads for
    client-side ones — usually a large win, but not unconditionally, and it is
    currently undocumented. It needs a `divergences.toml` entry.
 -  **Home feeds are kept only for active accounts.** As in Mastodon, posts are
    fanned out only to the feeds of accounts signed in within a week, and a
    returning account's feed is rebuilt from the database (`src/feed/home.rs`).
 -  **Per-account Ed25519 keys already exist.** `src/federation/keypair.rs`
    provisions them in `keypairs` under `#ed25519-key` and publishes them as a
    FEP-521a `Multikey` under `assertionMethod`.
 -  **FEP-8b32 object integrity proofs are signed and verified.** Outgoing
    activities carry an `eddsa-jcs-2022` proof when `sign_integrity_proofs` is
    on; inbound verification falls back to the proof when the HTTP Signature
    does not check out (`src/federation/inbox.rs`). Mastodon 4.7 verifies these
    and produces none.
 -  **Post-quantum proofs are verified, not signed.** Inbound verification
    takes `mldsa44-jcs-2024` as well as `eddsa-jcs-2022`, through
    `ojak::sig::integrity`, and a remote actor's ML-DSA-44 key is kept in
    `keypairs` as type `2`, as Mastodon keeps it
    (`src/federation/process_account.rs`). Mastodon verifies both suites and
    signs with neither. Fedify signs and verifies only `eddsa-jcs-2022`, and
    ojak can sign only that one.

The last three matter most here: the cryptographic groundwork for everything
below is already in the database and already on the wire. For Ed25519, though,
that groundwork comes with an end date, which the next section sets out.


Design decisions
----------------

### Objects authenticate themselves

An object carries a proof signed by its *author's* key, so any server can relay
it and any receiver can verify it without contacting the origin. This is the one
change that removes the dereference storm, and FEP-8b32 already specifies it.

The consequence for boosts: an `Announce` carries the full signed object rather
than its URI, receivers verify against the author's key, and the origin serves
nothing. Receivers that do not understand the embedded form fall back to the URI
they were going to fetch anyway, so this is safe to emit unilaterally.

### JSON-LD in shape, never in processing

Three separate things get called JSON-LD and only one of them is dangerous.

The `@context` key is a namespacing convention. Eunha emits it, inlines its term
definitions (`src/federation/note.rs`), and never resolves it. This stays.

Eunha uses `read_inbox_as_written` for ordinary inbox traffic. That matches
how Mastodon reads activities and avoids the normalization cost measured in
[benchmarking](./benchmarking).

For Eunha's own proofs, the design uses JCS (RFC 8785) through
`eddsa-jcs-2022`. Relay interoperability also requires Mastodon's
`RsaSignature2017`. For activities accepted on that signature, Ojak verifies
and normalizes the signed graph using bundled and, when needed, bounded
remote contexts. See
[Eunha's relay behavior](../mastodon/http-signatures#linked-data-signatures)
and [Ojak's inbox guide].

Extension terms are defined inline in `@context`, never hosted. Publishing a
context document at a Eunha URL would mean other implementations' processors
fetch a file from us indefinitely, and any downtime would silently change how
our posts are interpreted on servers we never hear from. Pure liability.

Endpoints that are not ActivityStreams documents — the log below — carry no
`@context` at all and are served as `application/json`. Putting one on a
document that is not meant to be expanded invites a processor to expand it to
nothing.

[Ojak's inbox guide]: https://ojak.dev/guide/inbox

### Signed bytes are frozen bytes

JCS signs the concrete document, not the semantic graph. Key *order* does not
matter, because JCS sorts. The key *set* and the value *shapes* do: adding a
field, or turning `"x"` into `["x"]`, breaks the signature even though a JSON-LD
processor would call the documents equivalent.

Three consequences, all of which bite the embedded-object design specifically:

 -  **Embedded objects must keep their `@context`.** Eunha strips it from
    embedded objects today, which is correct AP practice and asserted in
    `src/federation/activity.rs`'s tests. An object signed while served
    standalone was signed *with* its context, so a proof-carrying embed has to
    keep it. Harmless to receivers, but the convention has to be opted out of
    deliberately.
 -  **Forwarding requires the original bytes.** Ingest normalises into columns
    and anything re-emitted is re-serialised, which will not match what was
    signed. There is no raw-document store today. Forwarding a proof-carrying
    object needs one, and that is the real storage cost of this design.
 -  **Floats are the likeliest interop break.** `focalPoint` and `duration` are
    `f64` (`src/federation/note.rs`). JCS's number rule is ECMAScript's
    double-to-string, the fiddliest part of RFC 8785. This wants a round-trip
    test against Fedify, since GoToSocial and hackers.pub are the peers already
    exchanging proofs with us.

### Signatures outlive their algorithm

NIST IR 8547, final since 27 October 2026, deprecates every quantum-vulnerable
signature after 2030 and disallows them after 2035, at every key size: EdDSA,
ECDSA and RSA alike. The 2024 draft spared 128-bit signatures until 2035; the
final report does not. Ed25519 is not broken. It has an end date, and parts of
this design sign things meant to be verified long after that date.

So the design divides signatures by how long one has to hold:

 -  **Short-lived signatures** only have to hold until a peer reads them: HTTP
    Signatures, the per-activity proofs read on delivery, and the delegated
    server keys below. These stay on Ed25519, and on RSA for HTTP Signatures,
    until peers verify something else. Moving them sooner would turn off the
    one mechanism that works today, since Fedify-based servers verify only
    `eddsa-jcs-2022`.
 -  **Long-lived signatures** are verified years after they were made: the
    identity key, the `alsoKnownAs` continuity chain, a signed `Move`, a
    delegation judged on whether it was valid when it signed, the log's head
    hashes, and any post meant to stay verifiable once its host is gone. A
    signature made with Ed25519 alone cannot be strengthened afterwards:
    signing it again needs the key whose algorithm is the problem. These are
    signed with ML-DSA-44 (`mldsa44-jcs-2024`, FIPS 204) from the start.

Long-lived signatures are hybrid: two proofs over the same document, one
`eddsa-jcs-2022` and one `mldsa44-jcs-2024`, each verifiable on its own. A
verifier that knows both requires both, which hedges against a flaw in an
algorithm far younger than Ed25519. One that knows only Ed25519 checks that
proof, and is no worse off than today. Whether every peer accepts a proof set
holding a suite it does not know has to be tested, against Fedify above all,
before anything relies on it.

The rules that make the change survivable:

 -  Every proof, delegation and chain link names its cryptosuite. Nothing
    infers the algorithm from a key's length or from where the key was found.
 -  Verifiers accept a cryptosuite only for the purposes it is allowed for, and
    refuse anything else. From 2035, an Ed25519-only chain link is refused even
    though the suite is still known for delivery.
 -  Each key is published under its own fragment, as `#ed25519-key` is, with an
    ML-DSA-44 `Multikey` beside it under `assertionMethod`. Mastodon's
    `keypairs` already has a type `2` for `ml-dsa-44`, so local keys need no
    new table.
 -  Moving the identity off an algorithm is an ordinary rotation: one link in
    the chain, the old key signing the new one.

The cost is size. An ML-DSA-44 signature is 2,420 bytes and its public key is
1,312, against 64 and 32 for Ed25519, so a hybrid proof adds about 3 KB of text
to whatever it is on. That bears on every place below that depends on things
being small.

### The handle is a nickname, the key is the identity

Identity is a key; the hostname is a location hint and a human-readable label.
Followers follow the key, so a handle change breaks nothing.

This is what makes migration lossless. Today a move carries followers and
abandons posts, because posts are `https://old.example/users/…` and that URL
dies with the host. Objects signed by an account key and addressed by content
survive the hostname; what is lost is the name and the discovery path, not the
history.

Being honest about the limit: **rotation, recovery, and no trusted third party —
pick two.** A raw public key (Nostr) gives no rotation and no recovery. A
DNS-rooted identifier gives both but rents identity from a registrar. An
auditable directory (`did:plc`) gives both at the cost of a trusted party, with
misbehaviour detectable after the fact rather than prevented. A witness quorum
avoids the single authority and requires several organisations to exist, stay
online, and be governed; nobody has shipped it.

Eunha takes the DNS-rooted option with a signed continuity chain: the account
document lives at a hostname, and each `alsoKnownAs` link is signed by the
previous identity key, with a hybrid proof, since the chain is the longest-lived
thing in the design. Losing a domain costs a name and a discovery path, not
the validity of a single post. Recovery is an offline key the user may hold; a
user who does not hold one has chosen instance-dependence, which is what they
have today, so it is not a regression.

### Delegated signing keys

The instance holds a short-expiry key delegated by the account's identity key
and scoped to what a server needs to do. The identity key stays cold. Moving
hosts is issuing a new delegation and letting the old one lapse; posts signed
under a lapsed delegation stay verifiable, because the delegation was valid when
they were signed.

The two keys need not share an algorithm. The delegation is long-lived and gets
a hybrid proof from the identity key. The delegated key signs short-lived things
and can stay on Ed25519 while peers verify nothing else, then move with its next
issue: a short expiry already makes the switch routine.

This is also what makes client-side signing survivable. Nostr's UX is what it is
because every client needs the actual private key; a scoped, expiring delegation
means a lost phone is a revocation rather than a lost identity.

Revocation is deliberately **not retroactive.** Proving a key was valid at a
past instant needs a timestamping authority or a transparency log, and we are
not building one. Expiries are short, and a compromise means everything signed
in that window is suspect. This is how the web has treated certificates for
thirty years.

### A hash-chained log, hosted by the instance

Each account has an append-only log: sequence numbers and a hash chain over
signed entries. The instance hosts it — the alternative, everyone running
personal infrastructure, is a fantasy that every deployment of the idea
disproves. Hosting is custody, not authority, which is what delegation above
buys: the host holds bytes and a scoped key, never anything that can redefine
the account.

The log makes reconciliation a solved problem rather than an open one. *Give me
actor X from sequence 4102 to 4190* is a well-formed question with a verifiable
answer, and a gap in the chain is detectable rather than silent. That is the
whole of the backfill problem.

Fanout becomes push-a-notification, pull-the-body: delivery carries *actor X
advanced to sequence N, head hash H*, which is small and safe to drop because
the log makes recovery possible. Bodies are pulled in ranges, or pushed inline
when small — which is safe precisely because they authenticate themselves.

Post-quantum signatures make it the head that is signed, not each entry. A
hybrid proof on every entry would add some 3 KB each, and the hash chain makes
that unnecessary: a signed head covers every entry before it. Entries can then
carry the cheap Ed25519 proof that delivery wants, or none, while what has to
hold for years is signed once per head.

### Media stays the unsolved part

Bytes have to come from somewhere. Content-addressing media means any cache
holding a blob can serve it verifiably, so a peer or relay can absorb the fanout
instead of the origin. That fixes integrity, not availability: somebody still
has to hold the bytes, and if nobody does, the origin is back on the hook. This
is the weakest part of the design and is recorded as such.


What this does not solve
------------------------

Recorded here so that nobody later reads the design as claiming more than it
does.

 -  **Deletion.** Verifiable replication and the right to be forgotten are in
    genuine tension, and content-addressing removes even the polite fiction
    that a delete is enforceable. Tombstones propagate over the log, compliance
    is an operator obligation, and media is encrypted at rest so that key
    deletion is meaningful for the one case where crypto-shredding actually
    works.
 -  **Spam and abuse.** Cheap identity plus cheap replication equals spam. This
    needs reputation, which needs social-graph analysis or stake. Labelling
    should be a first-class composable primitive rather than something the wire
    format pretends to have an opinion about.
 -  **The economics.** Cost still scales with the union of what an instance's
    users follow. An aggregation tier fixes that and concentrates the network;
    the most that can be done is to make the aggregator *untrusted* — signed,
    hash-chained data means a relay can be trusted for availability and latency
    while being unable to forge or silently omit. Centralisation then stays a
    performance choice that can be reversed, rather than a governance capture.
 -  **Latency.** Notify-then-pull costs a round trip. That is the price of not
    embedding everything and it is the right trade.


Where the code goes
-------------------

**A module in Eunha first, a separate crate later, and not in ojak.**

Ojak implements ActivityPub as it is specified: draft-cavage, RFC 9421,
FEP-8b32. The line is not *general versus ours* — we would want other servers to
adopt this — but **specified versus speculative.** This extension has no
published spec and no second implementation, and its shape will move. Code in
ojak is delivered to ojak's users, and they should not take delivery of our
experiments.

That gives a promotion rule: a piece graduates into ojak when something that is
not Eunha implements it. A second implementation is what turns a design into a
specification, whatever the document is called.

Ojak needs no extension points for this. Its signature and proof primitives,
`ojak::sig`, are standalone and do no I/O, and composition
already happens in Eunha, which tries the HTTP Signature and falls back to the
integrity proof itself (`src/federation/inbox.rs`). An extension supplies a
third primitive and Eunha composes three instead of two. No hooks, no inversion
of control.

Signing `mldsa44-jcs-2024` is the exception. ojak verifies the suite but cannot
sign it, and the suite is specified rather than ours, so by the test below
signing with it belongs in ojak: generating an ML-DSA-44 key, encoding its
`Multikey`, and signing a proof. The hybrid proof set is composition, and stays
in Eunha.

A test that answers the boundary question by compiling rather than by argument:

> If a piece requires *modifying* ojak, it is general and belongs in ojak. If
> it composes from ojak's existing primitives, it is ours.

Feature-gating it inside ojak is the wrong tool: Cargo features separate
compilation, not ownership, and they are additive across the dependency graph,
so an unrelated crate enabling one would switch it on for everybody in the
build.

Split the module by purity, the way ojak is split. Verification is stateless
and has the subtle, test-worthy logic; storage is Postgres-shaped and boring:

~~~~
verify_chain(&[SignedEntry]) -> Result<(), Gap>     module
append, query, persist, retention                   eunha
~~~~

Keep the module's imports to `ojak::*` and std — no `AppState`, no sqlx types
in signatures — so extraction is a `git mv` and a `Cargo.toml` entry rather than
a refactor. When it is extracted, name the crate after the protocol rather than
after Eunha: a second implementer should be able to adopt it without adopting
our branding.

**Eunha will not author a FEP for this.** The process carries a political
overhead we are not taking on, and the fediverse's real extensions have largely
spread without it: `toot:`, Litepub, and Misskey's `_misskey_quote` — which
Eunha already emits — became de-facto standards by being implemented and
written down, not by being ratified.

What that costs is review. A FEP puts a design in front of people who find its
mistakes before they are set in a wire format. Nothing here replaces that, so
the substitute is to keep every mechanism optional and versioned for long
enough that a mistake stays cheap to correct.

What it does not cost is reach, as long as the writing still happens. A Rust
crate does nothing for GoToSocial or Fedify, and those are the implementations
that already verify our proofs and are the likeliest to adopt anything built on
top. The deliverable for them is a normative section in this repository — exact
JSON shapes, `@context` terms, verification algorithm, behaviour on failure —
versioned alongside the code implementing it. This file is a design record; that
would be a specification, and it is a different document.

The namespace matters more without a FEP, because nothing else hands us an
identifier. Choose one named after the protocol rather than after Eunha, keep it
stable, and define its terms inline the way `note_context()` already does.


Sequence
--------

1.  **Sign the `Move`.** Account migration is currently two hostnames agreeing
    with each other: `src/federation/inbox/moderation.rs` verifies a move by
    fetching the new account and checking `alsoKnownAs` contains the old URI.
    If the old host is gone or hostile, the move is unprovable or forgeable.
    Signing it with the account's key makes it an attestation the *account*
    made, verifiable by anyone, without either server being reachable. It
    degrades to today's behaviour for peers that ignore it, and is the first
    link of the continuity chain. Because it is the first link, it is signed
    with a hybrid proof, not with the existing Ed25519 key alone: a chain that
    starts on Ed25519 only would start on an algorithm disallowed in 2035.
    That needs ML-DSA-44 signing in ojak and a second assertion key per
    account, so this step is no longer free of new key infrastructure.
2.  **Raw-document store.** Required before any proof-carrying object can be
    forwarded. `eunha` schema, since it is not a Mastodon table.
3.  **Proof-carrying embedded `Announce`**, with `@context` retained on the
    embedded object and a JCS round-trip test against Fedify. Its proof is
    read on delivery, so `eddsa-jcs-2022` is enough here; a hybrid proof would
    add some 3 KB to every boost, in the very traffic this step exists to
    shrink.
4.  **The log.** The ambitious half, and the half that needs storage and a
    delivery-format change. Do the first three before deciding its shape.

Write the specification for whichever of these survives contact with a second
implementation.
