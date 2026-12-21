Releasing
=========

A release is one tag, `v<semver>+mastodon.<x.y.z>`, on a commit of `main`. The
tag starts three workflows: *crates.yml* publishes eunha to [crates.io],
*downloads.yml* attaches the executables to a GitHub release, and
*container.yml* publishes the image. Between releases, `main` ships as the
`nightly` downloads and the `latest` image, and eunha space deploys every build
of it.

[crates.io]: https://crates.io/crates/eunha


Releasing a commit
------------------

*Cargo.toml* on `main` names the release still to come. Releasing a commit
tags it with the version its *Cargo.toml* names, so the commit released need
not be the newest one. The *Tag release* workflow (*tag-release.yml*) does it,
given the commit:

1.  It checks that the commit is on `main`, that CI passed on it, and that its
    version has no tag yet.
2.  It tags the commit and pushes the tag.
3.  It moves `main` on to the next minor version with
    *scripts/next\_version.sh*, as a commit `Start eunha x.y.0`, unless `main`
    has moved on already.
4.  It starts *crates.yml*, *downloads.yml* and *container.yml* on the tag, and
    CI and the other `main` workflows on the version commit. A tag or a commit
    the workflow pushes with its own token starts no workflow by itself.

*crates.yml* then waits for CI on the tagged commit and publishes the crate.
Running the workflow again for a commit already tagged starts the tag's
workflows again, and a version crates.io has already is skipped.

eunha space runs the workflow on its own (below). To release by hand, for
instance a security fix that should not wait:

~~~~ sh
mise run release            # the newest commit of main
mise run release 1a2b3c4d   # or a given one
~~~~


Versions
--------

The version has two halves, `0.3.0+mastodon.5.0.0`:

 -  The part after `+` names the Mastodon release whose schema and API the
    build implements ([Tracking Mastodon](../mastodon/tracking.md)). It
    changes when eunha adopts a Mastodon release, in that commit, and *build.rs*
    holds it to *mastodon.toml*.
 -  The semver part is eunha's own. Every release is a minor one, and the Tag
    release workflow moves `main` on to the next minor as it tags one. crates.io
    shows the part after `+` but tells versions apart by the semver alone, and
    Cargo ignores it when it resolves `eunha = "0.2"`, so every release needs a
    new semver, even one that only adopts a Mastodon patch release.

The `+mastodon` part stays for as long as eunha tracks a Mastodon release: it
is the one place that says, wherever the version is shown, which Mastodon
schema and API a build implements, which an operator running eunha on a
Mastodon database needs to know. It goes in the release that stops tracking
Mastodon, along with *mastodon.toml* and the check in *build.rs*, since there
would then be no Mastodon release for it to name. Change the version
`/api/v1/instance` reports (`0.2.0 (compatible; Mastodon 5.0.4)`) with care
then: Mastodon's clients read it to decide what to offer.

Until 1.0 a minor release may ask something of the operator beyond
`eunha migrate`, such as a setting to add or rename, a removed command or
option, or a new service to run. Say what an operator has to do in the GitHub
release's notes, or that `eunha migrate` is all.


Cadence
-------

eunha space's control plane releases eunha [once a week](#automatic-releases),
the newest commit its fleet has run long enough without trouble. Outside that:

 -  **Within a day** of adopting a Mastodon release that fixes a security
    problem, by hand.
 -  **As soon as** a new Mastodon minor or major release is adopted, by hand,
    so that the published crate never lags the schema `main` targets.

### Automatic releases

eunha space deploys every build of `main` to its runtimes, channel by channel
(see *docs/releases.md* in eunha space). A commit is *releasable* once its
rollout reached every channel a day ago or more, and since then no rollout has
halted and no runtime has been rolled back, or deployed by hand to an older
build. A problem the fleet met after a commit was everywhere holds that commit
back, and every older one; the next commit to go everywhere and run a day
without one is releasable again.

Once a week, the control plane runs the Tag release workflow for the newest
releasable commit, unless it is not newer than the last release, and tells
operators on Discord. The interval and the day the fleet has to run a commit
are settings in the console's **Releases** section, and automatic releases
are off until they are turned on there.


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
mise run release <commit>   # tag the commit just published
~~~~

Then, in the crate's settings on crates.io, add a trusted publisher for the
GitHub repository `eunha-space/eunha`, workflow `crates.yml`, environment
`crates-io`.

`mise run crate:publish` builds the frontend first. A package without
*frontend/dist* fails its own verification build, so `cargo publish` alone
cannot ship an executable without the web frontend. `mise run crate:package`
builds and checks the package without publishing it.

[trusted publishing]: https://crates.io/docs/trusted-publishing
