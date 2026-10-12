# Spec 20 — Logs

**Status:** planned · **Priority:** P1 · **Difficulty:** S · **Depends on:** [16-clash-api-client.md](16-clash-api-client.md) · **Supersedes:** [archive/14-container-logs.md](archive/14-container-logs.md)

## Goal

A live tail of shoes' log stream (`/logs`) with level and category filters. It replaces "ssh in and `journalctl -f`" for everyday debugging. The stream already exists in shoes, and `useLogs(level)` and `parseLogFrame` already exist in the panel. This spec is the view.

## Non-goals

- **Search over history beyond the buffer.** shoes keeps a 512-line ring, and the panel keeps the last 1000 lines it has seen. Anything older is gone.
- **Server-side filtering other than level.** shoes filters by level only. Category and text filtering happen client-side.
- **Download as file.** Small; it can come with i18n polish if asked for.

## UX

```
Logs   level: [error|warning|INFO|debug]   category: inbound outbound dns router runtime
       [search…]                                         [Pause] [Clear] [Wrap]
14:52:01.123  INFO   inbound   accepted 192.168.1.20:51344 on vless@0.0.0.0:443
14:52:02.004  WARN   runtime   shoes::main  config reloaded
```

- **Level** is a segmented control. Changing it opens a new stream with `?level=` (each level is its own channel key) and gets a fresh backlog. Default is `info`. `debug` warns that it is chatty.
- **Category chips** toggle client-side. Counts come from the buffer.
- **Rows** show time (from the payload), a level pill (text plus colour), the category, the target in muted text (shown for runtime, or on hover for the rest), and the message.
  - IP:port and hostnames in messages are linkified to Connections search.
- **Auto-follow** stays on while scrolled to the bottom. Scrolling up pauses following, and a "Jump to latest (N new)" button appears.
- **Pause** stops rendering new lines but keeps buffering them. **Clear** empties the local buffer; it doesn't affect shoes.
- **Empty stream:** if the stream closes immediately with no frames, the binary has no log ring (`control-logs` off). Say so: "This shoes build has no log stream. Build with the `clash-api` feature."
- **Mobile:** single-column rows that wrap, with filters in a sheet.

## Architecture

```
views/LogsView.vue
components/logs/LogsToolbar.vue, LogRow.vue, LogList.vue (windowed, fixed row height when unwrapped)
```

Reuse the virtualization helper from spec 18. Add the route `/logs` and a sidebar entry.

## Implementation steps

1. Windowed `LogList` with follow-tail behaviour.
2. Toolbar: level (stream key), categories, search, pause, clear, wrap.
3. Linkify IPs and hosts to `/connections?q=`.
4. Detect the empty stream and show the message.
5. Mock: the backlog already exists; add a burst mode to test follow under load.

## Acceptance criteria

- [ ] A burst of 50 lines/s stays smooth with follow on.
- [ ] Switching level replaces the buffer with the new backlog.
- [ ] Category and search filters combine.
- [ ] A shoes binary without `control-logs` gets the explanatory message, not a spinner.
