# AGENTS.md

Guidance for coding agents working in this repository. See [agents.md](https://agents.md/) for the format. Subprojects have their own file, and the nearest one to the file you're editing takes precedence:

- [`frontend/AGENTS.md`](frontend/AGENTS.md): the Vue panel
- [`sidecar/AGENTS.md`](sidecar/AGENTS.md): the `signalbox` Rust sidecar

## Project overview

Signalbox is a web control panel for the [shoes](https://github.com/cfal/shoes) multi-protocol proxy ([docs](https://shoes-rs.github.io/)). Signalbox is the product name; the repository is `AYastrebov/Signalbox` (`shoes-panel` until 0.4.3); its links work in any case, but a cosign certificate identity needs the capital S. The hub's image, binary, service, folders and release archives are `signalbox` (`shoes-admin` up to 0.4.4), the direct-mode image is `signalbox-panel`, and the browser's storage keys start with `signalbox:`. API tokens keep their `shp_` prefix. The hub runs the release pinned in `deploy/shoes-pins.env`, from the `panel` branch of the owner's fork ([AYastrebov/shoes](https://github.com/AYastrebov/shoes)): upstream master plus AmneziaWG and Phobos (cfal/shoes#275), per-scope traffic totals (`shoesScopeTotals`, cfal/shoes#294), WireGuard listeners that survive reloads, per-client totals (`shoesPeerTotals`), certificate files that fail only their own handshakes when they're out of date, the log level over `PATCH /configs`, and ending all that a listener, or one scope of it, accepted (`DELETE /inbounds/NAME/connections`, `DELETE /inbounds/NAME/scopes/SCOPE/connections`). Direct mode still works with upstream shoes, so the panel must not need what only the fork has there. Read shoes facts at the pinned tag, never at a branch (the fork's are rebased).

It has two deployments:

- **Hub mode:** `signalbox` (`sidecar/`, Rust) runs the pinned shoes as a supervised child process. It serves the built panel under a random HTTPS path with cookie sign-in, and proxies the shoes controller so the controller secret never reaches the browser. It installs with Docker Compose or `deploy/install.sh` (systemd).
- **Direct mode:** the panel on its own (the `signalbox-panel` Docker image, or `npm run dev`) talks straight to one or more shoes controllers (`clash_api_address` entries). The user enters each controller's URL and secret in the browser.

Status and plans: [`ROADMAP.md`](ROADMAP.md), which lists what shipped with the spec of each feature, and what's next (sharing, then fleet). The umbrella design is [`specs/24-deep-integration.md`](specs/24-deep-integration.md). Still open from shipped work: the checks with real clients, of the presets ([spec 27](specs/27-protocol-forms.md)) and of AmneziaWG with a phone app ([spec 32](specs/32-amneziawg.md)); a screen reader pass of the shorter listener and access flows ([spec 35](specs/35-simpler-flows.md)); and Exits and Routing in Safari and with a screen reader ([spec 37](specs/37-exits-and-routing.md)). The specs of finished direct-mode features (01 to 23) and the old implementation plans are in git history only.

## Repository layout

```
frontend/      Vue 3 + TypeScript SPA (mock-first; runs without a backend)
sidecar/       signalbox: axum hub, SQLite accounts, shoes supervisor, controller proxy
deploy/        Dockerfile (panel + signalbox), compose, install.sh, systemd unit, shoes pins, tests
schema/        JSON Schema for the pinned shoes config (YAML editor hints), tested against shoes' examples
tools/         release helpers (package-sidecar.sh, bake-install.sh, bake-compose.sh, version and changelog checks), gen-shoes-schema.mjs, and awg-probe/ (Go: an AmneziaWG client for the e2e test and for trying a live server)
specs/         numbered feature specs (the source of truth for features); research/
site/          the landing page (static, English and Russian), published to GitHub Pages by pages.yml
docs/          user documentation and the README's screenshots (images/, retaken by frontend/scripts/screenshots.mjs)
.github/       CI: docker-build, sidecar (test, install-script, image, publish), pages, release
```

## Design work

[Impeccable](https://impeccable.style/) is installed as a project skill for Claude Code (`.claude/skills/impeccable/`) and pi (`.pi/skills/impeccable/`), with its subagents in `.claude/agents/`. For any UI design, critique or polish work:

- Read [`PRODUCT.md`](PRODUCT.md) first: users, positioning, principles, and the binding constraints (phone-first, English + Russian, the accessibility floor).
- Use `/impeccable <command>` (`critique`, `audit`, `polish`, `layout`, …) for design passes. The frontend skill and `frontend/AGENTS.md` still own architecture and code conventions.
- The engine binary under `scripts/bin/` is gitignored; the skill's launcher downloads it on first use and checks it against `engine-checksums.txt`. Update with `npx impeccable update`.
- [`DESIGN.md`](DESIGN.md) is the visual authority ("The Patch Board"): tokens in its frontmatter, named rules in the body, component snippets in `.impeccable/design.json`. When the CSS tokens in `frontend/src/assets/main.css` change, re-run `/impeccable document` so it doesn't drift.

## Landing page

`site/` has no framework and no dependencies: `index.html` is a template, `en.json` and `ru.json` its text, `board.js` the route board at the top, `build.mjs` writes `site/dist`. A text goes in as `{{key}}`, escaped; only one with a link or tag of its own takes `{{{key}}}`. It loads nothing from other hosts and sets no cookies, and says so in its footer. It states facts about protocols, install commands and the project's status, so a change to those in the README usually belongs here too. A push to `master` that touches it publishes it; a pull request only builds it.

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
| AmneziaWG with a real client | `cd tools/awg-probe && go test ./... && go build -o /tmp/awg-probe .`, then `SHOES_BIN=… AWG_PROBE=/tmp/awg-probe cargo test --test e2e_amneziawg` in `sidecar/` (skips without both) | sidecar / test |
| Shell scripts | `shellcheck deploy/*.sh tools/*.sh` | sidecar / test |
| install.sh | `SHOES_TARBALL=… SIGNALBOX_TARBALL=… deploy/test-install.sh` in a Debian container, as root | sidecar / install-script |
| Hub image | `deploy/test-image.sh` (`CONTAINER=container` for Apple container) | sidecar / image |
| Compose files | `deploy/test-compose.sh` (needs Docker; on macOS see [spec 33](specs/33-docker-compose.md), "How it was checked") | sidecar / image |
| Landing page | `node --test site/*.test.mjs` and `node site/build.mjs` (fails on a text missing from `en.json` or `ru.json`), then look at `site/dist` at 375 px and 1280 px in both languages | pages / build |
| Workflows | `actionlint` | — |

Add or update tests for the code you change, even if nobody asked.

## Conventions

- Conventional commits: `feat:`, `fix:`, `docs:`, `chore:`, `ci:`, optionally scoped (`fix(sidecar): …`).
- Commits and tags must be signed (SSH). Never pass `--no-gpg-sign` or `-c commit.gpgsign=false`. If signing fails, stop and ask.
- Commit with the identity the repo-local git config sets; don't override it.
- Indentation: 2 spaces for Vue, TypeScript, CSS, YAML and shell; rustfmt defaults for Rust.
- Workflows pin each third-party action to a commit hash, with its version in a comment (`uses: actions/checkout@<sha> # v7.0.1`); Dependabot moves both. A value goes into a `run:` script through `env:`, never as `${{ … }}` in the script itself, and an image is signed by the digest the run built.
- Keep docs in step with the code. If a change makes a spec, the README, a page in `docs/`, a skill reference or one of these AGENTS.md files wrong, fix it in the same PR.
- When a hub route or a type it sends or takes changes, regenerate its API document and the panel's types in the same PR: `cd sidecar && UPDATE_HUB_OPENAPI=1 cargo test --lib openapi`, then `cd frontend && npm run gen:hub-types`. Tests on both sides fail while either is stale.
- When `SHOES_VERSION` in `deploy/shoes-pins.env` changes, update `schema/` (schema and fixtures) in the same PR, and regenerate the forms' entry validator (`cd frontend && npm run gen:validator`, which writes `frontend/src/forms/entry-validator.generated.js`). `entry-validator.spec.ts` fails while it's stale.

## Spec-driven workflow

Every roadmap feature has a numbered spec in [`specs/`](specs/) and ships through this pipeline:

1. **Open a tracking issue** that references the spec file. Title: the spec H1 without the `Spec NN —` prefix. Body: the spec's Goal and an acceptance-criteria checklist.
2. **Branch off `master`** as `feat/<spec-filename-without-md>` (spec `18-connections.md` → `feat/18-connections`). Use `fix/…`, `docs/…` or `ci/…` for work that isn't a spec.
3. **Implement** against the spec's "Implementation steps". If reality diverges, update the spec in the same PR.
4. **Open a PR** with `Closes #<issue>` in the body.
5. **After merge,** move the item to "Shipped" in `ROADMAP.md`.

Never commit to `master` directly. GitHub enforces it: a change lands through a pull request, squashed (a rebase on GitHub drops the signatures `master` requires), once `lint-and-typecheck` and `build / build-and-push` pass. The other checks run only for the paths they cover, so they aren't required: look at them before merging. A pushed `v*` tag can't be moved or deleted, and Actions refuses an action that isn't pinned to a commit hash.

## Releases

Push a signed `vX.Y.Z` tag on `master`. The version must match `frontend/package.json` and `sidecar/Cargo.toml` (`tools/check-tag-matches-package.mjs`), and `CHANGELOG.md` must have a `## [X.Y.Z]` section (it becomes the release notes). The version is also the API document's `info.version`, so the bump regenerates `schema/hub-openapi.json` (`cd sidecar && UPDATE_HUB_OPENAPI=1 cargo test --lib openapi`). `release.yml` verifies the tag against the owner's GitHub SSH signing keys. It then builds:

- the panel bundle and the cosign-signed `signalbox-panel` image;
- the musl `signalbox` tarballs, a baked `install.sh`, and the Compose files pinned to the release;
- the hub's cosign-signed `signalbox` image.

To re-run a release for an existing tag, run `gh workflow run release.yml --ref vX.Y.Z -f tag=vX.Y.Z`. It has to run on the tag: the images' version tags and their cosign identity (`…@refs/tags/vX.Y.Z`) come from the ref. Image references must be lowercase (the owner login isn't).

## Security considerations

- **Secrets stay out of the browser in hub mode.** The controller secret lives in `signalbox.toml`. The proxy adds the Bearer header and strips any `token` query parameter from the browser. Don't add routes that echo it.
- **Code from MCP clients runs only in `sandbox.rs`'s child process,** never in the hub's. All it can reach is the methods in `http/mcp/methods.rs`: a new one must mask what it returns, and its `read_only_hint` decides whether `read` and read tokens can call it.
- **Never log or print secrets or passwords.** The one exception is the generated admin password, which `init` and `reset-password` print once by design.
- **The session cookie is `HttpOnly; SameSite=Strict`, scoped to the panel path, and `Secure` over TLS.** A same-origin guard covers mutating requests, and login and password changes are rate-limited per IP. New routes must keep all of these.
- **TLS uses rustls with the `ring` provider only** (no aws-lc). Don't add dependencies that pull in another provider.
- **`install.sh` runs as root and may be piped from curl.** It must stay POSIX `sh`, keep its body inside `main()`, and refuse to take over files it didn't install (it records them in the root-owned `/var/lib/signalbox-installer/installed`).
- **Releases are signed and verified:** tags with SSH, images with cosign. Downloads are checked against pinned SHA-256 sums (`deploy/shoes-pins.env`).
- **Don't commit secrets,** generated configs or local `.env.*.local` files.
