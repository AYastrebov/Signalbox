# Spec 37 — Exits and Routing: one page for each thing

**Status:** both stages built, released in 0.4.4; not yet checked in Safari or with a screen reader · **Issue:** [#226](https://github.com/AYastrebov/Signalbox/issues/226) · **Priority:** P2 · **Difficulty:** L, in two stages · **Depends on:** [27](27-protocol-forms.md), [28](28-shoes-0.3.7.md), [35](35-simpler-flows.md) (all merged). Changes the panel only: no hub route, no type and no shoes change.

"Measured" below means: on 2026-12-16, the panel at 83482cd against the mock hub in Chromium at 1360 px and 390 px, or shoes `panel-0.3.8-5` (a macOS build) with a config written for the question. Paths in shoes are under `src/` at that tag.

## Goal

An exit is in one place: what it is, whether it works, what goes through it, and the buttons that change it. So is the routing: where each listener's traffic goes, which rule sent it there, and the group that rule is in. Nobody has to know that one page shows shoes' controller and another its config file.

## Where it stands

The panel has two pages for each, because the data comes from two places:

| | Live, from the controller (Activity) | From the config, hub only (Advanced) |
|---|---|---|
| Where traffic leaves | **Proxies**: groups, members, latency, traffic, the selector's switch | **Exits**: client groups, with Add, Edit, Disable, Delete |
| What decides it | **Rules**: each listener's rules with live hits | **Routing**: rule groups, rule-set groups, DNS groups |

| # | Problem | How it was found |
|---|---|---|
| 1 | **The same group is on two pages under two names.** Proxies calls it "Load balance", Exits "Round robin". Neither page has everything: Proxies can't say what server a member is, Exits can't switch or test it. | `GroupCard.vue`, `exits.type.*` |
| 2 | **One exit shows as two.** Add exit makes a group of one server, since rules can name only groups. Proxies shows the group with its one member, and the member again under Exits. | Measured: `unused` with `all: ["se"]`, and `se` |
| 3 | **Every member shows at least twice.** Each is in its group and again in the list below; a chain has a section of its own as well. The demo's three groups, two chains, four servers and This server take 19 rows and cards, 2,321 px on a phone. | Measured |
| 4 | **A server without a name is `client-5-2`**, its place in the file. The config has its protocol and address. | Measured |
| 5 | **Rules repeats a listener's rules for every layer.** shoes lists them for the listener, then again for each TLS name and each WebSocket path under it. One listener with three rules and one of a target's own shows 13. | Measured; `control/rules.rs`, `project_target` |
| 6 | **And the copies look idle.** A connection through a TLS name counted on the listener's own row. The copy for that name, where one would look, showed nothing. | Measured |
| 7 | **Rules can't say where a rule comes from, or change it.** Ten listeners on one rule group are ten copies of it, with no mention of the group. The numbers run on from one listener to the next. | `RulesView.vue` |
| 8 | **Links stop at the page.** "Used by listener reality" opens Listeners, not reality. On Exits, "rule group via-nl" isn't a link at all. | `useLink` in both views |
| 9 | **Small things:** no way to test everything at once; an exit never tested shows a bare dash; nothing says that a group is unused; Add rule group offers a DNS group; every row says Panel. | The review of every section, December 2026 |

One more number decides how this is built. Opening Proxies downloads 11 KB, and Exits 362 KB: the forms, their validator and the YAML editor come with the page (gzip, beyond what every page loads). The one thing people do on these pages in a hurry is to switch or test an exit.

## Non-goals

- **Certificates, Global and Config.** They show one thing each already.
- **Editing in direct mode.** There the panel has the controller only, so both pages are read-only but for switching and testing, as Proxies and Rules are.
- **New forms, protocols or hub routes.** The forms open from a merged page as they are.
- **Traffic history per exit or per rule.** shoes counts neither; what shows is open connections now, as today.

## Anti-goals

- **No control is lost.** Every action and every fact on the four pages has a place on the two, or is named in this spec as going.
- **No guess about a rule's origin.** Where the config and the running rules don't match, the page shows the live rule and no group.
- **Never a false "not used".** It shows only when every place that can name the entry has been looked at, from all three sources.
- **The live part waits for nothing.** It shows before the config has loaded, and still shows when that fails.
- **No old link breaks.** `/proxies` and `/rules` lead to the new pages, with their `#proxy-…` anchors.

## Names and places

| Page | Address | In direct mode | Old address |
|---|---|---|---|
| **Exits** | `/exits` | live only | `/proxies` redirects, keeping the hash |
| **Routing** | `/routing` | each listener's rules only | `/rules` redirects |

Both stand in **Activity**, where Proxies and Rules are: Connections, Exits, Routing, Logs. **Advanced** keeps Certificates, Global and Config. That's 11 destinations from 13, and the phone's bar stays as it is. In direct mode the flat list has Exits and Routing in place of Proxies and Rules.

The routes lose their `feature`: without `forms-exits` or `forms-routing` (direct mode, an older hub) the page is its live part.

"Proxies" goes as a word. A group that takes its members in turn is **Round robin** everywhere, as in the config.

## Stage 1: Exits

### The list

One list, in this order:

1. **This server**: traffic that leaves straight from here, with the listeners that use it.
2. **Every exit**, in the config's order. One defined in the YAML editor or `main.yaml` says so; the panel's own says nothing.
3. **Servers written into a rule**: those a listener names directly and no group holds. They're live only, with a link to the listener.

| An exit that is | Shows as |
|---|---|
| one server | one line: its name, protocol and address, latency, traffic now |
| a round robin, URL test or selector | its name, type and traffic now; its members under it |

A member's line has its name (or protocol and address when it has none), its protocol, latency, share of the group's traffic, and Test. The member in use is marked there. A selector's members are the switch, as now. A chain is a member with its hops on the line, so the Chains section goes. A member that is an exit itself links to its row.

The buttons stand at the right on a wide screen, as on Listeners: **Test**, **Edit**, **More**. A row that isn't used by anything says so; "Used by" is links (below).

**Test all** in the card's header tests every server and chain once, on the address in Settings, through the limit of 8 at a time there is now. A URL test is also tested on its own address, as its Test does, and a group inside another is tested as that member. "Not tested" stands where the dash was.

**Going:** the **Show built-in exits** switch. **This server** already gathers `DIRECT` and every listener's default route, and "Blocked" is not a way out.

A selector says whether its choice survives a restart, from the config: "Kept after a restart", or "Forgotten when shoes restarts", with a link to the setting on Global. Direct mode keeps today's sentence.

### Putting the two sources together

- A group joins its entry by name: shoes allows each name once.
- A member joins by position. shoes keeps the order (measured), and it is the only way to tell what `client-5-2` is. The number is the entry's place after shoes sorts the file: the PEMs, one for each certificate path that no PEM has, everything else in order, the client groups, the listeners (`convert_cert_paths`, `config/pem.rs`; measured). `entryPositions` counts the same way. If the counts differ, the members show by their live names alone.
- A disabled exit isn't in shoes: its row has no live part and no Test.
- A group the controller has and the config doesn't (an apply under way, a file changed by hand) shows as live only.
- With the controller down, the rows stay, without latency or traffic. The line above every page already says that shoes has stopped.

### Loading

The list, the live part and the row's data load with the page. `EntryForm`, the validator and the YAML editor load when a form, the Add dialog or a review opens, and are fetched ahead once the page is idle. `check:bundle` fails when one of them is in the static closure of either route. Direct mode never asks for them.

## Stage 2: Routing

Three cards. Direct mode has the first only.

### Listeners: where their traffic goes

One line for each listener, closed:

> **reality** · rule group main · 14 open · 2.1 MiB/s · **Change**

The middle is the listener's routing in the form's words: This server, Blocked, through an exit or a chain, a rule group, or "3 rules of its own". One rule for everything says where it leads, however it's written, and a listener whose targets have rules of their own adds how many do. One turned off says "Disabled", and one the config has and shoes doesn't run "Not running". **Change** opens the listener's form, whose short version has the routing. Opening the line shows its rules in the order they match, numbered from 1, in words, each with its target and its hits. A target is a chip without its kind: This server and Blocked say so themselves, and the rest are exits. A rule from a group is under the group's name, linked to it.

**Each rule shows once.** The copies shoes lists for the layers under a listener (`shoes.inherited`) fold into the rule they copy, and their hits add up. A target with rules of its own is a part of its own, "For own.example.com".

The search stays, over conditions, targets, listeners and groups. It opens the lines that match.

In direct mode there is no config to name the routing, so a line with one rule shows its target, and one with more the number of rules.

### Rule groups and DNS groups

The cards are today's, with three changes:

- A rule group opens to its rules, in words, with their hits from every listener together. This is the answer to "does this rule do anything".
- "Used by" is links, and an unused group says so.
- Each card's Add offers its own kinds: **Add rule group** has rules and rule-set files, **Add DNS group** has DNS.

While the config can't be read, the page is the Listeners card alone: "No rule groups yet" would be a guess. The listeners then show as in direct mode. With shoes down, or its rules unread, they show the rules as the config has them, without traffic.

A group's rules have hits only where they can all be told: the group is in use, and every listener that has it was traced.

### Tracing a rule to its group

shoes' rules carry the listener and the layer, not the group. They can be traced all the same: shoes puts a group's rules in place of its name, one for one and in order (`ConfigSelection::replace`; measured, with a group alone and after a rule of the listener's own). So the panel writes out the listener's `rules` the same way, built-in groups included, and compares the two lists: the same length, and every target the same. If they agree, each live rule has its group and its number there. If they don't, the listener's rules show without groups, and it says that what runs isn't what the config has.

The conditions aren't compared: shoes prints each in one form, whichever of several the file has. The panel writes a rule out in that form (`ruleExpression`, checked against what shoes printed for each), since a group's rules show from the config, and their hits are counted by what runs.

A listener shared with users is already folded into one (`rulesOnce`); it's traced from the entry as written.

## Links that arrive

An entries page takes `?edit=<row id>` and opens that row's form, as its Edit button does, drafts included. The address then goes back to the plain one, so a reload or Back doesn't open it again. An id that's gone shows the list.

"Used by", **Change** and a rule's group use it, on Listeners, Exits, Routing and Certificates. An entry from the YAML editor still leads to Config, and one from `main.yaml` isn't a link.

## Stages

| Stage | What | PR |
|---|---|---|
| 1 | Exits takes in Proxies; `?edit=`; forms that load late | [#227](https://github.com/AYastrebov/Signalbox/pull/227) |
| 2 | Routing takes in Rules; rules traced to their groups | [#228](https://github.com/AYastrebov/Signalbox/pull/228) |

Each shipped on its own.

## Acceptance criteria

- [x] A one-server exit is one row, and no server is listed outside the group that holds it.
- [x] Switching a selector, testing a member, a group and everything, and every action on today's Exits page work from the one page.
- [x] Neither route loads the forms, the validator or the YAML editor before a form, an Add dialog or a review opens. `check:bundle` holds it.
- [x] The listener in problem 5 shows four rules: its three, and one for the target that has its own.
- [x] Each live rule of a listener that uses a rule group names the group, checked against real shoes: a group alone, after rules of the listener's own, and under TLS and WebSocket.
- [x] When the running rules and the config disagree, no group is named.
- [x] An exit, a rule group or a DNS group that only the global DNS, a DNS server, a download or another group uses doesn't say "Not used".
- [x] "Used by listener reality" opens reality's form. Back returns to the page it came from.
- [x] `/proxies#proxy-auto` lands on `auto` on Exits, and `/rules` on Routing.
- [x] Direct mode with upstream shoes shows both pages, with no button that needs the hub.
- [x] With the controller down, Exits lists the config's exits. With `GET entries` failing, it lists the live ones and says what failed.
- [x] Everything works at 375 px in English and Russian, with 44 px targets and by keyboard.

## Implementation steps

### Stage 1

1. The mock: in hub mode the controller's groups, members and rules come from the hub's applied entries. Today the two know nothing of each other, so the demo's `auto` picks a member it doesn't have, and a merged page couldn't be seen or tested.
2. `components/exits/exit-rows.ts`: the two sources joined into rows, a pure function with its tests (one server, several, unnamed, a chain, disabled, live only, counts that differ).
3. `useEntriesPage` and the views: the form pane, the Add dialog and the review behind dynamic imports, with focus landing where it does now. The check in `check-bundle.mjs`.
4. `ExitsView.vue` on those rows, from `GroupCard`, `MemberRow`, `ExitCard` and `ExitRow`; Test all in `useProxies`. `ProxiesView.vue` goes.
5. `?edit=` in `useEntriesPage`, and one `useLink` in place of the three.
6. The router, the sidebar, `RuleTargetChip`, the texts in both languages.
7. `docs/guide.md`, README, the landing page if it names the page, the skill's references, `frontend/AGENTS.md`, the pictures.

### Stage 2

1. `utils/rule-origin.ts`: a listener's rules written out, compared with the live ones. Tests on answers captured from real shoes.
2. `utils/rules.ts`: the inherited copies folded, the numbers from 1, the parts for targets.
3. `RoutingView.vue`: the Listeners card and the hits in rule groups; `AddRoutingDialog` by card. `RulesView.vue` goes.
4. The router, the sidebar, the texts, the docs, as in stage 1.

## Decisions

As proposed, on 2026-12-16.

| # | Question | Decision |
|---|---|---|
| 1 | What are the pages called | **Exits and Routing**, in direct mode too. "Proxies" is the controller's word, and on this panel everything is a proxy |
| 2 | Where do they stand | **In Activity**, where Proxies and Rules are now. Switching an exit is an everyday thing, and it would be behind Advanced otherwise. The other choice is beside Listeners and Users, but the phone's bar has no room for two more |
| 3 | What comes first on Routing | **The listeners**, a line each. "Where does this traffic go" is asked more often than a group is edited. The other choice is the groups first, as the page is now |
| 4 | Do DNS groups stay on Routing | **Yes.** A page of their own would undo half of the merge for something most servers have one of |
| 5 | Does **Show built-in exits** go | **Yes.** What it shows is in This server, under names only shoes uses |

## Later, not in this spec

- **The group's name from shoes itself.** A `group` beside `scope` in `/rules` would replace the tracing. It's a small change and useful upstream, but direct mode runs shoes that don't have it, so the panel would need both.
- **The same late loading for Listeners, Certificates and Global**, which bring the forms with the page too.
- **Adding a rule from a connection**: "send this site through nl".
