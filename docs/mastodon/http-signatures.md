HTTP signatures
===============

eunha defaults to draft-cavage for outgoing federation requests, matching
Mastodon. It can also send and verify RFC 9421 signatures. See Ojak's
guides to [sending] and [the inbox] for signature negotiation and verification.

A remote account's keys are verified with as they are stored in `keypairs`,
without a fetch: an RSA key for HTTP signatures and Linked Data signatures, and
an Ed25519 one, which an actor lists in its `assertionMethod`, for RFC 9421
signatures and FEP-8b32 proofs. A key that is revoked, has expired or no longer
verifies is asked for again from its actor, no more than once a minute, so that
forged requests do not become fetches from the server they claim to be from.

A request signed with a key on a server this instance does not federate with is
refused 403 with Mastodon's body (ojak's `Builder::like_mastodon`).

For personal inbox POSTs, eunha checks that the local account exists and
can receive federation without rendering the actor or recording an actor
fetch. Duplicate delivery checks are scoped to each inbox.

eunha resolves delivery destinations before stripping blind addressing
(`bto` and `bcc`) and attaching document signatures. Ojak also checks
embedded portable object proofs before dispatching incoming activities.

[sending]: https://ojak.dev/guide/sending
[the inbox]: https://ojak.dev/guide/inbox


Linked Data signatures
----------------------

eunha uses Mastodon-compatible Linked Data signatures (`RsaSignature2017`)
so relays and other forwarding peers can pass along verifiable activities.
eunha signs when it queues the activity, with a two-day lifetime.

eunha signs where `Payloadable#serialize_payload` signs: a public or unlisted
status's `Create`, `Update` and `Announce` and its poll's `Update`, an
account's profile `Update`, a `QuoteRequest` and a `FeatureRequest`, unless
in limited federation mode, which stands for Mastodon's authorized fetch
mode; and, whatever the mode, the `Delete` of a public or
unlisted status, the `Undo` of such a boost, an account's own `Delete`, and
the `Delete` of a revoked quote's `QuoteAuthorization` ([quotes](./quotes.md)).
Follows, likes, blocks, reports, moves, direct and followers-only posts go
unsigned, as Mastodon sends them. With `sign_integrity_proofs` on, the
FEP-8b32 proof is attached first and the signature covers it, the order
Fedify uses; a verifier of either leaves the other out.

For forwarded activities, eunha checks the Linked Data signature before an
FEP-8b32 proof, as Mastodon does. Either one lets eunha pass the activity on
in turn: with its signature when that verified, and without it when only the
proof did ([inbound statuses](./inbound-statuses.md#replies-passed-on)). If
neither verifies, Ojak tries the original at the activity's origin. An enabled
relay can deliver posts from accounts nobody on the instance follows.

eunha enables bounded remote context loading for Linked Data verification
and caches those contexts in Redis. An activity accepted on its Linked Data
signature is read in its verified, normalized form. See [the inbox] for
verification details and [Shared Redis](../operating/redis.md) for cache
configuration.

As Mastodon 5.0 does (GHSA-5j82-r5fw-73xp), a Linked Data signature is
refused on a document that could read differently as JSON than as the RDF it
signs: one describing a node in two places, one with a typed value under a
term, or one holding a statement RDF cannot, such as a relative IRI or a
blank node as a predicate, which canonicalization would otherwise drop from
what the signature covers. A term no context defines is a blank node under
ActivityStreams' `@vocab`, so it counts. eunha's own activities define every
term they use, and carry the data integrity context with a proof, so they
still sign.
