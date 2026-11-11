//! The hub's own switches (spec 30), in `hub_settings`: changed from the
//! panel, read on each use, so nothing needs a restart.

use rusqlite::OptionalExtension;

use crate::db::Db;

const MCP_ENABLED: &str = "mcp_enabled";

/// Whether the MCP server answers. Off unless turned on.
pub async fn mcp_enabled(db: &Db) -> anyhow::Result<bool> {
    let v: Option<String> = db
        .call(|c| {
            c.query_row(
                "SELECT value FROM hub_settings WHERE key = ?1",
                [MCP_ENABLED],
                |r| r.get(0),
            )
            .optional()
        })
        .await?;
    Ok(v.as_deref() == Some("1"))
}

pub async fn set_mcp_enabled(db: &Db, on: bool) -> anyhow::Result<()> {
    let value = if on { "1" } else { "0" };
    db.call(move |c| {
        c.execute(
            "INSERT INTO hub_settings (key, value) VALUES (?1, ?2) \
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [MCP_ENABLED, value],
        )
    })
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn mcp_is_off_until_turned_on() {
        let db = Db::open_in_memory().unwrap();
        assert!(!mcp_enabled(&db).await.unwrap());
        set_mcp_enabled(&db, true).await.unwrap();
        assert!(mcp_enabled(&db).await.unwrap());
        set_mcp_enabled(&db, false).await.unwrap();
        assert!(!mcp_enabled(&db).await.unwrap());
    }
}
