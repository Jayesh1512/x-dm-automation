# xdm: send X DMs as a delegated account, through your real Chrome

No X API, no developer account, no cookie copying. The script attaches to the
Chrome you are already signed into (via its DevTools port) and drives the X Chat
UI like a person would.

Verified end to end on macOS against a real Contributor seat: a DM was sent
from the delegated account and confirmed delivered.

## What it actually does

```
node xdm.js check  --as=@client_account      # can this seat DM? (exit 3 = no)
node xdm.js dm     @target "text" --as=@client_account [--dry]
node xdm.js batch  queue.csv --as=@client_account [--dry] [--cap=20] [--min=25] [--max=60]
node xdm.js whoami                            # which account is acting now
```

Steps per message: confirm the acting account, open Chat by clicking the nav item,
click New message, type the handle, pick the exact suggestion, type the message,
press Enter, then verify the sent text with a locator (X renders Chat inside shadow
DOM, so `document.body.innerText` is not trustworthy).

## The one non-obvious thing

Loading `x.com/i/chat` directly **drops the delegate seat**: the page comes back
acting as your own account, and the message would be sent from you, not from the
delegated account. The chat surface only keeps the delegate identity when you
enter it by clicking the Chat nav item, client side, in the same tab.

That is why the script always starts on `/home`, switches account there, and then
clicks into Chat. It also refuses to send when the acting handle does not match
`--as`, which is what caught this in testing:

```
ERROR: identity reverted: expected @client_account on /i/chat, found @your_account.
Refusing to send, it would go out from the wrong account.
```

When the seat is active, X itself shows a blue banner in the thread:
"You are messaging for @client_account".

## Requirements

- Chrome running with a DevTools port and your normal profile. The port file
  `~/Library/Application Support/Google/Chrome/DevToolsActivePort` must exist; the
  script reads the port and websocket path from it. If Chrome was started without
  `--remote-debugging-port`, restart it with that flag once.
- `npm i` in this folder (only dependency: `playwright-core`).
- You accepted the delegate invite (x.com/settings/delegate > Accounts delegated to you).

## Guardrails

- Hard identity check before every send, so it cannot quietly post from your own account.
- `--dry` composes and screenshots without pressing Enter.
- Batch runs cap at 20 per run, wait 25-60s between sends, stop after two
  consecutive failures, and skip anyone already logged as sent.
- Every attempt is appended to `logs/sends.jsonl` (timestamp, acting account,
  recipient, ok, error).

## Risk, plainly

X's automation rules (updated April 2026) say: "Use non-API-based forms of
automation, such as scripting the X website. The use of these techniques may result
in the permanent suspension of your account." DMs are further restricted: no bulk
or automated unsolicited messages, and recipients have to have opted in.

The account that gets suspended is the delegate owner's account, not yours. Get
their explicit OK, keep volume low, vary the text, and stop at the first pushback.

## Files

    xdm.js      the tool
    examples/queue.csv   handle,message CSV template
    logs/sends.jsonl     append-only send log