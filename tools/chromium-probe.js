#!/usr/bin/env node
/**
 * chromium-probe.js - READ ONLY test: can a separate Chromium, seeded with the cookies from
 * the real Chrome session, load x.com as the logged-in account?
 *
 * Prints verdicts only. Cookie values are written to a local 0600 file, never echoed.
 *
 *   node chromium-probe.js            # export cookies + test login on x.com
 *   node chromium-probe.js --no-export  # reuse the cookie file from a previous run
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('playwright-core');

const AP = path.join(os.homedir(), 'Library/Application Support/Google/Chrome/DevToolsActivePort');
const COOKIES = path.join(__dirname, '..', 'queue', 'chrome-cookies.json');
const PROFILE = path.join(os.homedir(), 'Library/Caches/xdm-chromium-profile');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function exportCookies() {
  const [p, w] = fs.readFileSync(AP, 'utf8').split('\n');
  const ep = `ws://127.0.0.1:${p.trim()}${(w || '').trim()}`;
  let br;
  for (let i = 1; i <= 5; i++) {
    try { br = await chromium.connectOverCDP(ep, { timeout: 30000 }); break; }
    catch { await sleep(3000); }
  }
  if (!br) throw new Error('cannot attach to the real Chrome');
  const ctx = br.contexts()[0];
  const all = await ctx.cookies();
  const keep = all.filter(c => /(^|\.)(x\.com|twitter\.com)$/.test(c.domain));
  fs.mkdirSync(path.dirname(COOKIES), { recursive: true });
  fs.writeFileSync(COOKIES, JSON.stringify(keep, null, 1), { mode: 0o600 });
  console.log(`cookies: ${keep.length} x.com/twitter.com cookies exported (values not printed)`);
  const names = keep.map(c => c.name).sort();
  console.log('cookie names:', names.join(', '));
  const ct0 = keep.find(c => c.name === 'ct0');
  console.log('has ct0 (CSRF):', !!ct0, '| has auth_token:', !!keep.find(c => c.name === 'auth_token'));
  // leave the user's browser alone: do not close it
  return keep;
}

async function main() {
  const reuse = process.argv.includes('--no-export');
  if (!reuse) await exportCookies();
  else console.log('reusing', COOKIES);

  const raw = JSON.parse(fs.readFileSync(COOKIES, 'utf8'));
  const cookies = raw.map(c => ({
    name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
    expires: c.expires, httpOnly: c.httpOnly, secure: c.secure,
    sameSite: (c.sameSite === 'no_restriction' ? 'None' : (c.sameSite || 'Lax')),
  }));

  fs.mkdirSync(PROFILE, { recursive: true });
  // the bundled chromium build on disk is 1255 while playwright-core expects 1259, so point at it directly
  const CANDIDATES = [
    path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
    path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1259/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
  ];
  const exe = CANDIDATES.find(p => fs.existsSync(p));
  console.log('chromium binary:', exe || 'none found, falling back to channel chrome');
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: false,
    viewport: { width: 1440, height: 950 },
    ...(exe ? { executablePath: exe } : { channel: 'chrome' }),
    args: ['--no-first-run', '--no-default-browser-check'],
  });
  await ctx.addCookies(cookies).catch(e => console.log('addCookies error:', e.message.split('\n')[0]));
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);

  const resp = await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(e => {
    console.log('goto error:', e.message.split('\n')[0]); return null;
  });
  await sleep(8000);
  const state = await page.evaluate(() => {
    const btn = document.querySelector('[aria-label="Account menu"]');
    const body = (document.body.innerText || '').slice(0, 400);
    return {
      url: location.href,
      title: document.title,
      chip: btn ? (btn.innerText || '').replace(/\n+/g, ' | ') : null,
      blocked: /Something went wrong|Try reloading|privacy|cookies|403/i.test(body) && !btn,
      head: body.replace(/\n{2,}/g, '\n').slice(0, 220),
    };
  }).catch(e => ({ err: e.message }));
  console.log('HTTP status:', resp ? resp.status() : 'no response');
  console.log('URL:', state.url);
  console.log('TITLE:', state.title);
  console.log('ACCOUNT CHIP:', state.chip);
  console.log('BODY HEAD:', JSON.stringify(state.head));
  console.log('\nVERDICT:', state.chip ? `logged in as ${(state.chip.match(/@[A-Za-z0-9_]+/) || ['?'])[0]}` : 'NOT logged in / blocked');
  await page.screenshot({ path: '/tmp/xdm-chromium-probe.png' }).catch(() => {});
  await ctx.close();
  process.exit(0);
}

main().catch(e => { console.error('FATAL', e.message); process.exit(1); });
