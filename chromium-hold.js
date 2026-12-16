#!/usr/bin/env node
/**
 * chromium-hold.js - open the cookie Chromium on the passcode page and keep it open so a human can
 * complete X's one-time "Enter Passcode" step (delegate-seat DMs on a new device need it).
 *
 *   node chromium-hold.js          # shows the window, waits up to 15 min, prints READY when Chat works
 *
 * Nothing is sent. Ctrl-C or close the window to stop. The profile keeps the result, so the daily
 * worker needs the passcode entered only once.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('playwright-core');

const COOKIES = path.join(__dirname, 'queue', 'chrome-cookies.json');
const PROFILE = path.join(os.homedir(), 'Library/Caches/xdm-chromium-profile');
const AS = (process.env.XDM_AS || '@ravikantagrawal').replace(/^@/, '');
const EXE = [
  path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
  path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1259/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
].find(p => fs.existsSync(p));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s || '').replace(/^@/, '').trim().toLowerCase();

(async () => {
  const cookies = JSON.parse(fs.readFileSync(COOKIES, 'utf8')).map(c => ({
    name: c.name, value: c.value, domain: c.domain, path: c.path || '/', expires: c.expires,
    httpOnly: c.httpOnly, secure: c.secure,
    sameSite: c.sameSite === 'no_restriction' ? 'None' : (c.sameSite || 'Lax') }));
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: false, viewport: { width: 1440, height: 950 }, executablePath: EXE,
    args: ['--no-first-run', '--no-default-browser-check', '--remote-debugging-port=9333'] });
  await ctx.addCookies(cookies).catch(() => {});
  const page = ctx.pages()[0] || await ctx.newPage();
  page.setDefaultTimeout(30000);
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await sleep(6000);

  // make sure we are the delegate, then land on Chat
  const chip = () => page.evaluate(() => {
    const b = document.querySelector('[aria-label="Account menu"]');
    return b ? (b.innerText || '').replace(/\n+/g, ' | ') : null; });
  if (!norm(await chip()).includes(AS)) {
    await page.locator('[aria-label="Account menu"]').first().click({ timeout: 20000 }).catch(() => {});
    await sleep(2000);
    await page.locator(`text=/${AS}/i`).first().click({ force: true, timeout: 15000 }).catch(() => {});
    await sleep(6000);
  }
  await page.locator('a[href="/i/chat"]').first().click({ force: true, timeout: 20000 }).catch(() => {});
  console.log('window open as', await chip());
  const mins = Number(process.env.XDM_HOLD_MIN || 15);
  console.log('if it shows "Enter Passcode", the passcode holder must type it now. Waiting up to ' + mins + ' minutes...');

  for (let i = 0; i < mins * 6; i++) {
    await sleep(10000);
    // X Chat renders inside shadow roots, so document.querySelectorAll cannot see the compose
    // button. Readiness has to be a Playwright locator, the same one the sender uses.
    const state = await page.evaluate(() => ({
      url: location.href,
      passcode: /Enter Passcode/i.test(document.body.innerText || ''),
    })).catch(() => ({}));
    state.compose = await page.getByRole('button', { name: /^(New chat|New message)$/i }).count()
      .then(n => n > 0).catch(() => false);
    // written every tick so an outside reader can see progress without touching the profile
    fs.writeFileSync('/tmp/xdm-chromium-status.json', JSON.stringify({
      at: new Date().toISOString(), elapsed_s: (i + 1) * 10, ...state }));
    if (i % 6 === 0) console.log(`  ${Math.round((i + 1) * 10)}s: url=${state.url} passcode=${state.passcode} compose=${state.compose}`);
    if (state.compose) {
      console.log('\nREADY: Chat compose is reachable in this Chromium profile. The nightly worker can use it with XDM_TRANSPORT=chromium.');
      await ctx.close(); process.exit(0);
    }
  }
  console.log('\nNOT READY after 15 minutes; leaving nothing running.');
  await ctx.close(); process.exit(1);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
