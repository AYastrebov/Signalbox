//! File helpers for the apply pipeline: private writes and tolerant reads.

use std::path::Path;

use anyhow::Context;

/// Creates (or truncates) `path` readable by the owner only: the panel file
/// can hold credentials.
pub(super) async fn private_file(path: &Path) -> std::io::Result<tokio::fs::File> {
    tokio::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)
        .await
}

/// The file's text, or an empty string when there is no file.
pub(super) async fn read_or_empty(path: &Path) -> anyhow::Result<String> {
    match tokio::fs::read_to_string(path).await {
        Ok(t) => Ok(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e).with_context(|| format!("reading {}", path.display())),
    }
}
