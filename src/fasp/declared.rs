//! The FASPs an instance's configuration declares
//! (`[[instance.fasp.providers]]`), which it uses without an administrator
//! registering them, as a hosting service declares its own discovery
//! provider for the instances it runs.
//!
//! Each time the instance starts, and so after a reload that changed its
//! configuration, [`DeclaredProvidersWorker`] brings the providers in line
//! with it:
//!
//!  -  one not registered yet is registered the way Mastodon's
//!     `Fasp::EnableProviderService` (after 5.0.4) does it: the instance makes
//!     an Ed25519 key pair and posts its API's base URL, the id it will know
//!     the provider by and its public key to the provider's `/registration`.
//!     A `201` answers with the provider's identifier for the instance and its
//!     public key, and the provider is saved confirmed. eunha signs that post
//!     with its instance actor's key (RFC 9421), so a provider can tell which
//!     instance is asking;
//!  -  each declared provider's `/provider_info` is read again, and its
//!     capabilities are turned on or off as the configuration says, telling
//!     the provider of each change;
//!  -  one that was declared and no longer is is deleted, with its
//!     subscriptions and backfill requests.
//!
//! A provider an administrator registered is never touched, even at a declared
//! base URL. Declared providers are remembered in
//! `eunha.fasp_declared_providers`.
//!
//! Mastodon: none

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde_json::{json, Value};

use super::{keys, request, Provider};
use crate::config::DeclaredFaspProvider;
use crate::state::AppState;

/// On the `fasp` queue, once at a time, and retried for a day or so while a
/// provider cannot be reached.
const OPTIONS: crate::jobs::Options = crate::jobs::Options::DEFAULT
    .queue(crate::jobs::Queue::Fasp)
    .retry(12)
    .lock(crate::jobs::Lock::UntilExecuted(
        std::time::Duration::from_secs(60 * 60),
    ));

/// Queue the reconciliation, when the feature is on.
pub async fn reconcile_later(state: &AppState) {
    if !super::enabled(state) {
        return;
    }
    crate::jobs::push(state, DeclaredProvidersWorker {}).await;
}

/// eunha's: [`reconcile`].
#[derive(serde::Serialize, serde::Deserialize)]
pub struct DeclaredProvidersWorker {}

impl crate::jobs::Job for DeclaredProvidersWorker {
    const KIND: &'static str = "Eunha::Fasp::DeclaredProvidersWorker";
    const OPTIONS: crate::jobs::Options = OPTIONS;

    async fn perform(self, state: &AppState) -> anyhow::Result<()> {
        if !super::enabled(state) {
            return Ok(());
        }
        reconcile(state).await
    }
}

/// Bring the declared providers in line with the configuration. Every
/// provider is tried; the first failure is returned at the end, for the job
/// to be retried.
pub async fn reconcile(state: &AppState) -> anyhow::Result<()> {
    let declared = &state.instance.fasp.providers;
    let wanted: Vec<String> = declared
        .iter()
        .map(DeclaredFaspProvider::normalized_base_url)
        .collect();
    let stale = sqlx::query!(
        "SELECT fasp_provider_id FROM eunha.fasp_declared_providers
          WHERE NOT (base_url = ANY($1))",
        &wanted,
    )
    .fetch_all(&state.db)
    .await?;
    for row in stale {
        super::delete_provider(state, row.fasp_provider_id).await?;
        tracing::info!(
            provider = row.fasp_provider_id,
            "removed a FASP the configuration no longer declares"
        );
    }

    let mut first_error = None;
    for provider in declared {
        if let Err(error) = reconcile_one(state, provider).await {
            tracing::warn!(base_url = provider.base_url, %error, "could not set up a declared FASP");
            first_error.get_or_insert(error);
        }
    }
    first_error.map_or(Ok(()), Err)
}

async fn reconcile_one(state: &AppState, declared: &DeclaredFaspProvider) -> anyhow::Result<()> {
    let base_url = declared.normalized_base_url();
    let tracked = sqlx::query_scalar!(
        "SELECT fasp_provider_id FROM eunha.fasp_declared_providers WHERE base_url = $1",
        base_url,
    )
    .fetch_optional(&state.db)
    .await?;
    let id = match tracked {
        Some(id) => id,
        None => {
            let taken = sqlx::query_scalar!(
                r#"SELECT EXISTS (SELECT 1 FROM fasp_providers WHERE base_url = $1) AS "e!""#,
                base_url,
            )
            .fetch_one(&state.db)
            .await?;
            if taken {
                tracing::warn!(
                    base_url,
                    "a FASP an administrator registered is at a declared base URL; leaving it alone"
                );
                return Ok(());
            }
            match register(state, declared, &base_url).await? {
                Some(id) => id,
                None => return Ok(()),
            }
        }
    };
    let Some(provider) = Provider::find(state, id).await? else {
        return Ok(());
    };
    super::confirm(state, &provider).await?;
    let provider = Provider::find(state, id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("FASP {id} went away"))?;
    let mut capabilities = provider.capabilities(state).await?;
    // Last: a provider may ask for a backfill as soon as it is on, and what is
    // in one depends on the others.
    capabilities.sort_by_key(|capability| capability.name == "data_sharing");
    for capability in capabilities {
        let enabled = declared
            .capabilities
            .as_ref()
            .is_none_or(|names| names.contains(&capability.name));
        super::set_capability_enabled(state, &provider, &capability, enabled).await?;
    }
    Ok(())
}

/// `Fasp::EnableProviderService#perform`, for a provider that has no row yet:
/// the row is saved only once the provider has accepted, under the id it was
/// told. `None` when the provider wants an administrator to register by hand
/// (`403` with `manualRegistration`), which a declared provider cannot do.
async fn register(
    state: &AppState,
    declared: &DeclaredFaspProvider,
    base_url: &str,
) -> anyhow::Result<Option<i64>> {
    let id: i64 = sqlx::query_scalar!(r#"SELECT nextval('fasp_providers_id_seq') AS "id!""#)
        .fetch_one(&state.db)
        .await?;
    let private_pem = keys::generate_private_key_pem()?;
    let (_, public) = keys::parse_private_key_pem(&private_pem)?;
    let body = json!({
        "baseUrl": format!("https://{}/api/fasp", state.instance.web_domain()),
        "faspId": id.to_string(),
        "publicKey": BASE64.encode(public),
    })
    .to_string();

    let url = format!("{base_url}/registration");
    let target = url::Url::parse(&url)?;
    let actor_key = crate::federation::instance_actor::signing_key(state).await?;
    let signed = ojak::sig::rfc9421::sign_request(
        "POST",
        &url,
        Some(body.as_bytes()),
        &crate::federation::instance_actor::key_id(state.instance.web_domain()),
        &ojak::sig::rfc9421::SigningKey::Rsa(&actor_key),
        chrono::Utc::now().timestamp(),
    )
    .map_err(|e| anyhow::anyhow!("could not sign the registration: {e}"))?;
    let mut builder = state
        .fetch
        .request(reqwest::Method::POST, &target)
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .header("accept", "application/json")
        .header("content-type", "application/json")
        .header("signature-input", signed.signature_input)
        .header("signature", signed.signature);
    if let Some(digest) = signed.content_digest {
        builder = builder.header("content-digest", digest);
    }
    let response = builder
        .body(body)
        .send()
        .await
        .map_err(|e| request::Error::Connection(e.to_string()))?;
    let status = response.status().as_u16();
    let bytes = response
        .bytes(state.fetch.config().max_response_bytes)
        .await
        .map_err(|e| request::Error::Connection(e.to_string()))?;
    let answer: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);

    match status {
        201 => {}
        403 => {
            let manual_registration = answer.get("manualRegistration").and_then(Value::as_str);
            tracing::warn!(
                base_url,
                manual_registration,
                "a declared FASP refused this instance; it can only be registered by hand"
            );
            return Ok(None);
        }
        other => return Err(request::Error::UnexpectedResponse(other).into()),
    }
    let server_id = answer
        .get("serverId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("the provider's answer has no serverId"))?;
    let provider_key = keys::public_key_from_base64(
        answer
            .get("publicKey")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow::anyhow!("the provider's answer has no publicKey"))?,
    )?;
    let name = declared
        .name
        .clone()
        .unwrap_or_else(|| ojak::origin::host_of(base_url).unwrap_or_else(|| base_url.to_owned()));

    let mut tx = state.db.begin().await?;
    sqlx::query!(
        r#"INSERT INTO fasp_providers
             (id, confirmed, name, base_url, remote_identifier, provider_public_key_pem,
              server_private_key_pem, created_at, updated_at)
           VALUES ($1, false, $2, $3, $4, $5, $6, now(), now())"#,
        id,
        name,
        base_url,
        server_id,
        keys::public_key_to_pem(&provider_key),
        private_pem,
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        "INSERT INTO eunha.fasp_declared_providers (fasp_provider_id, base_url) VALUES ($1, $2)",
        id,
        base_url,
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    tracing::info!(provider = id, base_url, "registered with a declared FASP");
    Ok(Some(id))
}
