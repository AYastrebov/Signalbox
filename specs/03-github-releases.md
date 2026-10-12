# Spec 03 — GitHub Releases Automation

**Status:** implemented · **Priority:** P0 · **Difficulty:** S · **Depends on:** [02-docker-images.md](02-docker-images.md)

> **Note (2026-10-12):** shipped while this panel targeted docker-amneziawg. The implementation is backend-agnostic and carried over to shoes unchanged; AWG-specific wording below is historical.

## Goal

A pushed `v*.*.*` tag should:

1. Build the production SPA bundle.
2. Publish a multi-arch Docker image tagged with the version (covered by spec 02).
3. Create a GitHub Release with a generated changelog, the `dist/` bundle attached as a zip + tarball, and the Docker image tags referenced in the body.

Operators who want to self-host without Docker can grab the `dist.zip` and drop it behind nginx. Operators who want Docker just `docker pull`. Both flows surface in one place.

## Non-goals

- Semantic-release-style automatic version bumps. Versioning is manual via `git tag`.
- Publishing to npm. The panel is an application, not a library.
- Auto-generating release notes from issue trackers other than GitHub.
- Distribution via Homebrew / apt / snap. Out of scope.

## Versioning

`vMAJOR.MINOR.PATCH` semver, applied as a git tag on `master`. Pre-release suffixes (`-rc.1`, `-beta.2`) are allowed and:

- Mark the GitHub Release as pre-release.
- Tag the Docker image with the full version only (no `latest`, no `MAJOR.MINOR`, no `MAJOR`).
- Do not appear in the "Latest" badge in the README.

`package.json` `version` field stays the source of truth for the version baked into the bundle (`__APP_VERSION__` global). A small `tools/check-tag-matches-package.mjs` script in the workflow asserts `git describe --tags` matches `package.json#version` before publishing, to catch the "tagged but forgot to bump" mistake.

## Workflow file

Path: `.github/workflows/release.yml` (new).

Trigger:

```yaml
on:
  push:
    tags: ['v*.*.*']
  workflow_dispatch:
    inputs:
      tag:
        description: 'Existing tag to release'
        required: true
```

Jobs (in order):

### 1. `validate`

- Checks out the tag.
- Runs `node tools/check-tag-matches-package.mjs` to assert tag == `package.json#version`.
- Runs `npm ci && npm run build` to catch type errors and produce the bundle.
- Uploads `frontend/dist/` as a workflow artifact for the next jobs.

### 2. `docker`

Triggered by the same tag as the release. Reuses the workflow from spec 02 via `workflow_call` (refactor: extract a reusable workflow `docker-build-reusable.yml` that both `docker-build.yml` and `release.yml` call). This avoids two parallel builds racing for the same tag.

### 3. `package-bundle`

- Downloads the `dist/` artifact from `validate`.
- Produces two archives:
  - `docker-amneziawg-web-panel-<version>-dist.zip`
  - `docker-amneziawg-web-panel-<version>-dist.tar.gz`
- Generates a `SHA256SUMS` file containing checksums for both archives.

### 4. `release`

- Uses `softprops/action-gh-release@v2`.
- Body composed from:
  - A summary section pulled from `CHANGELOG.md` (see Changelog below).
  - A "What's changed" section auto-generated from PRs/commits since the previous tag (action handles this when `generate_release_notes: true`).
  - A "Container images" section listing the docker tags published by job 2.
  - A "Verify" section with SHA-256 sums and the cosign verification command.
- Attaches the two archives + `SHA256SUMS`.
- Sets `prerelease: ${{ contains(github.ref, '-') }}` so `v1.2.3-rc.1` is automatically flagged.

## Changelog

Adopt **Keep a Changelog** format in `CHANGELOG.md` at the repo root, sectioned by version with `## [1.2.3] — 2026-05-18` headers. Each release pulls the matching section into the release body via a tiny `tools/extract-changelog-section.mjs` script (regex-grep between two `## [` markers).

Why manual changelog: the panel has few contributors and a human-curated summary reads better than a list of squashed commit titles. The action-generated "What's changed" stays underneath as a complete record.

`CHANGELOG.md` lives alongside the code so PRs that ship user-facing change can update it in the same commit. CI fails the release job if the matching section is missing.

## Cutting a release — operator runbook

1. Update `package.json` version (`npm version patch|minor|major --no-git-tag-version`).
2. Add a new section at the top of `CHANGELOG.md` under `## [Unreleased]` → `## [1.2.3] — YYYY-MM-DD`, list the user-facing changes.
3. Commit: `chore(release): 1.2.3`.
4. Tag: `git tag -s v1.2.3 -m "v1.2.3"` (signed tags only).
5. Push: `git push origin master --tags`.
6. Workflow runs; if green, the release is live within ~5 min.

Step 4 must be a signed tag. Add a `verify-signature` step in `validate` that runs `git verify-tag "$TAG"` and fails the workflow otherwise. Prevents anyone with write access from accidentally cutting an unsigned release.

## Files to add

```
.github/workflows/
  release.yml
  docker-build-reusable.yml   (extracted from spec 02)
tools/
  check-tag-matches-package.mjs
  extract-changelog-section.mjs
CHANGELOG.md
```

## Release-body template

Body assembled by the workflow, in this order:

```
## Highlights
<from CHANGELOG.md "## [version]" section>

## Container images
- `ghcr.io/ayastrebov/docker-amneziawg-web-panel:1.2.3`
- `ghcr.io/ayastrebov/docker-amneziawg-web-panel:1.2`
- `ghcr.io/ayastrebov/docker-amneziawg-web-panel:1`
- `ghcr.io/ayastrebov/docker-amneziawg-web-panel:latest`

Multi-arch: `linux/amd64`, `linux/arm64`.

## Verify
```bash
cosign verify ghcr.io/ayastrebov/docker-amneziawg-web-panel:1.2.3 \
  --certificate-identity https://github.com/AYastrebov/docker-amneziawg-web-panel/.github/workflows/docker-build-reusable.yml@refs/tags/v1.2.3 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

`SHA256SUMS`:
<contents of SHA256SUMS>

## What's changed
<github-generated PR list>
```

## Risks & open questions

- **Race between `docker-build.yml` (on tag push) and `release.yml` (on tag push).** Both trigger on `tags: ['v*.*.*']`. Resolution: remove the tag trigger from `docker-build.yml` and let `release.yml` orchestrate the docker build via `workflow_call`. The `docker-build.yml` keeps `master`/PR triggers only.
- **`generate_release_notes: true` includes every commit, including chore/style.** Accept it for now; if noise becomes annoying, swap to a curated PR-label-based generator (`release-drafter`) later.
- **Pre-release tags polluting docker tags.** Already addressed by the metadata-action rules in spec 02, but re-verify when wiring the reusable workflow.
- **Forgotten `CHANGELOG.md` updates.** The `extract-changelog-section.mjs` script exits non-zero when the section is missing, failing the workflow before any artifacts are published.

## Acceptance criteria

- [ ] Pushing `v0.1.0` tag creates a GitHub Release with the four artifacts (`.zip`, `.tar.gz`, `SHA256SUMS`, image references).
- [ ] Pushing `v0.1.0-rc.1` produces a release marked "pre-release" and skips the `latest` docker tag.
- [ ] An unsigned tag fails the workflow at the `validate` step.
- [ ] A tag whose version disagrees with `package.json` fails the workflow at the `validate` step.
- [ ] The release body contains: highlights from changelog, container image references, sha256 sums, cosign verification snippet.
- [ ] README badge shows the latest released version.
