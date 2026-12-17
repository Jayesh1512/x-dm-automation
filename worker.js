#!/usr/bin/env node
/**
 * worker.js - long-lived sender.
 *
 * Chrome 159 now asks "Allow remote debugging?" for every new DevTools connection,
 * which means a prompt per send. This process connects ONCE, keeps the session, and
 * then sends anything appended to queue/pending.jsonl, so the prompt happens at most
 * once per worker start instead of once per message.
 *
 *   node worker.js            # start (click Allow once in Chrome)
 *   node enqueue.js @handle "text"   # add work from another terminal
 *
 * Logs: logs/sends.jsonl, logs/worker.log
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('playwright-core');

const ACTIVE_PORT = path.join(os.homedir(), 'Library/Application Support/Google/Chrome/DevToolsActivePort');
const DIR = __dirname;
const PENDING = path.join(DIR, 'queue', 'pending.jsonl');
const DONE = path.join(DIR, 'queue', 'done.jsonl');
const LOG_DIR = path.join(DIR, 'logs');
const SEND_LOG = path.join(LOG_DIR, 'sends.jsonl');
const WORKER_LOG = path.join(LOG_DIR, 'worker.log');
const HEARTBEAT = path.join(DIR, 'queue', 'heartbeat.json');

const AS = process.env.XDM_AS || '@ravikantagrawal';
const DENY = (() => {
  try {
    return new Set(fs.readFileSync(path.join(DIR, 'queue', 'denylist.txt'), 'utf8')
      .split('\n').map(l => l.replace(/^@/, '').trim().toLowerCase())
      .filter(l => l && !l.startsWith('#')));
  } catch { return new Set(); }
})();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rnd = (a, b) => Math.floor(a + Math.random() * (b - a + 1));
const norm = h => (h || '').trim().replace(/^@/, '').toLowerCase();

function logline(...a) {
  const s = `[${new Date().toISOString()}] ${a.join(' ')}`;
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(WORKER_LOG, s + '\n');
  console.log(s);
}

// After every delivered DM, rebuild and push the outreach ledgers. Detached so a slow push
// never delays the next send; the builder is single-flight and no-ops when nothing changed.
function refreshLedgers() {
  if (process.env.XDM_LEDGER_PUSH === '0') return;
  try {
    const { spawn } = require('child_process');
    const builder = path.join(os.homedir(), 'Documents', 'navam', 'outreach-ledgers', 'tools', 'build_all.py');
    if (!fs.existsSync(builder)) return;
    spawn('python3', [builder, '--push', '--quiet'], { detached: true, stdio: 'ignore' }).unref();
  } catch (e) { logline('ledger refresh spawn failed:', e.message.slice(0, 80)); }
}

// Transport: default is the user's own Chrome over CDP. XDM_TRANSPORT=chromium launches a
// separate Chromium (own profile) seeded with cookies exported from that Chrome, so X traffic
// stops depending on the user's browser staying open and off its tab count.
const USE_CHROMIUM = /^chromium/i.test(process.env.XDM_TRANSPORT || '');
const CHROMIUM_PROFILE = path.join(os.homedir(), 'Library/Caches/xdm-chromium-profile');
const COOKIE_FILE = path.join(DIR, 'queue', 'chrome-cookies.json');
const CHROMIUM_EXE = [
  path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
  path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1259/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
].find(p => fs.existsSync(p));
let chrCtx = null;

async function exportCookiesFromChrome() {
  if (process.env.XDM_REFRESH_COOKIES === '0') return false;
  try {
    const [p, w] = fs.readFileSync(ACTIVE_PORT, 'utf8').split('\n');
    const br = await chromium.connectOverCDP(`ws://127.0.0.1:${p.trim()}${(w || '').trim()}`, { timeout: 20000 });
    const all = await br.contexts()[0].cookies();
    const keep = all.filter(c => /(^|\.)(x\.com|twitter\.com)$/.test(c.domain));
    if (!keep.length) return false;
    fs.mkdirSync(path.dirname(COOKIE_FILE), { recursive: true });
    fs.writeFileSync(COOKIE_FILE, JSON.stringify(keep, null, 1), { mode: 0o600 });
    try { await br.close(); } catch {}   // closes our CDP link, not the user's Chrome
    logline('cookies refreshed from Chrome:', keep.length);
    return true;
  } catch (e) {
    logline('cookie refresh skipped:', e.message.split('\n')[0].slice(0, 80));
    return false;
  }
}

async function attachChromium() {
  if (chrCtx) { try { if (chrCtx.pages().length >= 0) return { contexts: () => [chrCtx] }; } catch {} chrCtx = null; }
  await exportCookiesFromChrome();
  const cookies = (() => {
    try {
      return JSON.parse(fs.readFileSync(COOKIE_FILE, 'utf8')).map(c => ({
        name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
        expires: c.expires, httpOnly: c.httpOnly, secure: c.secure,
        sameSite: c.sameSite === 'no_restriction' ? 'None' : (c.sameSite || 'Lax'),
      }));
    } catch { return []; }
  })();
  if (!cookies.length) throw new Error('no cookies at ' + COOKIE_FILE + ' (start Chrome with the DevTools port once)');
  fs.mkdirSync(CHROMIUM_PROFILE, { recursive: true });
  chrCtx = await chromium.launchPersistentContext(CHROMIUM_PROFILE, {
    headless: process.env.XDM_HEADLESS === '1',
    viewport: { width: 1440, height: 950 },
    executablePath: CHROMIUM_EXE,
    args: ['--no-first-run', '--no-default-browser-check', '--disable-blink-features=AutomationControlled'],
  });
  await chrCtx.addCookies(cookies).catch(e => logline('addCookies:', e.message.split('\n')[0]));
  logline('chromium attached, profile', CHROMIUM_PROFILE, 'cookies', cookies.length);
  return { contexts: () => [chrCtx] };
}

async function attach() {
  if (USE_CHROMIUM) {
    for (;;) {
      try { return await attachChromium(); }
      catch (e) { logline('chromium attach failed, retrying in 10s:', e.message.split('\n')[0].slice(0, 90)); await sleep(10000); }
    }
  }
  const [p, w] = fs.readFileSync(ACTIVE_PORT, 'utf8').split('\n');
  const ep = `ws://127.0.0.1:${p.trim()}${(w || '').trim()}`;
  for (;;) {
    try { return await chromium.connectOverCDP(ep, { timeout: 60000 }); }
    catch (e) {
      logline('attach failed, retrying in 10s:', e.message.split('\n')[0].slice(0, 90), '(click Allow in Chrome if the dialog is showing)');
      await sleep(10000);
    }
  }
}

const acting = page => page.evaluate(() => {
  const b = document.querySelector('[aria-label="Account menu"]');
  if (!b) return null;
  const m = (b.innerText || '').match(/@[A-Za-z0-9_]+/);
  return m ? m[0] : null;
}).catch(() => null);

async function ensureActing(page) {
  const menuBtn = page.locator('[aria-label="Account menu"]').first();
  const ready = await menuBtn.waitFor({ state: 'visible', timeout: 30000 }).then(() => true).catch(() => false);
  if (!ready) { await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {}); await sleep(6000); }
  let me = await acting(page);
  if (me && norm(me) === norm(AS)) return me;
  await menuBtn.click({ timeout: 30000 });
  await sleep(2200);
  await page.locator(`text=/${norm(AS)}/i`).first().click({ force: true });
  await sleep(6000);
  me = await acting(page);
  if (!me || norm(me) !== norm(AS)) throw new Error(`switch failed, still ${me}`);
  return me;
}

async function sendOne(page, to, text, dry) {
  await page.locator('a[href="/i/chat"]').first().click({ force: true });
  await sleep(6500);
  await page.getByRole('button', { name: /^(New chat|New message)$/i }).first().click();
  const field = page.getByRole('textbox', { name: /Name, handle, or number/i }).first();
  await field.waitFor({ state: 'visible', timeout: 20000 });
  await field.click();
  await page.keyboard.type(norm(to), { delay: rnd(70, 140) });
  await sleep(rnd(2400, 3400));

  const opts = page.locator('[data-testid^="new-dm-user-suggestion"]');
  const n = await opts.count();
  let idx = -1, picked = '';
  for (let i = 0; i < Math.min(n, 8); i++) {
    const t = ((await opts.nth(i).innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
    if (t.toLowerCase().includes('@' + norm(to))) { idx = i; picked = t; break; }
  }
  if (idx < 0) throw new Error(`not in search (${n} options)`);
  await opts.nth(idx).click();
  await sleep(rnd(2400, 3600));

  const box = page.getByRole('textbox', { name: /^(Unencrypted )?[Mm]essage$/i }).last();
  const open = await box.waitFor({ state: 'visible', timeout: 12000 }).then(() => true).catch(() => false);
  if (!open) {
    const closed = await page.getByText(/closed inbox/i).count().catch(() => 0);
    throw new Error(closed ? 'closed inbox' : 'no composer');
  }
  await box.click();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (i) await page.keyboard.press('Shift+Enter');
    await page.keyboard.type(lines[i], { delay: rnd(25, 70) });
  }
  await sleep(rnd(900, 1500));
  if (dry) return { ok: true, dry: true, picked, note: 'composed, not sent' };

  await page.keyboard.press('Enter');
  await sleep(rnd(2500, 4000));
  const shown = await page.getByText(text.slice(0, Math.min(28, text.length)), { exact: false }).count().catch(() => 0);
  return { ok: shown > 0, verified: shown > 0, picked };
}

function appendDone(item, result) {
  fs.mkdirSync(path.dirname(DONE), { recursive: true });
  fs.appendFileSync(DONE, JSON.stringify({ ...item, result, at: new Date().toISOString() }) + '\n');
  fs.mkdirSync(LOG_DIR, { recursive: true });
  // attempts are logged, not deliveries: `ok` is what the nightly planner counts
  fs.appendFileSync(SEND_LOG, JSON.stringify({ at: new Date().toISOString(), account: AS, to: item.to, ok: !!result.ok, ...result }) + '\n');
}

// hard stop if the account trips a limit: pause the day instead of grinding through 100
const LIMIT_RE = /rate limit|too many requests|you are unable to|try again later|suspicious|automated behaviour|automated behavior|limit reached|429/i;
function triplePause(reason) {
  fs.writeFileSync(path.join(DIR, 'queue', 'paused.json'), JSON.stringify({ at: new Date().toISOString(), reason }));
  logline('PAUSED (tripped):', reason);
}
function paused() {
  const f = path.join(DIR, 'queue', 'paused.json');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
}

// pace settings: daily-plan.json is the source of truth, env overrides
function pace() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'queue', 'daily-plan.json'), 'utf8')); } catch {}
  const g = cfg.gap_seconds || {};
  return {
    min: Number(process.env.XDM_MIN_GAP || g.min || 120),
    max: Number(process.env.XDM_MAX_GAP || g.max || 300),
    perDay: Number(process.env.XDM_PER_DAY || cfg.per_day || 100),
    stopAfter: Number(process.env.XDM_STOP_AFTER_FAILS || 2),
  };
}

process.on('unhandledRejection', e => logline('UNHANDLED', (e && e.message || String(e)).slice(0, 200)));
process.on('uncaughtException', e => logline('UNCAUGHT', (e && e.message || String(e)).slice(0, 200)));

async function openSession(browser) {
  const page = await browser.contexts()[0].newPage();
  await page.setViewportSize({ width: 1440, height: 950 });
  page.setDefaultTimeout(30000);
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(6000);
  const me = await ensureActing(page);
  return { page, me };
}

(async () => {
  fs.mkdirSync(path.join(DIR, 'queue'), { recursive: true });
  const browser = await attach();
  logline('attached, acting as', browser.contexts()[0].pages().length, 'tabs visible');
  // A dropped CDP socket leaves a browser handle with no contexts, and every later
  // newPage() then fails with "Cannot read properties of undefined". Keep a reattachable ref.
  let conn = browser;
  async function ensureConn() {
    let alive = false;
    try { alive = conn && conn.contexts().length > 0; } catch { alive = false; }
    if (!alive) {
      logline('cdp connection dead, re-attaching');
      conn = await attach();
    }
    return conn;
  }

  let page = null, me = null;
  async function freshSession(reason) {
    logline('(re)opening session:', reason);
    try { if (page && !page.isClosed()) await page.close().catch(() => {}); } catch {}
    for (let attempt = 1; ; attempt++) {
      try { ({ page, me } = await openSession(await ensureConn())); break; }
      catch (e) {
        logline('session setup failed (attempt ' + attempt + '):', e.message.slice(0, 140), '- retrying in 15s');
        await sleep(15000);
      }
    }
    logline('session ready as', me);
    fs.writeFileSync(HEARTBEAT, JSON.stringify({ at: new Date().toISOString(), acting: me, pid: process.pid }));
  }
  await freshSession('startup');

  const P = pace();
  let fails = 0;              // consecutive failures
  // count what already went out today in IST (this process may restart mid-day).
  // Compare each send's timestamp converted to IST, never its raw UTC date.
  let sentToday = (() => {
    try {
      const toIST = iso => new Date(new Date(iso).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
      const today = toIST(new Date().toISOString());
      return fs.readFileSync(SEND_LOG, 'utf8').split('\n').filter(Boolean)
        .map(l => { try { return JSON.parse(l); } catch { return null; } })
        .filter(x => x && x.ok && !x.dry && toIST(x.at) === today).length;
    } catch { return 0; }
  })();
  logline(`pace: ${P.min}-${P.max}s gaps, cap ${P.perDay}/day, stop after ${P.stopAfter} consecutive fails, ${sentToday} already sent today`);

  for (;;) {
    const pause = paused();
    if (pause) { logline('worker paused, idling:', pause); await sleep(60000); continue; }

    let raw = '';
    try { raw = fs.existsSync(PENDING) ? fs.readFileSync(PENDING, 'utf8') : ''; } catch { raw = ''; }
    const lines = raw.split('\n').filter(l => l.trim());
    if (lines.length) {
      const parsed = [];
      for (const line of lines) {
        let item;
        try { item = JSON.parse(line); } catch { continue; }
        if (item.done) continue;
        parsed.push(item);
      }
      // split due vs scheduled; keep the scheduled ones on disk so a restart cannot lose them.
      // unchanged-check first: enqueue.js may have appended since our read.
      const now = Date.now();
      const due = [];
      const later = [];
      for (const it of parsed) {
        const at = it.send_after ? Date.parse(it.send_after) : 0;
        if (at && at > now) later.push(it); else due.push(it);
      }
      later.sort((a, b) => Date.parse(a.send_after) - Date.parse(b.send_after));
      due.sort((a, b) => (Date.parse(a.send_after) || 0) - (Date.parse(b.send_after) || 0));
      let unchanged = false;
      try { unchanged = fs.readFileSync(PENDING, 'utf8') === raw; } catch { unchanged = false; }
      if (!unchanged) { await sleep(2000); continue; }
      fs.writeFileSync(PENDING, later.length ? later.map(o => JSON.stringify(o) + '\n').join('') : '');

      for (const item of due) {
        if (sentToday >= P.perDay) { later.push(item); logline('daily cap reached, holding', item.to); continue; }
        if (DENY.has(norm(item.to))) {
          logline('SKIPPED (denylist)', item.to);
          appendDone(item, { ok: false, skipped: 'denylist' });
          continue;
        }
        // the tab dies when the machine sleeps or Chrome restarts; rebuild before sending
        if (!page || page.isClosed()) await freshSession('page was closed');
        else {
          const chip = await acting(page);
          if (!chip || norm(chip) !== norm(AS)) await freshSession('acting handle lost (' + chip + ')');
        }
        logline('sending to', item.to);
        let result;
        try { result = await sendOne(page, item.to, item.text, !!item.dry); }
        catch (e) { result = { ok: false, error: e.message.slice(0, 200) }; }
        logline('result', item.to, JSON.stringify(result));
        appendDone(item, result);
        if (result.ok) {
          if (!item.dry) { fails = 0; sentToday++; refreshLedgers(); }
          fs.writeFileSync(HEARTBEAT, JSON.stringify({ at: new Date().toISOString(), acting: me, pid: process.pid, last: item.to, sentToday, result }));
        } else {
          // keep the item so it can be retried after a restart, and flag what failed
          const dir = path.join(DIR, 'queue');
          fs.appendFileSync(path.join(dir, 'failed.jsonl'), JSON.stringify({ ...item, result, at: new Date().toISOString() }) + '\n');
          fails++;
          const msg = String(result.error || '');
          if (LIMIT_RE.test(msg)) triplePause(msg.slice(0, 120));
          if (fails >= P.stopAfter) triplePause(`${fails} consecutive failures, last: ${msg.slice(0, 100)}`);
        }
        await sleep(rnd(P.min, P.max) * 1000);
      }
      // anything the daily cap pushed aside goes back to disk for the next tick
      const capHeld = later.filter(it => due.some(d => d.id === it.id));
      if (capHeld.length) fs.appendFileSync(PENDING, capHeld.map(o => JSON.stringify(o) + '\n').join(''));
    }
    // end the day when the window closes and nothing is left on disk
    const winEnd = (() => {
      try { return JSON.parse(fs.readFileSync(path.join(DIR, 'queue', 'daily-plan.json'), 'utf8')).window.end; } catch { return null; }
    })();
    if (winEnd) {
      const [eh, em] = winEnd.split(':').map(Number);
      const end = new Date(); end.setHours(eh, em, 0, 0);
      let left = 0;
      try { left = fs.statSync(PENDING).size; } catch { left = 0; }
      const hardStop = new Date(); hardStop.setHours(23, 0, 0, 0);
      if (Date.now() > end.getTime() && left === 0) { logline('window closed, queue empty, exiting'); process.exit(0); }
      if (Date.now() > hardStop.getTime()) { logline('hard stop 23:00, leaving', left, 'bytes queued'); process.exit(0); }
    }
    await sleep(5000);
  }
})();