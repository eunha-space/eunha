//! A profile field a service puts on the accounts it signs in: a link to the
//! member's page there (their Naru site), at the top of their profile. It is an
//! ordinary field once it is there, the member's to change or remove.
//!
//! Mastodon: none

use serde_json::{json, Value};

use crate::{
    accounts::PROFILE_FIELDS_LIMIT,
    error::{AppError, AppResult},
    state::AppState,
};

pub struct ProfileLink<'a> {
    pub name: &'a str,
    pub url: &'a str,
    /// What `url` was when the service last put it there, if it did.
    pub previous_url: Option<&'a str>,
}

/// Why a link could not be put on a profile: it has all the fields it can.
#[derive(Debug, PartialEq)]
struct Full;

/// The fields with the link among them, or `None` when they stay as they are.
///
/// The first time, it goes on top; a field that has the link already is moved
/// there under the name the member gave it, rather than the link being shown
/// twice. After that only its address follows `url`, wherever the member put it and whatever they
/// named it, and one they removed stays away.
fn put(fields: &[Value], link: &ProfileLink) -> Result<Option<Vec<Value>>, Full> {
    let find = |url: &str| {
        fields.iter().position(|field| {
            field["value"]
                .as_str()
                .is_some_and(|value| same_link(value, url))
        })
    };
    let mut changed = fields.to_vec();
    if let Some(previous) = link.previous_url {
        match find(previous) {
            Some(at) if !same_link(previous, link.url) => {
                // Without `verified_at`, which was the old address's.
                changed[at] = json!({ "name": fields[at]["name"], "value": link.url });
            }
            _ => return Ok(None),
        }
    } else if let Some(at) = find(link.url) {
        let field = changed.remove(at);
        changed.insert(0, field);
    } else if fields.len() >= PROFILE_FIELDS_LIMIT {
        return Err(Full);
    } else {
        changed.insert(0, json!({ "name": link.name, "value": link.url }));
    }
    Ok((changed != fields).then_some(changed))
}

/// Whether a field's value is this link and nothing else.
fn same_link(value: &str, url: &str) -> bool {
    match (url::Url::parse(value.trim()), url::Url::parse(url)) {
        (Ok(value), Ok(url)) => value == url,
        _ => false,
    }
}

/// Put `link` on a local account's profile, and tell the servers that know it.
/// Answers whether anything changed.
pub async fn set(state: &AppState, account_id: i64, link: &ProfileLink<'_>) -> AppResult<bool> {
    let mut tx = state.db.begin().await?;
    let fields: Option<Value> = sqlx::query_scalar(
        "SELECT fields FROM accounts WHERE id = $1 AND domain IS NULL FOR UPDATE",
    )
    .bind(account_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let fields = fields
        .and_then(|fields| fields.as_array().cloned())
        .unwrap_or_default();
    let changed = put(&fields, link).map_err(|Full| {
        AppError::Unprocessable(format!(
            "The profile already has {PROFILE_FIELDS_LIMIT} fields"
        ))
    })?;
    let Some(changed) = changed else {
        return Ok(false);
    };
    sqlx::query("UPDATE accounts SET fields = $2, updated_at = now() WHERE id = $1")
        .bind(account_id)
        .bind(Value::Array(changed))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    crate::accounts::profile_changed(state, account_id)
        .await
        .map_err(AppError::Internal)?;
    crate::accounts::link_verification::verify(state, account_id).await;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use crate::accounts::profile_link::*;

    const HOME: &str = "https://alice.example";

    fn link<'a>(url: &'a str, previous_url: Option<&'a str>) -> ProfileLink<'a> {
        ProfileLink {
            name: "Home",
            url,
            previous_url,
        }
    }

    fn field(name: &str, value: &str) -> Value {
        json!({ "name": name, "value": value })
    }

    #[test]
    fn it_goes_on_top_once() {
        let blog = field("Blog", "https://blog.example");
        let first = put(std::slice::from_ref(&blog), &link(HOME, None)).unwrap();
        assert_eq!(first, Some(vec![field("Home", HOME), blog]));
        assert_eq!(put(&first.unwrap(), &link(HOME, None)), Ok(None));
    }

    #[test]
    fn a_field_with_the_link_already_is_moved_as_it_is() {
        let mut mine = field("My page", "https://alice.example/");
        mine["verified_at"] = json!("2026-01-01T00:00:00.000Z");
        let fields = [field("Blog", "https://blog.example"), mine.clone()];
        let moved = vec![mine, fields[0].clone()];
        assert_eq!(put(&fields, &link(HOME, None)), Ok(Some(moved.clone())));
        assert_eq!(put(&moved, &link(HOME, None)), Ok(None));
    }

    #[test]
    fn afterwards_it_is_the_members() {
        let moved = "https://alicia.example";
        let mut mine = field("My page", HOME);
        mine["verified_at"] = json!("2026-01-01T00:00:00.000Z");
        let fields = [field("Blog", "https://blog.example"), mine];
        // Its address is kept right, and nothing else of it touched.
        assert_eq!(
            put(&fields, &link(moved, Some(HOME))),
            Ok(Some(vec![fields[0].clone(), field("My page", moved)]))
        );
        assert_eq!(put(&fields, &link(HOME, Some(HOME))), Ok(None));
        // Removed, it stays away.
        assert_eq!(put(&fields[..1], &link(moved, Some(HOME))), Ok(None));
    }

    #[test]
    fn a_full_profile_has_no_room() {
        let fields: Vec<Value> = (0..PROFILE_FIELDS_LIMIT)
            .map(|n| field("x", &n.to_string()))
            .collect();
        assert_eq!(put(&fields, &link(HOME, None)), Err(Full));
    }
}
