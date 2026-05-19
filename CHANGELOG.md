# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] — 2026-05-19

### Added
- Docker image build with multi-arch support (`linux/amd64`, `linux/arm64`) published to GHCR.
- Runtime configuration via `/config.json` — env vars `PANEL_API_URL`, `PANEL_AUTH_MODE`, `PANEL_BASE_PATH`, and `PANEL_PORT` are applied at container start without rebuilding.
- GitHub Releases automation: pushing a signed `v*.*.*` tag creates a release with bundled `dist/` archives, SHA-256 checksums, cosign signatures, and changelog highlights.
- Healthcheck endpoint in the Docker image.

[unreleased]: https://github.com/AYastrebov/docker-amneziawg-web-panel/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/AYastrebov/docker-amneziawg-web-panel/releases/tag/v0.1.0
