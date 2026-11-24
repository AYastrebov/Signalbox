#!/usr/bin/env python3
"""Writes the spike's shoes configs: one server with every placement from
spec 24 section 6, and one client with a SOCKS inbound per user and placement.

  gen.py <out-dir> <users> [dedicated-count] [reload_grace_secs or -] [inherit]

Each shared target carries its own rules (override_rules) unless "inherit" is
given: a target that inherits the listener's rules reports the listener's
scope, root, on its connections.

Ports (all on 127.0.0.1):
  9090          the server's controller (secret "lab")
  20000 + i     dedicated: one VLESS listener per user, named ded.u<i>
  21000         shared, per-user path: WebSocket targets /u<i>, VLESS inside
  22000         shared, per-user SNI: TLS targets u<i>.lab.test, VLESS inside
  23000         shared, user list: AnyTLS users inside TLS
  30000 + i     client SOCKS -> dedicated
  31000 + i     client SOCKS -> path
  32000 + i     client SOCKS -> SNI
  33000 + i     client SOCKS -> user list
"""
import hashlib
import sys
import uuid

out, users = sys.argv[1], int(sys.argv[2])
dedicated = int(sys.argv[3]) if len(sys.argv) > 3 else users
grace = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] != "-" else None
inherit = len(sys.argv) > 5 and sys.argv[5] == "inherit"


def uid(i):
    # Derived, as the hub would derive it from a user's secret. shoes refuses a
    # user_id that isn't a version 4 UUID, so the version bits are set.
    digest = hashlib.sha256(f"u{i}.lab.test".encode()).digest()[:16]
    return str(uuid.UUID(bytes=digest, version=4))


ALLOW = """  rules:
    - mask: 0.0.0.0/0
      action: allow
      client_chain: direct
"""

s = ['- clash_api_address: "127.0.0.1:9090"\n  secret: "lab"\n']
if grace is not None:
    s.append(f"- global_settings:\n    reload_grace_secs: {grace}\n")
for i in range(1, dedicated + 1):
    s.append(
        f"- name: ded.u{i}\n  address: 127.0.0.1:{20000 + i}\n"
        f"  protocol:\n    type: vless\n    user_id: {uid(i)}\n" + ALLOW
    )
OWN = "" if inherit else (
    "        override_rules:\n          - mask: 0.0.0.0/0\n            action: allow\n            client_chain: direct\n"
)
targets = "".join(
    f"      - matching_path: /u{i}\n        protocol:\n          type: vless\n          user_id: {uid(i)}\n" + OWN
    for i in range(1, users + 1)
)
s.append("- name: shared-ws\n  address: 127.0.0.1:21000\n  protocol:\n    type: ws\n    targets:\n" + targets + ALLOW)
sni = "".join(
    f"      u{i}.lab.test:\n        cert: cert.pem\n        key: key.pem\n"
    f"        protocol:\n          type: vless\n          user_id: {uid(i)}\n" + OWN
    for i in range(1, users + 1)
)
s.append("- name: shared-sni\n  address: 127.0.0.1:22000\n  protocol:\n    type: tls\n    tls_targets:\n" + sni + ALLOW)
names = "".join(f"            - name: u{i}\n              password: pw-u{i}\n" for i in range(1, users + 1))
s.append(
    "- name: shared-list\n  address: 127.0.0.1:23000\n  protocol:\n    type: tls\n    tls_targets:\n"
    "      list.lab.test:\n        cert: cert.pem\n        key: key.pem\n"
    "        protocol:\n          type: anytls\n          users:\n" + names + ALLOW
)
open(f"{out}/server.yaml", "w").write("".join(s))


def socks(port, chain):
    return (
        f"- address: 127.0.0.1:{port}\n  protocol:\n    type: socks\n"
        f"  rules:\n    - mask: 0.0.0.0/0\n      action: allow\n      client_chain:\n{chain}"
    )


c = []
for i in range(1, users + 1):
    if i <= dedicated:
        c.append(socks(30000 + i, f"        address: 127.0.0.1:{20000 + i}\n        protocol:\n          type: vless\n          user_id: {uid(i)}\n"))
    c.append(socks(31000 + i, (
        "        address: 127.0.0.1:21000\n        protocol:\n          type: ws\n"
        f"          matching_path: /u{i}\n          protocol:\n            type: vless\n            user_id: {uid(i)}\n")))
    c.append(socks(32000 + i, (
        "        address: 127.0.0.1:22000\n        protocol:\n          type: tls\n          verify: false\n"
        f"          sni_hostname: u{i}.lab.test\n          protocol:\n            type: vless\n            user_id: {uid(i)}\n")))
    c.append(socks(33000 + i, (
        "        address: 127.0.0.1:23000\n        protocol:\n          type: tls\n          verify: false\n"
        "          sni_hostname: list.lab.test\n          protocol:\n            type: anytls\n"
        f"            password: pw-u{i}\n")))
open(f"{out}/client.yaml", "w").write("".join(c))
