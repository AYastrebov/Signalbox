//! The `shoes check` runner: writes a candidate file next to the live one and
//! dry-runs it, killing the whole process group on a timeout or cancel.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use anyhow::Context;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

use super::files::private_file;
use super::render::{CustomInfo, map_shoes_error};
use super::{Problem, ProblemSource};
use crate::supervisor::GroupKill;

pub(super) const CANDIDATE_PREFIX: &str = ".panel.shoes.yaml.candidate-";

/// A candidate file, removed when dropped unless it was renamed into place.
pub(super) struct Candidate(pub(super) PathBuf);

impl Drop for Candidate {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

async fn read_all(pipe: Option<impl AsyncRead + Unpin>) -> Vec<u8> {
    let mut buf = Vec::new();
    if let Some(mut pipe) = pipe {
        let _ = pipe.read_to_end(&mut buf).await;
    }
    buf
}

/// Formats a timeout for messages: "2 s", or "500 ms" below whole seconds.
pub(super) fn human(d: Duration) -> String {
    if d.subsec_nanos() == 0 {
        format!("{} s", d.as_secs())
    } else {
        format!("{} ms", d.as_millis())
    }
}

/// Removes candidates a run left behind when the hub stopped mid-check.
pub(super) async fn remove_stale_candidates(dir: &Path) -> anyhow::Result<()> {
    let mut entries = tokio::fs::read_dir(dir)
        .await
        .with_context(|| format!("reading {}", dir.display()))?;
    while let Some(entry) = entries.next_entry().await? {
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with(CANDIDATE_PREFIX)
        {
            let _ = tokio::fs::remove_file(entry.path()).await;
        }
    }
    Ok(())
}

/// Where and how `shoes check` runs.
pub(super) struct Checker<'a> {
    pub shoes_bin: &'a Path,
    pub config_dir: &'a Path,
    pub main_file: &'a Path,
    pub timeout: Duration,
    /// Items rendered ahead of the custom text, so shoes' `config[n]`
    /// indexes map back to custom lines.
    pub managed_items: u32,
}

impl Checker<'_> {
    /// Writes `rendered` as a candidate and runs `shoes check` on it. On
    /// success the candidate is returned for the swap; otherwise it's removed
    /// and the problem returned.
    pub(super) async fn run(
        &self,
        rendered: &str,
        info: &CustomInfo,
    ) -> anyhow::Result<Result<Candidate, Problem>> {
        let candidate = self.write(rendered).await?;
        Ok(self.check(&candidate, info).await?.map(|()| candidate))
    }

    /// Writes `rendered` as a candidate file, unchecked.
    pub(super) async fn write(&self, rendered: &str) -> anyhow::Result<Candidate> {
        let candidate = Candidate(self.candidate_path(""));
        let mut f = private_file(&candidate.0)
            .await
            .with_context(|| format!("writing {}", candidate.0.display()))?;
        f.write_all(rendered.as_bytes()).await?;
        f.sync_all().await?;
        Ok(candidate)
    }

    /// A fresh path beside the live file that `remove_stale_candidates`
    /// would clean up.
    pub(super) fn candidate_path(&self, suffix: &str) -> PathBuf {
        let id = hex::encode(crate::accounts::random_bytes(4));
        self.config_dir
            .join(format!("{CANDIDATE_PREFIX}{id}{suffix}"))
    }

    /// Runs `shoes check` on a candidate file.
    pub(super) async fn check(
        &self,
        candidate: &Candidate,
        info: &CustomInfo,
    ) -> anyhow::Result<Result<(), Problem>> {
        let shoes_problem = |message: String| Problem {
            source: ProblemSource::Shoes,
            line: None,
            entry: None,
            message,
        };
        let mut child = match Command::new(self.shoes_bin)
            .arg("check")
            .arg(self.main_file)
            .arg(&candidate.0)
            .current_dir(self.config_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .process_group(0)
            .spawn()
        {
            Ok(child) => child,
            Err(e) => {
                let bin = self.shoes_bin.display();
                return Ok(Err(shoes_problem(format!(
                    "could not run {bin} check: {e}"
                ))));
            }
        };
        // Its own process group, so a timeout or a cancelled check also takes
        // down anything it started.
        // Killed if the check is dropped mid-run.
        let mut group = GroupKill::new(child.id());
        let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
        let finished = tokio::time::timeout(self.timeout, async {
            tokio::join!(child.wait(), read_all(stdout), read_all(stderr))
        })
        .await;
        let Ok((status, stdout, stderr)) = finished else {
            group.kill();
            // The check itself too, should the group kill have failed.
            let _ = child.start_kill();
            let _ = child.wait().await;
            let timeout = human(self.timeout);
            return Ok(Err(shoes_problem(format!(
                "shoes check timed out after {timeout}"
            ))));
        };
        group.disarm();
        let status = status.context("waiting for shoes check")?;
        if status.success() {
            return Ok(Ok(()));
        }
        let mut text = String::from_utf8_lossy(&stderr).into_owned();
        if text.trim().is_empty() {
            text = String::from_utf8_lossy(&stdout).into_owned();
        }
        if text.trim().is_empty() {
            text = format!("shoes check failed ({status})");
        }
        let path = candidate.0.to_string_lossy();
        Ok(Err(map_shoes_error(&text, &path, self.managed_items, info)))
    }
}
