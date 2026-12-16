#!/usr/bin/env python3
"""x-dm-crm-probe.py - READ ONLY. Token probes + directory lookups for the X cohort.

The exact-name query above said MISSING for 10 of 11. Cards can hide under a brand
variant, and a company can exist in the directory with no card at all, so probe both.
"""
import json, re

SRC = open("/Users/jys/Documents/antseed/pipeline/bin/crm-bulk-leadsource.py").read()
ns = {}
exec(compile(SRC.replace("\nmain()\n", "\n"), "crm-bulk-leadsource", "exec"), ns)
m = ns["MCP"](); m.open()
norm = lambda s: re.sub(r"[^a-z0-9]", "", str(s or "").lower())

PROBES = ["Agent", "Zetta", "DXAP", "Digen", "Command", "Msty", "Together", "Menlo",
          "Ekko", "Crew", "Giza", "Kite", "Jan", "ekko studio"]

report = {}
for p in PROBES:
    try:
        r = m.call("list_outreach_relationships", {"query": p, "limit": 10})
    except Exception as e:
        print("ERR card", p, e); continue
    if isinstance(r, dict) and r.get("error"):
        print("ERR payload card", p, r["error"]); continue
    items = [{"displayName": i.get("displayName"), "campaign": i.get("campaign"),
              "kind": i.get("kind"), "companyId": i.get("companyId"), "stage": i.get("stage")}
             for i in r.get("items", [])]
    try:
        d = m.call("list_companies", {"query": p, "limit": 5})
    except Exception as e:
        d = {"error": str(e)}
    comps = [{"id": c.get("id"), "canonicalName": c.get("canonicalName"),
              "domains": c.get("domains")} for c in (d.get("items") or d.get("companies") or [])] \
        if isinstance(d, dict) and not d.get("error") else []
    report[p] = {"cards": items, "companies": comps, "err": (d.get("error") if isinstance(d, dict) else None)}
    print(f'--- query={p}')
    for c in items[:6]:
        print(f'    card  {c["displayName"]!s:<30} kind={c["kind"]!s:<16} campaign={c["campaign"]!s:<28} stage={c["stage"]}')
    for c in comps[:4]:
        print(f'    dir   {c["canonicalName"]!s:<30} {c["domains"]}')

json.dump(report, open("/tmp/x-dm-crm-probe.json", "w"), indent=1)
print("\nwrote /tmp/x-dm-crm-probe.json")
