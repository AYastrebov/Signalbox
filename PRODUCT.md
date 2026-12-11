# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People who self-host the [shoes](https://github.com/cfal/shoes) multi-protocol proxy on a VPS or home server, and want to watch and steer it from a browser or a phone. The maintainer is the first and primary user today (one shoes instance on a test VPS, run through the `shoes-admin` hub). The panel is published for any shoes operator.

Their job: see at a glance whether the proxy is up and where traffic is going, find a specific connection or listener, switch a selector or test latency, and, as later milestones land, configure shoes itself.

The people an operator shares proxy access with are not users of the panel today. Share links, subscriptions and per-user limits (roadmap milestones M4–M5) will bring them in later.

## Product Purpose

Signalbox is a control panel for shoes. It turns the controller's raw API (connections, traffic, proxies, rules, logs) into views an operator can act on, and later becomes the place to manage shoes: config, users, sharing and multiple hosts (`specs/24-deep-integration.md`).

Success means an operator never has to read the controller's JSON or SSH in to answer "is it working, and where is my traffic going?", and can act on the answer from the same screen.

## Positioning

The only panel built for upstream shoes' own model: listener → rule → group → exit, across many protocols. In hub mode it keeps the controller secret off the browser. It never fakes data shoes doesn't track: no closed-connection history, no per-outbound lifetime counters, no REJECT traffic, no uptime until shoes exposes them.

## Operating Context

- **Two deployments.** Hub mode: `shoes-admin` supervises shoes, serves the panel under a random HTTPS path with cookie sign-in, and proxies the controller. Installed with `deploy/install.sh` (systemd) or Docker Compose. Direct mode: the panel alone, with the browser holding controller URLs and secrets, optionally in a passphrase-encrypted vault.
- **Live data.** Mostly streamed over WebSocket (`/traffic`, `/memory`, `/connections`, `/logs`), plus polled REST (`/proxies`, `/rules`). Views must cope with reconnects, server switches and controllers that restart.
- **Usage scene.** Quick checks from a phone as well as longer sessions at a desk; often over a proxied or flaky connection.

## Capabilities and Constraints

- **Shipped:** dashboard (traffic, instance, route flow, top destinations), Connections (live table, filters, close), Proxies (selector switching, latency tests), Rules (per-listener, live hits), Logs (live tail, level and search), Settings, hub sign-in; English and Russian.
- **Shipped in hub mode:** the checked YAML editor with revisions, protocol forms, share links, API tokens and MCP.
- **Planned, in order:** AmneziaWG servers (spec 32), users (spec 31), sharing, fleet.
- **The owner's shoes build.** Hub mode runs the `panel` release of the owner's fork: upstream master plus a short stack of changes proposed upstream (AmneziaWG and Phobos, per-scope traffic totals). Direct mode works with upstream shoes, so features that need the fork are hub-only or detected.
- **Terminology** follows shoes: listener (inbound), rule, group (Selector / URL test / Load balance), exit (outbound), chain, generation (config reload counter).
- **Current practice, not a commitment:** no UI component or chart libraries; a hand-written CSS design system and SVG charts.

## Brand Commitments

The product name is "Signalbox": the room a railway operator watches the lit board from and sets the routes. The wordmark is lowercase, "signalbox · Panel for shoes". The logo is a semaphore signal with its arm raised over a set of points (`frontend/src/components/common/BrandMark.vue`; the favicon is the signal alone). The repository, the Docker images, the `shoes-admin` binary and the storage keys keep their `shoes-panel` and `shoes-admin` names. No other brand commitments have been made.

## Evidence on Hand

- A real deployment: the maintainer's test VPS in hub mode, running the shoes the hub pins.
- A mock controller (`frontend/src/mock/`) that mirrors upstream routes and status codes, for demos and screenshots.
- Upstream source and captured controller responses (`.claude/skills/shoes-panel/references/clash-api.md`).
- No users, testimonials, benchmarks or adoption numbers exist. Future work must not invent them.

## Product Principles

1. **Show what shoes knows, exactly.** Every number traces to a controller field. Where shoes has no data, say so instead of approximating.
2. **Answer, then act.** Each view answers one operator question and offers the action from the same place (close the connection, switch the selector, open the filtered list).
3. **Secrets stay server-side when they can.** Hub mode is the default story; the browser never sees the controller secret there.
4. **Works where the operator is.** A phone over a bad link is a first-class client, not a degraded one.

## Accessibility & Inclusion

- **Binding:** the accessibility floor in `frontend/AGENTS.md`. Colour is never the only signal; everything is keyboard-reachable with visible focus; touch targets are at least 44 px on mobile; controls are labelled; charts carry text equivalents; reduced motion is respected.
- **Binding:** phone-first operation. Every view is fully usable at 375 px.
- **Binding:** English and Russian (spec 08). Layouts must survive longer strings and a language switch.
