#!/usr/bin/env python3
"""Samples the controller's /connections as the hub would and attributes each
connection's bytes by where it arrived.

  sample.py <interval-seconds> <out.json>     (stops on SIGTERM or SIGINT)

A poll returns the same snapshot the WebSocket stream sends, so polling at the
stream's interval measures the same error. Each connection counts for the
largest totals a snapshot showed; what it moved after its last snapshot, and a
connection no snapshot saw, are lost. The process-wide totals in the last
snapshot are exact (shoes folds closed connections into them).

A shoes that sends `shoesScopeTotals` (cumulative bytes per inbound and scope,
closed connections included) is also read that way: "exact" in the output is
each scope's growth between the first and the last poll.
"""
import json
import re
import signal
import sys
import time
import urllib.request

interval, out = float(sys.argv[1]), sys.argv[2]
seen = {}
last = {}
first_scopes = None
stop = False


def done(*_):
    global stop
    stop = True


signal.signal(signal.SIGTERM, done)
signal.signal(signal.SIGINT, done)


def poll():
    req = urllib.request.Request("http://127.0.0.1:9090/connections", headers={"Authorization": "Bearer lab"})
    return json.load(urllib.request.urlopen(req, timeout=5))


def scopes(snapshot):
    return {f"{t['inbound']} {t['scope']}": (t["upload"], t["download"]) for t in snapshot.get("shoesScopeTotals") or []}


polls = 0
while True:
    began = time.monotonic()
    try:
        last = poll()
        polls += 1
        if first_scopes is None:
            first_scopes = scopes(last)
        for conn in last.get("connections") or []:
            scope = re.match(r"^(\S+) \(([^)]*)\)", conn["rulePayload"])
            key = f"{conn['metadata']['inboundName']} {scope.group(2) if scope else '?'}"
            seen[conn["id"]] = (key, conn["upload"], conn["download"])
    except Exception as e:  # a poll during a reload may fail; the next one catches up
        print("poll failed:", e, file=sys.stderr)
    if stop:
        break
    time.sleep(max(0.0, interval - (time.monotonic() - began)))

by = {}
for key, up, down in seen.values():
    b = by.setdefault(key, {"connections": 0, "upload": 0, "download": 0})
    b["connections"] += 1
    b["upload"] += up
    b["download"] += down
exact = None
if "shoesScopeTotals" in last:
    exact = {}
    for key, (up, down) in scopes(last).items():
        up0, down0 = (first_scopes or {}).get(key, (0, 0))
        if (up - up0, down - down0) != (0, 0):
            exact[key] = {"upload": up - up0, "download": down - down0}
json.dump(
    {
        "interval": interval,
        "polls": polls,
        "by": by,
        "exact": exact,
        "uploadTotal": last.get("uploadTotal"),
        "downloadTotal": last.get("downloadTotal"),
    },
    open(out, "w"),
    indent=1,
)
