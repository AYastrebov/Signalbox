//! The hub's own switches (spec 30), in `hub_settings`: changed from the
//! panel, read on each use, so nothing needs a restart.

use rusqlite::OptionalExtension;

use crate::db::Db;
use crate::log_level::LogLevel;

const MCP_ENABLED: &str = "mcp_enabled";
const LOG_LEVEL: &str = "log_level";

async fn get(db: &Db, key: &'static str) -> anyhow::Result<Option<String>> {
    db.call(move |c| {
        c.query_row(
            "SELECT value FROM hub_settings WHERE key = ?1",
            [key],
            |r| r.get(0),
        )
        .optional()
    })
    .await
}

async fn set(db: &Db, key: &'static str, value: &'static str) -> anyhow::Result<()> {
    db.call(move |c| {
        c.execute(
            "INSERT INTO hub_settings (key, value) VALUES (?1, ?2) \
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [key, value],
        )
    })
    .await?;
    Ok(())
}

/// Whether the MCP server answers. Off unless turned on.
pub async fn mcp_enabled(db: &Db) -> anyhow::Result<bool> {
    Ok(get(db, MCP_ENABLED).await?.as_deref() == Some("1"))
}

pub async fn set_mcp_enabled(db: &Db, on: bool) -> anyhow::Result<()> {
    set(db, MCP_ENABLED, if on { "1" } else { "0" }).await
}

/// How much shoes logs; `None` until it's chosen in the panel.
pub async fn log_level(db: &Db) -> anyhow::Result<Option<LogLevel>> {
    let value = get(db, LOG_LEVEL).await?;
    Ok(value.as_deref().and_then(LogLevel::parse))
}

pub async fn set_log_level(db: &Db, level: LogLevel) -> anyhow::Result<()> {
    set(db, LOG_LEVEL, level.name()).await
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

    #[tokio::test]
    async fn the_log_level_is_unset_until_chosen() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(log_level(&db).await.unwrap(), None);
        for level in [LogLevel::Info, LogLevel::Warning, LogLevel::Error] {
            set_log_level(&db, level).await.unwrap();
            assert_eq!(log_level(&db).await.unwrap(), Some(level));
        }
    }
}
