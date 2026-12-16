#!/usr/bin/env python3
"""x-dm-ledger.py - rebuild the X DM ledger from the send log plus live CRM state.

Sources of truth, in this order:
  1. logs/sends.jsonl            what actually went out (ok:true, dry:false)
  2. handle -> company map       (COMPANY_OF below, each line carries its evidence)
  3. live CRM                    card id, company id, campaign, stage, next action

Outputs, both regenerated on every run:
  ledger/x-dm-ledger.csv         one row per person per company, for humans and sheets
  ledger/x-dm-ledger.json        the same with full detail, for scripts
Read-only against the CRM. Exit code 1 if any delivered handle has no CRM row.
"""
import csv, datetime, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
SENDS = os.path.join(REPO, "logs", "sends.jsonl")
CSV_OUT = os.path.join(HERE, "x-dm-ledger.csv")
MAP_OUT = os.path.join(HERE, "companies.json")
JSON_OUT = os.path.join(HERE, "x-dm-ledger.json")

# The cohort lives in ledger/cohort.json, which is NOT committed: it is a list of real
# prospects. Copy examples/cohort-template.json to ledger/cohort.json and fill it in.
COHORT_FILE = os.path.join(HERE, "cohort.json")
if not os.path.exists(COHORT_FILE):
    raise SystemExit("missing ledger/cohort.json - copy examples/cohort-template.json and fill in "
                     "the handle -> company mapping with its evidence")
_raw = json.load(open(COHORT_FILE))
# handle -> (company, who, evidence)
COMPANY_OF = {h: (v["company"], v["who"], v["evidence"]) for h, v in _raw.get("handles", {}).items()}
INTERNAL = dict(_raw.get("internal", {}))


def ist(stamp):
    d = datetime.datetime.fromisoformat(stamp.replace("Z", "+00:00")) + datetime.timedelta(hours=5, minutes=30)
    return d


def main():
    rows = []
    for line in open(SENDS):
        try: x = json.loads(line)
        except Exception: continue
        if not (x.get("ok") and not x.get("dry")): continue
        rows.append(x)

    per_handle = {}
    for x in rows:
        h = x["to"].lstrip("@")
        per_handle.setdefault(h, []).append(x)

    m = None
    if "--no-crm" not in sys.argv:
        SRC = open("/Users/jys/Documents/antseed/pipeline/bin/crm-bulk-leadsource.py").read()
        ns = {}
        exec(compile(SRC.replace("\nmain()\n", "\n"), "crm-bulk-leadsource", "exec"), ns)
        m = ns["MCP"](); m.open()
    norm = lambda s: re.sub(r"[^a-z0-9]", "", str(s or "").lower())

    cache = {}
    def crm_for(company):
        if company in cache: return cache[company]
        if not m: return {}
        cards = m.call("list_outreach_relationships", {"query": company, "limit": 10}).get("items", [])
        card = next((c for c in cards if norm(c.get("displayName")) == norm(company) and c.get("kind") == "company"), None) \
            or next((c for c in cards if norm(c.get("displayName")) == norm(company)), None)
        d = m.call("list_companies", {"query": company, "limit": 6})
        drow = next((c for c in (d.get("items") or []) if norm(c.get("canonicalName")) == norm(company)), None)
        out = {"card_id": (card or {}).get("id"), "card_kind": (card or {}).get("kind"),
               "campaign": (card or {}).get("campaign"), "stage": (card or {}).get("stage"),
               "lead_source": (card or {}).get("leadSource"),
               "channel": (card or {}).get("messageChannel"),
               "company_id": (drow or {}).get("id"),
               "domains": ", ".join((drow or {}).get("domains") or [])}
        if card and m:
            full = m.call("get_outreach_relationship", {"id": card["id"]})
            f = full.get("item") or full.get("relationship") or full
            out["next_action"] = f.get("nextAction")
            out["follow_up_date"] = f.get("followUpDate")
            out["contact_date"] = f.get("contactDate")
            out["summary_len"] = len(str(f.get("summary") or ""))
            try:
                lc = m.call("list_deal_contacts", {"id": card["id"], "limit": 200})
                out["contacts"] = len(lc.get("items") or lc.get("contacts") or [])
            except Exception:
                out["contacts"] = ""
        cache[company] = out
        return out

    ledger, missing = [], 0
    for h, sends in sorted(per_handle.items()):
        if h in INTERNAL:
            ledger.append({"handle": "@" + h, "company": "", "person": INTERNAL[h],
                           "status": "internal", "dm_count": len(sends),
                           "first_sent_ist": ist(min(s["at"] for s in sends)).strftime("%Y-%m-%d %H:%M"),
                           "last_sent_ist": ist(max(s["at"] for s in sends)).strftime("%Y-%m-%d %H:%M"),
                           "seat": sends[0].get("account"), "crm_card_id": "", "crm_company_id": "",
                           "campaign": "", "stage": "", "lead_source": "", "channel": "",
                           "next_action": "", "evidence": INTERNAL[h]})
            continue
        if h not in COMPANY_OF:
            print(f"UNMAPPED handle @{h} - no company in COMPANY_OF, add it with evidence")
            missing += 1
            continue
        company, who, evidence = COMPANY_OF[h]
        c = crm_for(company)
        if m and not c.get("card_id"):
            print(f"NO CRM CARD for @{h} ({company})")
            missing += 1
        ledger.append({
            "handle": "@" + h, "company": company, "person": who,
            "status": "sent" if c.get("card_id") else "sent_no_card",
            "dm_count": len(sends),
            "first_sent_ist": ist(min(s["at"] for s in sends)).strftime("%Y-%m-%d %H:%M"),
            "last_sent_ist": ist(max(s["at"] for s in sends)).strftime("%Y-%m-%d %H:%M"),
            "seat": sends[0].get("account"),
            "crm_card_id": c.get("card_id") or "", "crm_company_id": c.get("company_id") or "",
            "campaign": c.get("campaign") or "", "stage": c.get("stage") or "",
            "lead_source": c.get("lead_source") or "", "channel": c.get("channel") or "",
            "next_action": c.get("next_action") or "",
            "contact_date": c.get("contact_date") or "",
            "domains": c.get("domains") or "",
            "crm_contact_rows": c.get("contacts", ""),
            "evidence": evidence,
        })

    COLS = ["handle", "company", "person", "status", "dm_count", "first_sent_ist", "last_sent_ist",
            "seat", "crm_company_id", "crm_card_id", "campaign", "stage", "lead_source", "channel",
            "contact_date", "next_action", "crm_contact_rows", "domains", "evidence"]
    with open(CSV_OUT, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLS, extrasaction="ignore")
        w.writeheader()
        for r in ledger: w.writerow(r)

    companies = {}
    for r in ledger:
        if r["status"] == "internal": continue
        companies.setdefault(r["company"], {"people": [], "card_id": r["crm_card_id"],
                                            "company_id": r["crm_company_id"]})["people"].append(r["handle"])
    # cohort file the CRM writer consumes, so nothing depends on /tmp.
    # shape: company -> {people: [{handle, who, date, at}], dates: [...]}
    cohort = {}
    for h, sends in per_handle.items():
        if h in INTERNAL or h not in COMPANY_OF:
            continue
        company, who, _ = COMPANY_OF[h]
        slot = cohort.setdefault(company, {"people": [], "dates": []})
        slot["people"].append({
            "handle": "@" + h, "who": who,
            "date": ist(min(s["at"] for s in sends)).date().isoformat(),
            "at": ist(min(s["at"] for s in sends)).strftime("%Y-%m-%d %H:%M")})
        slot["dates"] = sorted({p["date"] for p in slot["people"]})
    json.dump(cohort, open(MAP_OUT, "w"), indent=1)

    json.dump({"generated_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
               "rows": ledger, "companies": companies}, open(JSON_OUT, "w"), indent=1)

    print(f"ledger: {len(ledger)} rows, {len(companies)} companies, "
          f"{sum(1 for r in ledger if r['status']=='sent')} with a CRM card, "
          f"{sum(1 for r in ledger if r['status']=='internal')} internal/test")
    print(f"written: {CSV_OUT}\n         {JSON_OUT}")
    return 1 if missing else 0


if __name__ == "__main__":
    sys.exit(main())
