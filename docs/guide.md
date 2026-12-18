# Using the panel

What the pages of Signalbox do, in hub mode. [Installing it](install.md) comes first.

## The pages

| Page | What it's for |
|---|---|
| **Dashboard** | Traffic now and over the last two minutes; the route flow, from listener through group to exit, as a live diagram whose every part opens the matching connections; the busiest destinations; memory, open connections and the config's generation |
| **Listeners** | What shoes listens on. See [below](#listeners) |
| **Users** | People with access of their own. See [below](#users) |
| **Connections** | Every open connection with its route, rates and age. A route reads from the rule that matched to where the traffic leaves: **Everything → This server** is a listener with no rules of its own. In the table the rule stands under the way out. An exit goes by its name on the Exits page, and a server without one by its address. On a listener shared with users, the person's name stands before the address they come from, and **User** shows one person's connections. Filter, sort (both stay in the URL), pause, open one for its details, close one or all |
| **Exits** | Every way traffic leaves the server, with how long each takes to answer and what goes through it now. See [below](#exits) |
| **Routing** | Where each listener's traffic goes and the rules that decide it, with what goes by each now; rule groups, rule-set files and DNS groups. See [below](#routing) |
| **Logs** | shoes' log as it comes, after up to 1,000 lines from before you opened the page, with a level, search and pause. A line marks where shoes started. An address in a line opens its connections. shoes writes errors only until you press **Write info too**; no connection drops |
| **Certificates** | Files on the server, ACME (Let's Encrypt) and PEMs, with the listeners that use each and the day each one ends. See [below](#certificates) |
| **Global** | Limits for the whole process, and whether selector choices survive a restart |
| **Config** | What shoes runs, and YAML for what the forms don't cover. See [below](#editing-the-config) |
| **Settings** | Your password; the theme, the language and how dates and sizes are shown; the address latency tests use; [API tokens and the MCP server](api.md) |

A line above the page says when the server needs attention, and goes when it no longer does:

- **The hub doesn't answer.** Either this device is offline or signalbox isn't running on the server. What's on the page may be out of date until it answers; then the line goes, and a page that couldn't load does.
- **shoes has stopped.** The hub keeps starting it again, at most 30 seconds apart, and the line shows the last thing shoes said. Usually that's a port something else took, or a file it can't read. Applying a change also starts shoes, so fix the listener it names, or restore an earlier revision in Config.
- **shoes stopped by itself and is running again.** It says when, how and how many times in the last 24 hours, and stays for a day or until you press **Dismiss** in this browser. Signal 9 means something killed shoes, most often the system when memory ran out. **Open Logs** shows what shoes wrote before it stopped. The hub forgets both when it restarts; older lines are in its log on the server: `docker compose logs signalbox`, or `journalctl -u signalbox`.
- **panel.shoes.yaml was changed outside the panel.** See [Editing the config](#editing-the-config).

## Listeners

The page lists every listener shoes runs. One that isn't the panel's own says where it's from: the YAML editor or `main.yaml`.

**Add listener** offers four presets first, with a line on what each is for and what it needs: VLESS + Reality + Vision, AmneziaWG, Hysteria2 and Shadowsocks 2022. A preset generates its keys, UUIDs and passwords, takes a free port, and opens a short form: the name, the port, and the one thing that's yours to decide (the site a Reality listener imitates, a certificate, an AmneziaWG server's first client). **All settings** shows every field, and **Fewer settings** goes back.

**More protocols** holds the rest:

- **More presets:** TUIC v5, Trojan + TLS, AnyTLS, SOCKS5 and HTTP.
- **An existing server:** a WireGuard or AmneziaWG server's own `.conf`, such as docker-amneziawg's. Its clients come along and keep the configs they have.
- **An empty form:** any server protocol, including VMess, Snell, NaiveProxy, WireGuard, port forwarding, and the WebSocket and XHTTP wrappers.
- **A TUN device.**

Two things a preset can't do for you:

- Hysteria2, TUIC, Trojan and AnyTLS need a TLS certificate. Fill in the flagged field. For TUIC get one from a public authority: Clash clients (mihomo) ignore the mark in a TUIC link that the certificate is self-signed, and refuse to connect.
- The Reality preset borrows `www.google.com` as its target. Choose a site of your own.

The dialog asks where the listener's traffic goes only when there's a rule group or an exit to send it through.

**Edit** opens the same short form on a listener you have, with its **Routing**, and a line that names what else is set. **All settings** shows the rest. A listener on several addresses, a port range or a Unix socket opens with every field, and so does one with unsaved changes.

**Routing** is everything direct, block everything, a rule group, or rules of the listener's own. **DNS** is the system resolver, a DNS group, or YAML.

**Show link and QR code…** on a listener's row gives a QR code and a link per credential, in the formats client apps import (VLESS, Trojan, AnyTLS, Shadowsocks, Hysteria2, TUIC, SOCKS5, HTTP). Give it the address clients reach your server by.

**WireGuard and AmneziaWG** listeners have **Clients** instead: add a device by name, and the hub makes its keys and shows its config as a QR code or a `.conf` file. The AmneziaWG, AmneziaVPN and KVN apps scan that code. The **AmneziaWG** switch generates the values that hide the tunnel from networks that block WireGuard. **Addresses clients can't reach** keeps clients off the server's localhost and private networks.

Saving goes through the same review, check and apply as the Config page. Here the review says the change in words first (what a new listener is and where it listens, or which settings changed) and what applying does to open connections; **Show changes** has the diff and a message for History. When a new listener is applied, the line under the page title says it's running and offers **Show link and QR code…** and **Share with users…** (**Configs and QR codes** for WireGuard and AmneziaWG). **Adopt** turns a listener you wrote in the YAML editor into a form-managed one (the comments directly above it and inside it are dropped), and **Edit as YAML** moves it back. Fields a form doesn't know stay in its "Other fields" box. An unsaved form is kept in your browser for 24 hours, passwords and keys included; signing out clears it.

## Exits

An exit is a way out of this server. **This server** comes first: traffic that leaves straight from its own address, with the listeners that send it there. Then every exit you added, in the config's order:

- **One server** is one line: its protocol and address, its latency, and the traffic through it now.
- **A group** has its members under it. A **round robin** gives each a turn, a **URL test** uses the fastest one that answers, and in a **selector** you pick one by pressing its name. A switch changes new connections only. The row says whether the choice is kept when shoes restarts, which is set on the Global page.
- **A chain** is a member that goes through several servers in turn.

**Test** measures one exit or one member, and **Test all** everything on the page. **Used by** lists what sends traffic there; press a name to open its form. An exit that nothing names says **Not used**. shoes refuses a config that names a missing exit, so deleting or disabling one in use only shows what to change first.

At the end are the servers written into a listener's own rules, which belong to no exit. To change one, open the entry that uses it.

## Routing

The page starts with a line for each listener: where its traffic goes, and what goes through it now. **Change** opens the listener's form, which has its **Routing**.

Open a line to see its rules in the order they match, each with where it sends the traffic and what goes by it now. shoes takes the first rule that matches, and blocks what no rule does. Rules from a rule group stand under the group's name; press it to open its form. Where one site of a listener has rules of its own, they follow under that site's name. The search finds listeners, conditions, exits and groups.

If a listener says that what runs isn't what the config has, a change is being applied, or the file was changed by hand.

Below are the groups:

- **Rule groups** are rules that several listeners can share. A group opens to its rules, with what goes by each from every listener that uses it, so you can see whether a rule does anything. **Rule-set files** are lists of sites and addresses, on the server or downloaded, that rules can name. **Reload shoes** reads replaced files again.
- **DNS groups** are the resolvers a listener or an exit can use, with presets for the common ones.

**Used by** and **Not used** work as on Exits.

## Users

A **user** is a person with access of their own. On the **Users** page, **Share a listener…** opens a listener to everyone on the page (so does **Share with users…** on a listener's row, or in its More menu on a small screen); the **Shared listeners** line names the ones that are, and each name opens its sharing. Adding someone shows their config or link as a QR code, and **Send access** on their row shows it again, for each listener they can use. Where that button is grey, the row says why. You can set the last day of their access (the row marks its last week) and a quota, choose which listeners they may use, disable them, delete them, or give them new keys and passwords, and the others stay connected (except on Hysteria2, TUIC and other QUIC listeners, where each such change briefly disconnects everyone).

- **A WireGuard or AmneziaWG listener** takes users as clients, all on its one port, each config for one device. The clients it has can become users, and keep the configs they have.
- **A WebSocket listener**, with or without TLS, can keep its one port and give each user a secret path and a password of their own. Links you gave out before stop working while it's shared.
- **Any other listener** is copied for each user, with a password and a port of their own. You choose the range of ports, and open it in the server's firewall. While the listener is shared it doesn't run itself, so links you gave out before stop working.

**Finding someone:** with six people or more there's a search, by name and note.

**Usage:** each person's row shows what they downloaded and uploaded in the last 30 days. Open it for the last day, week or year, and for how much went through each listener. The hub keeps a year of it.

A **quota** is how much someone may download and upload together: in total, or per day, week or month. Who uses theirs up is cut off, within half a minute or so, until it starts again at midnight UTC (on Mondays, or on the 1st) or you raise it. **Select** on the Users page adds days or quota to several people at once, or deletes them.

Users aren't part of the config's history. Changing one makes no revision, and restoring a revision neither brings back a deleted user nor removes one.

## Certificates

The **Certificates** page says until when each certificate is valid, who issued it and for which names. It lists your certificate sources and PEMs, and below them the certificates a listener names by path or holds as text. The hub reads the certificate files for this, never the key files.

Every page warns from 14 days before a certificate expires, or in the last quarter of its life if that's shorter. An ACME certificate is renewed well before that, so a warning for one means the renewals fail; the page shows shoes' reason and when it tries next. For a certificate from files, replace the files: shoes picks them up on its own, without a change here. If the new certificate and key don't belong together, shoes keeps the old pair and the page says so.

**Once a certificate expires,** nobody can connect by the listeners that use it until a renewed one is in its place. Everything else goes on: other listeners run, and changes apply. If a change brings in a certificate that's out of date, its review says so.

## Editing the config

The **Config** page shows what shoes runs and edits the part of its config that you write by hand. It has three tabs:

- **Running config:** the two files shoes loads, read-only. `main.yaml` holds the controller entry, is written by `init`, and its secret is hidden. `panel.shoes.yaml` is rendered by signalbox from the listeners, exits, groups and certificates you manage on the Listeners, Exits, Routing, Certificates and Global pages, followed by your custom YAML; its passwords and keys stay hidden until **Show secrets**. Beside it, **In this file** lists the entries by the page that manages them. Don't edit either file by hand.
- **Custom YAML:** a YAML editor for advanced scenarios: anything you would rather type than click, or that the forms don't cover yet. It is empty until you write something, since everything the forms make lives in their pages. Completion and hover help come from a schema of the shoes the hub runs, and the schema only gives hints: `shoes check` decides. **Apply** is above the editor. On a phone the config is read-only.
- **History:** every change, described below.

The page opens on Custom YAML when you have some (or an unsaved draft), and on Running config otherwise.

Apply opens a review with a diff and says whether shoes reloads or restarts (a reload drops the sessions of every QUIC and TUN listener, and of a WireGuard listener whose own settings changed). Then the hub:

1. checks the candidate with `shoes check`;
2. swaps the file and reloads shoes with SIGHUP (or restarts it when the change needs that);
3. waits for shoes to say it is ready, up to 30 seconds;
4. puts the previous file back if shoes refuses the change.

The outcome is one of:

- **Applied:** shoes confirmed the new config.
- **Unchanged:** the text renders to what is already live; nothing was recorded.
- **Check failed:** `shoes check` refused it. Nothing changed; the problems are listed with their lines.
- **Rejected** or **Failed, restored:** shoes could not start the new config (a port already in use, for example). The previous file is back and shoes runs it again.
- **Unconfirmed:** shoes did not answer within 30 seconds. It may be running the new config, so look at Logs.

If someone edits `panel.shoes.yaml` on disk, every page says so, and nothing can be applied, from the forms either, until you choose **Check and apply the file on disk** or **Overwrite with revision N**. **Show what changed** compares the file on disk with the one the panel wrote, its secrets hidden until **Show secrets**. shoes doesn't watch the file, so a hand edit waits, unchecked, until you apply it here or shoes next starts. The first button runs the file's entries through `shoes check` and applies them as a new revision, reloading shoes. If shoes refuses the file, the panel keeps the running config and records the attempt in History. The second puts the live revision back on disk. If the file already held entries when you first upgraded, it is imported as revision 1.

Every attempt, including the failed ones, is kept as a revision (the latest 200) with who made it, when, and shoes' message. In History, **Changes** shows what a revision changed in `panel.shoes.yaml` against the one before it, with the entries it added, changed or removed; **Compare with live** diffs it against the running file; **Restore** brings it back through the same review. Secrets are hidden in these diffs until **Show secrets**. If another session applies a change while you edit, Apply tells you and offers to load it; your text is kept as a draft in the browser. On a phone the editor is read-only.
