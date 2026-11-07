# Protocol forms, stage 5 (polish) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish M3. Stage 5 fixes everything the real-hub UI/UX test found, extends the coverage test to every kind, reviews the Russian copy, and runs the design pass and the UI/UX test again, so that no major item remains.

**Architecture:** This stage is mostly panel work. The hub changes in two places: the name check's messages, which today call a managed row "panel entry N", and an optional `enabled` field on `entries/check`, so the Disable review can show its impact (Task 3). It adds no routes, kinds or dependencies.

**Tech Stack:** Vue 3.5 + TypeScript, vue-i18n 11, Vitest 5; Rust 1.99.1 for the one hub message. No new npm or cargo dependencies.

**Spec:** [`specs/27-protocol-forms.md`](../../../specs/27-protocol-forms.md). The sections that apply:
- "Stages" item 5;
- "## Stage 5", the source of every fix below;
- the Stage 5 lines of "Acceptance criteria".

Branch: `feat/27-protocol-forms-stage5`. Tracking issue: #70. The PR refers to it rather than closing it: stage 1's real-client check on the test VPS needs the owner.

## Global Constraints

- **Pinned shoes.** Target `v0.3.6` (`deploy/shoes-pins.env`). Check each shoes fact with `git -C ~/VibeProjects/shoes show v0.3.6:<path>`, never master. The pinned binary has to be downloaded from the release and checked against its SHA-256 (see `sidecar/AGENTS.md`).
- **Strings.** Every visible string goes through `t()`, in English and Russian. Hub and shoes messages are shown verbatim. Use the glossary from the stage 4 plan.
- **Phones.** Every form and page must be usable at 375 px, with 44 × 44 px touch targets, labelled inputs and `aria-hidden` SVGs.
- **Bundle.** The lazy areas stay lazy, and `npm run check:bundle` must pass.
- **Secrets.** Nothing secret reaches a log line, the audit log or a revision message. After Task 2 it doesn't reach the review diff either, unless the operator reveals it.
- **Checks.** Each task ends with its checks green:
  - panel: `cd frontend && npm run lint && npm test && npm run build && npm run check:bundle`;
  - sidecar, when it changes: `cd sidecar && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`.
- **Commits.** Conventional, signed, authored `Andrey Yastrebov <ayastrebov@gmail.com>`. End each commit with the attribution trailers. Never bypass signing.
- **Spec in step.** Each task ticks or rewords its Stage 5 items in the spec in the same commit, and says how each item is checked.

## Review Focus

1. **The secret mask in the diff.** One rule decides what is secret: the registry's secret widgets, plus PEM `data`, private keys and pre-shared keys. The mask covers both sides of the diff and every kind. An operator who never reveals a secret never sees it. Covered in Task 2.
2. **Focus return.** After every review dialog, however it closes, focus goes back to the control that opened it, or to the nearest sensible one if that control is gone. Covered in Task 1.
3. **The ACME save gate.** An ACME source can't be saved with known but unaccepted terms. Unknown terms save with a warning. An existing source whose terms are already stored opens without a fetch. Covered in Task 4.

---

### Task 1: Stale rows and focus after review

**Files:**
- Modify: `frontend/src/views/{Routing,Certificates,Global,Exits,Listeners}View.vue`, `frontend/src/composables/useEntriesReview.ts`, `frontend/src/components/config/ReviewDialog.vue` (or wherever it lives), and the locale files, which get a shared stale-row key outside `listeners.*`.
- Test: each view's spec, and `ReviewDialog`'s spec.

- [x] Every entries page shows the changed-row text when `stale.rowChanged` is set. The text moves to a shared key that doesn't say "listener".
- [x] Focus returns to Save, or to the opener the dialog recorded, when a review opened from a form's Save closes by Escape, Cancel or Apply. Record the opener before Save disables itself.
- [x] Write the tests first, one per page for the stale row plus one for the focus return, then implement.
- [x] Commit `fix(panel): stale saves name the row and review dialogs return focus on every page`.

### Task 2: The review diff

**Files:** `ReviewDialog.vue`, the diff component, `useEntriesReview.ts` (`preview`), and a new `frontend/src/forms/secrets.ts` (it says which paths in an entry are secret).

- [x] **Masking:** mask every secret on both sides of the diff, with one Show control for the dialog. The rule reads the registry's secret widgets (`grep -rn widget frontend/src/forms/registry`), PEM `data`, generated private keys and pre-shared keys. Masked lines keep their position, so a changed secret still shows as changed.
- [x] **First change in view:** the diff opens scrolled to the first changed hunk, or with unchanged context folded to a few lines around each hunk (pick one and say why). The change and Apply should be in view at 375 px.
- [x] **Heading:** it names what the diff shows. Fix the "Custom entries" heading that appears for panel rows.
- [x] **Keyboard focus:** the diff box either isn't a tab stop or shows focus when it is one.
- [x] **Tests:** a PEM `data`, a password and a WireGuard private key never appear in the dialog's text until Show is pressed. A changed secret still marks its line as changed. The scroll or fold puts the first hunk in view.
- [x] Commit `feat(panel): the review diff hides secrets and opens on the change`.

### Task 3: Apply feedback, delete in use, the Disable impact

- [x] **Apply result:** after a form apply, the page shows a visible, dismissable status with the revision number and the confirm outcome, as the Config page's wording does. Make it one shared piece used by every entries page.
- [x] **Delete in use:** deleting something in use asks for an explicit second confirmation, such as a checkbox stating it's in use, before Apply is enabled. A refusal keeps the "used by" list, and long absolute paths in shoes' message wrap without overflowing.
- [x] **Disable impact:** the Disable review shows reload or restart, as Add and Save do.
- [x] Write the tests first, then commit `feat(panel): apply results, confirmed deletes of entries in use, impact on disable`.

### Task 4: Certificates

- [x] **The ACME save gate** (Review Focus 3). A paste that hasn't been accepted is never dropped silently. When a directory change clears the acceptance, the form says so.
- [x] **Fetch once:** an existing source with `terms_of_service` opens showing the stored terms. It fetches only on a directory change or a "Check again" button.
- [x] **Staging first:** a new source defaults to Let's Encrypt staging.
- [x] **Help copy:** the help text doesn't use config keys like "certificate_source entry".
- [x] Write the tests first (`CertificatesView.spec.ts`, `AcmeTerms.spec.ts`), then commit `fix(panel): ACME terms must be accepted, are fetched once, and staging is the default`.

### Task 5: Global

- [x] **Number errors:** a value that isn't a number gets the panel's message, in both languages, not ajv's text. Find where ajv's type errors become messages in `frontend/src/forms/validate.ts` and give `integer,null` and the like a proper message for every form, not just the limits.
- [x] **One message for 0:** 0 shows a single message. When a field rule and a schema minimum flag the same value, the field rule wins.
- [x] **Units:** a size range is shown in the unit being typed.
- [x] **Chevron:** the cache card's More options gets its chevron.
- [x] Write the tests first, then commit `fix(panel): limits read in the panel's words and the operator's unit`.

### Task 6: Routing, Listeners, Config

**Files:** the locale files, `RoutingView.vue` and its list, `RuleCard.vue`, the TLS target registry (`frontend/src/forms/registry/server/tls.ts`) and `TargetCard.vue`, `routing-info.ts`, `certificate-info.ts` and `exit-info.ts` (the user labels), `ConfigView.vue`, `useEntriesPage.ts` (drafts), and `sidecar/src/panel_config/names.rs` (the place label).

- [x] **Copy:** rephrase the Reload note without "{name}'s", in both `routing.json` and `certificates.json`. The rule action help names the actions the form offers. The rule-set files help doesn't send the operator to the page they're on. The Russian DNS summary translates "fake IP" by the glossary.
- [x] **DNS Add:** the DNS groups card gets its own Add, which opens the dialog on the DNS type.
- [x] **Match as YAML:** a new or empty Match switched to YAML opens without a flagged `domain_suffix: [""]`.
- [x] **Vision:** it shows only where shoes takes it. Check `vision` at v0.3.6 (`src/config/types/server.rs` ~389, 449, 899) and what it requires of the inner protocol; refused fixtures may already cover it.
- [x] **Unnamed listeners:** in "used by" they're labelled by bind address and protocol, not `inbound-N`.
- [x] **Hub place label:** the name check calls a managed row by its kind's noun and name, for example "the panel's DNS group `x`", using the noun table in `sidecar/src/http/entries.rs`, instead of "panel entry N". Update the sidecar tests and the mock hub.
- [x] **Config links:** the page's manage links cover Listeners, Exits, Routing, Certificates and Global, each shown when its feature is offered and the YAML editor holds rows of that page's kinds.
- [x] **Edited-row drafts:** a draft of an edited row shows in the list after a reload (a marker on the row with Resume and Discard), as a new entry's draft does.
- [x] Write the tests first, then commit `fix: routing, listener and config polish from the UI/UX test`.

### Task 7: Focus rings and the console

- [x] **Focus rings:** text inputs, selects and textareas get the focus ring buttons have (`:focus-visible`), not only a 1 px border, in both themes. Use DESIGN.md's tokens, and re-run `/impeccable document` if the tokens change.
- [x] **Sign-in 401:** the expected 401 from `/auth/me` before sign-in isn't logged as an error. Find who logs it.
- [x] Commit `fix(panel): visible focus on fields; no error for the expected 401 before sign-in`.

### Task 8: The coverage test covers every kind

- [x] **Schema walk:** walk every `$def` reachable from `entry` in `schema/shoes-config.v0.3.6.json`. Every property must be placed by the registry, in both languages, or be listed in one explicit exception list with the reason for each. `clashApiEntry` stays in `main.yaml` (non-goals). Today three describe blocks cover the stages separately, and the defs in none of them get checked, for example `dnsConfig`, `resourceLimits`, `h2mux`, `xhttpLimits` and `tcpSettings`.
- [x] **Fill the gaps:** place whatever the walk finds unplaced, or add it to the exception list with a reason.
- [x] Commit `test(panel): the coverage test walks every kind in the schema`.

### Task 9: Russian copy review

- [x] **Read it all:** go through every `ru/*.json` beside its `en` file. Check the glossary, consistent terms across pages, natural Russian rather than calques, the plural forms, a consistent register (no mixing «ты» and «вы»), and that every placeholder is kept.
- [x] **Fix it:** change what reads badly. List the changes in the commit body.
- [x] Commit `fix(panel): Russian copy review`.

### Task 10: Design pass

- [x] **Run impeccable:** `/impeccable critique` and then `polish` across every page and form: Listeners, Exits, Routing, Certificates, Global, Config, the dialogs, and the dashboard pages too. Use the mock hub at 375, 768 and 1280 px, in en and ru, in both themes.
- [x] **Fix and check:** fix what the pass finds. `impeccable detect` must come back clean over `frontend/src/components` and `frontend/src/views`. Record the pass in the spec's 375 px criterion, as stages 1–4 did.
- [x] Commit `style(panel): stage 5 design pass`.

### Task 11: The UI/UX test again, on the real hub

- [x] **Run it:** use the real hub with the pinned shoes, at 375, 768 and 1280 px, in en and ru and both themes. Cover every page, the Exits page included, and the flows from the 2026-11-07 run. Add TLS-ALPN-01 (check only), and the Reality and QUIC identity pickers.
- [x] **Fix what it finds:** fix every major item and record the minors, either fixed or written into the spec. Tick the Stage 5 criterion for this run.
- [x] Commit any fixes as `fix(panel): …`, one per area.

### Task 12: Docs and the PR

- [x] **Spec:** spec 27 shows stage 5 done and in review. Every Stage 5 criterion is ticked with how it was checked, and anything dropped says why.
- [x] **ROADMAP and AGENTS:** `ROADMAP.md` and `AGENTS.md` say M3 is complete pending this PR.
- [x] **Changelog:** `CHANGELOG.md` gets `[Unreleased]` entries.
- [x] **Other docs:** `frontend/AGENTS.md` and the skill references cover any new shared pieces: the apply status, `secrets.ts`, the stale-row key.
- [x] **Every check:** panel, sidecar with `SHOES_BIN`, shellcheck if it's available, and `cargo tree -i aws-lc-rs`.
- [ ] **PR:** commit `docs: stage 5 of the protocol forms`, push, and open the PR with `Refs #70`, the acceptance table and the checks run.
