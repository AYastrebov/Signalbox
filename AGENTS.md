# AGENTS.md

Guidance for coding agents working in this repository. See [agents.md](https://agents.md/) for the format. Subprojects have their own file, and the nearest one to the file you're editing takes precedence:

- [`frontend/AGENTS.md`](frontend/AGENTS.md): the Vue panel
- [`sidecar/AGENTS.md`](sidecar/AGENTS.md): the `shoes-admin` Rust sidecar

## Project overview

Signalbox is a web control panel for the [shoes](https://github.com/cfal/shoes) multi-protocol proxy ([docs](https://shoes-rs.github.io/)). Signalbox is the product name; the repository, the images and the code keep `shoes-panel` and `shoes-admin`. The hub runs the release pinned in `deploy/shoes-pins.env`, from the `panel` branch of the owner's fork ([AYastrebov/shoes](https://github.com/AYastrebov/shoes)): upstream master plus AmneziaWG and Phobos (cfal/shoes#275), per-scope traffic totals (`shoesScopeTotals`, cfal/shoes#294), WireGuard listeners that survive reloads, per-client totals (`shoesPeerTotals`), and ending all that a listener, or one scope of it, accepted (`DELETE /inbounds/NAME/connections`, `DELETE /inbounds/NAME/scopes/SCOPE/connections`). Direct mode still works with upstream shoes, so the panel must not need what only the fork has there. A local checkout lives at `~/VibeCode/shoes` on the Mac and `~/VibeProjects/shoes` on the Fedora box (`origin` is the fork, `upstream` is cfal/shoes); read shoes facts at the pinned tag, never at a branch (the fork's are rebased).

It has two deployments:

- **Hub mode:** `shoes-admin` (`sidecar/`, Rust) runs the pinned shoes as a supervised child process. It serves the built panel under a random HTTPS path with cookie sign-in, and proxies the shoes controller so the controller secret never reaches the browser. It installs with Docker Compose or `deploy/install.sh` (systemd).
- **Direct mode:** the panel on its own (the `shoes-panel` Docker image, or `npm run dev`) talks straight to one or more shoes controllers (`clash_api_address` entries). The user enters each controller's URL and secret in the browser.

Status and plans: [`ROADMAP.md`](ROADMAP.md). The umbrella design for managing shoes is [`specs/24-deep-integration.md`](specs/24-deep-integration.md). Milestone 1 ([`specs/25-sidecar-foundation.md`](specs/25-sidecar-foundation.md)) shipped in v0.1.0 and milestone 2 ([`specs/26-apply-pipeline.md`](specs/26-apply-pipeline.md)) in v0.3.0. Milestone 3, the protocol forms ([`specs/27-protocol-forms.md`](specs/27-protocol-forms.md)), is merged in all five stages (listeners, presets and Adopt; every server protocol, wrapper and TUN; exits and chains; routing, certificates and global settings; polish) and tagged in 0.3.3; only the real-client check of stage 1's presets on the test VPS is still open. Stage 5's recorded follow-ups are in the spec. The M1 and M2 follow-ups ([#36](https://github.com/AYastrebov/shoes-panel/issues/36), [#59](https://github.com/AYastrebov/shoes-panel/issues/59)) are closed. The panel and the hub target shoes panel-0.3.8-4 (`deploy/shoes-pins.env`). The forms were built for 0.3.7 ([`specs/28-shoes-0.3.7.md`](specs/28-shoes-0.3.7.md)): stage A (the pin, schema, fixtures, hub kinds and the forms' 0.3.7 shapes) is merged, and ships as the patch release 0.3.4; stage B (forms for 0.3.7's new options, B1 to B11) is merged and shipped in 0.4.0 with spec 29's share links. Milestone 7, API tokens, an OpenAPI document and an MCP server ([`specs/30-panel-api.md`](specs/30-panel-api.md)), shipped in 0.4.1; its MCP tools are now two that run an agent's code ([`specs/34-mcp-code-mode.md`](specs/34-mcp-code-mode.md)), in 0.4.3. Milestone 8, AmneziaWG servers ([`specs/32-amneziawg.md`](specs/32-amneziawg.md)), whose four stages (forms, preset and generator; clients and their configs; clients that survive a reload, and their traffic; importing `.conf` files) are in 0.4.3 too, with only the check with a phone app open, and so is milestone 4, users ([`specs/31-users.md`](specs/31-users.md)): all four stages (users of shared AmneziaWG listeners, 1a, and a copy of any other listener per user, 1b; usage; quotas; a path per user of one WebSocket listener). Next: milestone 5, sharing (spec to write). `specs/archive/` holds the old docker-amneziawg panel specs; ignore them.

## Repository layout

```
frontend/      Vue 3 + TypeScript SPA (mock-first; runs without a backend)
sidecar/       shoes-admin: axum hub, SQLite accounts, shoes supervisor, controller proxy
deploy/        Dockerfile (panel + shoes-admin), compose, install.sh, systemd unit, shoes pins, tests
schema/        JSON Schema for the pinned shoes config (YAML editor hints), tested against shoes' examples
tools/         release helpers (package-sidecar.sh, bake-install.sh, bake-compose.sh, version and changelog checks) and gen-shoes-schema.mjs
specs/         numbered feature specs (the source of truth for features); research/
docs/          implementation plans (docs/superpowers/plans/)
.github/       CI: docker-build, sidecar (test, install-script, image, publish), release
```

## Design work

[Impeccable](https://impeccable.style/) is installed as a project skill for Claude Code (`.claude/skills/impeccable/`) and pi (`.pi/skills/impeccable/`), with its subagents in `.claude/agents/`. For any UI design, critique or polish work:

- Read [`PRODUCT.md`](PRODUCT.md) first: users, positioning, principles, and the binding constraints (phone-first, English + Russian, the accessibility floor).
- Use `/impeccable <command>` (`critique`, `audit`, `polish`, `layout`, …) for design passes. The frontend skill and `frontend/AGENTS.md` still own architecture and code conventions.
- The engine binary under `scripts/bin/` is gitignored; the skill's launcher downloads it on first use and checks it against `engine-checksums.txt`. Update with `npx impeccable update`.
- [`DESIGN.md`](DESIGN.md) is the visual authority ("The Patch Board"): tokens in its frontmatter, named rules in the body, component snippets in `.impeccable/design.json`. When the CSS tokens in `frontend/src/assets/main.css` change, re-run `/impeccable document` so it doesn't drift.

## Setup and build

```bash
# Panel
cd frontend
npm install          # npm 11; the lockfile is resolved against registry.npmjs.org
npm run dev          # http://localhost:5173/, mock controller (VITE_MOCK=true in .env)
npm run build        # vue-tsc type-check + production build into frontend/dist

# Sidecar (Rust 1.99.1, edition 2024). It embeds frontend/dist, so build the panel first.
cd sidecar
cargo build
cargo run -- --data-dir /tmp/sa init --config-dir /tmp/sa/etc --shoes-bin "$(command -v shoes)" --listen 127.0.0.1:8443
cargo run -- --data-dir /tmp/sa serve
```

## Testing

Run the checks for whatever you touched before you finish. Fix the failures; don't skip them.

| Area | Command | CI job |
|---|---|---|
| Panel | `cd frontend && npm run lint && npm test && npm run build` | docker-build (lint-and-typecheck) |
| Sidecar | `cd sidecar && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` | sidecar / test |
| Sidecar with real shoes | `SHOES_BIN=/path/to/shoes cargo test` (otherwise the e2e test skips) | sidecar / test |
| Shell scripts | `shellcheck deploy/*.sh tools/*.sh` | sidecar / test |
| install.sh | `SHOES_TARBALL=… SHOES_ADMIN_TARBALL=… deploy/test-install.sh` in a Debian container, as root | sidecar / install-script |
| shoes-admin image | `deploy/test-image.sh` (`CONTAINER=container` for Apple container) | sidecar / image |
| Compose files | `deploy/test-compose.sh` (needs Docker; on the Mac see [spec 33](specs/33-docker-compose.md), "How it was checked") | sidecar / image |
| Workflows | `actionlint` | — |

Add or update tests for the code you change, even if nobody asked.

## Conventions

- Conventional commits: `feat:`, `fix:`, `docs:`, `chore:`, `ci:`, optionally scoped (`fix(sidecar): …`).
- Commits and tags must be signed (SSH). Never pass `--no-gpg-sign` or `-c commit.gpgsign=false`. If signing fails, stop and ask.
- Author commits as `Andrey Yastrebov <ayastrebov@gmail.com>`; the repo-local git config sets this.
- Indentation: 2 spaces for Vue, TypeScript, CSS, YAML and shell; rustfmt defaults for Rust.
- Keep docs in step with the code. If a change makes a spec, the README, a skill reference or one of these AGENTS.md files wrong, fix it in the same PR.
- When a hub route or a type it sends or takes changes, regenerate its API document and the panel's types in the same PR: `cd sidecar && UPDATE_HUB_OPENAPI=1 cargo test --lib openapi`, then `cd frontend && npm run gen:hub-types`. Tests on both sides fail while either is stale.
- When `SHOES_VERSION` in `deploy/shoes-pins.env` changes, update `schema/` (schema and fixtures) in the same PR, and regenerate the forms' entry validator (`cd frontend && npm run gen:validator`, which writes `frontend/src/forms/entry-validator.generated.js`). `entry-validator.spec.ts` fails while it's stale.

## Spec-driven workflow

Every roadmap feature has a numbered spec in [`specs/`](specs/) and ships through this pipeline:

1. **Open a tracking issue** that references the spec file. Title: the spec H1 without the `Spec NN —` prefix. Body: the spec's Goal and an acceptance-criteria checklist.
2. **Branch off `master`** as `feat/<spec-filename-without-md>` (spec `18-connections.md` → `feat/18-connections`). Use `fix/…`, `docs/…` or `ci/…` for work that isn't a spec.
3. **Implement** against the spec's "Implementation steps". If reality diverges, update the spec in the same PR.
4. **Open a PR** with `Closes #<issue>` in the body.
5. **After merge,** move the item to "Already implemented" in `ROADMAP.md`.

Never commit to `master` directly.

## Releases

Push a signed `vX.Y.Z` tag on `master`. The version must match `frontend/package.json` and `sidecar/Cargo.toml` (`tools/check-tag-matches-package.mjs`), and `CHANGELOG.md` must have a `## [X.Y.Z]` section (it becomes the release notes). The version is also the API document's `info.version`, so the bump regenerates `schema/hub-openapi.json` (`cd sidecar && UPDATE_HUB_OPENAPI=1 cargo test --lib openapi`). `release.yml` verifies the tag against the owner's GitHub SSH signing keys. It then builds:

- the panel bundle and the cosign-signed `shoes-panel` image;
- the musl `shoes-admin` tarballs, a baked `install.sh`, and the Compose files pinned to the release;
- the cosign-signed `shoes-admin` image.

To re-run a release for an existing tag, run `gh workflow run release.yml -f tag=vX.Y.Z`. Image references must be lowercase (the owner login isn't).

## Security considerations

- **Secrets stay out of the browser in hub mode.** The controller secret lives in `shoes-admin.toml`. The proxy adds the Bearer header and strips any `token` query parameter from the browser. Don't add routes that echo it.
- **Code from MCP clients runs only in `sandbox.rs`'s child process,** never in the hub's. All it can reach is the methods in `http/mcp/methods.rs`: a new one must mask what it returns, and its `read_only_hint` decides whether `read` and read tokens can call it.
- **Never log or print secrets or passwords.** The one exception is the generated admin password, which `init` and `reset-password` print once by design.
- **The session cookie is `HttpOnly; SameSite=Strict`, scoped to the panel path, and `Secure` over TLS.** A same-origin guard covers mutating requests, and login and password changes are rate-limited per IP. New routes must keep all of these.
- **TLS uses rustls with the `ring` provider only** (no aws-lc). Don't add dependencies that pull in another provider.
- **`install.sh` runs as root and may be piped from curl.** It must stay POSIX `sh`, keep its body inside `main()`, and refuse to take over files it didn't install (it records them in the root-owned `/var/lib/shoes-admin-installer/installed`).
- **Releases are signed and verified:** tags with SSH, images with cosign. Downloads are checked against pinned SHA-256 sums (`deploy/shoes-pins.env`).
- **Don't commit secrets,** generated configs or local `.env.*.local` files.
