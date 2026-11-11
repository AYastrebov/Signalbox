//! The config operations the HTTP routes and MCP tools share: reloading
//! shoes on the live file, and restoring a revision.

use super::apply::{Audit, record};
use super::{Error, Hub};
use crate::panel_config::ApplyResult;
use crate::panel_config::pipeline::{ApplyRequest, Urgency};
use crate::panel_config::store;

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
            managed: Some(rev.managed),
        })
        .await;
    record(hub, actor, Audit::OnApplied("config_restored"), result).await
}
