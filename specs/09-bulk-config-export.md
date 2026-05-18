# Spec 09 — Bulk Config Export

**Status:** planned · **Priority:** P1 · **Difficulty:** S

## Goal

A single "Export all" action that downloads every peer's `.conf` (and optionally QR PNG) as a zip. Useful for backups before container upgrades, for onboarding many users at once, and as a quick way to hand off a server to another operator.

Pure client work — uses the existing `/api/v1/peers/:id/config` and `/api/v1/peers/:id/qr` endpoints.

## Non-goals

- Server-side bulk-export endpoint. The frontend can assemble the zip from existing per-peer endpoints.
- Encrypted archives. The downloaded zip is plaintext; operator is responsible for storing it safely.
- Scheduled / automatic backup uploads.

## UX

A primary button on the peers list toolbar (next to the filter chips from [spec 07](07-peers-search-filter.md)): **"Export configs"**. Clicking opens a small dialog:

```
Export configs

Scope     ● All peers (17)
          ○ Current filter (4)
Include   ☑ .conf files
          ☑ QR PNGs
          ☐ Summary README

[Cancel]                       [Export]
```

After confirm:

- A non-blocking progress bar pinned to the top of the page: `Building archive · 7 / 17 peers`.
- On completion, the browser save dialog opens for `awg-<server-name>-<YYYY-MM-DD>.zip`.
- On failure, the toast / error banner explains which peer failed and offers retry.

Cancelable mid-export — aborts in-flight fetches via `AbortController`.

## Archive contents

```
awg-berlin-2026-05-18/
├── README.txt          (optional, when "Summary README" checked)
├── peer_laptop.conf
├── peer_laptop.png
├── peer_phone.conf
├── peer_phone.png
└── …
```

`README.txt` template (plain text, included only if the user opts in):

```
AmneziaWG configs — berlin
Exported: 2026-05-18T10:30:00Z
Server: vpn.example.com:51820
Peers: 17

To import on Amnezia VPN:
  1. Open the AmneziaVPN app
  2. Tap "+", choose "Add from QR code" or "From file"
  3. Scan peer_<name>.png or open peer_<name>.conf
```

Filename sanitization: peer ids/names go through `path-safe(name)` to strip directory separators and reserved chars. Length-cap at 64 chars.

## Architecture

### Composable: `useBulkExport` (`src/composables/useBulkExport.ts`)

Encapsulates the in-flight state and the assembly:

```ts
type ExportOptions = {
  peerIds: string[]
  includeConfig: boolean
  includeQr: boolean
  includeReadme: boolean
}

type ExportState =
  | { status: 'idle' }
  | { status: 'running'; done: number; total: number; abort: () => void }
  | { status: 'success'; downloadedAt: number }
  | { status: 'error'; message: string }

export function useBulkExport() {
  const state = ref<ExportState>({ status: 'idle' })
  async function exportAll(opts: ExportOptions): Promise<void> { /* … */ }
  return { state, exportAll }
}
```

`exportAll` runs:

1. Build a fresh `AbortController`.
2. `state.value = { status: 'running', done: 0, total: opts.peerIds.length, abort: () => controller.abort() }`.
3. Concurrency-limited fetch (`Promise` pool of 4) of `/api/v1/peers/:id/config` and `/api/v1/peers/:id/qr` per opted-in artifact.
4. As each peer finishes, `state.value.done++` (replaces the object so the `ref` is reactive).
5. Add each blob to a `JSZip` instance.
6. Generate the final blob, trigger download via `URL.createObjectURL` + a synthetic `<a download>` click.
7. Free the object URL after a microtask.

### Components

```
src/components/peers/
  PeersExportButton.vue    button + dialog open trigger
  ExportDialog.vue         modal with scope / include checkboxes + progress
  ExportProgressBar.vue    full-width inline progress bar (used during run)
```

The progress bar is portalled into the app-shell layout via `<Teleport to="#app-progress">` so it stays visible across route changes inside the peers section.

### Dependencies

- **`jszip`** (~95 KB gz). Already widely-used, no compromises on browser support. Add as a dev-deferred dynamic import (`const { default: JSZip } = await import('jszip')`) so it doesn't ship to anyone who never clicks "Export".
- **No `file-saver`** — Modern browsers handle the synthetic-anchor pattern natively. Keeping deps minimal.

## Implementation steps

1. **`useBulkExport`** composable (with mock-mode support — the mock server already serves config/QR endpoints).
2. **`PeersExportButton` + `ExportDialog`** with `@vue/test-utils` tests for the dialog interactions.
3. **`ExportProgressBar`** + teleport target in `App.vue`.
4. **Hook into the peers toolbar.**
5. **I18n strings** added (per spec 08).

## Risks & open questions

- **API rate-limiting.** A 200-peer server with both `.conf` and QR enabled means 400 sequential or 100×4-concurrent calls. The container's API handles this fine on local hardware but may strain a small VPS. The composable's concurrency cap (4) and a 5-second jittered timeout per request keeps it polite.
- **Memory pressure with large fleets.** JSZip holds everything in memory until the final blob. A 1000-peer fleet with ~5 KB conf + ~3 KB png per peer ≈ 8 MB. Fine. Above 10000 peers we'd want a streaming zip, but that's not a real scenario for this product.
- **Mobile Safari and large downloads.** Confirmed working for blobs up to ~50 MB. Outside that range users should run the export desktop-side.
- **Sensitive data in the zip.** Every `.conf` contains the peer's `PrivateKey`. The dialog should remind the operator (one short paragraph in the dialog) to store the archive securely.

## Acceptance criteria

- [ ] Button visible on the peers list toolbar.
- [ ] Dialog scope toggle reflects current filter count and total.
- [ ] Progress updates as each peer finishes (no waterfall stall).
- [ ] Cancel button aborts in-flight requests; partial archive is discarded.
- [ ] Downloaded zip opens in stock unzip tools (macOS Archive, Windows Explorer, `unzip`).
- [ ] Filenames are path-safe and don't collide.
- [ ] JSZip is loaded lazily (verify with the network tab — no jszip chunk on the initial page load).
- [ ] All strings translated via spec 08.
