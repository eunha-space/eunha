//! Security keys, as Mastodon registers and checks them with webauthn-ruby.
//!
//! Mastodon stores what webauthn-ruby hands it, and eunha stores the same:
//! `webauthn_credentials.external_id` is the credential id as the browser
//! reported it (base64url), `public_key` the credential's COSE key, base64url
//! without padding, and `sign_count` the authenticator's counter.
//! `users.webauthn_id` is the opaque user handle, 64 random bytes base64url.
//!
//! The relying party is the instance's domain, the origin `https://` and the
//! domain, as `config/initializers/webauthn.rb` sets them. The algorithms
//! offered are webauthn-ruby's defaults: ES256, PS256 and RS256. User
//! verification is `discouraged`, as Mastodon asks for it.
//!
//! Attestation is not asked for, so browsers mostly send the `none` format,
//! but whatever statement comes is verified as webauthn-ruby verifies it
//! under Mastodon's configuration; see [`attestation`].
//!
//! Mastodon: app/models/webauthn_credential.rb, config/initializers/webauthn.rb

mod attestation;
mod crypto;
mod der;
mod x509;

use base64::Engine as _;
use cbor::ValueExt as _;
use rand::Rng as _;
use serde_json::{json, Value};
use sha2::{Digest as _, Sha256};

/// `config.rp_name`.
const RP_NAME: &str = "Mastodon";
/// `config.credential_options_timeout`.
const TIMEOUT_MS: u64 = 120_000;
/// COSE algorithm identifiers webauthn-ruby offers by default.
const ES256: i64 = -7;
const PS256: i64 = -37;
const RS256: i64 = -257;

const FLAG_USER_PRESENT: u8 = 0x01;
const FLAG_ATTESTED_CREDENTIAL: u8 = 0x40;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(&'static str),
}

type Result<T> = std::result::Result<T, Error>;

fn invalid<T>(why: &'static str) -> Result<T> {
    Err(Error::Invalid(why))
}

/// base64url without padding, the encoding webauthn-ruby uses throughout.
pub fn encode(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn decode(text: &str) -> Result<Vec<u8>> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(text.trim_end_matches('='))
        .or_else(|_| invalid("not base64url"))
}

/// `WebAuthn.generate_user_id`.
pub fn generate_user_id() -> String {
    random_b64(64)
}

/// A fresh challenge, as webauthn-ruby makes them: 32 random bytes.
pub fn generate_challenge() -> String {
    random_b64(32)
}

fn random_b64(len: usize) -> String {
    let mut bytes = vec![0u8; len];
    rand::rng().fill_bytes(&mut bytes);
    encode(&bytes)
}

/// The relying party: its id and the one origin allowed.
#[derive(Debug, Clone)]
pub struct RelyingParty {
    pub id: String,
    pub origin: String,
}

impl RelyingParty {
    /// The instance's web domain over HTTPS.
    pub fn for_domain(domain: &str) -> Self {
        Self {
            id: domain.to_owned(),
            origin: format!("https://{domain}"),
        }
    }
}

/// `WebAuthn::Credential.options_for_create`, as JSON.
pub fn creation_options(
    challenge: &str,
    username: &str,
    user_handle: &str,
    exclude: &[String],
) -> Value {
    let params: Vec<Value> = [ES256, PS256, RS256]
        .iter()
        .map(|alg| json!({ "type": "public-key", "alg": alg }))
        .collect();
    json!({
        "challenge": challenge,
        "timeout": TIMEOUT_MS,
        "rp": { "name": RP_NAME },
        "user": { "name": username, "displayName": username, "id": user_handle },
        "pubKeyCredParams": params,
        "excludeCredentials": exclude
            .iter()
            .map(|id| json!({ "type": "public-key", "id": id }))
            .collect::<Vec<_>>(),
        "authenticatorSelection": { "userVerification": "discouraged" },
        "extensions": {},
    })
}

/// `WebAuthn::Credential.options_for_get`, as JSON.
pub fn request_options(challenge: &str, allow: &[String]) -> Value {
    json!({
        "challenge": challenge,
        "timeout": TIMEOUT_MS,
        "allowCredentials": allow
            .iter()
            .map(|id| json!({ "type": "public-key", "id": id }))
            .collect::<Vec<_>>(),
        "userVerification": "discouraged",
        "extensions": {},
    })
}

/// A key a browser has just made, checked and ready to store.
#[derive(Debug, Clone)]
pub struct NewCredential {
    pub external_id: String,
    pub public_key: String,
    pub sign_count: i64,
}

/// `WebAuthn::Credential.from_create(params).verify(challenge)`.
pub fn verify_registration(
    credential: &Value,
    challenge: &str,
    rp: &RelyingParty,
) -> Result<NewCredential> {
    verify_registration_with(credential, challenge, rp, &attestation::Trust::mastodon())
}

fn verify_registration_with(
    credential: &Value,
    challenge: &str,
    rp: &RelyingParty,
    trust: &attestation::Trust,
) -> Result<NewCredential> {
    let id = credential_id(credential)?;
    let response = credential
        .get("response")
        .ok_or(Error::Invalid("no response"))?;
    let client_data_json = decode(field(response, "clientDataJSON")?)?;
    verify_client_data(&client_data_json, "webauthn.create", challenge, rp)?;

    let attestation = decode(field(response, "attestationObject")?)?;
    let (object, _) = cbor::parse(&attestation)?;
    let fmt = object
        .get_text("fmt")
        .and_then(cbor::Value::as_text)
        .ok_or(Error::Invalid("attestation has no format"))?;
    let statement = object
        .get_text("attStmt")
        .ok_or(Error::Invalid("attestation has no statement"))?;
    let auth_data = object
        .get_text("authData")
        .and_then(cbor::Value::as_bytes)
        .ok_or(Error::Invalid("attestation has no authenticator data"))?;

    let data = AuthenticatorData::parse(auth_data)?;
    data.verify(rp)?;
    let attested = data
        .credential
        .as_ref()
        .ok_or(Error::Invalid("no attested credential"))?;
    if encode(&attested.id) != id.trim_end_matches('=') {
        return invalid("credential id does not match");
    }
    let key = CoseKey::parse(&attested.public_key)?;

    let client_data_hash = Sha256::digest(&client_data_json);
    attestation::verify(
        fmt,
        statement,
        &attestation::Attested {
            auth_data,
            rp_id_hash: &data.rp_id_hash,
            aaguid: &attested.aaguid,
            credential_id: &attested.id,
            credential_key: &key,
            client_data_hash: &client_data_hash,
        },
        trust,
    )?;

    Ok(NewCredential {
        external_id: id.to_owned(),
        public_key: encode(&attested.public_key),
        sign_count: i64::from(data.sign_count),
    })
}

/// The id of the credential a sign-in used, to find which key to check it with.
pub fn credential_id(credential: &Value) -> Result<&str> {
    credential
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or(Error::Invalid("credential has no id"))
}

/// `WebAuthn::Credential.from_get(params).verify(challenge, public_key:,
/// sign_count:)`: the new signature count when the assertion holds.
pub fn verify_assertion(
    credential: &Value,
    challenge: &str,
    rp: &RelyingParty,
    public_key: &str,
    stored_sign_count: i64,
) -> Result<i64> {
    let response = credential
        .get("response")
        .ok_or(Error::Invalid("no response"))?;
    let client_data_json = decode(field(response, "clientDataJSON")?)?;
    verify_client_data(&client_data_json, "webauthn.get", challenge, rp)?;
    let auth_data = decode(field(response, "authenticatorData")?)?;
    let signature = decode(field(response, "signature")?)?;

    let data = AuthenticatorData::parse(&auth_data)?;
    data.verify(rp)?;

    let key = CoseKey::parse(&decode(public_key)?)?;
    let mut signed = auth_data.clone();
    signed.extend_from_slice(&Sha256::digest(&client_data_json));
    key.verify(&signed, &signature)?;

    // A counter that does not move forward means a cloned key, unless the
    // authenticator keeps no counter at all.
    let count = i64::from(data.sign_count);
    if (count != 0 || stored_sign_count != 0) && count <= stored_sign_count {
        return invalid("sign count did not increase");
    }
    Ok(count)
}

fn field<'a>(value: &'a Value, name: &'static str) -> Result<&'a str> {
    value
        .get(name)
        .and_then(Value::as_str)
        .ok_or(Error::Invalid(name))
}

fn verify_client_data(
    raw: &[u8],
    expected_type: &'static str,
    challenge: &str,
    rp: &RelyingParty,
) -> Result<()> {
    let data: Value =
        serde_json::from_slice(raw).or_else(|_| invalid("client data is not JSON"))?;
    if data.get("type").and_then(Value::as_str) != Some(expected_type) {
        return invalid("client data has the wrong type");
    }
    let given = data
        .get("challenge")
        .and_then(Value::as_str)
        .ok_or(Error::Invalid("client data has no challenge"))?;
    if decode(given)? != decode(challenge)? {
        return invalid("challenge does not match");
    }
    if data.get("origin").and_then(Value::as_str) != Some(rp.origin.as_str()) {
        return invalid("origin does not match");
    }
    Ok(())
}

struct AttestedCredential {
    aaguid: [u8; 16],
    id: Vec<u8>,
    public_key: Vec<u8>,
}

struct AuthenticatorData {
    rp_id_hash: [u8; 32],
    flags: u8,
    sign_count: u32,
    credential: Option<AttestedCredential>,
}

impl AuthenticatorData {
    fn parse(bytes: &[u8]) -> Result<Self> {
        if bytes.len() < 37 {
            return invalid("authenticator data is too short");
        }
        let mut rp_id_hash = [0u8; 32];
        rp_id_hash.copy_from_slice(&bytes[..32]);
        let flags = bytes[32];
        let sign_count = u32::from_be_bytes([bytes[33], bytes[34], bytes[35], bytes[36]]);
        let credential = if flags & FLAG_ATTESTED_CREDENTIAL != 0 {
            // aaguid (16), credential id length (2), the id, then the key.
            let rest = &bytes[37..];
            if rest.len() < 18 {
                return invalid("attested credential data is too short");
            }
            let id_len = u16::from_be_bytes([rest[16], rest[17]]) as usize;
            let id_end = 18 + id_len;
            if rest.len() < id_end {
                return invalid("credential id overruns the data");
            }
            let id = rest[18..id_end].to_vec();
            let (_, used) = cbor::parse(&rest[id_end..])?;
            let mut aaguid = [0u8; 16];
            aaguid.copy_from_slice(&rest[..16]);
            Some(AttestedCredential {
                aaguid,
                id,
                public_key: rest[id_end..id_end + used].to_vec(),
            })
        } else {
            None
        };
        Ok(Self {
            rp_id_hash,
            flags,
            sign_count,
            credential,
        })
    }

    fn verify(&self, rp: &RelyingParty) -> Result<()> {
        if self.rp_id_hash[..] != Sha256::digest(rp.id.as_bytes())[..] {
            return invalid("relying party does not match");
        }
        if self.flags & FLAG_USER_PRESENT == 0 {
            return invalid("user was not present");
        }
        Ok(())
    }
}

/// A credential public key in COSE form.
pub(crate) struct CoseKey {
    alg: i64,
    key: crypto::PublicKey,
    /// An EC2 key's coordinates, as fido-u2f signs them.
    ec: Option<(Vec<u8>, Vec<u8>)>,
}

impl CoseKey {
    fn parse(bytes: &[u8]) -> Result<Self> {
        let (map, _) = cbor::parse(bytes)?;
        let int = |key: i64| map.get_int(key);
        let alg = int(3)
            .and_then(cbor::Value::as_int)
            .ok_or(Error::Invalid("key has no algorithm"))?;
        let kty = int(1)
            .and_then(cbor::Value::as_int)
            .ok_or(Error::Invalid("key has no type"))?;
        let bytes_at = |key: i64| {
            int(key)
                .and_then(cbor::Value::as_bytes)
                .cloned()
                .ok_or(Error::Invalid("key is missing a parameter"))
        };
        match (kty, alg) {
            (2, ES256) => {
                if int(-1).and_then(cbor::Value::as_int) != Some(1) {
                    return invalid("only P-256 is supported");
                }
                let (x, y) = (bytes_at(-2)?, bytes_at(-3)?);
                if x.len() != 32 || y.len() != 32 {
                    return invalid("malformed P-256 key");
                }
                let mut point = vec![0x04];
                point.extend_from_slice(&x);
                point.extend_from_slice(&y);
                let key = crypto::PublicKey::ec(crypto::Curve::P256, &point)
                    .ok_or(Error::Invalid("malformed P-256 key"))?;
                Ok(Self {
                    alg,
                    key,
                    ec: Some((x, y)),
                })
            }
            (3, PS256 | RS256) => Ok(Self {
                alg,
                key: crypto::PublicKey::rsa(&bytes_at(-1)?, &bytes_at(-2)?),
                ec: None,
            }),
            _ => invalid("unsupported key algorithm"),
        }
    }

    fn ec_coordinates(&self) -> Option<(&[u8], &[u8])> {
        self.ec.as_ref().map(|(x, y)| (x.as_slice(), y.as_slice()))
    }

    /// The signature check cose-ruby does for this key's algorithm.
    fn verify(&self, message: &[u8], signature: &[u8]) -> Result<()> {
        let alg = match self.alg {
            ES256 => "ES256",
            PS256 => "PS256",
            _ => "RS256",
        };
        if attestation::verify_cose(alg, &self.key, message, signature)? {
            Ok(())
        } else {
            invalid("signature does not verify")
        }
    }
}

/// CBOR (RFC 8949), as attestation objects and COSE keys use it.
pub mod cbor {
    use super::{invalid, Result};
    pub use ciborium::Value;

    /// How deep a value an authenticator sent may nest.
    const DEPTH_LIMIT: usize = 16;

    /// What reading a map's members needs beyond ciborium's own methods.
    pub trait ValueExt {
        /// The first value under the text `key`, when this is a map.
        fn get_text(&self, key: &str) -> Option<&Value>;
        /// The first value under the integer `key`, when this is a map.
        fn get_int(&self, key: i64) -> Option<&Value>;
        fn as_int(&self) -> Option<i64>;
    }

    impl ValueExt for Value {
        fn get_text(&self, key: &str) -> Option<&Value> {
            let (_, value) = self
                .as_map()?
                .iter()
                .find(|(k, _)| k.as_text() == Some(key))?;
            Some(value)
        }

        fn get_int(&self, key: i64) -> Option<&Value> {
            let (_, value) = self
                .as_map()?
                .iter()
                .find(|(k, _)| k.as_int() == Some(key))?;
            Some(value)
        }

        fn as_int(&self) -> Option<i64> {
            self.as_integer()?.try_into().ok()
        }
    }

    /// The first value in `bytes`, and how many bytes it took.
    pub fn parse(bytes: &[u8]) -> Result<(Value, usize)> {
        let mut rest = bytes;
        ciborium::de::from_reader_with_recursion_limit(&mut rest, DEPTH_LIMIT)
            .map(|value| (value, bytes.len() - rest.len()))
            .or_else(|_| invalid("malformed CBOR"))
    }

    /// Encode, for tests and for building keys.
    pub fn encode(value: &Value) -> Vec<u8> {
        let mut out = Vec::new();
        ciborium::into_writer(value, &mut out).expect("writing to memory does not fail");
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::{signature::Signer as _, SigningKey};

    fn rp() -> RelyingParty {
        RelyingParty::for_domain("keys.example")
    }

    fn cose_key(key: &SigningKey) -> Vec<u8> {
        let point = key.verifying_key().to_encoded_point(false);
        cbor::encode(&cbor::Value::Map(vec![
            (cbor::Value::from(1), cbor::Value::from(2)),
            (cbor::Value::from(3), cbor::Value::from(ES256)),
            (cbor::Value::from(-1), cbor::Value::from(1)),
            (
                cbor::Value::from(-2),
                cbor::Value::Bytes(point.x().unwrap().to_vec()),
            ),
            (
                cbor::Value::from(-3),
                cbor::Value::Bytes(point.y().unwrap().to_vec()),
            ),
        ]))
    }

    fn auth_data(
        rp: &RelyingParty,
        flags: u8,
        count: u32,
        attested: Option<(&[u8], &[u8])>,
    ) -> Vec<u8> {
        let mut out = Sha256::digest(rp.id.as_bytes()).to_vec();
        out.push(flags);
        out.extend_from_slice(&count.to_be_bytes());
        if let Some((id, key)) = attested {
            out.extend_from_slice(&[0u8; 16]);
            out.extend_from_slice(&(id.len() as u16).to_be_bytes());
            out.extend_from_slice(id);
            out.extend_from_slice(key);
        }
        out
    }

    fn client_data(kind: &str, challenge: &str, origin: &str) -> Vec<u8> {
        serde_json::to_vec(&json!({ "type": kind, "challenge": challenge, "origin": origin }))
            .unwrap()
    }

    #[test]
    fn registers_and_signs_in_with_a_p256_key() {
        let rp = rp();
        let key = SigningKey::random(&mut p256::elliptic_curve::rand_core::OsRng);
        let id = b"credential-one";
        let challenge = generate_challenge();
        let data = auth_data(&rp, 0x41, 0, Some((id, &cose_key(&key))));
        let attestation = cbor::encode(&cbor::Value::Map(vec![
            (
                cbor::Value::Text("fmt".into()),
                cbor::Value::Text("none".into()),
            ),
            (
                cbor::Value::Text("attStmt".into()),
                cbor::Value::Map(vec![]),
            ),
            (
                cbor::Value::Text("authData".into()),
                cbor::Value::Bytes(data),
            ),
        ]));
        let created = json!({
            "id": encode(id),
            "rawId": encode(id),
            "type": "public-key",
            "response": {
                "clientDataJSON": encode(&client_data("webauthn.create", &challenge, &rp.origin)),
                "attestationObject": encode(&attestation),
            },
        });
        let stored = verify_registration(&created, &challenge, &rp).unwrap();
        assert_eq!(stored.external_id, encode(id));
        assert_eq!(stored.sign_count, 0);

        // A different challenge, origin or relying party is refused.
        assert!(verify_registration(&created, &generate_challenge(), &rp).is_err());
        assert!(verify_registration(
            &created,
            &challenge,
            &RelyingParty::for_domain("other.example")
        )
        .is_err());

        let challenge = generate_challenge();
        let data = auth_data(&rp, 0x01, 5, None);
        let client = client_data("webauthn.get", &challenge, &rp.origin);
        let mut signed = data.clone();
        signed.extend_from_slice(&Sha256::digest(&client));
        let signature: p256::ecdsa::Signature = key.sign(&signed);
        let assertion = json!({
            "id": encode(id),
            "type": "public-key",
            "response": {
                "clientDataJSON": encode(&client),
                "authenticatorData": encode(&data),
                "signature": encode(signature.to_der().as_bytes()),
            },
        });
        assert_eq!(
            verify_assertion(&assertion, &challenge, &rp, &stored.public_key, 0).unwrap(),
            5
        );
        // A counter that went backwards means a cloned key.
        assert!(verify_assertion(&assertion, &challenge, &rp, &stored.public_key, 5).is_err());
        // Someone else's key does not verify it.
        let other = SigningKey::random(&mut p256::elliptic_curve::rand_core::OsRng);
        assert!(
            verify_assertion(&assertion, &challenge, &rp, &encode(&cose_key(&other)), 0).is_err()
        );
    }

    #[test]
    fn cbor_round_trips() {
        let value = cbor::Value::Map(vec![
            (cbor::Value::from(-257), cbor::Value::Bytes(vec![1; 300])),
            (
                cbor::Value::Text("k".into()),
                cbor::Value::Array(vec![cbor::Value::Bool(true)]),
            ),
        ]);
        let bytes = cbor::encode(&value);
        assert_eq!(cbor::parse(&bytes).unwrap(), (value, bytes.len()));
        assert!(cbor::parse(&bytes[..bytes.len() - 1]).is_err());
        // What follows the first value is neither read nor counted.
        let followed = [&bytes[..], &[0xff, 0x00]].concat();
        assert_eq!(cbor::parse(&followed).unwrap().1, bytes.len());
    }

    #[test]
    fn hostile_cbor_is_refused() {
        // Arrays nested without end, and a length far past the input.
        assert!(cbor::parse(&[0x81; 10_000]).is_err());
        assert!(cbor::parse(&[0x5b, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]).is_err());
        assert!(cbor::parse(&[0x9b, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]).is_err());
        assert!(cbor::parse(&[]).is_err());
    }
}
