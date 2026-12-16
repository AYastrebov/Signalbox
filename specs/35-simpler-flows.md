# Spec 35 — Shorter paths to a listener and to access

**Status:** shipped in three stages, released in 0.4.3 (#202, #203, #204; tracking issue #200). Open: a pass with a screen reader · **Priority:** P1 · **Difficulty:** L, in three stages · **Depends on:** [27](27-protocol-forms.md), [29](29-share-links.md), [31](31-users.md), [32](32-amneziawg.md) (all merged). Changes the panel only: no hub route and no type changes.

"Measured" below means: on 2026-12-14, the panel at d9ad897 against the mock hub, in Chromium at 1360 px and 390 px, English. The review that led here is the `/impeccable critique` of the same day (26 of 40 on Nielsen's heuristics); its first fixes, the navigation and the names, are in #199.

## Goal

Someone who has just installed Signalbox adds their first listener and hands a working QR code to another person, from a phone, without reading the docs and without meeting a word they don't know. Everything shoes can do stays one click away.

## Where it stands

The panel is clear where it watches (Dashboard, Connections) and heavy where it changes things, because the forms mirror shoes' config. The two jobs every operator does first are the longest:

| # | Problem | Measured |
|---|---|---|
| 1 | **The start dialog offers 27 starts in one list.** Nine presets, an import, 16 empty protocol forms and a TUN device are radio buttons with no word on which to choose, followed by a routing question that has one answer on a new server. | `AddListenerDialog.vue` |
| 2 | **A preset doesn't shorten the form.** VLESS + Reality opens every field of the schema: 2,500 px on a phone, about 25 terms (TLS targets, short IDs, Vision, transport), though only the name, the port and the site to imitate are the operator's to decide. | `EntryForm.vue` with a preset's entry |
| 3 | **The review opens on YAML.** The first thing after Save is a diff of `panel.shoes.yaml`. What applying does to connections is below it. | `ReviewDialog.vue` |
| 4 | **It ends without the thing they came for.** "Applied revision 7. shoes confirmed it." The link is in the row's More menu. | `EntryApplyStatus.vue` |
| 5 | **The Users page can't start.** With nothing shared it says to go to Listeners, open a More menu and choose Share with users. | `users.start` |
| 6 | **Sharing asks before it explains.** The dialog is 138 words, with up to four choices (a path or a port each, a port range, converting clients, keeping connections) before the one button. | `ListenerUsersDialog.vue` |
| 7 | **A user's row has a button per listener.** Three shared listeners make three tinted buttons on every row, and a new user's link stops opening by itself. | `UserRow.vue`, `shown` |

Counted: the first listener takes 8 clicks and 5 decisions; the first person given access, from a phone, about 14 steps.

## Non-goals

- **One link per user that updates itself** (a subscription, a page of their own). That's the Sharing milestone in the [roadmap](../ROADMAP.md); this spec only shortens the way to what exists.
- **New protocols, presets or hub routes.**
- **A wizard.** No steps with Back and Next: the start dialog, a form and a review stay what they are, each shorter.
- **Editing gets the short form.** *It did later: see [After the stages](#after-the-stages).*

## Anti-goals

- **Nothing is taken away.** Every field, protocol and choice there is today stays reachable from the same place, behind one disclosure at most.
- **Nothing is hidden that needs attention.** A field with a problem, or one shoes will refuse, is never inside a closed disclosure: it opens.
- **The review never applies unseen.** The diff is one click away and the summary says in words everything the diff's impact line says now.
- **No recommendation the project can't stand behind.** A hint says what a protocol needs and what it's for, not that it's the best or can't be detected.

## Stage 1: adding a listener

### The start dialog

Four presets first, each with one line under its name:

| Preset | Hint |
|---|---|
| VLESS + Reality + Vision | Looks like ordinary HTTPS to another site. Needs no domain and no certificate. |
| AmneziaWG | A VPN for phones and routers, with a QR code per device. Needs no domain. |
| Hysteria2 | Fast on poor connections, over UDP. Needs a certificate. |
| Shadowsocks 2022 | Simple and light. Needs no certificate. |

Below them, one disclosure, **More protocols**, closed. It holds what the dialog lists today, under the headings it has: the other presets (TUIC v5, Trojan + TLS, AnyTLS, SOCKS5, HTTP), an existing WireGuard or AmneziaWG server, the empty forms, a TUN device. Choosing something inside keeps it open.

**Routing** is asked only when there's something to choose: a policy rule group or an exit exists. Then it's the list it is today, with everything direct first. Otherwise the listener is direct and nothing is asked.

The dialog on a new server is then four choices and a button.

### The short form

A preset declares what the operator has to decide (`Preset.quick`, a list of quick fields). An entry that came from a preset and hasn't been applied opens in the short form:

| Preset | Fields |
|---|---|
| All | **Name**; **Port** (the address stays `0.0.0.0`) |
| VLESS + Reality + Vision | **Site to imitate**: one host name, which becomes the Reality target's server name and its `dest` on port 443. The preset's note sits under it as its help |
| Hysteria2, TUIC v5, Trojan + TLS, AnyTLS | **Certificate**: the identity picker the full form has |
| AmneziaWG | **First device**: the client shoes won't start the listener without, as the full form's Clients section asks for it |
| Shadowsocks 2022, SOCKS5, HTTP | nothing more |

Generated keys, IDs and passwords aren't shown: they're made already, and the link carries them.

Under the fields, **All settings** switches to the full form with the same values, and **Fewer settings** switches back. Both forms edit one entry, so nothing is lost either way. The choice lasts while the form is open: a draft resumed later holds the entry only, and opens in the full form.

The short form never hides a problem: the form's rules run on the whole entry as now, and a problem on a field the short form doesn't show opens the full form, where it's flagged. The same goes for an entry the full form gave another shape (a port range, a second Reality target, another protocol): it has no short form to go back to. The port is checked here (1 to 65535), since the rules take any address and shoes would refuse it only at the check.

An empty protocol form, an import and a TUN device open in the full form.

## Stage 2: the review and what follows

### Summary first

On the pages that edit entries (Listeners, Exits, Routing, Certificates, Global), the review shows, in this order:

1. The title it has ("Add vless-reality").
2. **What changes**, in words, from the change itself:
   - a new listener: what it is and where ("VLESS · Reality · Vision, listening on 0.0.0.0:20050."), under a title that has its name;
   - changed: the settings that differ, by the labels the form gives them, five at most and then "and 3 more settings". A secret is named, never shown: the summary is made from where two entries differ, and reads no value;
   - anything else (deleted, enabled, disabled, moved, adopted, a new entry on another page): the title says it, and there is no sentence.
3. **What applying does**: the impact sentences as they are now (reload or restart, the listeners whose connections drop, a download), and the warnings about entries in use, with their checkbox.
4. **Show changes**, a disclosure, closed on every open: the diff with **Show secrets**, and the optional message for History. The diff and its editor load when it's opened.
5. Cancel and Apply.

A refusal takes the place of all of this, as it did: shoes' message and its problems, with the warnings about entries in use kept beside it.

The Config page and History keep the review as it is: there the diff is the change. So do a restore, a diff of two revisions and Reload shoes.

### After applying a new listener

When the change applied was a new listener, the status line under the page title says what runs and offers the next step:

- "vless-reality is running on 0.0.0.0:20050." with **Show link and QR code…** (when the hub makes links and the listener has one) and **Share with users…** (when the hub has users and the listener can be shared);
- for a WireGuard or AmneziaWG listener, **Configs and QR codes** in place of the link, which opens Clients, where the client just made is listed.

The buttons are the row's own actions, so they do what the row's menu does, and focus comes back to the button. They go with the line: Dismiss, the next review or form, or leaving the page. On a phone they take a row of their own under the sentence.

Other changes keep "Applied revision N. shoes confirmed it.", and so does a new listener whose apply shoes didn't confirm or refused.

## Stage 3: access

### Sharing from the Users page

The Users page has a line above the list, **Shared listeners**: each shared listener by name, opening the dialog that manages its sharing, and **Share a listener…**, which lists the listeners that can be shared (name and protocol) and opens the same dialog the Listeners page does. With nothing shared, that list is the page's start, in place of the directions to another page; with no listener to share, it says so and links to Listeners.

The sharing logic is `composables/useListenerSharing.ts`, which both pages use. Without `forms-listeners` the line shows the names only, and the page doesn't read the entries.

Focus: after sharing, the button that opened the dialog is gone, so focus goes to **Share a listener…**, or to the line's heading when nothing is left to share. Cancelled, the list stays open and focus returns to the listener asked about.

### The sharing dialog

One sentence, one warning when it applies, the ports to open, one button:

- "Everyone on the Users page gets their own link to this listener. You can turn one person off, or end their access on a day, without affecting the others." (a config, for WireGuard and AmneziaWG)
- When the listener's own credential stops working while shared: "The links you've already given out for it stop working."
- When each user gets a port: "Each person gets a port from 20000–20099. Open them for TCP in the server's firewall." This one stays in view, since a closed firewall is why a first link fails.
- **Share**.

Everything else is under **More options**, closed, with the defaults there were: how users connect (a path each where the listener can, otherwise a port each), the port range, the note about QUIC, making its clients users, keeping connections for a day. A range that can't be sent opens it, and so does a refusal from the hub when users get ports.

Target: 60 words or fewer before More options, in English. *Measured: 53 for a listener whose users get ports, the longest case (42 in Russian).*

### One button per user

A user's row has one tinted button, **Send access**, however many listeners are shared. It opens the dialog that shows one listener's QR code and link or config, with the person's listeners as a row of buttons above the server address when there are several:

- it opens on the first of their listeners that runs; the others are one click away, and the address typed is kept between them;
- a listener that isn't running is listed as "(not running)" and can't be chosen;
- with one listener there is nothing to switch, and the dialog is as it was.

The button is unavailable for a disabled user and when none of their listeners runs, as the per-listener buttons were.

After **Add user**, this dialog opens for the new person, whatever the number of listeners.

This is the dialog `ShareDialog` already was, with `choices`, not a new `AccessDialog`: one address field serves every listener, where a dialog of several codes would ask for it in each.

### The single link says what it is

**Show link and QR code…** on a listener's row stays, for a server only its owner uses. With users on, and for a listener that can be shared, its dialog adds one line: "This is the listener's own password: everyone who has it connects as the same client. To give people access you can take back, share the listener with users."

## Stages

| Stage | What | PR |
|---|---|---|
| 1 | The start dialog and the short form | #202 |
| 2 | Summary-first review, and the next step after a new listener | #203 |
| 3 | Sharing from the Users page, the shorter dialog, one button per user | #204 |

Each shipped on its own, and none needed a change to the hub.

### After the stages

A look at every section of the panel with real use in mind (December 2026) changed two things here:

- **An existing listener opens in the short form too.** Its fields are read off the entry (`quickFor`), not off a guess at the preset it came from: the name and the port, the site or the certificate when it has exactly one, and the routing, which people change most. What the form doesn't show it names ("Also set: Private key, Short IDs, Vision, User ID."), five at most and never a value (`besides`). One on several addresses, a port range or a Unix socket has no short form, and one with a draft opens in full, since the draft may have changed a field the short form doesn't show. *Measured at 1,360 px: a VLESS + Reality listener's form is 739 px tall, from 2,370.*
- **The rows have their buttons in view.** A listener's link and its sharing were in the More menu; they are buttons on its row (`ListenerRow`), and the source tag is only on rows that aren't the panel's. A user's row says why **Send access** is unavailable, and marks the last week of someone's access.

A save with nothing changed makes no review on any entries page: the form closes, and the status line says so.

## Acceptance criteria

- [x] A new server's start dialog shows four presets with hints and one closed disclosure; routing isn't asked there.
- [x] Every start the dialog has today is still in it, under the `data-test` it had.
- [x] From the Listeners page, a VLESS + Reality listener with the defaults takes four clicks to apply (Add listener, Continue, Save, Apply), and its form fits 900 px of height at 375 px wide. *Measured: 608 px in English and 709 px in Russian, from about 2,800 px.*
- [x] The short form of every preset produces the entry the preset's fixture has (`sidecar/tests/fixtures/presets/`), but for the fields it shows.
- [x] A problem on a field outside the short form opens the full form with that field flagged.
- [x] On the entries pages the review shows no YAML until **Show changes** is opened; the Config page's and History's reviews are unchanged. *Measured at 375 px: the review of a new VLESS + Reality listener is 358 px tall and 27 words (336 px in Russian), with no scrolling.*
- [x] The summary of a changed entry never shows a secret's value.
- [x] After a new listener applies, its link and QR code are one click from the status line.
- [x] A listener can be shared with users without leaving the Users page.
- [x] The sharing dialog is 60 words or fewer before More options, and shares with one click when the defaults are right. *Measured: 53 words.*
- [x] A user's row has one access button with one, two or five shared listeners.
- [ ] Everything works at 375 px in English and Russian, with 44 px targets, by keyboard, and with a screen reader's names for the new disclosures and dialogs. *Checked in a browser at 375 px in both languages (360 px for the status line): targets, no sideways scroll, where focus goes. Not yet: a pass with a screen reader.*
- [x] `docs/guide.md`, the README's screenshots and the frontend skill's references describe the new flows.

## Implementation steps

### Stage 1

1. `forms/registry/types.ts`: `Preset.hintKey`, `Preset.recommended` and `Preset.quick`, a list of `QuickField`. `forms/presets.ts`: the four recommended presets, their hints, and what each preset's short form asks. `forms/quick.ts` reads and writes those on the entry (the Reality one renames the target and its `dest` together).
2. `AddListenerDialog.vue`: the recommended list, the **More protocols** disclosure, routing only when there is something to choose. It hands the form the preset's `quick`.
3. `components/forms/QuickFields.vue`, inside `EntryForm` (`quick`, `v-model:full`): name, port and the preset's quick fields, with the widgets the full form uses (`SchemaField`, `FieldShell`, `IdentityChoice`, `WireguardPeers`). `ListenersView` holds `full` for the entry that's open.
4. Rules run on the whole entry in both; a problem no field of the short form claims switches to the full form.
5. Texts in English and Russian; tests for the dialog, the quick fields of each preset against its fixture, the switch both ways, and the problem that opens the full form.

### Stage 2

1. `forms/change-summary.ts`: what an added entry is, and which settings differ between two entries, by form label; secrets by name only.
2. `ReviewDialog.vue`: a `summary` prop, and with `file="panel"` and `mode="apply"` the diff and the message sit in a closed disclosure. `useEntriesReview` makes the summary when a form is saved; the Config page and History pass none.
3. `EntryApplyStatus.vue`: a `message` in place of the revision line and a slot for actions. `useEntriesReview` returns `added`, the kind of a new entry whose apply worked, and `ListenersView` offers the next step from it.
4. Tests for the summary (each kind of change, a secret, more than five settings), the disclosure, the actions.

### Stage 3

1. `composables/useListenerSharing.ts` from `ListenersView`'s `applySharing` and what it needs; both pages use it.
2. `UsersView.vue`: the **Shared listeners** line and the start. `ListenerUsersDialog.vue`: the short text and **More options**.
3. `ShareDialog.vue`: `choices` and `choose`, a user's listeners to switch between; `UserRow.vue`: one button; it opens after **Add user**.
4. `ShareDialog.vue`: the line about the listener's own password (`ownNote`).
5. `docs/guide.md`, the screenshots, the skill's references; tests for each.

## Decisions to make

| # | Question | Proposed |
|---|---|---|
| 1 | Which presets are recommended | The four above: one that needs nothing, one VPN, one over UDP, one simple. Trojan and TUIC need a certificate and add nothing a newcomer would choose them for |
| 2 | Does editing get the short form | No, at first: an existing listener may hold anything, and telling whether it still has its preset's shape is a guess. Now yes, without the guess: see [After the stages](#after-the-stages) |
| 3 | Is a new listener shared with users from the start | Not in this spec. The status line offers it one click after applying; sharing by default would change what a preset makes and what its own link does |
| 4 | Does the message for History stay in view | No: under **Show changes**. Without one, the hub names the revision after the change, as it does now |

## Later, not in this spec

From the same review, smaller or wider than these flows:

- Proxies and Exits as one page, Rules and Routing as one page. *Now [spec 37](37-exits-and-routing.md).*
- A line on the Dashboard that says whether the server is working: shoes running, listeners up, the last apply.
- The source tag only on rows that aren't the panel's. *Done on the Listeners page.*
- Rule conditions in words. *Done.*
- Type sizes under 11 px on phone cards, History's 11.8 px YAML, square tags beside pills, three sizes of dialog title.
