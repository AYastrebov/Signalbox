# Spec 20 — Logs

**Status:** implemented · **Priority:** P1 · **Difficulty:** S · **Depends on:** [16-clash-api-client.md](16-clash-api-client.md) · **Supersedes:** [archive/14-container-logs.md](archive/14-container-logs.md)

## Goal

A live tail of shoes' log stream (`/logs`) with a level filter and search. It replaces "ssh in and `journalctl -f`" for everyday debugging. The stream already exists in shoes, and `useLogs(level)` and `parseLogFrame` already exist in the panel. This spec is the view.

## Non-goals

- **Search over history beyond the buffer.** shoes keeps no history: it broadcasts each line to current subscribers (a 1024-line channel; a subscriber that falls behind loses lines silently), and the panel keeps the last 1000 lines it has seen. Anything older is gone.
- **Server-side filtering other than level.** shoes filters by level only; text search happens client-side.
- **Categories.** Upstream messages carry no target or category, so there is nothing to filter on.
- **Download as file.** Small; it can come with i18n polish if asked for.

## UX

```
Logs   [error|warning|INFO|debug|trace]   [search…]   [Pause] [Wrap] [Hide client closes] [Clear]
14:52:01.123  INFO   192.168.1.20:51344 -> github.com:443 via hk-reality < proxy
14:52:02.004  WARN   auto: home-wg probe timed out after 5000ms
```

- **Level** is a segmented control. Changing it opens a new stream with `?level=&format=structured` (each level is its own channel key). shoes sends no backlog, so the buffer starts empty. Default is `info`. Level and search are kept in the URL (`/logs?level=&q=`).
- **Process level.** shoes only emits what its own logger allows: `.shoes-trace` / `.shoes-debug` marker files, then `RUST_LOG`, else `error`. `GET /configs` reports the default directive as `log-level` (`silent` when `RUST_LOG` names targets only, such as `shoes=debug`). It's a default, not a ceiling: a target directive still lets lower lines through. When the selected level is below the default, a note says lines only arrive from targets raised on their own, and how to raise every target. Hints spell the level as `RUST_LOG` parses it (`warn`, not the controller's `warning`). In hub mode shoes inherits shoes-admin's environment, so the hint points at the shoes-admin service. `debug`/`trace` otherwise warn that they are chatty.
- **Rows** show the time (local wall time to the millisecond; UTC with the `iso` date setting), the level as text plus colour, and the message. Upstream messages carry no category or target.
  - IP:port, bracketed IPv6 and hostnames in messages link to Connections search. The link searches for the address alone, since Connections search doesn't match ports.
  - **Client closes.** shoes logs every TCP connection that ends in an I/O error at `error` (`src/tcp/tcp_server.rs`: `<addr> finished with error: <e:?>`), including a client that hangs up without a TLS close_notify or resets. A line whose error kind is `UnexpectedEof`, `ConnectionReset`, `ConnectionAborted` or `BrokenPipe` (`utils/logs.ts` `isClientClose`) keeps shoes' `ERROR` label, but is muted and tagged "Client closed". **Hide client closes** in the toolbar (off by default, not kept in the URL) leaves them out; when that leaves nothing, the list says so.
- **Auto-follow** stays on while scrolled to the bottom. Scrolling up pauses following, and a "Jump to latest (N new)" button appears.
- **Pause** stops rendering new lines but keeps buffering them. **Clear** empties the local buffer; it doesn't affect shoes.
- **Quiet stream:** if nothing arrives for 30 s after the stream opens, say so, with shoes' current level and how to raise it (`RUST_LOG=info`).
- **Mobile:** rows always wrap (time and level above the message). The toolbar stacks instead of using a sheet: levels across the width, then search, then the actions.

## Architecture

```
views/LogsView.vue
components/logs/LogsToolbar.vue, LogRow.vue, LogList.vue (windowed, fixed row height when unwrapped)
composables/useLogTail.ts   useLogs for a level that changes (one subscription per level)
utils/logs.ts               linkify, matchesLog, formatLogTime, level ranks
```

`LogList` reuses `VirtualList` from spec 18 (28 px rows, always windowed) and drives its scroll box for follow-tail; wrapped rows render in normal flow. Log lines carry a `seq` that never repeats across channels or reconnects, so Clear and the unseen count are "everything after seq N". Route `/logs` and a sidebar entry.

## Implementation steps

1. Windowed `LogList` with follow-tail behaviour.
2. Toolbar: level (stream key), search, pause, clear, wrap.
3. Linkify IPs and hosts to `/connections?q=`.
4. Detect a quiet stream and show the hint.
5. Mock: add a burst mode to test follow under load (`VITE_MOCK_LOG_RATE=50`). The mock process logs at `debug`, and caps each subscription at that, as shoes does.

## Acceptance criteria

- [x] A burst of 50 lines/s stays smooth with follow on.
- [x] Switching level starts a fresh buffer.
- [x] Search filters within the selected level.
- [x] A quiet stream gets the `RUST_LOG` hint, not a spinner.

## Verification

- With `VITE_MOCK_LOG_RATE=50` at `debug` (about 50 lines/s) and a full 1000-line buffer, following the tail: 29 rows in the DOM, the view pinned to the newest line, no long tasks over 5 s, and about 1.5 ms of script, 5.7 ms of layout and 4.2 ms of style recalculation per second (headless Chromium, 1280×860).
