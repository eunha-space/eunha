//! The web frontend's hashed files, compressed once for the whole process.
//!
//! Compressing the main script takes some 25 ms of a core, and tower-http's
//! layer does it for every browser that asks. What Vite names by a hash of
//! its contents never changes, so its compressed copy is kept: by gzip, and by
//! Brotli, which is a seventh smaller and slower still. Every instance serves the same files, so they share the copies.
//! The layer leaves alone what already has a `Content-Encoding`.
//!
//! Mastodon: none

use std::borrow::Cow;
use std::collections::HashMap;
use std::io::Write;
use std::sync::{Arc, LazyLock, Mutex};

use axum::http::{header, HeaderMap, HeaderValue};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use tokio::sync::OnceCell;

/// How a browser takes a file, best first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Encoding {
    Brotli,
    Gzip,
}

impl Encoding {
    fn name(self) -> &'static str {
        match self {
            Self::Brotli => "br",
            Self::Gzip => "gzip",
        }
    }

    /// The best the request takes, or `None` for the file as it is.
    fn accepted(headers: &HeaderMap) -> Option<Self> {
        let takes = |name: &str| {
            headers
                .get_all(header::ACCEPT_ENCODING)
                .iter()
                .filter_map(|value| value.to_str().ok())
                .flat_map(|value| value.split(','))
                .any(|part| {
                    let mut part = part.split(';').map(str::trim);
                    part.next()
                        .is_some_and(|coding| coding.eq_ignore_ascii_case(name))
                        && !part.any(|weight| {
                            weight
                                .strip_prefix("q=")
                                .and_then(|q| q.parse::<f32>().ok())
                                .is_some_and(|q| q <= 0.0)
                        })
                })
        };
        [Self::Brotli, Self::Gzip]
            .into_iter()
            .find(|encoding| takes(encoding.name()))
    }

    fn compress(self, bytes: &[u8]) -> std::io::Result<Vec<u8>> {
        let out = Vec::with_capacity(bytes.len() / 3);
        match self {
            Self::Brotli => {
                // 9 rather than 11, which is far slower: a browser waits for it.
                let mut writer = brotli::CompressorWriter::new(out, 64 * 1024, 9, 22);
                writer.write_all(bytes)?;
                writer.flush()?;
                Ok(writer.into_inner())
            }
            Self::Gzip => {
                let mut writer = flate2::write::GzEncoder::new(out, flate2::Compression::best());
                writer.write_all(bytes)?;
                writer.finish()
            }
        }
    }
}

/// A file's copy in one encoding, or `None` where compressing it failed.
type Copy = Arc<OnceCell<Option<Bytes>>>;

/// The copies made so far. There are only as many as the build has files.
static COPIES: LazyLock<Mutex<HashMap<(String, Encoding), Copy>>> = LazyLock::new(Mutex::default);

/// Whether `path` is a file worth keeping compressed: one that never changes,
/// and is text.
fn kept(path: &str) -> bool {
    path.starts_with("assets/")
        && [".js", ".css", ".json", ".svg", ".wasm"]
            .iter()
            .any(|suffix| path.ends_with(suffix))
}

/// The file `path` of the built frontend, `bytes`, compressed as `headers`
/// ask.
pub(super) async fn respond(
    path: &str,
    mime: String,
    bytes: Cow<'static, [u8]>,
    headers: &HeaderMap,
) -> Response {
    if !kept(path) {
        return ([(header::CONTENT_TYPE, mime)], bytes).into_response();
    }
    let compressed = match Encoding::accepted(headers) {
        Some(encoding) => copy(path, encoding, &bytes)
            .await
            .map(|copy| (encoding, copy)),
        None => None,
    };
    let mut response = match compressed {
        Some((encoding, copy)) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::CONTENT_ENCODING, encoding.name().to_owned()),
            ],
            copy,
        )
            .into_response(),
        None => ([(header::CONTENT_TYPE, mime)], bytes).into_response(),
    };
    response
        .headers_mut()
        .insert(header::VARY, HeaderValue::from_static("accept-encoding"));
    response
}

async fn copy(path: &str, encoding: Encoding, bytes: &[u8]) -> Option<Bytes> {
    let copy = {
        let mut copies = COPIES.lock().ok()?;
        Arc::clone(copies.entry((path.to_owned(), encoding)).or_default())
    };
    // Whoever else asks for it meanwhile waits for the same copy.
    copy.get_or_init(|| async {
        let bytes = bytes.to_vec();
        crate::tenants::spawn_cpu(move || encoding.compress(&bytes))
            .await
            .ok()?
            .ok()
            .map(Bytes::from)
    })
    .await
    .clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    fn asking(accept: &'static str) -> HeaderMap {
        HeaderMap::from_iter([(header::ACCEPT_ENCODING, HeaderValue::from_static(accept))])
    }

    #[test]
    fn a_browser_gets_the_best_it_takes() {
        for (accept, expected) in [
            ("gzip, deflate, br, zstd", Some(Encoding::Brotli)),
            ("gzip, deflate", Some(Encoding::Gzip)),
            ("br;q=0, gzip;q=0.5", Some(Encoding::Gzip)),
            ("identity", None),
            ("", None),
        ] {
            assert_eq!(Encoding::accepted(&asking(accept)), expected, "{accept}");
        }
        assert_eq!(Encoding::accepted(&HeaderMap::new()), None);
    }

    #[tokio::test]
    async fn a_hashed_file_is_compressed_once_and_reads_back() {
        let text = "export const eunha = 'space';\n".repeat(200);
        for (accept, name) in [("br", "br"), ("gzip", "gzip")] {
            let mut bodies = Vec::new();
            for _ in 0..2 {
                let response = respond(
                    "assets/test-a1b2c3.js",
                    "text/javascript".to_owned(),
                    text.clone().into_bytes().into(),
                    &asking(accept),
                )
                .await;
                assert_eq!(response.headers()[header::CONTENT_ENCODING], name);
                assert_eq!(response.headers()[header::VARY], "accept-encoding");
                let body = axum::body::to_bytes(response.into_body(), usize::MAX);
                bodies.push(body.await.unwrap());
            }
            assert_eq!(bodies[0].as_ptr(), bodies[1].as_ptr(), "the same copy");
            let mut read = String::new();
            match name {
                "br" => brotli::Decompressor::new(&bodies[0][..], 4096)
                    .read_to_string(&mut read)
                    .unwrap(),
                _ => flate2::read::GzDecoder::new(&bodies[0][..])
                    .read_to_string(&mut read)
                    .unwrap(),
            };
            assert_eq!(read, text);
        }
    }

    #[tokio::test]
    async fn anything_else_is_sent_as_it_is() {
        for path in ["push-worker.js", "assets/font-a1b2c3.woff2"] {
            let response = respond(
                path,
                "application/octet-stream".to_owned(),
                b"bytes".as_slice().into(),
                &asking("br, gzip"),
            )
            .await;
            assert!(!response.headers().contains_key(header::CONTENT_ENCODING));
        }
    }
}
