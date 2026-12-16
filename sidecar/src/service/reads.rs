//! What a caller that may not see secrets reads (spec 30: read tokens, and
//! every MCP caller): the same answers with each secret masked by the
//! panel's rule (`crate::secrets`). Entries are masked by path; config text
//! line by line; shoes' messages, which can quote the config, have every
//! known secret value replaced.

use super::Hub;
use super::entries::EntryList;
use crate::panel_config::managed::yaml_items;
use crate::panel_config::{ConfigView, DriftView, Revision, RevisionSummary, store};
use crate::secrets::{mask_entry, mask_yaml, scrub_values, secret_values};
use crate::user_listeners;
use crate::users;

/// Every secret value shoes runs with now, in any source.
pub async fn live_secrets(hub: Hub<'_>) -> anyhow::Result<Vec<String>> {
    let list = super::entries::list(hub).await?;
    let mut out = Vec::new();
    for row in &list.rows {
        secret_values(&row.entry, &mut out);
    }
    let access = users::access(hub.db).await?;
    for grant in &access.peers {
        out.extend(grant.secrets().map(str::to_owned));
    }
    let live = store::live_revision(hub.db).await?;
    let rows = live.map(|r| r.managed).unwrap_or_default();
    let rows = users::with_users(&rows, &access);
    for row in &rows {
        secret_values(&row.entry, &mut out);
    }
    let doors = user_listeners::doors(&rows).into_iter();
    out.extend(doors.filter(|d| d.scope.is_some()).map(|d| d.key));
    Ok(out)
}

pub fn mask_list(list: &mut EntryList) {
    for row in &mut list.rows {
        row.entry = mask_entry(&row.entry);
    }
}

pub fn mask_summary(s: &mut RevisionSummary, secrets: &[String]) {
    if let Some(m) = &mut s.shoes_message {
        *m = scrub_values(m, secrets);
    }
}

pub fn mask_view(view: &mut ConfigView, secrets: &[String]) {
    view.custom_yaml = mask_yaml(&view.custom_yaml);
    view.rendered_yaml = mask_yaml(&view.rendered_yaml);
    view.main_yaml = mask_yaml(&view.main_yaml);
    for row in &mut view.managed {
        row.entry = mask_entry(&row.entry);
    }
    if let Some(live) = &mut view.live {
        mask_summary(live, secrets);
    }
}

pub fn mask_drift(view: &mut DriftView) {
    view.written = mask_yaml(&view.written);
    view.on_disk = mask_yaml(&view.on_disk);
}

/// A past revision, masked; its own secrets are scrubbed from its message
/// too, beside the live ones.
pub fn mask_revision(rev: &mut Revision, live: &[String]) {
    let mut secrets = live.to_vec();
    for row in &rev.managed {
        secret_values(&row.entry, &mut secrets);
    }
    for item in yaml_items(&rev.custom_yaml) {
        secret_values(&item, &mut secrets);
    }
    rev.custom_yaml = mask_yaml(&rev.custom_yaml);
    rev.rendered_yaml = mask_yaml(&rev.rendered_yaml);
    for row in &mut rev.managed {
        row.entry = mask_entry(&row.entry);
    }
    mask_summary(&mut rev.summary, &secrets);
}
