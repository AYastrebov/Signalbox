# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.6] — 2026-12-18

### Added

- **A trusted certificate for the panel with Docker Compose.** `compose.caddy.yaml` and its `Caddyfile`, now in every release, put Caddy in front with a certificate from Let's Encrypt. It comes through port 80, so 443 stays free for your listeners. [How](docs/install.md#docker-compose).
- **The hub can stand behind a reverse proxy.** `SIGNALBOX_LISTEN=unix:/run/signalbox/hub.sock` (or `listen` in `signalbox.toml`) makes it listen on a Unix socket, and there it takes the client's address and HTTPS from the proxy: the sign-in limit and the audit log see the real client, and the cookie stays `Secure`. On a TCP port it ignores those headers, as before. [How](docs/install.md#behind-a-reverse-proxy).
- **`SIGNALBOX_LISTEN` moves the panel to another address or port** without editing a file in the volume.
- **Docker says whether the panel answers.** The image has a health check, `signalbox healthcheck`, which works on a systemd install too.
- **Share links for XHTTP listeners.** VLESS and Trojan over XHTTP get a link in Xray's form (`type=xhttp` with the path, host and mode), in TLS, Reality, on HTTP/3 or in the clear. When the listener requires headers or padding and POST sizes of its clients, the link carries them in `extra`. An XHTTP listener can be shared with users now too: each gets a copy on a port of their own.
- **An agent sees why shoes stopped, and which certificates need you.** MCP's `get_status` now has what the panel's status line shows: the last time shoes stopped by itself (when, its exit code or signal, how many times in the last day, and what it said), the certificates that expired or will soon with the one to look at first, and what the hub can do. Its summary says so too.

### Changed

- **The container runs with `no-new-privileges`,** and shoes can still use ports below 1024: the hub passes it that one right instead of a mark on shoes' own file, which the flag disables. Take the new `compose.yaml` together with the new image. With 0.4.5's image it would leave shoes without those ports, and 0.4.5's `compose.yaml` works with both.
- The image starts `signalbox serve --init` (`init` on the first start, when there's no config yet) in place of a shell script.

### Fixed

- **shoes is no longer held to 1,024 open files,** about 500 connections, on a systemd install: the hub raises its limit as far as it may, and shoes inherits it.
- **A read-only MCP token no longer gets shoes' own words.** shoes can quote a value mistyped into a file by hand, which the hub doesn't know to hide. Over HTTP a read-only token already got none of it; over MCP, `get_logs` now needs an admin token, and `get_status` leaves out shoes' last error and messages for a read-only one.
- **Moving an expired user's expiry later through MCP lets them in again**, as the panel does. Before, `update_user` stored the new date and they stayed off unless the agent also sent `enabled: true`.
- **`crypto.getRandomValues` in an agent's code throws for more than 64 KiB, or an array that isn't of integers,** as a browser does. Before, it filled the first 64 KiB of a larger array and left the rest as zeros.

## [0.4.5] — 2026-12-17

### Changed

- **The hub is called `signalbox`**, as the product is: the binary `/usr/local/bin/signalbox`, the service `signalbox` and the system user it runs as, the data folder `/var/lib/signalbox` with `signalbox.toml`, the folder of shoes' config `/etc/signalbox` (was `/etc/shoes`), the installer's record in `/var/lib/signalbox-installer`, the release archives `signalbox-<version>-<arch>-unknown-linux-musl.tar.gz`, the Compose service and its volumes `signalbox-data` and `signalbox-config`, and the installer's and Compose's variables (`SIGNALBOX_TARBALL`, `SIGNALBOX_VERSION`, `SIGNALBOX_IMAGE`). The hub's log lines start with `signalbox:`, and the browser keeps its settings under `signalbox:`. Nothing moves an install of 0.4.4 to the new names: move it by hand, or install afresh. The session cookie has a new name too, so everyone signs in once more; API tokens keep working.
- The hub runs **shoes [panel-0.3.8-6](https://github.com/AYastrebov/shoes/releases/tag/panel-0.3.8-6)**, the fork rebased on upstream master as of 2026-12-16. From upstream: fewer UDP replies lost in bursts, WireGuard exits that keep their connections when shoes reloads by itself (a downloaded rule source changing; a change from the panel still restarts them), WireGuard TCP timeouts reported as such, and Unix socket listeners that keep their socket through a reload.
- **A Unix socket listener can set its socket's owner, group and mode** with `path_permissions` (shoes' own key, written in YAML; the listener form keeps it under Other fields). The YAML editor knows it, and the review shows a restart when a change gives a running one other permissions, since shoes refuses to reload for that.

## [0.4.4] — 2026-12-16

### Added
- **Connections says whose each connection is.** On a listener shared with users, the person's name stands before the address they come from, in the table, on the phone's cards and in a connection's details. The new **User** filter shows one person's connections, search finds people by name, and **Connections** beside a person on the Users page (in their **More** menu on a phone) opens what they have open now. `GET /users` gives a user's `position` on a listener where each has a path.
- **Every page says when the server needs you.** A line at the top appears when shoes has stopped, with its last message while the hub keeps starting it again; when it stopped by itself and came back (next entry); and when `panel.shoes.yaml` was changed outside the panel, which only the Config page said. The Config page now shows that without a reload too. A restart you asked for shows nothing.
- **The panel says when and why shoes last stopped.** After it stops by itself and comes back, the line above the pages stays for a day, or until you press **Dismiss** in that browser: when it was, the exit code or signal, shoes' last message (a panic's own words, not the hint after them) and how many times it happened in 24 hours. A start that fails isn't counted, nor a restart the hub made. `GET status` has it as `shoes.last_exit`; a read-only token gets it without the message.
- **Logs opens with what shoes wrote before**, up to 1,000 lines, with a mark where shoes started. It also shows why shoes can't start while it's down, when its own log stream is away. The hub keeps these lines in memory. API: `GET logs/recent`, for an admin token.
- **Certificates say until when they're valid.** Each row on the Certificates page has its end date, names and issuer; an ACME certificate also says when shoes renews it, or why it couldn't and when it tries again. Certificates that a listener names by path or holds as text are listed there too. The listener form shows the date beside each certificate source. From 14 days before the end (or the last quarter of a shorter life), every page warns. `GET certificates` gives the same to scripts, and `GET status` counts what expired and what soon will.
- **Logs says what shoes writes, and changes it.** "shoes writes errors only" has **Write info too** beside it, and back. It works at once and no connection drops; before, it took a setting on the server and a restart. The choice is kept over restarts and wins over `RUST_LOG`. The `debug` and `trace` buttons are gone, since released builds of shoes have no such messages. API: `GET` and `PUT settings/log-level`.
- **Config shows what a hand edit changed.** When `panel.shoes.yaml` was changed outside the panel, **Show what changed** compares the file on disk with the one the panel wrote, secrets hidden, before you choose which to keep. API: `GET config/drift`.
- **A line says when the hub doesn't answer**, above every page, and goes once it does. A page that couldn't load meanwhile then loads on its own.
- **Users has a search** once there are six people or more, by name and note. **Select** works among those found and keeps who you selected before.

### Changed
- **Listeners and Users take one line a row** on a wide screen, with the buttons at the right, so about twice as many fit. A listener's **Show link and QR code…** and **Share with users…** are buttons now, not in its **More** menu (on a phone or a tablet, and beside an open form, sharing stays in the menu). Only a listener from the YAML editor or `main.yaml` says where it's from.
- **Editing a listener opens a short form:** the name, the port, the site a Reality listener imitates or the certificate, and the routing, with a line that names what else is set. A VLESS + Reality listener's form is a third as tall as before. **All settings** shows every field, as a listener on several ports or with an unsaved draft does from the start.
- **Users says why Send access is grey** (disabled, expired, over quota, or no listener of theirs running) and marks access that ends within a week with the days left.
- **An expired certificate file stops only the listeners that use it** (shoes panel-0.3.8-5). Until now, one was enough for shoes to refuse every change, disabling a user included, and not to start again. The review says so when a change brings in a certificate that is out of date, and a check's answer lists them in `certificates`.
- `GET status` gives a **read-only token** `null` for shoes' `last_error`. shoes quotes values from the configuration in its messages, so one could hold a mistyped password. Admin tokens and the panel still get it.
- **Config** has three tabs. **Running config** shows what shoes runs: `panel.shoes.yaml`, with its passwords and keys hidden until **Show secrets**, and `main.yaml`, beside a list of what the file holds by the page that manages it. **Custom YAML** is the editor, with the check and Apply beside it; it now says where everything else is when it's empty, and a phone, where it's read-only, no longer shows Apply. **History** is the third. The page opens on the editor only when there's custom YAML or a draft.
- **Proxies is now part of Exits**, in direct mode too. One page lists every way out once: what it is, its latency, the traffic through it now, what uses it, and the buttons to test, switch and edit it. An exit of one server is one line, where it was a group and a server on one page and an entry on another. A member without a name shows its protocol and address instead of `client-5-2`. **This server** is first, with the listeners whose traffic leaves straight from it; those no longer show up as exits named `client-<n>-1`. **Show built-ins** is gone: it had nothing more to show. Exits stands under Activity, and old links to `/proxies` lead there.
- **Rules is now part of Routing**, in direct mode too. The page starts with a line for each listener: where its traffic goes ("rule group main", "through hk", "This server"), what goes through it now, and **Change**, which opens its form. The line opens to its rules in the order they match, each once, under the rule group it comes from; rules used to repeat for every layer of a listener, with numbers that went on from the listener before. A target with rules of its own has them apart. Search covers conditions, targets, listeners and groups. Routing stands under Activity, and old links to `/rules` lead there.
- **A rule group opens to its rules**, with what goes by each from every listener that uses it. A group that nothing uses says **Not used**. DNS groups have an **Add DNS group** of their own.
- **Test all** on Exits measures every server, chain and group at once. Something never tested says so, and an exit that nothing uses says **Not used**.
- **Used by** on Exits, Routing and Certificates opens the form of what it names. It led only to the page before, or nowhere for a rule group.
- **Exits and Routing open faster**: the forms load when you open one, so each page downloads less than 50 KB in place of 360.
- **The dashboard and Connections name an exit as the Exits page does.** An exit of one server is said once, `proxy → hk`, where it was `proxy → hk → hk-1`. A server without a name goes by its address instead of `client-9-2`; direct mode, which has no config to read, keeps shoes' name. A connection's raw JSON keeps it too.
- **Connections' Route column has two lines**, the way out over the rule that chose it, so neither is cut to a few letters on a tablet.
- **A dashboard with no listener running** says so and leads to Listeners, where you add one.
- **Global lists each limit on its own line**, where twelve of them ran together in one.
- **Settings starts with your own:** the account and how the panel looks, then the latency test URL in a section of its own, then API tokens and MCP. Sign out is in the sidebar (on a phone, under **More**), no longer here as well.
- **Deleting or disabling an entry that others use has no Apply** when shoes' check already refused it. The review says what to change first; it used to ask you to confirm something that couldn't work.
- Too many sign-in attempts: the message says in how many minutes to try again, and the answer has `Retry-After`.
- Global says a limit in days, hours or minutes where it's a whole number of them: the drain time after a reload is `1d`, not `86,400s`.
- The dashboard's route flow becomes lists up to 1024 px wide, where the diagram's labels were too small to read.
- Certificates and Global no longer mark rows with **Panel**. A row says where it's from only when that's the YAML editor or `main.yaml`, as on the other pages.
- **Rules are in words** on the Routing and Connections pages: **Everything** for `"0.0.0.0/0"`, `openai.com, chatgpt.com` for a list, `github.com and TCP` for conditions that combine. An expression the panel doesn't know stays as shoes prints it, and pointing at a rule shows shoes' own text.

### Fixed
- **With the hub down, the panel said it had been updated** and offered a reload, which lost the panel. It offers that for a new version only. Otherwise it says that part of the panel didn't load, and **Try again** asks whether the server is back before it reloads.
- The dashboard showed the browser's own "Failed to fetch", and kept it after the hub was back. Errors now say what didn't answer, and the dashboard loads again by itself.
- On a phone, Connections cut the exit's name short with room beside it.
- In Safari, closing a dialog or a form opened with the mouse lost your place on the page. Focus goes back to the button you pressed, as in other browsers.
- Top destinations called a site's traffic "straight from this server" when part of it went through an exit. It says **mostly**, and by how many more.
- **A listener without a name** could show another one's connections, or none. shoes numbers such listeners after sorting the config, and the panel counted them in the order written.
- **An exit that only the default DNS or a rule-set download uses** had no Used by, and deleting it gave no warning before shoes refused.
- **Save with nothing changed** opened a review with nothing in it and offered to apply it. Every page with forms now closes the form and says there was nothing to save.
- **The dashboard and Connections** showed a listener's default route as an exit named `client-<n>-1`, one for each listener. They now say **This server**, with one entry in the Exit filter, and This server on Exits opens those connections. A connection's raw JSON keeps shoes' name.
- In Russian on a phone, the buttons above Users and Certificates wrapped or ran to their edges.
- The Connections table cut off listeners' names, totals and, in Russian, ages. The name is now above its protocol, and download above upload.
- History's **Changes** (formerly **View**) and **Compare with live** showed only the custom YAML, so a change made on the Listeners or another page looked empty. They now diff the whole `panel.shoes.yaml`, secrets hidden, and Changes compares with the revision before.

## [0.4.3] — 2026-12-14

### Added
- **AmneziaWG**: the new **AmneziaWG** preset makes a server, with its key and obfuscation values generated, a free tunnel network, and the server's localhost and private networks out of its clients' reach. On any WireGuard listener, **AmneziaWG** is a switch with **Generate** (version 2.0, or 3.1 on request), and an exit takes a server's values. The form flags what shoes refuses and warns of values that connect but run slowly. A **review** says how many clients need a new config.
- **Clients** on a WireGuard or AmneziaWG listener: add one by name, and the hub makes its keys, picks its address and shows its config as a **QR code** or a `.conf` file for the WireGuard or AmneziaWG app, again whenever you need it. Rename or remove a client there too. A client that made its own key goes in by its public key. Two clients of one listener can't have the same name. Restoring a revision brings a removed client's name and config back. Adding or removing one leaves the others connected, and each shows its **traffic** and when it was **last seen**.
- **Users**: give each person their own access and end it without touching anyone else's. On the new **Users** page, **Share a listener…** opens a listener to everyone on the page (so does **Share with users…** in a listener's **More** menu). Add a person there and the QR code of their config or link shows at once, and **Send access** on their row shows it again, for each listener they may use; set a **last day of access**, choose **which listeners** they may use, **disable** or **delete** them, or give them **new keys and passwords**. On a WireGuard or AmneziaWG listener everyone shares one port, and its existing clients can become users and keep the configs they have. On any other, each person gets a copy of the listener with a password and **a port of their own**, from a range you open in the firewall; while it's shared, the listener itself doesn't run. A **WebSocket** listener can instead keep its one port and give each person **a secret path**. The page shows **how much each person uses**, over a day, a week, a month or a year and through each listener. A **quota**, in total or per day, week or month, cuts off whoever uses it up until it starts again. **Select** adds days or quota to several people at once, or deletes them. Users aren't in History: restoring a revision never lets a removed person back in. The hub's API and its MCP server manage users and read their usage too (MCP never sees a config or a link).
- **Import** a WireGuard or AmneziaWG `.conf`, chosen or pasted. A server's, such as docker-amneziawg's, becomes a listener (**Add listener**) whose clients go on with the configs they have, under the names the file gives them; add the clients' own files and the panel can show their QR codes too. A client's becomes an exit (**Add exit**).
- A WireGuard listener's routing has **Addresses clients can't reach**: nothing, the server's localhost, or that and private networks.
- **Phobos** on WireGuard exits, and the **WireGuard UDP buffer** on the Global page.
- API: `POST generate/amnezia-params` makes a set of AmneziaWG values. `wireguard-clients` lists, prepares, imports and renames clients, and a Share answer has their `configs`. Over MCP, `hub.list_clients`, `hub.add_client` and `hub.remove_client`, which never return a key.
- AmneziaWG's header protection key and the Phobos key are hidden like other secrets, in the panel, from read-only tokens and over MCP.

### Changed
- The panel is now called **Signalbox**, with a new logo: a railway signal with its arm raised. The repository is now `AYastrebov/Signalbox` (old links redirect), and the images have new names: `ghcr.io/ayastrebov/signalbox` is the hub (it was `shoes-admin`), and `ghcr.io/ayastrebov/signalbox-panel` the panel on its own, for direct mode (it was `shoes-panel`), with release archives named `signalbox-panel-<version>-dist`. The old images get no further updates. The new `compose.yaml` uses the new image; change `SHOES_ADMIN_IMAGE` if you set it. The hub's program, service and folders are still called `shoes-admin`, so `install.sh --upgrade` works as before.
- **Adding a listener is shorter**. The dialog shows four presets first, with a line on what each is for and what it needs: VLESS + Reality + Vision, AmneziaWG, Hysteria2 and Shadowsocks 2022. Everything else it offered is under **More protocols**. It asks where traffic goes only when there's a rule group or an exit to choose. ([spec 35](specs/35-simpler-flows.md))
- **A preset opens a short form:** the name, the port, and the one thing that's yours to decide (the site a Reality listener imitates, a certificate, an AmneziaWG server's first client). **All settings** shows every field with the same values, and a problem on a field the short form doesn't show opens them by itself. On a phone the VLESS + Reality form went from about 2,800 px to about 600.
- **The review says the change in words first**, on the Listeners, Exits, Routing, Certificates and Global pages: what a new listener is and where it listens, or which settings of an entry changed, then what applying does to open connections. The diff, **Show secrets** and the message for History are under **Show changes**. The Config page and History still open on the diff.
- **After a new listener applies**, the line under the page title says what's running and where, with **Show link and QR code…** and **Share with users…** beside it (**Configs and QR codes** for a WireGuard or AmneziaWG listener), in place of the revision number.
- The hub's **sidebar is ordered by what you do most**: Dashboard, Listeners and Users first, then Connections, Proxies, Rules and Logs under **Activity**, then Exits, Routing, Certificates, Global and Config under **Advanced**, which stays closed until you open it. On a phone the top bar has five named items (Dashboard, Listeners, Users, Activity, More) instead of seven icons.
- A listener's **Share…** is now **Show link and QR code…**, so it doesn't look like sharing with users. It does what it did, and when the hub has users it says that this is the listener's own password, shared by everyone who has it.
- Shorter descriptions under the titles of the Listeners, Exits, Routing, Certificates and Global pages.
- **MCP: agents send code.** Instead of a tool per operation, the MCP server has two that take JavaScript: `read`, which can't change anything, and `execute`. One run does several steps, the tool list takes a seventh of the space in an agent's context, and an agent can look up the shape of any entry shoes takes. The code runs in a process of its own with no network, files or credentials, and everything it does goes through the same checks, masking, History and audit as before. **If your MCP client has a list of allowed tools**, replace the old names (`get_status`, `add_entry`, …) with `read`, and `execute` if you want it to run without asking.
- **Docker Compose:** the file is now `compose.yaml`, attached to each release and pinned to it. shoes is no longer held to Docker 29's 1024 open files (about 500 connections), logs are capped at 30 MB, and the container has a read-only filesystem and one capability. **Upgrading a Compose install:** put `COMPOSE_PROJECT_NAME=deploy` in `.env` first, or the panel starts empty. [Installing](https://github.com/AYastrebov/signalbox/blob/master/docs/install.md) has upgrades, backups and moving to another server.
- The hub runs **shoes [panel-0.3.8-4](https://github.com/AYastrebov/shoes/releases/tag/panel-0.3.8-4)** (pinned with its SHA-256 sums), from a fork of shoes: upstream master as of 2026-12-06, with AmneziaWG, Phobos, traffic totals per listener and per WireGuard client, and a way to end one user's connections. The panel on its own still works with upstream shoes.
- **WireGuard and AmneziaWG listeners stay up** when their clients or rules, or other entries, change: applying no longer drops their sessions, and the review names one only when its own settings changed. A connection open across a reload has the drain time (5 minutes unless set on the Global page) to finish.
- WireGuard's TCP buffer now defaults to 128 KiB (and its TCP memory to 128 MiB), so a WireGuard listener or exit that sets `tcp_memory_bytes` below 512 KiB without a `tcp_buffer_size` no longer passes `shoes check`. **Check yours before upgrading**: shoes won't start on such a config. The form flags it on a listener.
- The hub's database moves to schema version 11 (clients, users, usage and quotas). Going back to 0.4.2 afterwards means restoring `admin.db.pre-v5`, as [Upgrading and going back](https://github.com/AYastrebov/signalbox/blob/master/docs/install.md#upgrading-and-going-back) describes.

## [0.4.2] — 2026-11-24

### Changed
- The hub runs **shoes 0.3.8** (pinned with its SHA-256 sums), and the YAML editor's schema and the forms follow it. 0.3.8 adds no config keys. A TUN's TCP buffer now defaults to 128 KiB (WireGuard's stays 32 KiB), so a TUN that sets `tcp_memory_bytes` below 512 KiB without a `tcp_buffer_size` no longer passes `shoes check`. The forms now flag a TCP memory too small for four buffers, on a TUN or WireGuard, before the review.
- The panel moves to Pinia 4.

### Fixed
- A review no longer says a **new QUIC, WireGuard or TUN listener's sessions drop**: it has none yet. Only listeners running now (in the live config and `main.yaml`) are named.
- The Listeners page names an **unnamed listener** as every other page does, by where it listens and its layers (`0.0.0.0:20010 · SOCKS5`), not the controller's `inbound-21`; its connections still count, and Adopt still says what the controller will call it.
- A **Certificate** field suggests the PEMs that hold a certificate, and a **Private key** field those that hold a key; a PEM file the panel can't read is offered to both.
- **Adopt** mentions removing comments only when the entry has some (above it, at the top of the text for the first entry, or inside).
- Opening the panel while signed out no longer leaves a **401 in the browser's console**: the panel asks the new `GET api/v1/auth/session`, which answers 200 with `username: null` when no one is signed in. `auth/me` is unchanged.
- MCP: the writes that can make shoes fetch a rule list from a URL (add, replace, enable, reload, restore) say `openWorldHint: true`, and a read gives up after 30 seconds.

## [0.4.1] — 2026-11-11

### Added
- **API tokens** for scripts and agents (spec 30). Settings → API tokens makes a named token, shown once, either **read only** (status, the controller's traffic, connections and logs, and the entries, config text and History with every password, key and token-bearing URL hidden by the same rule as the review diff; no checks, Share, generators or changes) or **admin** (what you can do in the panel, except managing tokens and your password). Send it as `Authorization: Bearer <token>`. The hub keeps only a hash, records when a token was last used, writes `token:<name>` as the author of its changes in History and the audit log, and closes a revoked token's open streams within 15 seconds. Failed tokens are throttled per address (20 a minute), apart from sign-ins; requests from the hub's own host aren't, since a reverse proxy makes every client look local.

- An **MCP server** in the hub (Settings → MCP server, off until you turn it on), so AI agents can manage it with an API token: status, shoes' recent logs, live connections, every entry, revisions, and adding, changing, enabling, deleting and restoring entries, each change checked by shoes, recorded in History under the token's name and undoable by restoring a revision. A read-only token gets the read tools only. Agents never see a password, key or token-bearing URL: they're masked, and sending the mask back keeps the stored value. Every write names the revision it's based on, so a retried call can't apply twice, and an apply that started finishes even if the agent goes away. At most 4 calls at once and 120 a minute per token; a request from a web page (with an `Origin`) is refused.
- The hub describes its API as an **OpenAPI** 3.1 document at `api/v1/openapi.json`, generated from its handlers, so it can't leave a route out: every route with its request, its answers and errors, and who may call it (the session cookie, or a read or admin token). The panel's types for the hub are generated from the same document.

### Changed
- The hub's database moves to schema version 5 (API tokens, and the hub's own switches). Going back to 0.4.0 afterwards means restoring `admin.db.pre-v3`, as "Upgrading and going back" in the README describes.

## [0.4.0] — 2026-11-10

### Added
- A listener's row has **Share…**: a QR code and a copyable link for each of its credentials, made by the hub (VLESS over Reality, TLS and WebSocket; Trojan; AnyTLS; Shadowsocks; Hysteria2; TUIC; SOCKS5; HTTP). You give the address clients reach the server by, which the panel remembers. The link text stays hidden until you show it, and nothing about it is logged. Protocols that client apps have no common link for say so. A listener written in the YAML editor has Share… too, beside Adopt, so it needn't be adopted first.
- Rule-set groups can hold **downloads**: a list shoes 0.3.7 fetches from a URL, keeps in the rule cache folder and refreshes on its own (every 24 hours unless you set it). Add download appears once a Rule cache folder is set on the Global page. `shoes check` never downloads, so the hub checks the change with the new list left out, tells you so in the review, waits up to two and a half minutes for shoes to fetch it, and rolls the change back if the download fails.
- AnyTLS exits have shoes 0.3.7's **session reuse** settings under More options: a new session per connection, how long idle sessions wait and how often they're checked, and how many to keep.
- WebSocket listeners and exits can send **early data**, the first bytes with the handshake, saving a round trip (under More options: the size, and the header that carries it, or the end of the path). The form checks what shoes 0.3.7 refuses, such as a size too large for one header line (it names the largest that fits) or an exit with no Host header. The listener's help explains that shoes now decodes Sec-WebSocket-Protocol tokens as early data unless a target requires that header.
- Exits can be **Hysteria2** or **TUIC** servers, the client side of those listeners. Hysteria2 has Salamander obfuscation and port hopping under More options, and TUIC its UDP relay mode and heartbeat. They run over QUIC only, so the form offers no other transport, and it flags one used past the first hop of a chain or inside another protocol, as shoes 0.3.7 refuses both.
- A rule's conditions can hold conditions: **All of these**, **Any of these** and **None of these** (shoes' `all`, `any` and `not`), nested as deep as you need, so "this domain, but only on port 443, and not over UDP" no longer needs YAML. A Match written that way opens as conditions.
- The Global page sets a **Default DNS** (a DNS group, or custom) that every listener and TUN without DNS of its own uses. Listener forms then show "Global default (…)" for no DNS, and offer **System resolver** to opt a listener out.
- The Global page sets shoes 0.3.7's **NTP server** (host:port, how often, and the timeout) and **Rule cache folder** (where downloaded rule sets survive a restart; it offers the hub's data folder) under More options. Changing the folder restarts shoes; the row's summary names both.
- DNS groups have **Static hosts** under More options: hostnames the group answers itself with the addresses you list (TTL 60 s), inherited by groups that include it. The form checks names and addresses as shoes 0.3.7 does, including addresses inside a fake IP range or on a TUN interface.
- Rules can match on shoes 0.3.7's traffic conditions: **Network** (TCP, UDP) and **Traffic type** (STUN, DTLS, the UDP protocols of voice and video calls), as checkboxes in a rule's conditions. A condition with nothing ticked is flagged, since shoes would never match it.
- The dashboard's route flow shows a **chain of exits** a group picked as one exit, named with its hops (`via-home (home-wg → hk-reality)`), instead of only its last hop; it links to that chain's connections. Connections tags a flow shoes recognised as **STUN** or **DTLS**, and the search finds it.

### Changed
- On a hub with a downloaded rule set, an apply waits two more seconds before it reports success. shoes reloads itself when a list refreshes, and that reload's answer could otherwise be taken for the apply's.
- The Global page's **QUIC socket buffer** help says it also sizes QUIC exits and DNS over H3 servers, and that Linux may cap it (shoes then logs a warning and runs with the smaller buffer).
- Logs tags a line that only means a client hung up without closing cleanly (shoes logs it as an error: `… finished with error` with an unexpected EOF, a reset or a broken pipe) as **Client closed**, in muted text, and **Hide client closes** in the toolbar leaves those lines out, so the real errors stand out.
- A review diff and View YAML hide a **URL that carries credentials or a query**, such as a downloaded rule set's list URL with a token in it, until Show secrets, like a password.

### Fixed
- **Reload shoes** on a hub with a downloaded rule set waits out shoes' own reload as an apply does. Before, the answer to shoes reloading itself could be taken for the reload's, and a refusal reported as success.

## [0.3.6] — 2026-11-09

### Changed
- The Config page's YAML editor downloads about 110 KB less (gzip): its chunk drops from about 297 KB to 207 KB, and it no longer fetches a code highlighter's grammar and themes when it opens. Hover docs and schema warnings render with a small built-in renderer (code spans and line breaks, all their text uses) instead of markdown-it and shiki, and the unused JSON and JSON5 parsers are gone. Completion, warnings and hover docs work as before.

### Fixed
- `install.sh` removes its download folder when it is interrupted (Ctrl-C, a closed SSH session, `kill`), not only when it finishes, and exits with the signal's status.
- `install.sh` no longer fails when a `shoes` group exists without a `shoes` user: it creates the user in that group, and `--uninstall --purge` leaves the group in place.
- `install.sh` checks each tarball's listing before it unpacks it and refuses an absolute path, a `..` component, or a link whose target is absolute or has a `..`. It unpacks with `--no-same-owner`, so files never take the owners recorded in the archive. This works with GNU tar, busybox tar and bsdtar.
- Running `install.sh` again without `--upgrade` restarts a running `shoes-admin` when a binary or the unit changed. Before, it ran `systemctl enable --now`, which left the old binaries running.
- `install.sh --listen` warns when it can't apply: on `--upgrade`, or when `shoes-admin.toml` already exists. Before, it was ignored without a word. The warning says to set `listen` in `shoes-admin.toml` and restart; the installer still never edits that file.
- shoes-admin writes `shoes-admin.toml` to a temporary 0600 file next to it, syncs it and renames it into place, so a crash or full disk mid-write no longer leaves a truncated config (and loses the controller secret).
- On start, shoes-admin sets `admin.db`, and the `admin.db-wal` and `admin.db-shm` next to it, to mode 0600 when an older release or an operator left them readable to others.
- A database call that panicked no longer makes every later sign-in and page fail with "database lock poisoned" until shoes-admin restarts: the next call reuses the connection and logs a warning.
- shoes runs in its own process group, and stopping or restarting it signals the whole group, so nothing shoes started outlives it. Its output is still read during the 10 s stop grace, so a shoes that logs a lot on its way out isn't stuck on a full pipe until it's killed.
- A process left holding shoes' output after shoes exited no longer keeps the hub from noticing the exit and restarting shoes: the output is read for 2 more seconds, then that process is killed.
- The `shoes -V` version probe gives up after 5 s (killing it) instead of holding up shoes' start forever.
- An output line from shoes longer than 64 KiB is cut there and marked ` [truncated]` instead of growing the hub's memory without bound; a line ending in `\r\r\n` keeps one `\r`.
- Stopping or restarting shoes on purpose (shutdown, a restart-needing apply) no longer reports its last log line as the last error in the status.
- Hub: the same-origin guard now sees a request body sent without Content-Length (as HTTP/2 allows), so such a body must be JSON too, and it refuses any change request a browser marks `Sec-Fetch-Site: cross-site`, even with a matching Origin. Requests without the header work as before.
- Hub: the login audit keeps at most the first 64 characters of a submitted username.
- Hub: `/<panel path>/index.html` is served like `/<panel path>/`, with its `<base href>` pointing at the panel path, instead of as a raw file whose links break.
- Hub: with `ui_dir` set, hidden files there (`.env`, anything starting with a dot) are no longer served; they get a 404.
- Hub: an app route whose first segment starts with the panel path (`/<p>/<p>api/x`) no longer has the panel path stripped a second time, which turned it into an API 404 or a root file.
- Hub: `shoes-admin serve` takes over SIGTERM and SIGINT before it starts shoes, so stopping the service while it is still starting stops shoes too instead of leaving it running. Failing to install the handlers is now a startup error rather than a panic.
- Hub: a TLS loading error names both the certificate and the key file.
- Hub: the first sign-in with an unknown username is no longer slower than the rest; the hash it is checked against is built when the hub starts.
- Hub: a controller request that gets no response headers within 30 seconds ends with a 504 instead of hanging; streams that have started (logs, connections, traffic) are not cut.
- Hub: the controller's root (`GET …/hosts/local/controller/`, its hello) is proxied instead of a 404.
- Hub: when the controller's side of a live stream (traffic, logs, connections) breaks without closing properly, the panel's stream is closed with code 1011 instead of a bare close. The hub also pings both sides of every stream every 30 seconds, so a quiet stream isn't dropped by an idle timeout along the way.
- Hub mode: when several requests get a 401 or several streams drop at once, the panel asks shoes-admin who is signed in once (`/auth/me`), not once per failure, and redirects to sign-in once.
- Hub mode: the page sign-in returns to is checked in one place, and a `redirect` with a backslash or a control character (`/\evil.example`, which browsers read as `//evil.example`) now goes to the dashboard, as `//evil`, absolute URLs and `javascript:` already did.
- Hub mode: when shoes-admin doesn't answer as the page loads, the sign-in page now says "Can't reach shoes-admin…" with a Try again button, instead of showing the form with no reason. A sign-in that gets no answer (a network error, 502, 503 or 504) says the same, not "Failed to fetch"; a wrong password still shows the hub's own message. In English and Russian.
- Hub mode: Sign out works when shoes-admin doesn't answer. The tab forgets the session and opens the sign-in page; before, the error went unhandled and the page could bounce back to where it was.
- Settings → Account: pressing Enter twice no longer sends the password change twice, and "Password changed" goes away once you start typing again.

## [0.3.5] — 2026-11-09

### Fixed
- shoes-admin refuses to open a database with a newer schema than it knows (after a downgrade, say) instead of running on it, and names both versions. Before migrating an existing database it writes a snapshot, `admin.db.pre-v<N>`, with SQLite's backup API (mode 0600, the newest three kept); if the snapshot fails, the migration doesn't run.
- A tab left open across an upgrade (`install.sh --upgrade`, a new image, a swapped binary) no longer dies on the next page it opens: the old build's chunks are gone, so the panel now offers "shoes-admin was updated. Reload to use the new version." with a Reload button that opens the page asked for. It never reloads by itself. In hub mode the panel also re-reads `/status` every minute while the tab is visible (and when it comes back into view) and offers the reload when `admin_version` changes; a restart of the same version shows nothing.

### Added
- Hub: `/status` reports `instance_id`, a random id for each `serve` start.

## [0.3.4] — 2026-11-08

The panel and the hub target shoes 0.3.7 (spec 28, stage A). There's no migration from 0.3.6: an entry in a 0.3.6 shape that 0.3.7 refuses is refused by `shoes check` like any other.

### Changed
- shoes is pinned to v0.3.7 in the image, `install.sh`, CI and the e2e. `/status` reads its version with `shoes -V` (`shoes 0.3.7`).
- The YAML editor's schema is for shoes 0.3.7 and covers every 0.3.7 key, including those the forms don't place yet (`ntp`, `default_dns`, `rule_cache_dir`, DNS `hosts`, the `network` and `protocol` conditions, Hysteria2, TUIC and `sudoku_mask` clients, managed TUN, remote rule sources). It's tested against the 62 examples of v0.3.7.
- The Global page writes `global_settings`. An entry written `global_limits` opens in the form and saves as `global_settings`, Adopt renames it and says so, and the hub refuses to write `global_limits` (422). A `global_settings` beside a `global_limits` is refused as a second one.
- Rule-set files are `rule_source_group` entries, and a rule group holds rules only. The Routing page lists both in one section, each with its kind, and the Add dialog's Rule-set files starts a rule-set group. The rule-set group condition writes `{rule_source_group: x}`. The two kinds share one set of names, and the form flags 0.3.7's refusals: a bare path in a rule group, a rule-set group named in a listener's rules, an unknown or circular rule-set group, and a rule group named in a rule-set group condition.
- Exits write their members as `client_chains`, each member its own `{chain: [m]}` alternative, a one-server exit included. A group written with `client_proxies` opens in the form, and saving or toggling it writes `client_chains` with the same members as alternatives; the review diff shows the respelling. A member that isn't one hop (a chain, a pool, a named chain) shows as a YAML card and is kept as written. Members are checked hop by hop and compared by their controller names, as 0.3.7 does.
- The round robin help says each listed member gets one turn and a nested group keeps its own policy (0.3.7's behaviour).
- DNS routes follow 0.3.7: **Through a chain of exits** writes `[a, b]`, a chain a → b with the hop checks (direct and WireGuard only first), and the new **One of these exits** writes `[{chain: [a]}, {chain: [b]}]`, alternatives shoes takes in turn for each new connection. Each route says what shoes does with it.
- A rule written with 0.3.7's `conditions` key (the canonical spelling of `masks`) opens in the rule card and is saved under that key. A managed TUN (`auto_route: true`) adopted from YAML isn't flagged for its missing device name and address.
- The Rules page and the route breadcrumbs show a rule's masks without the `{"masks": …}` wrapper that 0.3.7's controller prints.
- Hub: changing `rule_cache_dir`, or a managed TUN's routing keys while `auto_route` is on, restarts shoes. A reload shoes does on its own (0.3.7 reloads when a remote rule source refreshes) outside an apply is logged and leaves the status and the revisions alone.

### Added
- The Proxies page lists 0.3.7's Relay nodes (a group's multi-hop member) under Chains with their hops, and the Exits page names a picked Relay's hops.
- The connection drawer shows the sniffed protocol (STUN or DTLS) when shoes reports one.
- shoes' `LICENSE`, `THIRD_PARTY_NOTICES.md` and `licenses/` ship with it: in the image under `/usr/share/licenses/shoes/`, and from `install.sh` under `/usr/local/share/licenses/shoes/`, removed with the binary on uninstall.

### Removed
- Fallback exit groups and their health check: shoes 0.3.7 has neither.

### Fixed
- The schema's hover text for an alias key without a description of its own read "undefined".

## [0.3.3] — 2026-11-07

0.3.2 was tagged but never published, so this release also carries its fixes: the Config editor's schema autocomplete for first keys and values, and Enter indenting under a bare `key:` (see 0.3.2 below).

Milestone 3, stages 1 to 5 (spec 27): listeners, exits, routing, certificates and global settings from forms instead of YAML.

### Added
- After an apply (a form's save, a row action or Adopt) every entries page says how it went under its header, in the Config page's words ("Applied revision 17. shoes confirmed it."), until you dismiss it or start the next change.
- The review diff on the entries pages hides every secret (passwords, private and pre-shared keys, UUIDs, a PEM's text) on both sides as "[hidden N]" until you press Show secrets, and a changed secret still shows as changed. The diff opens folded to the change, three lines either side, with Show all lines, under the heading "Changes to panel.shoes.yaml".
- An edited entry's unsaved draft shows on its row after a reload, with Resume and Discard, as a new entry's does.
- The Config page links to every page that can adopt what the YAML editor holds: Listeners, Exits, Routing, Certificates and Global.
- Settings that were a YAML block are fields now: TCP options, H2mux and Trojan's Shadowsocks layer (each a switch), XHTTP limits and the client's pool, resource limits on TUN and WireGuard, VLESS encryption limits, and AnyTLS and NaiveProxy users as cards.
- The Routing page's DNS groups card has its own Add DNS group button.
- Routing page (hub mode): every rule group and DNS group from the panel, the YAML editor and `main.yaml`, with its kind, a one-line summary and the entries that use it. Add a rule group, a group of rule-set files or a DNS group (blank, or the Cloudflare, Google, Quad9 and fake IP for TUN presets). Disable, delete, adopt and move back to YAML as on the other pages; deleting, disabling or renaming a group in use warns first and lists its users.
- The rules form: each rule is a card of conditions (domain and its subdomains, exact domain, subdomains only, pattern, keyword, regex, IP range, port, port range, a rule-set group or file, everything, shoes' legacy address masks) and an action: direct, through an exit, through a chain of exits, or block. A Match the conditions can't show (`all`, `not`, a nested `any`) stays a YAML block on its card, saved exactly as written, and any Match can be switched to YAML and back. Switching a rule to Block keeps its route and rewritten destination and brings them back on an allow action. A rule written the short way (`mask`, one predicate, legacy strings) saves back unchanged.
- Rule-set files: paths on the hub's machine (shown resolved against the config folder), with the format detected from the extension and a geosite code and attributes for `.dat` files. **Reload shoes** reads replaced files again, with no config change and no revision, for rule-set files and PEM files alike.
- The DNS form: server cards that reorder (system, UDP, TCP, TLS, HTTPS, HTTP/3, or another DNS group), a bootstrap resolver, a route through an exit or a chain for the protocols that take one, and fake IP (off, shoes' defaults, or custom ranges, size and state file). The form flags what shoes 0.3.6 refuses: unknown or circular groups, a hostname bootstrap, UDP and HTTP/3 off the direct route, a fake IP range with host bits or one that covers a server or TUN address; a hostname server without a bootstrap only warns.
- Certificates page (hub mode): certificate sources (a certificate and key on disk, or ACME) and PEMs (a path or the PEM text, which stays hidden behind Show and in View YAML), with the listeners that use each. The ACME form fetches the CA's terms of service through the hub, writes them only once you tick "I accept these terms", proposes a new state folder when the CA or domains change, and checks the challenge against the listeners (HTTP-01 ports, TLS-ALPN-01 coverage). An ACME row links to its issuance lines in Logs.
- TLS targets (the default one included) and QUIC listeners pick their identity: a certificate source, or a certificate and key with PEM names offered from every source. A save never writes both, nor half of a pair; an adopted entry with both is flagged and left as it is.
- Global page (hub mode): the process-wide limits (connections, per-IP connections, streams, UDP destinations, QUIC memory, windows and buffers in KiB or MiB, the drain time after a reload), with shoes' defaults shown, and a switch that remembers selector picks across restarts (the selection cache), reviewed as a restart. A limits entry in the YAML editor shows there with Adopt; one in `main.yaml` is read-only.
- Hub: rule group, DNS group, certificate source, PEM, `global_limits` and `cache_file_path` entries in the entries routes, check, Adopt and Edit as YAML; `POST config/reload` (a checked reload with no revision); `generate/acme-terms` (the hub's one outbound request: HTTPS only, no redirects, 64 KiB, 5 s, Mozilla's roots, rustls with ring); `/status` `dirs` and the `forms-routing`, `forms-certificates` and `forms-global` feature flags.
- Exits page (hub mode): every client group shoes connects out through, from the panel, the YAML editor and `main.yaml`, with its type, a line per member (`nl-1 · VLESS · Reality · 203.0.113.7:443`), the controller's current pick (a selector's choice, a URL test's fastest member with its delay, a fallback's member) linked to the Proxies page, and the entries that use it. Add one server (a group named after the exit, holding one client) or a group of existing exits: selector, URL test, fallback or round robin. Disable, reorder, delete, adopt and move back to YAML as on the Listeners page.
- Client forms for every client protocol in shoes 0.3.6 (VLESS, VMess, Trojan, Shadowsocks, Snell, AnyTLS, NaiveProxy, SOCKS, HTTP, WireGuard, Port forward, direct) and the TLS, Reality, ShadowTLS, WebSocket and XHTTP wrappers, with a picker that offers only what shoes nests. A WireGuard client generates its own key pair. Where an exit can't carry UDP (SOCKS, HTTP, Trojan without H2mux, NaiveProxy, Port forward) the form says so.
- The group form: members as cards that reorder, each another exit or a server written inline; switching the type keeps the members and remembers the settings the new type drops; a URL test starts with a probe URL, a fallback with a health check. The form flags what shoes 0.3.6 refuses before you save: an unnamed selector member, repeated members, a cycle or an unknown exit, a name another entry or inline client already has, an out-of-range interval or timeout, a probe URL shoes won't call.
- Route a listener through an exit, or through a chain of exits with a pool at any hop, from its routing choice and the Add Listener dialog. Each hop is checked against the exits it names: direct, WireGuard and XHTTP over QUIC only at the first hop.
- Deleting, disabling or renaming an exit that other entries use warns first and lists them, and renaming one a selector picks from says the saved pick goes.
- Hub: client groups in the entries routes, check, Adopt and Edit as YAML (revisions read "Add exit nl", "Edit exit nl"), and the `forms-exits` feature flag. The name check now covers inline client names in group members, rule chains and pools.
- Forms for every other server protocol and wrapper in shoes 0.3.6: VMess, Snell, NaiveProxy, WireGuard, Port forward, ShadowTLS targets (with a remote or local handshake), WebSocket targets and XHTTP. A wrapper's protocol picker offers only what shoes accepts inside it, and the forms flag what shoes 0.3.6 refuses before you save: XHTTP's HTTP version against its TLS ALPN, Reality or QUIC listener, WireGuard's address, UDP transport, MTU and explicit routing, VMess without AEAD, one server name in two kinds of target.
- WireGuard listeners: add peers with new keys (the peer's private key is shown once, for the client's config, and the next free tunnel address is filled in), and the form shows the interface's public key, derived from its private key.
- Routing and DNS for each listener as a choice instead of YAML: everything direct, block everything, a rule group, or your own rules; the system resolver, a DNS group, or your own DNS.
- TUN devices on the Listeners page: add one from the Add dialog, edit it in its own form, adopt one from the YAML editor.
- Hub: TUN entries in the entries routes, the `wireguard-public-key` generator, and the `forms-server-all` feature flag.
- Listeners page (hub mode): every listener shoes runs, from the panel, the YAML editor and `main.yaml`, with its protocol and layers, address and live connection count. Add one from a preset (VLESS + Reality + Vision, Hysteria2, TUIC v5, Trojan + TLS, Shadowsocks 2022, AnyTLS, SOCKS5, HTTP) or an empty form for VLESS, Hysteria2, TUIC, Trojan, Shadowsocks, AnyTLS, SOCKS, HTTP or Mixed. Keys, UUIDs and passwords are generated for you, the address gets a free port, and every save goes through the review dialog and the apply pipeline. Disable, enable, reorder and delete listeners from the list; fields the form doesn't know stay in an "Other fields" YAML box, and "View YAML" shows what will be written.
- Presets that need a TLS certificate (Hysteria2, TUIC, Trojan, AnyTLS) open with the certificate field flagged, since the panel can't make one. The Reality preset borrows `www.google.com` as its target so it works as generated, and asks you to pick a site of your own.
- Adopt turns a listener you wrote in the YAML editor into a panel-managed one; Edit as YAML moves it back. The comment lines directly above the entry and the comments inside it don't survive the move, and the dialog says so. Nothing else in the YAML text changes.
- Unsaved listener forms survive a reload, per hub and user. They are cleared on save, discard and sign-out, kept when the session merely expires, and dropped after 24 hours.
- History names the entries a revision added, changed or removed (`#<id>` for an unnamed one), and restoring a revision brings back the panel-managed listeners as well as the YAML text.
- Hub: entries routes under `/api/v1/entries` and key generators under `/api/v1/generate` (Reality and ML-DSA-65 key pairs, the Reality public key for a stored private key, Shadowsocks 2022 passwords, UUIDs, VLESS encryption strings, WireGuard key pairs, Reality short ids). The `/status` feature flags `forms-listeners` and `forms-adopt` gate the page. Mock: `VITE_MOCK_HUB=true` covers all of it.

### Changed
- Deleting or disabling an entry that others use asks you to tick "I understand N entries use X" before Apply, and a refusal keeps the list of users beside shoes' message.
- The Disable, Enable and Delete reviews say whether shoes reloads or restarts, as Add and Save do. Hub: `entries/check` takes `enabled`.
- A new ACME source starts on Let's Encrypt staging. It can't be saved with terms of service it hasn't accepted, a pasted terms URL has to be accepted or cleared, and a directory change that clears the acceptance says so. A source with stored terms opens with them and fetches only on Check again or a directory change.
- The hub's duplicate-name message calls a panel row by its kind and name ("the panel's DNS group `x`", "the panel's global limits"), not "panel entry 10".
- "Used by" names an unnamed listener by its address and protocol ("0.0.0.0:443 · Trojan · TLS").
- The Vision switch shows only where shoes takes it: VLESS directly inside, without native encryption.
- Form problems read in the panel's words in both languages: "Enter a whole number." rather than ajv's type names, one message for a value two rules flag, and a size's range in the unit you're typing.
- Every input, select and textarea shows the buttons' focus ring, in both themes.
- The Russian copy was read against the English: one term per idea across the pages, natural phrasing, one register.
- The review and Add dialogs pin their buttons to the bottom edge, so Apply is on the first screen on a phone.
- A second `global_limits` or `cache_file_path` anywhere (panel, YAML editor or `main.yaml`) is refused by the hub before `shoes check`, as shoes allows one of each, and adding, changing or removing the selection cache's path is reviewed and applied as a restart.
- On phones (768 px and narrower) the top bar no longer runs off the screen. The Configure pages (Listeners, Exits, Routing, Certificates, Global and Config, hub mode) fold into one Configure item that opens a menu, and Settings, the theme toggle and sign-out or lock move into a More menu, which also shows the connection status. Direct mode has no Configure item; its More menu holds the same controls.
- Names must be unique within their kind, as shoes 0.3.6 requires: rule groups, PEMs, DNS groups and certificate sources each have their own namespace, and servers, TUNs and client groups share the controller's names. The hub refuses a duplicate across panel entries, the YAML editor and `main.yaml` with a message naming the other entry, before `shoes check` runs.

### Fixed
- A save refused because someone else applied first now says on every entries page, not only Listeners, when the entry you were editing changed too.
- Focus came back to `<body>` after a review dialog opened from a form's Save, the Config page's Apply, a History row's buttons or the cache switch. It now returns to the control that opened it.
- A new Match switched to YAML opened flagged, and saving it empty listed problems about other rule shapes; it now opens clean and shows only "Add at least one condition.".
- The Add dialogs scrolled sideways at 375 px.
- The Connections, Proxies and Rules controls were 22–40 px tall at 768 px; they now meet the 44 px touch size, and the Settings selects have labels.
- The Global page's cache card had no chevron on its More options.
- shoes now runs in the config folder, as `shoes check` does, so a relative PEM path or cache path resolves to the same file at runtime as in the check.
- On a phone, two choices side by side in a form (a rule's action and its exit, a DNS bootstrap and its URL, a listener's routing and its rule group) cut their text short under the select's arrow. A long choice now wraps to its own line.
- On a phone the protocol picker cut long names short ("TLS, Reality и ShadowTLS"). It now keeps room for the name, and the docs link wraps below it.
- The Listeners page's form rendered empty on the hub: the panel built its schema validator in the browser with `new Function`, which the hub's Content Security Policy forbids. The validator is now compiled when the panel is built, and the bundle check fails on any code that evaluates strings.
- The comparison that decides between a reload and a restart now reads plain YAML values the way shoes does (serde_yaml 0.9): `0123` stays text, `0x1F` and `0b11` are numbers, so a change between such values is judged as shoes would see it.

## [0.3.2] — 2026-11-05

### Fixed
- The Config editor's schema autocomplete offered nothing for the first key of an entry or a nested block, and nothing for values such as a protocol's `type` or `transport` (#66). The panel now resolves completions against the schema itself: keys for half-typed lines, enum and boolean values, and a protocol's own keys once its `type` is set. Accepting a key with suggested values opens them.
- Enter after a bare `key:` in the Config editor now indents the next line under the key (it stayed level with the key).

## [0.3.1] — 2026-11-05

### Fixed
- The Config page's editor failed to load in production builds ("Couldn't load the editor"): the `codemirror` chunk and the `YamlEditor` chunk imported each other, so `codemirror-json-schema`'s `loglevel` wrapper was undefined when the chunk ran. The `codemirror` chunk now takes its dependencies, the preload helper keeps a chunk of its own, and `check-bundle` fails on any static import cycle between chunks.

## [0.3.0] — 2026-11-05

Milestone 2: shoes-admin applies config changes through a checked, confirmed, revisioned pipeline, and the panel gets a YAML editor for them.

### Added
- Apply pipeline (spec 26, milestone 2): shoes-admin renders `panel.shoes.yaml`, checks it with `shoes check`, swaps it atomically, reloads shoes with SIGHUP (or restarts it when the change needs that) and confirms from shoes' own output. A refused change is rolled back; a reload shoes never confirms is reported as unconfirmed. Applies are batched, every attempt is kept as a revision (the latest 200) with restore, and a file edited by hand is reported as drift until you import or overwrite it. New routes under `/api/v1/config`, and the `config-apply` feature flag in `/status`.
- Config view: a YAML editor (CodeMirror 6, loaded only on `/config`) with completion and hover from the new shoes v0.3.6 schema (`schema/`), name completion, a Problems tab with line jumps, a read-only `main.yaml` tab, and History. Apply goes through a review dialog with a diff and the reload impact. Drafts survive a reload; the editor is read-only on phones. Mock: `VITE_MOCK_HUB=true`.
- A hand-written JSON Schema for shoes v0.3.6 configs, served at `GET /api/v1/config/schema` and tested against shoes' own examples.

### Fixed
- Late answers from shoes: a `Servers ready` or `Reload rejected` that arrives after an apply ended `unconfirmed` now settles that apply. It upgrades it to `applied`, or marks it `rejected` and puts the live config back on disk. The answer is never taken as the next apply's confirmation.
- Restart-only detection matches entries by identity (TUN `device_name`/`device_fd`, the owner of a `fake_ip` block), so inserting an unrelated entry no longer forces a full restart.
- A fatal drift Import on an install with no live revision rolls back to the empty config instead of the failed hand edit. The stale `panel.shoes.yaml.prev` is removed after such a rollback.
- Batched applies check each request's own revision and cap the window from the first arrival. A database error during a rollback no longer leaves false drift. `/api/v1/status` no longer reads the config file.
- An oversized request body gets 413 even without `If-Match`.
- The schema accepts `null` for every YAML-facing optional field in shoes v0.3.6, except four that shoes rejects (`cache_file_path`, client `transport`, group `health_check`, DNS `native_cache_secs`).
- An interrupted confirm-time check in the review dialog shows its own message, in the current language.

### Changed
- The schema is generated by `tools/gen-shoes-schema.mjs`, and a test fails if the committed schema drifts from it.
- `check-bundle` also caps the initial JS load.
- The research notes describe the pinned shoes v0.3.6, with master-only facts marked.

## [0.2.0] — 2026-11-05

Phase 1 of the panel is complete: Connections, the route-flow dashboard, Proxies, Rules and Logs, in English and Russian, after a design and accessibility pass.

### Added
- English and Russian. The panel follows the browser's language until you pick one in Settings → Appearance; the choice is remembered and applies before the first paint. Numbers, sizes and durations are localised (`1,5 МиБ`, `2 ч 5 мин`). Onest draws Cyrillic beside Outfit. Built on vue-i18n 11 with typed keys; `npm run lint` (new, in CI with the frontend tests) fails on untranslated text in templates, unknown keys or a key missing in either language.
- Logs view: a live tail of shoes' `/logs` stream. Pick the level (each level is its own stream, so switching starts a fresh buffer), search the last 1000 lines, pause, wrap and clear. The view follows the newest line until you scroll up, then offers "Jump to latest (N new)". IP addresses and hosts in a line link to the matching connections. A note explains when shoes' own log level (from `/configs`) hides the selected level, and a stream that stays quiet for 30 s gets the `RUST_LOG` hint. Mock: `VITE_MOCK_LOG_RATE` sets lines per second for load tests.
- Proxies view: group cards with selector switching (optimistic, rolled back with shoes' message on error), URL-test health in text and shape, per-member delay with sparklines and live traffic share, per-member and per-group latency tests (timeout and failure shown distinctly, at most 8 at once), and exits with live traffic. Polls every 5 s while visible.
- Rules view: rules grouped by listener in match order, with target chips labelled by kind (REJECT hatched), live hits per rule and search.
- Settings → Appearance: "Latency test URL".
- Connections view: a live table of open connections with route breadcrumbs, per-connection rates, totals and age. Search and facet filters live in the URL, and any column sorts. Pause, a details drawer (setup notes, raw JSON, copy), close one, and close all with typed confirmation. Pre-reload connections are tagged. Cards on phones; virtualized past 200 rows.
- Route flow on the dashboard: listeners → groups → exits, band width by bytes/s or open connections. Hovering or focusing a node highlights its paths and shows rate, open connections and bytes moved; clicking opens Connections filtered to it. Idle listeners from `/rules` are drawn hollow. Ranked lists below 768 px. Replaces the Listeners card.
- Top destinations card, and peak and average on the Traffic card, plus a crosshair that pauses the chart while hovering.
- Mock: `VITE_MOCK_CONNECTIONS` sets the table size for load tests; long-lived, pre-reload and noted connections; an idle listener (`ss-legacy`).
- "Test connection" in the server forms: checks `/version` with the URL and secret as typed, and explains wrong secrets, CORS, mixed content and non-shoes endpoints.
- The sidebar badge shows stream health: Live, Reconnecting, Offline (unreachable for 30 s) or Error.

### Changed
- Design system recorded in `DESIGN.md` ("The Patch Board") with an Impeccable sidecar; product context in `PRODUCT.md`.
- Fonts are bundled (Fontsource: Outfit variable, IBM Plex Mono 400/500/600) instead of loaded from Google Fonts. The panel makes no third-party requests, and the hub's CSP is now `font-src 'self'` with Google removed from `style-src`.
- Root font size is a percentage, so the browser's text-size setting applies.

### Fixed
- Top bar on phones and tablets: since Logs made it six items, the first one could be pushed out of reach on tablets and the last one sat under the theme button on phones. Up to 768 px the bar now shows icons only (labels stay as `aria-label`), and all six fit at 375 px.
- Contrast: muted text now passes WCAG AA in both themes (#7f857e dark, #6a6f65 light), and the light theme has its own amber (#865e13) and red (#bb2f3c), with a slightly deeper olive accent (#48740e); all three keep 4.5:1 on the hover fill. Muted text in hovered, focused and selected Connections rows lifts to the secondary grey. Error banners and danger buttons use opaque tints that keep red text at 4.5:1 or better.
- Touch targets: Settings controls, Rules chips and titles, Proxies names and phone nav items are at least 44 px on touch screens, including touch laptops (`pointer: coarse`).
- Reduced motion: card and view entrances fade without sliding, live dots stop pulsing, and the details drawer fades instead of sliding.
- Rules: live hits are marked with a dot in the Now column instead of a row stripe.
- Settings → Servers in passphrase mode: editing a server filled the form with the encrypted secret, so saving sealed the ciphertext again and broke the server. Adding a server stored its secret unencrypted. The form now shows the decrypted secret, and adds are sealed.
- The page no longer widens past the viewport when its content is wider (`.main-content` gets `min-width: 0`). Below 540 px, nav items show icons only, so three items fit in the top bar.
- A stream closed with code 1009 (frame over shoes' 32 MiB limit) stops with an explanation instead of retrying.
- A wrong controller secret no longer reconnects forever: after three refused upgrades the stream checks `/version` and stops with "Wrong secret." until the server entry changes.

## [0.1.0] — 2026-11-04

The panel now targets upstream [shoes](https://github.com/cfal/shoes) instead of docker-amneziawg.

### Added (shoes-admin sidecar, spec 25)
- `shoes-admin`: a Rust sidecar that supervises stock shoes, stores one admin account in SQLite, serves the panel under a random HTTPS path and proxies the controller. Subcommands: `init`, `serve`, `reset-password`, `version`.
- Install with Docker Compose (`deploy/docker-compose.yml`, image `ghcr.io/ayastrebov/shoes-admin`) or `install.sh` (systemd, x86_64 and aarch64 musl).
- Panel hub mode: cookie sign-in, session expiry redirect, account settings (password change). Direct mode is unchanged.
- Releases attach `shoes-admin-<version>-<arch>-unknown-linux-musl.tar.gz` with `.sha256` files and a baked `install.sh`, and push the `shoes-admin` image.

### Changed (upstream shoes)
- **Breaking:** the controller is upstream shoes' built-in Clash API (`clash_api_address` entry, required `secret`, `cors_origins`), not the fork's `clash-api` feature. Release binaries work without a custom build.
- Types, mock and dashboard follow upstream payloads: UUID connection ids, per-flow config generation, traffic totals on `/traffic`, structured logs, URL-test groups. `/metrics` and the untracked count are gone.
- The Listeners card shows idle listeners too (names from `/rules`). The Instance card shows the config generation.
- The server secret is required.

### Added (upstream shoes)
- API client: `selectProxy` (switch a selector), `testDelay`, `testGroupDelay`.

### Changed
- **Breaking:** the panel talks to shoes' Clash-compatible controller (`clash_api` block). A server entry is now the controller URL plus the optional `clash_api.secret`. REST calls send `Authorization: Bearer`; WebSocket streams send `?token=`. The docker-amneziawg REST API is no longer supported.
- **Breaking:** the Docker image is renamed to `ghcr.io/<owner>/shoes-panel`, and release archives to `shoes-panel-<version>-dist.{zip,tar.gz}`. The old `docker-amneziawg-web-panel` image gets no further updates.
- New chartreuse-on-black palette, dot-grid background, and a new BrandMark logo and favicon.
- Live data streams are refcounted per stream, reconnect with backoff (1 s up to 30 s), and reconnect to the new server when the active server changes.

### Added (panel)
- Dashboard: traffic card with live up/down rate, session totals and a 2-minute chart; instance card (version, controller, memory, open and untracked connections, log level, TUN); active listeners card.
- Mock controller that mirrors shoes' routes, status codes and stream behaviour, for UI work without a shoes instance.
- Settings page with servers, authentication, appearance (theme, date format, byte units) and about sections.

### Removed
- Peers list, peer detail view, peer search/filter toolbar, and the AWG server, tunnel and system-stats cards.
- The `/api/v1/ws/stats` WebSocket client (`useWebSocket`).

### Added (packaging and releases)
- Docker image build with multi-arch support (`linux/amd64`, `linux/arm64`) published to GHCR.
- Runtime configuration via `/config.json` — env vars `PANEL_API_URL`, `PANEL_AUTH_MODE`, `PANEL_BASE_PATH`, and `PANEL_PORT` are applied at container start without rebuilding.
- GitHub Releases automation: pushing a signed `v*.*.*` tag creates a release with bundled `dist/` archives, SHA-256 checksums, cosign signatures, and changelog highlights.
- Healthcheck endpoint in the Docker image.

[unreleased]: https://github.com/AYastrebov/signalbox/compare/v0.4.5...HEAD
[0.4.6]: https://github.com/AYastrebov/signalbox/compare/v0.4.5...v0.4.6
[0.4.5]: https://github.com/AYastrebov/signalbox/compare/v0.4.4...v0.4.5
[0.4.4]: https://github.com/AYastrebov/signalbox/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/AYastrebov/signalbox/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/AYastrebov/signalbox/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/AYastrebov/signalbox/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/AYastrebov/signalbox/compare/v0.3.6...v0.4.0
[0.3.6]: https://github.com/AYastrebov/signalbox/compare/v0.3.5...v0.3.6
[0.3.5]: https://github.com/AYastrebov/signalbox/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/AYastrebov/signalbox/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/AYastrebov/signalbox/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/AYastrebov/signalbox/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/AYastrebov/signalbox/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/AYastrebov/signalbox/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/AYastrebov/signalbox/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/AYastrebov/signalbox/releases/tag/v0.1.0
