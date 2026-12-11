# Contributing

Thanks for helping with Signalbox. For anything bigger than a fix, open an issue first, so we agree on the shape before you write it. Security problems go through [SECURITY.md](SECURITY.md), not an issue.

## Set up

**The panel** (Vue 3, TypeScript) runs without a server, on a mock of shoes and the hub that lives in the browser:

```bash
cd frontend
npm install
npm run dev                        # direct mode, http://localhost:5173
VITE_MOCK_HUB=true npm run dev     # hub mode; sign in as admin / admin
VITE_MOCK=false npm run dev        # a real shoes: see docs/direct-mode.md
```

`VITE_MOCK_CONNECTIONS=4000` and `VITE_MOCK_LOG_RATE=50` load the Connections and Logs views.

**The sidecar** (`shoes-admin`, Rust 1.99.1) embeds the built panel, so build that first:

```bash
(cd frontend && npm run build)
cd sidecar
cargo run -- --data-dir /tmp/sa init --config-dir /tmp/sa/etc --shoes-bin /path/to/shoes --listen 127.0.0.1:8443
cargo run -- --data-dir /tmp/sa serve
```

The shoes to use is the release pinned in [`deploy/shoes-pins.env`](deploy/shoes-pins.env).

## Where things are

| Path | What |
|---|---|
| `frontend/` | The panel |
| `sidecar/` | `shoes-admin`: the hub's API, users, the config pipeline, the shoes supervisor |
| `deploy/` | Docker image, Compose files, `install.sh`, systemd unit and their tests |
| `schema/` | The JSON Schema of shoes' config and the hub's OpenAPI document |
| `specs/` | The design of each feature, and notes on how shoes behaves |
| `docs/` | User documentation and the README's images |
| `site/` | The landing page, in English and Russian |

[AGENTS.md](AGENTS.md) and the ones in [`frontend/`](frontend/AGENTS.md) and [`sidecar/`](sidecar/AGENTS.md) are written for coding agents, and are the most complete guide to the code for people too.

## Before you open a pull request

Run the checks for what you touched:

```bash
cd frontend && npm run lint && npm test && npm run build
cd sidecar && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
shellcheck deploy/*.sh tools/*.sh
node site/build.mjs                # fails if a language lacks a text
```

`SHOES_BIN=/path/to/shoes cargo test` also runs the tests that need the real shoes.

- Add or update tests for the code you change.
- Keep the docs, and the changelog's `[Unreleased]` section for what users notice, in step with it.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `chore:`, `ci:`, with a scope if it helps. Please sign them.
- Text in the panel exists in English and Russian. If you don't write one of them, say so and leave the English.
- A change to the interface has to work at 375 px, with a keyboard, and without relying on colour alone.

By contributing you agree that your work is under the [MIT license](LICENSE).

## Screenshots

`frontend/scripts/screenshots.mjs` retakes the README's images from the mock; its first lines say how to run it, and how the landing page's images are made.

## The landing page

`site/` is plain HTML, CSS and JavaScript, with the text in `en.json` and `ru.json`. `node site/build.mjs` writes `site/dist`; look at it with `python3 -m http.server -d site/dist`. A push to `master` publishes it to GitHub Pages.
