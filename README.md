Eunha
=====

Mastodon-compatible fediverse server written in Rust, with features of its own.

Eunha aims for 100% Mastodon database schema compatibility, so that Eunha can
be a drop-in replacement on top of your existing Mastodon database.

We track the latest Mastodon release, and provide migration path from old Eunha
database schema to updated Mastodon database schema.

Eunha is not a copy of Mastodon. It adds features Mastodon doesn't have, such as
[emoji reactions](./docs/operating/reactions.md) and
[drafts](./docs/operating/drafts.md), and deliberately behaves differently in
places. Those differences are [recorded](./docs/mastodon/divergences.md).


Try Eunha
---------

The easiest way to try Eunha is to [sign up at social.eunha.social][signup],
a Mastodon-compatible instance that runs on Eunha. Any Mastodon app works
with it, and it federates with the rest of the fediverse.

To run a trial instance of your own instead, see [the trial
guide](./docs/operating/trying.md).

[signup]: https://social.eunha.social


Documentation
-------------

The documentation lives in [*docs/*](./docs/index.md) and is published at
<https://eunha.social/docs/>: running an instance, how Eunha tracks Mastodon
and checks itself against it, and the design records for what comes next.

~~~~ sh
mise run docs:dev     # preview it locally
~~~~


Contributing
------------

See [*Contributing*](./docs/contributing/index.md).


License
-------

Eunha is licensed under the [GNU Affero General Public License
v3.0](./LICENSE), the same license as Mastodon. It includes files copied from
Mastodon: the schema snapshots in *mastodon/*, and the terms of service and
privacy policy templates in *src/templates/*.

The web client's monospace font, JetBrains Mono, is under the [SIL Open Font
License 1.1](./frontend/public/assets/jetbrains-mono-6.0.1/OFL.txt).
