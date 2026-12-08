//! The config operations the HTTP routes and MCP tools share: reloading
//! shoes on the live file, and restoring a revision.

use super::apply::{Audit, record};
use super::{Error, Hub};
use crate::panel_config::ApplyResult;
use crate::panel_config::pipeline::{ApplyRequest, Urgency};
use crate::panel_config::store;
use crate::users;

/// Reloads shoes on the live file (files it reads that the hub doesn't
/// write: rule sets, PEM paths), with no revision; audited as
/// `config_reloaded` or `config_reload_<outcome>`.
pub async fn reload(
    hub: Hub<'_>,
    actor: &str,
    expected: Option<i64>,
) -> Result<ApplyResult, Error> {
    let result = hub.pipeline.reload(expected).await;
    record(hub, actor, Audit::Reload, result).await
}

/// Applies revision `id`'s desired state again as a new revision, on top of
/// `expected`; audited as `config_restored` when applied.
pub async fn restore(
    hub: Hub<'_>,
    actor: &str,
    id: i64,
    expected: Option<i64>,
) -> Result<ApplyResult, Error> {
    let rev = store::get_revision(hub.db, id)
        .await?
        .ok_or(Error::NotFound)?;
    // Users aren't in History (spec 31).
    let reserved = users::reserved_keys(hub.db).await?;
    let live = store::live_revision(hub.db).await?;
    let (live_rows, live_text) = live
        .as_ref()
        .map_or((&[][..], ""), |r| (&r.managed, &r.custom_yaml));
    if reserved
        .iter()
        .any(|k| rev.custom_yaml.contains(k) && !live_text.contains(k))
    {
        return Err(Error::Unprocessable(format!(
            "Revision {id} has the key of a user, or of one who was deleted, in the YAML editor's text, and restoring it would let them in. Copy what you need from it instead."
        )));
    }
    let managed = users::restored(rev.managed, live_rows, &reserved);
    let result = hub
        .pipeline
        .apply(ApplyRequest {
            custom_yaml: rev.custom_yaml,
            message: format!("Restored revision {id}"),
            actor: actor.to_owned(),
            expected_live: expected,
            urgency: Urgency::Now,
            restored_from: Some(id),
            // Pre-0003 revisions read back with no rows.
            managed: Some(managed),
        })
        .await;
    record(hub, actor, Audit::OnApplied("config_restored"), result).await
}
