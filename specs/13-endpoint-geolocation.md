# Spec 13 — Endpoint Geolocation

**Status:** planned · **Priority:** P3 · **Difficulty:** S

## Goal

Show country (and city when available) next to each peer's `endpoint` IP. Helps the operator spot roaming peers and unusual connection locations at a glance.

```
endpoint   203.0.113.42:51820   🇳🇱 Amsterdam, NL
```

## Non-goals

- A world map. Flag + label is enough; a Leaflet integration adds complexity for marginal value at this scale.
- Live tracking of endpoint changes over time.
- ASN / ISP attribution.
- Reverse geocoding from precise coordinates. Country/city granularity is fine.

## Approach decision

Three options were considered:

| Option | Pros | Cons |
|---|---|---|
| **A. Bundle MaxMind GeoLite2-Country** (~6 MB mmdb, country only) | Offline, fast, no network call. Country-level only. | Adds 6 MB to the bundle, even unzipped lookups in JS require a wasm reader. |
| **B. Bundle a hand-curated CIDR→country table** (~200 KB) | Tiny. | Stale; maintenance burden; coarse. |
| **C. Public lookup API** (e.g. `ip-api.com`, `ipapi.co`, or self-hosted) | Always fresh, includes city. Tiny client code. | Network call per unique IP; CORS depends on provider; rate-limited; privacy implications (leaks peer IPs to a third party). |

**Chosen: hybrid (C with operator override).** Default to a public API. Aggressively cache results in `localStorage` keyed by IP. Provide a Settings toggle to disable the feature entirely for operators who don't want to leak endpoint IPs to a third party. Document the privacy trade-off in the README.

For operators who want offline: future spec can add option A behind a build flag. Don't ship two integrations in v1.

## Provider

Default: **`https://ipapi.co/<ip>/json/`** (1000 lookups/day free tier, CORS-enabled, returns JSON `{ country_code, country_name, city, region }`).

Configurable via env / Settings to swap to a self-hosted alternative (e.g. an admin running their own MaxMind-backed proxy). The composable accepts a base URL template.

## UX

- Country flag emoji + 2-letter code + (optional) city, next to the endpoint IP on:
  - `PeerCard.vue`
  - `PeerDetailView.vue` (full-width row above the config)
- Missing data renders as just the IP, no broken-looking placeholder.
- Click → opens IP in a copy-to-clipboard mini menu (no external linking).

Disabled state (operator turned it off in Settings or lookup failed): no geo annotation, endpoint just shows the IP.

## Architecture

### Composable: `useEndpointLocation` (`src/composables/useEndpointLocation.ts`)

```ts
type Location = {
  countryCode: string
  countryName: string
  city?: string
  fetchedAt: number
}

export function useEndpointLocation(ip: MaybeRefOrGetter<string | undefined>) {
  // returns { location: Ref<Location | null>, loading: Ref<boolean> }
}
```

Implementation:

- Reactive — re-resolves when the input IP changes (`watch(() => toValue(ip), …)`).
- In-memory `Map<ip, Location>` cache shared across all callers (module-level).
- Backed by `localStorage` cache with a 7-day TTL.
- Skips lookup for private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, IPv6 `fc00::/7`, etc.) — show "Private" instead.
- Skips lookup if the Settings toggle is off (`useSettingsStore.enableGeolocation`).
- One in-flight request per IP — concurrent calls share a single Promise.
- Errors swallowed silently (log to console) — fallback to no annotation.

`MaybeRefOrGetter` keeps the composable adaptable per `vue-skills-bundle:create-adaptable-composable`.

### Components

```
src/components/common/
  EndpointBadge.vue       endpoint IP + flag + label, used by PeerCard + PeerDetailView
```

`EndpointBadge` renders the IP in monospace (existing data style) and inlines the flag/label inline. Click-to-copy on the IP itself.

Flag emoji from 2-letter country code: `String.fromCodePoint(...code.split('').map(c => 0x1F1A5 + c.charCodeAt(0)))` — no asset bundle.

### Settings hook

A new toggle in the Appearance section of Settings (spec 04) labelled "Endpoint geolocation":

```
Endpoint geolocation       [ ] off  [✓] on
Helper: Looks up the country and city for peer endpoints
        using a third-party service. Disable for full privacy.
```

State on `useSettingsStore.enableGeolocation` (default `true`). The composable reads this and short-circuits when off.

### Cache schema

```ts
localStorage['panel.geo.v1'] = JSON.stringify({
  version: 1,
  entries: Record<string, { c: string; n: string; ct?: string; t: number }>,
  // shape is compact to keep the localStorage footprint small
})
```

Eviction:

- On every write, drop entries older than 7 days.
- Cap at 5000 entries; oldest evicted first when over the cap.

## Implementation steps

1. **`useEndpointLocation`** composable + Vitest unit tests (private-range short-circuit, cache hit, dedupe).
2. **`EndpointBadge.vue`** component, replace inline endpoint markup in `PeerCard.vue` and `PeerDetailView.vue`.
3. **Settings toggle** in the Appearance section (spec 04).
4. **README note** documenting the third-party lookup and the off switch.
5. **i18n** for "Private", error states, and the settings copy.

## Risks & open questions

- **Privacy.** Even though endpoints are public IPs, sending them to `ipapi.co` is a third-party leak. The Settings toggle and README disclosure are the mitigation. Operators in sensitive jurisdictions should turn it off (or swap to a self-hosted lookup once that's documented).
- **Rate limit** of 1000 lookups/day on the free tier is generous given 7-day caching, but a panel with thousands of peers and constant endpoint churn could blow through it. The composable surfaces 429 errors as a one-time toast: "Geolocation rate-limited — try again later or self-host."
- **Provider lock-in.** The response schema differs across providers. Encapsulate the parsing in a single function `parseProvider(json): Location` keyed off provider id, so swapping providers is a one-file change.
- **IPv6 endpoints.** Supported by `ipapi.co`. Just pass through.
- **Stale data after a peer moves countries.** 7-day TTL means up to a week of stale display. Acceptable for read-only monitoring. Operators can force-refresh by clearing `localStorage['panel.geo.v1']`.

## Acceptance criteria

- [ ] Public-IP endpoints show flag + country code on peer cards within 2 s of first load.
- [ ] Private-range IPs render as "Private" without a network call.
- [ ] Second visit reads from cache, no network call (verify in devtools).
- [ ] Toggling off in Settings immediately hides annotations everywhere.
- [ ] Cache survives reload; older than 7 days re-fetched.
- [ ] Rate-limit error surfaces a single non-spammy toast.
- [ ] No raw external URLs in components — provider config flows through the composable.
- [ ] All strings translated via spec 08.
