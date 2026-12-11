# Security

## Reporting a problem

Please don't open a public issue. Use [**Report a vulnerability**](https://github.com/AYastrebov/shoes-panel/security/advisories/new) on the repository's Security tab, which only the maintainer sees. Say which version you run, how, and what an attacker needs. Remove keys, passwords and your panel's address from anything you attach.

This is a one-person project: expect a first answer within a week or so, and credit in the release notes if you'd like it.

Problems in the proxy itself belong to [shoes](https://github.com/cfal/shoes), unless they come from a change in [the fork](https://github.com/AYastrebov/shoes) the hub runs.

## Supported versions

Only the latest release gets fixes.

## What the hub protects, and how

- **The panel** is served over HTTPS under a random path; anything else on the port is an empty 404. Sign-in is rate-limited per address, passwords are stored as Argon2 hashes, and the session cookie is `HttpOnly`, `SameSite=Strict` and `Secure`.
- **The controller's secret** never reaches the browser. The hub adds it when it passes a request on.
- **API tokens** are stored as hashes. Read-only tokens, and every MCP client, get configs with passwords and keys hidden.
- **Code from MCP clients** runs in a process of its own, with no files, network or credentials.
- **Releases** can be verified: container images are signed with cosign, tags with SSH, and `install.sh` checks what it downloads against SHA-256 sums.

What it doesn't protect from: someone with root on the server, or with your admin password. Share links, client configs and backups hold working credentials, so treat them like passwords.
