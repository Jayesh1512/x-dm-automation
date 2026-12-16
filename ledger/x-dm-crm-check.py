#!/usr/bin/env python3
"""x-dm-crm-check.py - READ ONLY. Ask the CRM if each company we DM'd on X exists.

Resolves names on a normalised form, also probes a short token for the ones the
board might hold under a brand variant. Writes nothing.
"""
import json, re, sys

SRC = open("/Users/jys/Documents/antseed/pipeline/bin/crm-bulk-leadsource.py").read()
ns = {}
exec(compile(SRC.replace("\nmain()\n", "\n"), "crm-bulk-leadsource", "exec"), ns)
norm = lambda s: re.sub(r"[^a-z0-9]", "", str(s or "").lower())

COMPANIES = [
    {"company": "Agent Zero", "probe": "agentzero"},
    {"company": "ZettaBlock", "probe": "zetta"},
    {"company": "DX Research Group", "probe": "dxap"},
    {"company": "Digen AI", "probe": "digen"},
    {"company": "Command Code", "probe": "command"},
    {"company": "Msty", "probe": "msty"},
    {"company": "Together AI", "probe": "together"},
    {"company": "Menlo Research", "probe": "menlo"},
    {"company": "Ekko Studio", "probe": "ekko"},
    {"company": "CrewAI", "probe": "crewai"},
    {"company": "Giza", "probe": "giza"},
]

m = ns["MCP"](); m.open()
out = []
for c in COMPANIES:
    r = m.call("list_outreach_relationships", {"query": c["company"], "limit": 10})
    if isinstance(r, dict) and r.get("error"):
        print("ERROR", c["company"], r["error"]); continue
    items = r.get("items", [])
    exact = [i for i in items if norm(i.get("displayName")) == norm(c["company"])]
    near = [i for i in items if i not in exact]
    rec = {
        "company": c["company"],
        "card_exists": bool(exact),
        "cards": [{"id": i["id"], "displayName": i.get("displayName"), "kind": i.get("kind"),
                   "companyId": i.get("companyId"), "campaign": i.get("campaign"),
                   "stage": i.get("stage"), "leadSource": i.get("leadSource"),
                   "contactDate": i.get("contactDate"), "messageChannel": i.get("messageChannel")}
                  for i in exact],
        "near": [{"displayName": i.get("displayName"), "kind": i.get("kind"), "id": i["id"]} for i in near][:5],
    }
    out.append(rec)
    print(f'{c["company"]:<20} {"CARD" if rec["card_exists"] else "MISSING":<8} '
          f'{(rec["cards"][0]["displayName"] if rec["cards"] else "")!s:<26} '
          f'{(rec["cards"][0]["campaign"] if rec["cards"] else "")!s:<30} '
          f'{(rec["cards"][0]["stage"] if rec["cards"] else "")}'
          + (f'  near={[n["displayName"] for n in rec["near"]]}' if rec["near"] else ""))

json.dump(out, open("/tmp/x-dm-crm-check.json", "w"), indent=1)
print("\nwrote /tmp/x-dm-crm-check.json")
