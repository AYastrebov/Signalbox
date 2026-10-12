# Archived specs

These specs were written when this panel targeted [docker-amneziawg](https://github.com/AYastrebov/docker-amneziawg). After the pivot to [shoes](https://github.com/AYastrebov/shoes) (see [15-shoes-pivot.md](../15-shoes-pivot.md)) they no longer describe planned work. They're kept because several ideas carry over and are referenced by the new specs:

| Spec | What carries over |
|---|---|
| 06 — Telegram bot | Bot architecture; re-spec against shoes-admin once write endpoints exist |
| 07 — Peers search/filter | URL-persisted filter composable → reused by [18-connections.md](../18-connections.md) |
| 09 — Bulk config export | Superseded by subscription links in [22-inbounds-and-users.md](../22-inbounds-and-users.md) |
| 10 — Traffic charts | uPlot, theme-aware colours → [17-live-dashboard.md](../17-live-dashboard.md) |
| 11 — Health badge | StatusDot + severity model; re-spec for fleet view |
| 12 — Browser notifications | Permission flow; re-spec around reload failures and server down |
| 13 — Endpoint geolocation | Lookup + cache design → connection source/destination flags |
| 14 — Container logs | Virtualized list, level filters, reconnect backoff → [20-logs.md](../20-logs.md) |
