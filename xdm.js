#!/usr/bin/env node
/**
 * xdm.js v2 - send X DMs through your already-logged-in Chrome, over CDP.
 *
 * Attaches to Chrome's DevTools port (DevToolsActivePort), switches into a
 * delegated account inside ONE tab (X keeps "acting as" per tab), and drives
 * the Chat UI with Playwright locators, which pierce X's shadow DOM.
 *
 *   node xdm.js whoami
 *   node xdm.js probe --as=@handle
 *   node xdm.js dm @handle "text" --as=@handle [--dry]
 *   node xdm.js batch queue.csv --as=@handle [--dry] [--cap=20] [--min=25] [--max=60]
 *
 * Risk: scripting x.com is against X's automation rules ("non-API-based forms of
 * automation ... may result in the permanent suspension of your account"). DMs
 * must also go to people who opted in. The account at risk is whichever account
 * is acting when you run this.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('playwright-core');

const ACTIVE_PORT = path.join(os.homedir(), 'Library/Application Support/Google/Chrome/DevToolsActivePort');
const LOG_DIR = path.join(__dirname, 'logs');
const SEND_LOG = path.join(LOG_DIR, 'sends.jsonl');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const rnd = (a, b) => Math.floor(a + Math.random() * (b - a + 1));
const norm = h => (h || '').trim().replace(/^@/, '').toLowerCase();

async function attach() {
  // XDM_CDP overrides discovery: pass ws://... or http://127.0.0.1:PORT
  const endpoints = [];
  if (process.env.XDM_CDP) endpoints.push(process.env.XDM_CDP);
  else {
    if (fs.existsSync(ACTIVE_PORT)) {
      const [port, ws] = fs.readFileSync(ACTIVE_PORT, 'utf8').split('\n');
      if (port && port.trim()) endpoints.push(`ws://127.0.0.1:${port.trim()}${(ws || '').trim()}`);
    }
    // Only fall back to the bare port when the port file is missing or unreadable:
    // Chrome 159 answers /json/version with 404, so http discovery fails on a live browser.
    if (!endpoints.length) endpoints.push('http://127.0.0.1:9222');
  }
  // Chrome drops fresh DevTools sessions while it is busy, so retry with backoff.
  let last = new Error('no endpoint');
  for (let i = 1; i <= 5; i++) {
    for (const ep of endpoints) {
      try { return await chromium.connectOverCDP(ep, { timeout: 30000 }); }
      catch (e) { last = e; }
    }
    await sleep(3000 * i);
  }
  throw new Error('cannot attach to Chrome over CDP after 5 attempts: ' + last.message.split('\n')[0]);
}

async function newWorkPage(browser) {
  const page = await browser.contexts()[0].newPage();
  await page.setViewportSize({ width: 1440, height: 950 });
  page.setDefaultTimeout(25000);
  return page;
}

const acting = page => page.evaluate(() => {
  const b = document.querySelector('[aria-label="Account menu"]');
  if (!b) return null;
  const m = (b.innerText || '').match(/@[A-Za-z0-9_]+/);
  return { text: (b.innerText || '').replace(/\n+/g, ' | ').slice(0, 80), handle: m ? m[0] : null };
}).catch(() => null);

async function ensureActing(page, want) {
  if (!want) return await acting(page);
  const target = '@' + norm(want);
  const menuBtn = page.locator('[aria-label="Account menu"]').first();
  // the shell hydrates late; without this wait the click lands on nothing
  const ready = await menuBtn.waitFor({ state: 'visible', timeout: 30000 }).then(() => true).catch(() => false);
  if (!ready) {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await sleep(6000);
  }
  let me = await acting(page);
  if (me && norm(me.handle) === norm(target)) return me;
  await menuBtn.click({ timeout: 30000 });
  await sleep(2200);
  const entry = page.locator(`text=/${norm(target)}/i`).first();
  if (!(await entry.count())) {
    await page.screenshot({ path: '/tmp/xdm-menu.png' }).catch(() => {});
    throw new Error(`no delegate entry for ${target} in the account menu (/tmp/xdm-menu.png)`);
  }
  await entry.click({ force: true });
  await sleep(6000);
  me = await acting(page);
  if (!me || norm(me.handle) !== norm(target)) throw new Error(`switch failed, still ${me && me.handle}`);
  return me;
}

async function openNewMessage(page) {
  // Navigate by clicking the Chat nav item (SPA). Loading /i/chat directly makes X
  // drop the delegate seat and revert to the primary account.
  const nav = page.locator('a[href="/i/chat"]').first();
  await nav.waitFor({ state: 'visible', timeout: 25000 });
  await nav.click({ force: true });
  await sleep(6500);
  const btn = page.getByRole('button', { name: /^(New chat|New message|New DM)$/i }).first();
  await btn.waitFor({ state: 'visible', timeout: 25000 });
  await btn.click();
  const field = page.getByRole('textbox', { name: /Name, handle, or number/i }).first();
  await field.waitFor({ state: 'visible', timeout: 20000 });
  return field;
}

async function sendOne(page, handle, text, dry, expect) {
  const field = await openNewMessage(page);
  if (expect) {
    const now = await acting(page);
    if (!now || norm(now.handle) !== norm(expect)) {
      await page.screenshot({ path: '/tmp/xdm-identity.png' }).catch(() => {});
      throw new Error(`identity reverted: expected @${norm(expect)} on /i/chat, found ${now && now.handle}. Refusing to send, it would go out from the wrong account.`);
    }
  }
  await field.click();
  await page.keyboard.type(norm(handle), { delay: rnd(70, 150) });
  await sleep(rnd(2500, 3500));

  const opts = page.locator('[data-testid^="new-dm-user-suggestion"]');
  const n = await opts.count();
  const seen = [];
  const term = norm(handle).replace(/\s+/g, ' ');
  const isHandle = !term.includes(' ');
  const cands = [];
  for (let i = 0; i < Math.min(n, 10); i++) {
    const t = ((await opts.nth(i).innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
    seen.push(t);
    const low = t.toLowerCase();
    const hit = isHandle ? low.includes('@' + term) : low.startsWith(term) || low.includes(term);
    if (hit) cands.push({ i, t });
  }
  // a display-name search must be unambiguous, otherwise we could DM the wrong person
  if (!isHandle && cands.length > 1) {
    throw new Error(`ambiguous name "${handle}", ${cands.length} matches: ${JSON.stringify(cands.map(c => c.t))} - retry with the @handle`);
  }
  if (!cands.length) {
    await page.screenshot({ path: '/tmp/xdm-nomatch.png' }).catch(() => {});
    throw new Error(`recipient not in suggestions (${n} options): ${JSON.stringify(seen)}`);
  }
  await opts.nth(cands[0].i).click();
  const pickedText = cands[0].t;
  await sleep(rnd(2500, 4000));

  const box = page.getByRole('textbox', { name: /^(Unencrypted )?[Mm]essage$/i }).last();
  try {
    await box.waitFor({ state: 'visible', timeout: 12000 });
  } catch (e) {
    // X shows a banner instead of a composer when the recipient does not accept DMs from strangers.
    // Chat renders in shadow DOM, so probe with locators rather than body.innerText.
    await page.screenshot({ path: '/tmp/xdm-closed.png' }).catch(() => {});
    const closed = await page.getByText(/closed inbox/i).count().catch(() => 0);
    const refused = await page.getByText(/can'?t send|cannot message|not able to message/i).count().catch(() => 0);
    if (closed || refused) {
      throw new Error(`${handle} has a closed inbox: X blocks DMs from accounts they do not follow. Nothing was sent. (/tmp/xdm-closed.png)`);
    }
    throw new Error(`composer never appeared for ${handle}, no message sent (/tmp/xdm-closed.png)`);
  }
  await box.click();
  // Enter sends. X DMs keep a line break only when it is inserted with Shift+Enter,
  // so a plain "\n" would fire off separate messages. Type line by line instead.
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (i) await page.keyboard.press('Shift+Enter');
    await page.keyboard.type(lines[i], { delay: rnd(25, 80) });
  }
  await sleep(rnd(800, 1500));

  if (dry) {
    await page.screenshot({ path: '/tmp/xdm-dry.png' }).catch(() => {});
    return { ok: true, dry: true, picked: pickedText, note: 'composed, not sent' };
  }

  // X sends on Enter; fall back to a Send button if the keyboard path is disabled
  await page.keyboard.press('Enter');
  await sleep(rnd(2500, 4500));
  let body = await page.evaluate(() => document.body.innerText).catch(() => '');
  if (!body.includes(text.slice(0, Math.min(24, text.length)))) {
    const sendBtn = page.locator('[data-testid="dmComposerSendButton"], [aria-label="Send"]').last();
    if (await sendBtn.count()) { await sendBtn.click().catch(() => {}); await sleep(rnd(2000, 3500)); }
  }
  body = await page.evaluate(() => document.body.innerText).catch(() => '');
  // Chat renders inside shadow DOM, so document.body.innerText is not reliable:
  // verify with a locator, which pierces shadow roots.
  const shown = await page.getByText(text.slice(0, Math.min(28, text.length)), { exact: false }).count().catch(() => 0);
  const ok = shown > 0;
  if (!ok) await page.screenshot({ path: '/tmp/xdm-unverified.png' }).catch(() => {});
  return { ok, verified: ok, picked: pickedText };
}

async function cmdProbe(as) {
  const browser = await attach();
  const page = await newWorkPage(browser);
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await sleep(5000);
  console.log('start acting as:', JSON.stringify(await acting(page)));
  const me = await ensureActing(page, as);
  console.log('acting as:', me && me.handle);
  const field = await openNewMessage(page);
  console.log('recipient field visible:', await field.isVisible());
  console.log('placeholders:', JSON.stringify(await page.locator('input').evaluateAll(els => els.map(e => e.getAttribute('placeholder')).slice(0, 10)).catch(() => [])));
  console.log('options:', await page.getByRole('option').count());
  console.log('editables:', await page.locator('[contenteditable="true"]').count());
  await page.screenshot({ path: '/tmp/xdm-probe.png' }).catch(() => {});
  console.log('screenshot: /tmp/xdm-probe.png');
  process.exit(0);
}

async function cmdWhoami() {
  const browser = await attach();
  const page = await newWorkPage(browser);
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await sleep(4000);
  console.log('acting as:', JSON.stringify(await acting(page)));
  process.exit(0);
}

async function cmdDm(handle, text, o) {
  if (!handle || !text) throw new Error('usage: node xdm.js dm @handle "text" --as=@handle [--dry]');
  const browser = await attach();
  const page = await newWorkPage(browser);
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await sleep(4500);
  const me = await ensureActing(page, o.as);
  console.log('acting as:', me && me.handle);
  const expect = o.as ? norm(o.as) : norm(me && me.handle);
  const res = await sendOne(page, handle, text, o.dry, expect);
  if (!o.dry) log({ at: new Date().toISOString(), account: me && me.handle, to: handle, ...res });
  console.log(JSON.stringify({ to: handle, ...res }));
  await page.close().catch(() => {});
  process.exit(0);
}

async function cmdCan(handles, o) {
  const list = (handles || []).filter(Boolean);
  if (!list.length) throw new Error('usage: node xdm.js can @handle [@handle...] --as=@client_account');
  const browser = await attach();
  const page = await newWorkPage(browser);
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(5000);
  const me = await ensureActing(page, o.as);
  console.log('acting as:', me && me.handle);

  const results = [];
  for (const handle of list) {
    let status = 'unknown', picked = '';
    try {
      const field = await openNewMessage(page);
      await field.click();
      await page.keyboard.type(norm(handle), { delay: rnd(70, 140) });
      await sleep(rnd(2200, 3200));
      const opts = page.locator('[data-testid^="new-dm-user-suggestion"]');
      const n = await opts.count();
      let idx = -1;
      for (let i = 0; i < Math.min(n, 8); i++) {
        const t = ((await opts.nth(i).innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
        if (t.toLowerCase().includes('@' + norm(handle))) { idx = i; picked = t; break; }
      }
      if (idx < 0) { status = 'not found in search'; }
      else {
        await opts.nth(idx).click();
        await sleep(rnd(2400, 3600));
        const box = page.getByRole('textbox', { name: /^(Unencrypted )?[Mm]essage$/i }).last();
        const open = await box.waitFor({ state: 'visible', timeout: 10000 }).then(() => true).catch(() => false);
        if (open) status = 'OPEN';
        else {
          const closed = await page.getByText(/closed inbox/i).count().catch(() => 0);
          status = closed ? 'CLOSED inbox' : 'no composer';
          await page.screenshot({ path: `/tmp/xdm-can-${norm(handle)}.png` }).catch(() => {});
        }
      }
    } catch (e) {
      status = 'error: ' + e.message.split('\n')[0].slice(0, 70);
    }
    results.push({ handle, status, picked });
    console.log(`${handle.padEnd(22)} ${status.padEnd(20)} ${picked.slice(0, 44)}`);
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(rnd(1200, 2200));
  }
  await page.close().catch(() => {});
  process.exit(0);
}

async function cmdCheck(as) {
  if (!as) throw new Error('usage: node xdm.js check --as=@handle');
  const browser = await attach();
  const page = await newWorkPage(browser);
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(5000);
  const me = await ensureActing(page, as);
  console.log('on /home acting as:', me && me.handle);
  const nav = page.locator('a[href="/i/chat"]').first();
  await nav.waitFor({ state: 'visible', timeout: 25000 });
  await nav.click({ force: true });
  await sleep(7000);
  const onChat = await acting(page);
  console.log('on /i/chat acting as:', onChat && onChat.handle);
  const ok = norm(onChat && onChat.handle) === norm(as);
  console.log(ok
    ? `RESULT: DMs as @${norm(as)} are available in this UI.`
    : `RESULT: DMs as @${norm(as)} are BLOCKED: X reverts to ${onChat && onChat.handle} when the Chat surface loads. Any DM sent here goes out from ${onChat && onChat.handle}.`);
  await page.close().catch(() => {});
  process.exit(ok ? 0 : 3);
}

function parseCsv(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l.trim() && !l.trim().startsWith('#'));
  const rows = [];
  for (const line of lines) {
    let parts;
    if (line.includes('\t')) parts = line.split('\t');
    else {
      parts = []; let cur = '', q = false;
      for (const ch of line) {
        if (ch === '"') q = !q;
        else if (ch === ',' && !q) { parts.push(cur); cur = ''; }
        else cur += ch;
      }
      parts.push(cur);
    }
    parts = parts.map(s => s.trim());
    const handle = parts[0];
    if (!handle || /^handle$/i.test(handle)) continue;
    rows.push({ handle, message: parts.slice(1).join(',').trim() });
  }
  return rows;
}

async function cmdBatch(file, o) {
  if (!file) throw new Error('usage: node xdm.js batch queue.csv --as=@handle [--dry] [--cap=20]');
  const rows = parseCsv(file);
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const done = new Set();
  if (fs.existsSync(SEND_LOG)) for (const l of fs.readFileSync(SEND_LOG, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { const j = JSON.parse(l); if (j.ok && !j.dry) done.add(norm(j.to)); } catch {}
  }
  const pending = rows.filter(r => !done.has(norm(r.handle)));
  const cap = Math.min(o.cap, pending.length);
  console.log(`queue ${rows.length} | already sent ${rows.length - pending.length} | this run ${cap}`);
  if (!cap) process.exit(0);

  const browser = await attach();
  const page = await newWorkPage(browser);
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await sleep(4500);
  const me = await ensureActing(page, o.as);
  console.log('acting as:', me && me.handle);

  let ok = 0, fail = 0;
  for (let i = 0; i < cap; i++) {
    const r = pending[i];
    try {
      const res = await sendOne(page, r.handle, r.message, o.dry);
      log({ at: new Date().toISOString(), account: me && me.handle, to: r.handle, ...res });
      res.ok ? ok++ : fail++;
      console.log(`${i + 1}/${cap} ${r.handle} -> ${res.ok ? 'ok' : 'unverified'}`);
    } catch (e) {
      fail++;
      log({ at: new Date().toISOString(), account: me && me.handle, to: r.handle, ok: false, error: e.message.slice(0, 300) });
      console.log(`${i + 1}/${cap} ${r.handle} -> FAILED: ${e.message.slice(0, 160)}`);
      if (fail >= 2) { console.log('stopping: two consecutive failures'); break; }
      continue;
    }
    if (i < cap - 1) { const w = rnd(o.min, o.max); console.log(`  waiting ${w}s`); await sleep(w * 1000); }
  }
  console.log(`done: ok ${ok}, failed ${fail}, log ${SEND_LOG}`);
  process.exit(0);
}

function log(o) { fs.mkdirSync(LOG_DIR, { recursive: true }); fs.appendFileSync(SEND_LOG, JSON.stringify(o) + '\n'); }

const raw = process.argv.slice(2);
const flags = { cap: 20, min: 25, max: 60, dry: false };
const args = [];
for (const a of raw) {
  if (a === '--dry') flags.dry = true;
  else if (a.startsWith('--cap=')) flags.cap = +a.split('=')[1];
  else if (a.startsWith('--min=')) flags.min = +a.split('=')[1];
  else if (a.startsWith('--max=')) flags.max = +a.split('=')[1];
  else if (a.startsWith('--as=')) flags.as = a.split('=')[1];
  else args.push(a);
}
(async () => {
  const [cmd, a1, a2] = args;
  try {
    if (cmd === 'whoami') await cmdWhoami();
    else if (cmd === 'probe') await cmdProbe(flags.as);
    else if (cmd === 'check') await cmdCheck(flags.as);
    else if (cmd === 'can') await cmdCan(args.slice(1), flags);
    else if (cmd === 'dm') await cmdDm(a1, a2, flags);
    else if (cmd === 'batch') await cmdBatch(a1, flags);
    else console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].split('/**')[1]);
  } catch (e) { console.error('ERROR:', e.message); process.exit(1); }
})();