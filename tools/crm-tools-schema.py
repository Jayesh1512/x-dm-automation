#!/usr/bin/env python3
"""x-dm-crm-schema.py - READ ONLY. Dump the input schema of the write tools."""
import json

SRC = open("/Users/jys/Documents/antseed/pipeline/bin/crm-bulk-leadsource.py").read()
ns = {}
exec(compile(SRC.replace("\nmain()\n", "\n"), "crm-bulk-leadsource", "exec"), ns)
m = ns["MCP"](); m.open()

want = {"create_company", "create_crm_card", "edit_deal", "update_company", "add_deal_contact",
        "get_company", "list_companies", "list_deal_contacts", "get_outreach_relationship"}
# the client exposes call(); use a raw tools/list through the same session
import urllib.request
req = m.call  # keep for shape
def rpc(method, params=None, _id=1):
    return m._rpc(method, params or {}, _id) if hasattr(m, "_rpc") else None

tools = None
for attr in ("list_tools", "tools"):
    if hasattr(m, attr) and callable(getattr(m, attr)):
        try: tools = getattr(m, attr)(); break
        except Exception as e: print("attr fail", attr, e)
print("list_tools available:", tools is not None)
if tools:
    for t in tools.get("tools", tools if isinstance(tools, list) else []):
        n = t.get("name")
        if n in want:
            print("\n==", n, "| required:", t.get("inputSchema", {}).get("required"))
            props = t.get("inputSchema", {}).get("properties", {})
            for k, v in props.items():
                print(f'   {k}: {v.get("type")} {str(v.get("description",""))[:110]}')
