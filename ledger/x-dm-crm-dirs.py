#!/usr/bin/env python3
"""x-dm-crm-dirs.py - finish the company directory rows for the X DM cohort.

The rows exist but several are bare stubs: empty domains, null workstream, a garbled
catalogue summary ('32.Agent ZeroBuild autonomous AI agents effortlessly.'). update_company
overwrites summary wholesale, so each row gets a clean one-liner plus the X DM note.
Reads expectedVersion immediately before every write; re-running is a no-op diff.
"""
import json, re, sys

SRC = open("/Users/jys/Documents/antseed/pipeline/bin/crm-bulk-leadsource.py").read()
ns = {}
exec(compile(SRC.replace("\nmain()\n", "\n"), "crm-bulk-leadsource", "exec"), ns)
m = ns["MCP"](); m.open()

FIX = {
 "Descript": ("descript.com", "Buyer",
   "Text-based video and podcast editor with AI transcription and clip finding."),
 "Cline": ("cline.bot", "Buyer",
   "Open-source coding agent acquired by Replit; 15M downloads, 100K+ daily active users."),
 "Dify": ("dify.ai", "Buyer",
   "AI agent management platform for enterprises."),
 "Open WebUI": ("openwebui.com", "Buyer",
   "Self-hosted web UI for local and remote models."),
 "Agent Zero": ("agent-zero.ai", "Buyer",
   "Open-source autonomous AI agent framework (Agent Zero), cost-sensitive on model tokens."),
 "Command Code": ("commandcode.ai", "Buyer",
   "AI coding agent, reported 1.2B agent runs per month."),
 "CrewAI": ("crewai.com", "Buyer",
   "Multi-agent orchestration framework; every crew run multiplies model calls."),
 "DXAP - Agentic Trading Protocol": ("dxap.ai", "Buyer",
   "Agentic trading protocol: autonomous agents trading onchain (DX Research Group)."),
 "Digen AI": ("agent.digen.ai", "Buyer",
   "AI video generation agent."),
 "Ekko Studio": ("ekkostudio.xyz", "Buyer",
   "Local-first AI workspace for multi-agent chat, coding and visual work."),
 "Giza": ("gizatech.xyz", "Buyer",
   "Verifiable agents for onchain capital allocation."),
 "Kite AI": ("kite.ai", "Provider",
   "Agentic payment infrastructure (Kite Agent Passport); ZettaBlock is the same founder family."),
 "Menlo Research": ("jan.ai", "Buyer",
   "Jan, a local-first desktop AI client users point at any provider."),
 "Msty": ("msty.app", "Buyer",
   "Local-first desktop AI client built around provider choice and privacy."),
 "Together": ("together.ai", "Provider",
   "Inference provider (Together AI)."),
}
XDM = ("X DM outreach from the @ravikantagrawal delegate seat (2026-12-15/16): Antseed secondary "
       "inference route, one key over 700+ models, per-user spending limit.")

dry = "--dry" in sys.argv
for name, (domain, ws, what) in FIX.items():
    r = m.call("list_companies", {"query": name, "limit": 6})
    row = [c for c in (r.get("items") or []) if c.get("canonicalName") == name]
    if not row:
        print(f"{name:<34} NO DIRECTORY ROW - skipped"); continue
    c = row[0]
    doms = list(dict.fromkeys((c.get("domains") or []) + [domain]))
    want = dict(canonicalName=c["canonicalName"], aliases=c.get("aliases") or [], domains=doms,
                workstream=ws, summary=f"{what} {XDM}",
                buyerIds=c.get("buyerIds") or [], providerIds=c.get("providerIds") or [],
                evidenceIds=c.get("evidenceIds") or [])
    diff = {k: v for k, v in want.items() if (c.get(k) or None) != (v or None)}
    if not diff:
        print(f"{name:<34} already correct"); continue
    print(f"{name:<34} updating: {sorted(diff)}")
    if dry: continue
    payload = dict(want, id=c["id"], expectedVersion=c["version"],
                   idempotencyKey=f"xdm-dirfix-{re.sub(r'[^a-z0-9]','',name.lower())}-{c['version']}")
    r = m.call("update_company", payload)
    if isinstance(r, dict) and r.get("error"):
        print(f"   ERROR {r['error']}")
    else:
        print(f"   saved -> {(r.get('result') or {}).get('version', '?')}")

print("\n--- verification")
bad = 0
for name, (domain, ws, what) in FIX.items():
    r = m.call("list_companies", {"query": name, "limit": 6})
    row = [c for c in (r.get("items") or []) if c.get("canonicalName") == name]
    if not row:
        print(f"{name:<34} MISSING"); bad += 1; continue
    c = row[0]
    ok = bool(c.get("domains")) and bool(c.get("workstream")) and len(str(c.get("summary") or "")) > 40
    if not ok: bad += 1
    print(f'{name:<34} {"OK " if ok else "BAD"} dom={c.get("domains")} ws={c.get("workstream")} sum_len={len(str(c.get("summary") or ""))}')
print(f"\n{len(FIX)-bad}/{len(FIX)} directories complete")
