# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

The panel now targets [shoes](https://github.com/AYastrebov/shoes) instead of docker-amneziawg. See `specs/15-shoes-pivot.md`.

### Changed
- **Breaking:** the panel talks to shoes' Clash-compatible controller (`clash_api` block). A server entry is now the controller URL plus the optional `clash_api.secret`. REST calls send `Authorization: Bearer`; WebSocket streams send `?token=`. The docker-amneziawg REST API is no longer supported.
- **Breaking:** the Docker image is renamed to `ghcr.io/<owner>/shoes-panel`, and release archives to `shoes-panel-<version>-dist.{zip,tar.gz}`. The old `docker-amneziawg-web-panel` image gets no further updates.
- New chartreuse-on-black palette, dot-grid background, and a new BrandMark logo and favicon.
- Live data streams are refcounted per stream, reconnect with backoff (1 s up to 30 s), and reconnect to the new server when the active server changes.

### Added
- Dashboard: traffic card with live up/down rate, session totals and a 2-minute chart; instance card (version, controller, memory, open and untracked connections, log level, TUN); active listeners card.
- Mock controller that mirrors shoes' routes, status codes and stream behaviour, for UI work without a shoes instance.
- Settings page with servers, authentication, appearance (theme, date format, byte units) and about sections.

### Removed
- Peers list, peer detail view, peer search/filter toolbar, and the AWG server, tunnel and system-stats cards.
- The `/api/v1/ws/stats` WebSocket client (`useWebSocket`).

## [0.1.0] — 2026-05-19

### Added
- Docker image build with multi-arch support (`linux/amd64`, `linux/arm64`) published to GHCR.
- Runtime configuration via `/config.json` — env vars `PANEL_API_URL`, `PANEL_AUTH_MODE`, `PANEL_BASE_PATH`, and `PANEL_PORT` are applied at container start without rebuilding.
- GitHub Releases automation: pushing a signed `v*.*.*` tag creates a release with bundled `dist/` archives, SHA-256 checksums, cosign signatures, and changelog highlights.
- Healthcheck endpoint in the Docker image.

[unreleased]: https://github.com/AYastrebov/shoes-panel/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/AYastrebov/shoes-panel/releases/tag/v0.1.0
