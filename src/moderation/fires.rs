//! Reading FIRES datasets (<https://fires.fedimod.org/>), the Fediverse
//! Intelligence Replication Endpoint Server protocol, as moderation lists.
//!
//! A dataset is a JSON-LD document naming a `snapshot` endpoint, which gives
//! the latest change of every entity the dataset has ever spoken of, newest
//! first: a `Recommendation` with a policy, an `Advisory` without one, or a
//! `Retraction` of either. Only recommendations about domains advise anything
//! here. A list is read whole each time, as a CSV one is, rather than by its
//! `changes`, so that what is kept can never drift from what is published.
//!
//! Mastodon: none

use std::collections::{BTreeMap, HashSet};

use anyhow::{bail, Context as _, Result};
use serde::Deserialize;
use serde_json::Value;

use super::lists::{accepts, Advice, ACCEPT, LIMIT, REJECT};
use crate::federation::tag_manager::normalize_domain;

/// The JSON-LD context that marks a document as FIRES's.
pub const CONTEXT: &str = "https://fires.fedimod.org/context/fires.jsonld";

/// The most a snapshot may weigh. An entry is around 400 bytes, and one for
/// every retraction ever made stays in it.
pub const SNAPSHOT_LIMIT: usize = 8 * 1024 * 1024;

/// What a dataset's document says that matters here.
#[derive(Debug, PartialEq, Eq)]
pub struct Dataset {
    pub name: Option<String>,
    pub snapshot: url::Url,
}

/// The dataset a JSON document describes, or `None` if it is not one.
pub fn dataset(document: &Value) -> Option<Dataset> {
    let fires = match document.get("@context")? {
        Value::Array(contexts) => contexts.iter().any(|c| c.as_str() == Some(CONTEXT)),
        context => context.as_str() == Some(CONTEXT),
    };
    if !fires || type_of(document.get("type")?.as_str()?) != "Dataset" {
        return None;
    }
    let snapshot = document.pointer("/endpoints/snapshot")?.as_str()?;
    Some(Dataset {
        name: document
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(str::to_owned),
        snapshot: url::Url::parse(snapshot).ok()?,
    })
}

/// A type without the context's prefix, which some servers write out.
fn type_of(name: &str) -> &str {
    name.strip_prefix("fires:").unwrap_or(name)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    total_items: Option<usize>,
    ordered_items: Vec<Change>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    #[serde(rename = "type")]
    kind: String,
    entity_kind: Option<String>,
    entity_key: Option<String>,
    recommended_policy: Option<String>,
    comment: Option<String>,
    #[serde(default)]
    labels: Vec<Value>,
}

/// What a snapshot advises of each domain. One that does not hold every item
/// it counts is an error, since what is missing would read as retracted.
pub fn parse_snapshot(body: &[u8], list_action: Option<i32>) -> Result<BTreeMap<String, Advice>> {
    let snapshot: Snapshot = serde_json::from_slice(body).context("not a FIRES snapshot")?;
    if snapshot
        .total_items
        .is_some_and(|total| total > snapshot.ordered_items.len())
    {
        bail!("the FIRES snapshot is incomplete");
    }
    let mut seen = HashSet::new();
    let mut advisories = BTreeMap::new();
    for change in snapshot.ordered_items {
        if change.entity_kind.as_deref() != Some("domain") {
            continue;
        }
        let Some(domain) = change
            .entity_key
            .as_deref()
            .filter(|domain| !domain.contains('*'))
            .and_then(|domain| normalize_domain(domain).ok())
            .filter(|domain| !domain.is_empty())
        else {
            continue;
        };
        // The newest change of an entity is the one that stands.
        if !seen.insert(domain.clone()) || type_of(&change.kind) != "Recommendation" {
            continue;
        }
        let action = match change.recommended_policy.as_deref() {
            Some("accept") => ACCEPT,
            // Its filters are finer than a block has; a limit is the nearest.
            Some("filter") => LIMIT,
            // Refusing with an error or without a word is the same here.
            Some("reject" | "drop") => REJECT,
            _ => continue,
        };
        if !accepts(list_action, action) {
            continue;
        }
        let labels = change
            .labels
            .iter()
            .filter_map(|label| label.as_str().or_else(|| label.get("id")?.as_str()))
            .filter(|uri| uri.len() <= 2048 && !uri.contains('\n'))
            .map(str::to_owned)
            .collect();
        advisories.insert(domain, Advice::new(action, change.comment, labels));
    }
    Ok(advisories)
}

/// The name in a label's document.
pub fn label_name(body: &[u8]) -> Option<String> {
    let document: Value = serde_json::from_slice(body).ok()?;
    if type_of(document.get("type")?.as_str()?) != "Label" {
        return None;
    }
    let name = document.get("name")?.as_str()?.trim();
    (!name.is_empty()).then(|| name.chars().take(100).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn document() -> Value {
        json!({
            "@context": ["https://www.w3.org/ns/activitystreams", CONTEXT],
            "type": "Dataset",
            "name": "Shared list",
            "endpoints": {"snapshot": "https://fires.example/datasets/1/snapshot"},
        })
    }

    #[test]
    fn a_dataset_is_told_by_its_context_and_type() {
        let read = dataset(&document()).unwrap();
        assert_eq!(read.name.as_deref(), Some("Shared list"));
        assert_eq!(read.snapshot.path(), "/datasets/1/snapshot");
        let mut other = document();
        other["@context"] = json!("https://www.w3.org/ns/activitystreams");
        assert_eq!(dataset(&other), None);
        let mut other = document();
        other["type"] = json!("Collection");
        assert_eq!(dataset(&other), None);
        assert_eq!(dataset(&json!([])), None);
    }

    fn change(kind: &str, entity: (&str, &str), policy: Option<&str>) -> Value {
        json!({
            "type": kind,
            "entityKind": entity.0,
            "entityKey": entity.1,
            "recommendedPolicy": policy,
            "labels": ["https://fires.example/labels/spam"],
        })
    }

    #[test]
    fn a_snapshot_advises_by_its_recommendations_about_domains() {
        let items = json!([
            change("Retraction", ("domain", "back.example"), None),
            change("Recommendation", ("domain", "back.example"), Some("drop")),
            change("Recommendation", ("domain", "Bad.Example"), Some("drop")),
            change(
                "Recommendation",
                ("domain", "worse.example"),
                Some("reject")
            ),
            change("Recommendation", ("domain", "meh.example"), Some("filter")),
            change("Recommendation", ("domain", "fine.example"), Some("accept")),
            change("Recommendation", ("domain", "odd.example"), Some("shout")),
            change("Recommendation", ("domain", "*.example"), Some("drop")),
            change(
                "Recommendation",
                ("actor", "https://a.example/u"),
                Some("drop")
            ),
            change("Advisory", ("domain", "watch.example"), None),
        ]);
        let body = json!({"totalItems": 10, "orderedItems": items}).to_string();
        let got = parse_snapshot(body.as_bytes(), None).unwrap();
        let actions: Vec<(&str, i32)> = got.iter().map(|(d, a)| (d.as_str(), a.action)).collect();
        assert_eq!(
            actions,
            [
                ("bad.example", REJECT),
                ("fine.example", ACCEPT),
                ("meh.example", LIMIT),
                ("worse.example", REJECT),
            ]
        );
        assert_eq!(
            got["bad.example"].labels,
            ["https://fires.example/labels/spam"]
        );
        let blocks = parse_snapshot(body.as_bytes(), Some(REJECT)).unwrap();
        assert!(!blocks.contains_key("fine.example"));
    }

    #[test]
    fn an_incomplete_snapshot_is_refused() {
        assert!(parse_snapshot(br#"{"totalItems": 2, "orderedItems": []}"#, None).is_err());
        assert!(parse_snapshot(b"[]", None).is_err());
        assert!(
            parse_snapshot(br#"{"totalItems": 0, "orderedItems": []}"#, None)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn a_label_is_named_by_its_document() {
        assert_eq!(
            label_name(br#"{"type": "fires:Label", "name": " Spam "}"#).as_deref(),
            Some("Spam")
        );
        assert_eq!(label_name(br#"{"type": "Note", "name": "Spam"}"#), None);
        assert_eq!(label_name(b"<html>"), None);
    }
}
