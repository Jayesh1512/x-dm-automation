#!/usr/bin/env python3
"""x-dm-crm-sync.py - write the X DM cohort into the CRM.

Idempotent: idempotency keys per company/card/person mean a re-run creates nothing.
  python3 x-dm-crm-sync.py --only "Agent Zero"     # one company, full read-back
  python3 x-dm-crm-sync.py --all [--dry]

Every write is appended to ledger/crm-sync-ledger.jsonl.
"""
import json, os, re, sys, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
LEDGER = os.path.join(HERE, "crm-sync-ledger.jsonl")
MAPFILE = os.path.join(HERE, "companies.json")
if not os.path.exists(MAPFILE):
    MAPFILE = "/tmp/xdm-company-map.json"   # legacy path from the first run; ledger.py now writes companies.json
MAP = json.load(open(MAPFILE))              # company -> {people: [{handle, who, date, at}], dates: [...]}

# the CRM client is borrowed, not retyped: same handshake, same SSE parsing, same token handling
SRC = open("/Users/jys/Documents/antseed/pipeline/bin/crm-bulk-leadsource.py").read()
ns = {}
exec(compile(SRC.replace("\nmain()\n", "\n"), "crm-bulk-leadsource", "exec"), ns)

norm = lambda s: re.sub(r"[^a-z0-9]", "", str(s or "").lower())

# company -> directory facts. campaign stays "default" because none of these stubs carry
# an ICP in the sourcing DB, and edit_deal rewrites an unrecognised label to default anyway.
SPEC = {
 "Descript":           {"domain": "descript.com",         "workstream": "Buyer",  "create_dir": True,
                       "what": "Text-based video and podcast editor; AI does transcription, cleanup and clip finding."},
 "Cline":              {"domain": "cline.bot",           "workstream": "Buyer",  "create_dir": True,
                       "what": "Open-source coding agent, acquired by Replit; 15M downloads, 100K+ daily active users."},
 "Dify":               {"domain": "dify.ai",               "workstream": "Buyer",  "create_dir": True,
                       "what": "AI agent management platform for enterprises (Gartner MQ 2026 niche player)."},
 "Open WebUI":         {"domain": "openwebui.com",         "workstream": "Buyer",  "create_dir": True,
                       "what": "Self-hosted web UI for local and remote models; v0.13.0 adds a real desktop."},
 "Agent Zero":        {"domain": "agent-zero.ai",             "workstream": "Buyer",  "create_dir": True,
                       "what": "Open-source autonomous AI agent framework (Agent Zero), token-cost sensitive."},
 "CrewAI":            {"domain": "crewai.com",                "workstream": "Buyer",  "create_dir": True,
                       "what": "Multi-agent orchestration framework; every crew run multiplies model calls."},
 "Msty":              {"domain": "msty.app",                  "workstream": "Buyer",  "create_dir": True,
                       "what": "Local-first desktop AI client built around provider choice and privacy."},
 "Menlo Research":    {"domain": "jan.ai",                    "workstream": "Buyer",  "create_dir": True,
                       "what": "Jan, local-first desktop AI; users point it at any provider."},
 "Digen AI":          {"domain": "agent.digen.ai",            "workstream": "Buyer",  "create_dir": False, "what": "AI video generation agent."},
 "Command Code":      {"domain": "commandcode.ai",            "workstream": "Buyer",  "create_dir": False, "what": "Coding agent, high run volume (1.2B agent runs/month claimed)."},
 "Ekko Studio":       {"domain": "ekkostudio.xyz",            "workstream": "Buyer",  "create_dir": False, "what": "Local-first multi-agent workspace (chat, coding, visual work)."},
 "DXAP - Agentic Trading Protocol": {"domain": "dxap.ai",     "workstream": "Buyer",  "create_dir": False, "what": "Agentic trading: autonomous agents trading onchain."},
 "Giza":              {"domain": "gizatech.xyz",              "workstream": "Buyer",  "create_dir": False, "what": "Verifiable agents for onchain capital allocation. NOTE: Renckorzay's X bio now reads 'prev @gizatechxyz, multiplayer ai @egregore_xyz' - he may have moved on."},
 "Together":          {"domain": "together.ai",               "workstream": "Provider","create_dir": False, "what": "Inference provider (Together AI). Pitched the demand-side angle, not savings."},
 "Kite AI":           {"domain": "kite.ai",                   "workstream": "Provider","create_dir": False, "what": "Agentic payment infrastructure (Kite Agent Passport); pitched settlement for inference spend."},
}
EXISTING_CARD = {"Kite AI": True}   # a company-kind card already exists on the board


def log(row):
    row["logged_at"] = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
    with open(LEDGER, "a") as f:
        f.write(json.dumps(row) + "\n")


def summary_for(company, people):
    spec = SPEC[company]
    names = ", ".join(p["who"] for p in people)
    dates = ", ".join(sorted({p["date"] for p in people}))
    return (f"X DM outreach ({dates}) from the @ravikantagrawal delegated seat to {names}. "
            f"Company: {spec['what']} Message: Antseed secondary inference route - one key over 700+ models "
            f"at lower prices, no usage caps, per-user spending limit; integration is an API base-URL change. "
            f"No reply yet.")


def main():
    only = None
    if "--only" in sys.argv:
        only = sys.argv[sys.argv.index("--only") + 1]
    dry = "--dry" in sys.argv
    m = ns["MCP"](); m.open()
    todo = [only] if only else (sorted(MAP) if "--all" in sys.argv else list(MAP))

    for company in todo:
        people = MAP[company]["people"]
        spec = SPEC[company]
        print(f"\n=== {company}  ({len(people)} contact(s))")

        # 1. directory row
        d = m.call("list_companies", {"query": company, "limit": 5})
        dirs = (d.get("items") or d.get("companies") or []) if isinstance(d, dict) else []
        exact = [c for c in dirs if norm(c.get("canonicalName")) == norm(company)]
        if exact:
            company_id = exact[0]["id"]
            print(f"  directory: exists {company_id[:8]} domains={exact[0].get('domains')}")
        elif not spec["create_dir"]:
            print("  directory: MISSING but not on the create list - stopping this company")
            log({"company": company, "action": "blocked", "reason": "directory row missing"})
            continue
        else:
            print(f"  directory: creating canonicalName={company!r} domains=[{spec['domain']}]")
            if dry: continue
            r = m.call("create_company", {
                "idempotencyKey": f"xdm-dir-{norm(company)}",
                "canonicalName": company, "aliases": [], "domains": [spec["domain"]],
                "workstream": spec["workstream"], "summary": summary_for(company, people),
                "buyerIds": [], "providerIds": [], "evidenceIds": []})
            if isinstance(r, dict) and r.get("error"):
                print("  create_company ERROR", r["error"]); log({"company": company, "action": "create_company_error", "error": r["error"]}); continue
            company_id = (r.get("result") or {}).get("id") or r.get("id")
            log({"company": company, "action": "create_company", "company_id": company_id})
            rb = m.call("list_companies", {"query": company, "limit": 5})
            row = [c for c in (rb.get("items") or []) if norm(c.get("canonicalName")) == norm(company)]
            print(f"  directory read-back: {'OK ' + str(row[0].get('domains')) if row else 'MISSING'}")
            company_id = row[0]["id"] if row else company_id

        # 2. relationship card
        cards = m.call("list_outreach_relationships", {"query": company, "limit": 10}).get("items", [])
        mine = [c for c in cards if norm(c.get("displayName")) == norm(company)]
        company_cards = [c for c in mine if c.get("kind") == "company"]
        stubs = [c for c in mine if c.get("kind") != "company"]
        contact_date = sorted({p["date"] for p in people})[0]
        if company_cards:
            card = company_cards[0]
            rid = card["id"]
            print(f"  card: exists {rid[:8]} kind=company campaign={card.get('campaign')} - appending, not replacing")
            if not dry:
                existing = str(card.get("summary") or "").strip()
                line = summary_for(company, people)
                newsum = (existing + "\n\n" + line) if existing and line not in existing else (existing or line)
                r = m.call("edit_deal", {"id": rid, "summary": newsum,
                                         "reason": "X DM cohort backfill: append the X DM touch to the existing card summary"})
                log({"company": company, "action": "edit_deal_append", "relationship_id": rid,
                     "ok": not (isinstance(r, dict) and r.get("error")),
                     "error": (r or {}).get("error") if isinstance(r, dict) else None})
        else:
            if stubs:
                print(f"  card: only a {stubs[0].get('kind')} stub exists ({stubs[0]['id'][:8]}), creating the company card")
            print(f"  card: creating (contactDate {contact_date})")
            if dry: continue
            r = m.call("create_crm_card", {
                "idempotencyKey": f"xdm-card-{norm(company)}",
                "companyName": company, "campaign": "default", "stage": "lead",
                "summary": summary_for(company, people), "workstream": spec["workstream"],
                "messageChannel": "x", "leadSource": "Outreach Engine",
                "contactDate": contact_date,
                "reason": f"X DM sent from the @ravikantagrawal delegate seat on {contact_date} (x-dm-automation ledger)"})
            if isinstance(r, dict) and r.get("error"):
                print("  create_crm_card ERROR", r["error"]); log({"company": company, "action": "create_card_error", "error": r["error"]}); continue
            rid = (r.get("result") or {}).get("id") or r.get("id")
            log({"company": company, "action": "create_crm_card", "relationship_id": rid})

            # create_crm_card silently drops summary
            r = m.call("edit_deal", {"id": rid, "summary": summary_for(company, people),
                                     "nextAction": f"Follow up on X DM if no reply (sent {contact_date})",
                                     "reason": "X DM cohort backfill: summary and follow-up"})
            log({"company": company, "action": "edit_deal", "relationship_id": rid,
                 "ok": not (isinstance(r, dict) and r.get("error")),
                 "error": (r or {}).get("error") if isinstance(r, dict) else None})

        # 3. summary + nextAction already written above (create path sets both, existing path appends only)

        # 4. one contact row per person, never duplicated on a re-run
        if not dry:
            have = m.call("list_deal_contacts", {"id": rid, "limit": 200})
            rows = have.get("items") or have.get("contacts") or []
            seen = {(str(r.get("contactDate") or r.get("date") or "")[:10], str(r.get("note") or "")) for r in rows}
            for p in people:
                note = (f"X DM to {p['handle']} ({p['who']}) from @ravikantagrawal delegate seat at {p['at']} IST. "
                        f"Pitch: secondary inference route, one key over 700+ models, lower prices, per-user spend limit.")
                if any(k[0] == p["date"] and p["handle"] in k[1] for k in seen):
                    print(f"  contact {p['handle']:<16} already logged for {p['date']}, skipped")
                    continue
                r = m.call("add_deal_contact", {"id": rid, "contactDate": p["date"],
                                                "messageChannel": "x", "note": note})
                ok = not (isinstance(r, dict) and r.get("error"))
                log({"company": company, "action": "add_deal_contact", "handle": p["handle"], "ok": ok,
                     "error": (r or {}).get("error") if isinstance(r, dict) else None})
                print(f"  contact {p['handle']:<16} {'ok' if ok else 'ERROR ' + str(r.get('error'))}")

        # 5. read back the field values actually stored
        if not dry:
            final = m.call("get_outreach_relationship", {"id": rid})
            f = final.get("item") or final.get("relationship") or final
            print(f"  readback: campaign={f.get('campaign')!r} channel={f.get('messageChannel')!r} "
                  f"source={f.get('leadSource')!r} contactDate={f.get('contactDate')!r} "
                  f"summary_len={len(str(f.get('summary') or ''))}")
            log({"company": company, "action": "readback", "relationship_id": rid,
                 "campaign": f.get("campaign"), "messageChannel": f.get("messageChannel"),
                 "leadSource": f.get("leadSource"), "contactDate": f.get("contactDate"),
                 "summary_len": len(str(f.get("summary") or ""))})


if __name__ == "__main__":
    main()
