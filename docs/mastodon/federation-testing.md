Federating with a live Mastodon
===============================

The differential harness asks whether the two servers answer a client the same
way. This one asks whether they can talk to *each other*: Eunha's other
federation tests run Eunha against Eunha, where both sides share Eunha's reading
of ActivityPub, so a misreading is invisible. This builds a pair that shares
nothing but the specification.

~~~~
scripts/federation_test.sh
scripts/federation_test.sh --keep      # leave both up to poke at
~~~~

Forty-five checks, both directions: resolve the account, follow, deliver a
status, favourite it, boost it, delete it, and see each land on the other side;
then report an account on the other server with `forward`, and move an account.

Before them, **a third server** sends both of them what Mastodon never does.
*scripts/federation\_peer.rb* shares no code with either: it is a page of Ruby,
run in the Mastodon image, which answers as `peer.test`. Its `pat` posts under
an RSA signature, an Ed25519 one (RFC 9421), and an Ed25519 proof that someone
else passes on (FEP-8b32), and each must arrive as a mention. Thirteen
forgeries must not: bodies altered after they were signed, a signature that
leaves the body out, that was made for another server or is two days old,
other people's keys under `pat`'s name, a stranger's key whose document says it
is `pat`'s, `mallory` signing honestly for what `pat` never said, and proofs of
other words or by other keys. Mastodon is the control: it is sent the same
requests and has to give the same answers, so a forgery that is merely
malformed, or a genuine post that is not, shows on both sides. Last, `alice`
posts to `pat`, who checks her proof against the key she publishes; the harness
turns `sign_integrity_proofs` on for that.

The proof is checked with the Linked Data `signature` taken out as well as the
`proof`, and with the proof's own `@context` in place of the document's. Eunha
signs after it proves, which adds both the signature and a context for it.
FEP-8b32 and the cryptosuite have a verifier undo that, as Mastodon does; one
that does not finds every such proof broken.

**A forwarded report** is a `Flag` from the reporting server's instance actor,
and arrives as a report the receiving server's moderators see. Each side's
admin API is asked for it by the comment it was sent with, which is why
`alice` and `masto` are owners with the admin scopes.

**A move** should take the old account's followers on the other server with it:
Mastodon's `MoveWorker`, which has each of them unfollow the old account and
follow the new one. Eunha's `alice` moves to `carol` through Eunha's move API,
and Mastodon's `masto` must end up following `carol`; Mastodon's `masto` moves
to `masto2` through a `bin/rails runner` standing in for the settings form,
which has no API, and Eunha's `bob` must end up following `masto2`. Each side
must also show the old account `moved`. `alice` has no password, so her move
is confirmed by her username, as an account that signs in some other way
confirms one. The moves come last, because a moved account is restricted
afterwards.

**Both servers run inside the container network.** Eunha used to run on the host
behind a host-side Caddy, and that cannot work: `mastodon.test` is a network
alias, so a host process cannot resolve it — Eunha could not fetch an actor's
public key and rejected every inbound activity with a 401. In the network they
resolve each other by name, and the harness needs no `/etc/hosts` entry, no
certificate trusted on the host, and no Eunha built for this machine. The
certificates are a throwaway CA made with `openssl`, trusted by both sides
through `SSL_CERT_FILE` and by nothing else; the script drives both servers over
plain published ports, which is why nothing on the host has to trust them.

Three things that cost a while, all recorded in the script:

 -  **Rails refuses a request whose `Host` is not its `LOCAL_DOMAIN`** — 403 on
    every endpoint, including those needing no authentication. Since
    `mastodon.test` does not resolve on the host, the only way in is the
    published port with the name supplied by hand. Without it the readiness
    loop spins forever against a Mastodon that is up and answering.
 -  **A follow commits at different moments on the two sides.** The sender
    listing the receiver as a follower is what makes it *deliver*; the receiver
    having committed the follow is what makes it *keep* what arrives, because
    Mastodon drops an activity from an account no local account follows yet.
    Waiting on the sender alone leaves a gap in which a status is delivered,
    accepted with a 2xx, and silently discarded — one run missed by 2.9ms, and
    it read as Eunha failing to deliver.
 -  **Mastodon serves an actor from a cache that does not notice it changed.**
    `render_with_cache` keeps an actor document for three minutes under the
    account's `cache_key`, which carries no timestamp, so an alias added after
    Eunha first fetched `masto2` was missing from every fetch for the next three
    minutes — the one that checks the `Move` included — and Eunha refused a
    move its target did not confirm, as it should. The alias is made when the
    account is, before anything fetches it.

The run also exercises what nothing else did: Eunha delivers to Mastodon's
**shared inbox** (`https://mastodon.test/inbox`), not its per-actor one.
Mastodon delivers to Eunha's per-actor inbox, which is its own choice when there
is a single recipient on the far side.


Public trial tunnels
--------------------

The local harness above uses a private Docker network. To test the actual
[trial command](../operating/trying.md) over the internet, build the CLI and
run the two public checks:

~~~~ sh
SQLX_OFFLINE=true mise exec -- cargo build --locked --bin eunha
mise run trial:tunnels
mise run federation:public
~~~~

`trial:tunnels` creates a trial for each of Serveo and Pinggy. It checks the
instance API, owner WebFinger record and instance actor over HTTPS with no
provider bypass headers. The instance actor publishes the key used to sign
fetches, while a user actor requires a signed request by default. The check
also verifies that Ctrl-C stops the trial containers and retains configuration.

`federation:public` starts an isolated Mastodon alongside a real `eunha try`.
The servers use public Serveo and Pinggy URLs and exchange signed ActivityPub
requests. The harness resolves the accounts, follows them and checks that
posts, favourites, boosts and deletions reach the other server. The test
accounts and posts are temporary and separate from any existing instance.

Both commands require Docker Compose, OpenSSH and working public provider
access. They print the scratch directories, stop the tunnels and containers
on exit, and retain the isolated volumes for diagnosis. These are manual
checks because they depend on the public providers being available.
