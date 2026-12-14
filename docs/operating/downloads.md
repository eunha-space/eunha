Downloading eunha
=================

Download a ready-made executable from [GitHub Releases]. The **Downloads**
workflow builds packages for macOS on Apple Silicon and for Linux on both
Intel/AMD64 and ARM64. Each archive includes `eunha`, with the web frontend
built into it, the license and a `REVISION` file identifying its source commit.

| Platform             | Archive                    |
| -------------------- | -------------------------- |
| macOS, Apple Silicon | `eunha-macos-arm64.tar.gz` |
| Linux, Intel/AMD     | `eunha-linux-amd64.tar.gz` |
| Linux, ARM64         | `eunha-linux-arm64.tar.gz` |

The macOS package is built and tested on macOS 15. There is no Intel Mac
package; on an Intel Mac, use the [container image](./containers.md) or build
from source. Linux packages are built on Ubuntu 22.04 and require glibc 2.35 or
newer; Alpine's musl environment is not supported by these downloads. OpenSSL
is linked statically, so a separate OpenSSL installation is not needed to run
them. Windows users can use Linux through WSL2 with Docker integration.

[GitHub Releases]: https://github.com/eunha-space/eunha/releases


Download and try
----------------

Tagged releases get versioned downloads. The `nightly` prerelease tracks
successful builds of `main`; it is a development build, not a stable release.
The first run of the Downloads workflow must finish before its assets appear.

For example, on an Apple Silicon Mac:

~~~~ sh
curl -fLO https://github.com/eunha-space/eunha/releases/download/nightly/eunha-macos-arm64.tar.gz
curl -fLO https://github.com/eunha-space/eunha/releases/download/nightly/SHA256SUMS
awk '$2 == "eunha-macos-arm64.tar.gz"' SHA256SUMS | shasum -a 256 --check
mkdir eunha
tar -xzf eunha-macos-arm64.tar.gz -C eunha
cd eunha
./eunha try --email you@example.com
~~~~

Choose the matching filename from the table for your system. On Linux, use
`sha256sum --ignore-missing --check SHA256SUMS` to check the downloaded archive.
Stop if checksum verification fails. Nightly assets can change while you are
downloading them; download the archive and checksums again if they do not match.

The [trial command](./trying.md) needs Docker Compose and OpenSSH, but no Rust,
Node.js, PostgreSQL or Redis installed on the host. It supplies those services
and the frontend through containers. A server run directly serves the web
frontend built into `eunha`, so it needs nothing beside the executable but
ffmpeg for media processing. A *frontend/dist* in its working directory still
comes first when there is one.

To build the executable yourself, see
[Building the CLI](./trying.md#building-the-cli).
