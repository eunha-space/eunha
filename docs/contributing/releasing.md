Releasing
=========

A release is one tag, `v<semver>+mastodon.<x.y.z>`, on a commit of `main`. The
tag starts three workflows: *crates.yml* publishes eunha to [crates.io],
*downloads.yml* attaches the executables to a GitHub release, and
*container.yml* publishes the image. Between releases, `main` ships as the
`nightly` downloads and the `latest` image.

Release with:

~~~~ sh
mise run release patch   # or minor, or major
~~~~

It releases `main` as origin has it, and only once CI has passed on that commit
(it asks `gh`; without `gh` it says so and goes on). It bumps the semver half of
*Cargo.toml*'s version, commits that to `main` as `Release eunha x.y.z`, tags
it, and pushes both. *crates.yml* then waits for CI on the release commit and
publishes the crate.

[crates.io]: https://crates.io/crates/eunha


Versions
--------

The version has two halves, `0.3.0+mastodon.5.0.0`:

 -  The part after `+` names the Mastodon release whose schema and API the
    build implements ([Tracking Mastodon](../mastodon/tracking.md)). It
    changes when eunha adopts a Mastodon release, in that commit, and *build.rs*
    holds it to *mastodon.toml*.
 -  The semver part is eunha's own, and `mise run release` bumps it. crates.io
    ignores everything after `+`, so every release needs a new semver, even one
    that only adopts a Mastodon patch release.

Until 1.0, the semver parts mean:

 -  **Minor** (`0.3.0`): upgrading asks something of the operator beyond
    `eunha migrate`, such as a setting to add or rename, a removed command or
    option, or a new service to run; or the release adopts a new Mastodon
    minor or major release.
 -  **Patch** (`0.2.1`): everything else, new features included, and the
    adoption of a Mastodon patch release.

Say what an operator has to do in the GitHub release's notes for a minor
release.


Cadence
-------

 -  **Every two weeks, on Monday**, when `main` has something for operators
    since the last release. Patch unless something in it is minor.
 -  **Within a day** of adopting a Mastodon release that fixes a security
    problem, as a patch.
 -  **As soon as** a new Mastodon minor or major release is adopted, as a
    minor, so that the published crate never lags the schema `main` targets.


Publishing to crates.io
-----------------------

The crates.io package carries *frontend/dist*, which *build.rs* compiles into
the executable, so `cargo install eunha` serves the web frontend with nothing
beside it. A build in the repository leaves that copy empty and reads
*frontend/dist* from disk as before, unless `EUNHA_EMBED_FRONTEND=1` is set:
then it compiles the built *frontend/dist* in too, as CI's release and
download builds do, and fails if there is none. The `include` list in
*Cargo.toml* says what the package carries.

*crates.yml* publishes with crates.io's [trusted publishing], so the
repository holds no crates.io token. It checks that the tag matches
*Cargo.toml*'s version and is on `main`, waits for CI on the tagged commit,
skips a version crates.io already has, builds the frontend and runs
`cargo publish`. crates.io allows a trusted publisher only for a crate that
exists, so the first version is published by hand, after `cargo login`:

~~~~ sh
mise run crate:publish
mise run release current   # tag the version just published
~~~~

Then, in the crate's settings on crates.io, add a trusted publisher for the
GitHub repository `eunha-space/eunha`, workflow `crates.yml`, environment
`crates-io`.

`mise run crate:publish` builds the frontend first. A package without
*frontend/dist* fails its own verification build, so `cargo publish` alone
cannot ship an executable without the web frontend. `mise run crate:package`
builds and checks the package without publishing it.

[trusted publishing]: https://crates.io/docs/trusted-publishing
