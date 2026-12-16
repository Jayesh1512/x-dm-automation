# Scheduled DM pipeline

Daily target: `per_day` in `queue/daily-plan.json` (currently 100), spread across
`window.start`-`window.end` with a random gap inside `gap_seconds`.

## Scheduled jobs (Hermes cron, no_agent scripts in ~/.hermes/scripts/)

    xdm-run-day      09:58 daily   queues today's plan, starts the worker detached
    xdm-watchdog     every 20 min  restarts the worker if it died with items queued (silent otherwise)
    xdm-day-summary  21:40 daily   prints the day's counts, failures, paused state

launchd cannot be used here: agents have no TCC grant for `~/Documents` and fail with
"Operation not permitted". The Hermes gateway can read the repo, so the jobs run through it.

## Authoring a day

    cp examples/plan-template.json queue/plans/2026-12-17.json
    # fill targets, set approved:true once the copy is read
    node nightly-plan.js --dry     # see who would be queued and who is skipped, and why

`nightly-plan.js` filters on: denylist, already delivered (logs/sends.jsonl), more than
`max_attempts_per_recipient` attempts in 36h, duplicate handles in the plan, copy under 80 chars,
missing approval, and anything that would land past the window end. First run of a day queues only
the first 5 unless `first_person_sample` is false, so a human sees the real threads first.

## Reading state

    node status.js                 # sent today, remaining, next scheduled, failures, paused
    cat queue/paused.json          # exists only when a stop condition tripped
    rm queue/paused.json           # that is how you clear it

## CRM: every company we DM gets a card, and the ledger proves it

`ledger/` holds the whole trail. A DM that is not in the CRM does not exist for the team,
so a send is not finished until three things are true:

  directory row   company exists with a domain and a workstream (never leave a stub)
  company card    a `kind: company` relationship card with channel `x` and source `X DM`
  contact row     one row per person, the date and time in IST, and the pitch that went out

Commands:

    python3 ledger/x-dm-ledger.py            # rebuild the ledger, exits 1 if a handle has no card
    python3 ledger/x-dm-crm-sync.py --all    # idempotent: create what is missing, append what exists
    python3 ledger/x-dm-crm-dirs.py          # fix stub directory rows: domains, workstream, summary
    bash ~/.hermes/scripts/xdm-ledger-sync.sh   # what the 22:05 job runs

Campaign stays `default`: none of these companies carry an ICP in the sourcing DB, and
`edit_deal` rewrites an unrecognised label to `default` anyway. Assigning ICPs is a human
call, listed per company in the ledger rather than guessed by name.

Guardrails the scripts enforce: a normalised-exact name match before any write, one card per
company, contact rows never duplicated on a re-run, an existing card's summary appended to
rather than replaced, and its `nextAction`/`stage` left alone.

## Files

    queue/daily-plan.json     pace, window, cap, approval gate
    queue/plans/<date>.json   the day's targets and copy (approved flag per target)
    queue/pending.jsonl       scheduled items with send_after, written by nightly-plan.js
    queue/paused.json         trip wire, blocks the worker until removed
    logs/sends.jsonl          one line per attempt; ok:true + dry:false = delivered
    logs/worker.log           worker trace
    logs/worker.out.log       detached worker stdout/stderr

## Rules the code already enforces

- one DM per organisation, delivered handles never repeat
- closed inbox is logged and skipped, never retried
- 2 consecutive failures or a rate-limit phrase pauses the day instead of grinding on
- dry composes never count as deliveries
