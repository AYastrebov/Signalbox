# Stage 1 handoff (delete before the PR merges)

Execution is subagent-driven (superpowers:subagent-driven-development). The SDD workspace under `.superpowers/sdd/` is git-ignored, so this file carries it between hosts. To resume on a new host:

1. `git fetch && git switch feat/27-protocol-forms`.
2. Run the skill's `scripts/sdd-workspace docs/superpowers/plans/2026-11-05-protocol-forms-stage1.md`, then copy the **Ledger** section below to `<workspace>/progress.md` and the **Rules** section to `<workspace>/rules.md`.
3. Resume at the first task without a `Task N: complete` line (Task 3). Regenerate briefs with `scripts/task-brief PLAN N`.

Outside the plan: release 0.3.2 (PR #68 merged) is not tagged, released or deployed, and waits on the user.

## Ledger

Spec: specs/27-protocol-forms.md (reachable). Branch feat/27-protocol-forms, issue #70. Merge base: da1da42 (plan commit 14c5253).

## Pre-flight scan
| Pair / task | Produces vs consumes | Finding |
|---|---|---|
| T1→T2 | ManagedEntry, render_managed | match |
| T1/T4 render.rs | T1 strip_rendered; T4 item spans | disjoint, sequential |
| T2→T3 pipeline.rs run() | T2 renders managed; T3 inserts name check after validate_custom | sequential, ok |
| T2→T4 | ApplyRequest.managed: Option<Vec>, Pipeline::check(custom, managed) | match |
| T2→T10 | Revision.managed in GET config/revisions/{id} | T10 assumes it; carry to T2 dispatch (must serialize `managed`) |
| T4→T6 | GET entries {live, rows: EntryRow} | match with EntriesView |
| T5→T6 | GenerateKind list (7) | match |
| T6→T7 | GenerateKind import into FieldSpec | match |
| T7→T8/T9/T10 | sortKeys, SERVER_PROTOCOLS, FieldProblem paths | match |
| T1 self | tests vs code | ok |
| T2 self | ok |
| T3 self | ok |
| T4 self | `check_reports_shoes_problem` says marker "inside the entry's note-free body" — entries render without comments, so a marker can't live there | Ruling R1 |
| T5 self | x25519-dalek 2 StaticSecret::from([u8;32]) needs no rand_core | ok |
| T6–T8 self | ok |
| T9 self | 375 px overflow test "where reliable; otherwise single-column class" | acceptable as written |
| T10 self | writes sidecar fixtures + sidecar e2e from a panel task | ok, cross-area by design |
| T11 | spec/doc edits; VPS step needs user go-ahead | Step 5 is outside the loop: stop and ask |

Ruling R1: T4's check test puts the fake `# fake: check-fail` marker in the live custom text, and checks an entry against it — entries render without comments — cost if wrong: one test rewritten.
Ruling R2: models — T1,T3,T5,T6,T7,T8,T11 sonnet; T2,T4,T9,T10 opus; reviewers sonnet except T2,T4,T10 opus — T2/T4 carry data-loss risk, T9/T10 UI judgment — cost: more spend on four tasks.
Ruling R3: work in the main checkout on the feature branch (no extra worktree) — nothing else runs in parallel; the user is not editing — cost: none unless the user edits concurrently.
T1: dispatched sonnet, agent a79ea33e96e89f355, BASE 14c5253
T1: DONE_WITH_CONCERNS 7325beb (no separate RED for managed.rs; strip_rendered in pipeline.rs now strips first marker after header + managed lines) — reviewer sonnet ac995bfbe4800f1d9
T1 review: Needs fixes — Important: leading `@` plain (plan-mandated regex); missing RED for managed.rs. ⚠️ render order verified by controller (render.rs:225-236 header, managed, marker, custom); ⚠️ entry_kind key names match schema `entry` description — 4 kinds untested → added to fix round.
Ruling R4: drop `@` (and backtick) from the plain first-character set, amend the plan's regex — YAML reserves `@`/`` ` `` as indicators; the plan was wrong — cost: none (more quoting).
Ruling R5: missing RED for managed.rs accepted, not re-done; the fix round shows RED for the new `@` test — the tests assert exact output, redoing TDD after the fact proves nothing — cost: weaker evidence for the first commit.
T1: minor (deferred): first-marker-anywhere strip on import → Task 2 drift tests must cover a hand-edited marker; round-trip test can't catch YAML 1.1 misreads (prefix asserts do); float edge cases untested.
T1: fix round 1 sent (@, kind tests, empty branch, unreachable `: ` check, spec "who made it")
T1: fix round 1 DONE 589d36e — re-review sonnet a29e352c0e92f698f
T1: fix round 1/5 (5 addressed, 0 open; commits 7325beb..589d36e)
Task 1: complete (commits 14c5253..589d36e, review clean)
T2: BASE 589d36e
T2: dispatched opus ade8028681fa84210
T2: committed e95223a (controller, after 1Password unlock; plan-doc @-regex amendment folded in)
T2: review dispatched opus a30ff5175bb729b69 (589d36e..e95223a)
T2 review: Needs fixes — I1 hash-only `unchanged` drops note-only / disabled-row changes. Minors: no e2e test of managed_items offset; pre-0003 tests hit DEFAULT not upgrade; leak() comment; overwrite literal ordering comment.
Ruling R6: when rendered hash matches but resolved rows differ from live rows, store a new revision and answer `applied` without rewriting/reloading shoes (the file is byte-identical) — spec 27's note edits need a stored revision; nothing restarts for metadata — cost if wrong: a metadata revision that never touched disk, easy to change later.
T2 fix round 1: resumed implementer ade8028681fa84210 (I1 + minor 1 if fake shoes can emit config[n], minor 2 as one real v2→v3 upgrade test replacing the duplicate, minor 3/4 comments)
T2 fix round 1: a787238 (minor 1 replaced by row-side offset test; fake shoes only emits config[0])
T2: re-review dispatched sonnet aaa552e8d0d16f6e0 (e95223a..a787238)
T2 re-review: all addressed, no new breakage. Deferred (final review): offset test covers only 1 managed row and not custom items after it; audit of applies lives in HTTP layer, unverified for rows-only path.
T2: fix round 1/5 (1 Important + 4 minors addressed; commits e95223a..a787238)
Task 2: complete (commits 589d36e..a787238, review clean)
Paused 2026-11-05 at user's request to move hosts. Next: Task 3 (names), BASE a787238, sonnet per R2.

## Rules (given to every implementer)


- **Where:** repo /Users/Andrey.Yastrebov/VibeCode/docker-amneziawg-web-panel, branch `feat/27-protocol-forms` (already checked out). Never switch branches, never push, never open a PR.
- **Read first:** root `AGENTS.md`, plus `sidecar/AGENTS.md` or `frontend/AGENTS.md` for the area you touch. The spec is `specs/27-protocol-forms.md`; M2's pipeline is `specs/26-apply-pipeline.md`. Read only the plan sections your brief points to; never the whole plan.
- **Rust:** `export PATH="/opt/homebrew/opt/rustup/bin:$PATH"` before cargo. Rust 1.99.1, rustls with `ring` only. Add no crate your brief doesn't name.
- **Frontend:** if `frontend/node_modules` is missing, `npm_config_registry=https://registry.npmjs.org/ npx -y npm@11 ci` in `frontend/`.
- **Commits:** conventional messages, signed by the repo's git config (1Password SSH). Never pass `--no-gpg-sign` or `-c commit.gpgsign=false`. If signing fails, stop and report BLOCKED. End every message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **TDD:** write the failing test, run it and keep the failing output for the report, then make it pass.
- **Checks before your final commit:** sidecar: `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`; frontend: `npm run lint && npm test && npm run build && npm run check:bundle`. Run the ones for the areas you touched; fix failures, never skip.
- **No subagents.** Never spawn one, and never a reviewer.
- **Secrets:** never log or print the controller secret or generated private keys.
