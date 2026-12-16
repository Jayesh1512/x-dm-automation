#!/usr/bin/env node
/**
 * chromium-seat-probe.js - READ ONLY. In the cookie-seeded Chromium: does the delegate seat
 * exist, can it be switched to, and does Chat keep it? Sends nothing.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('playwright-core');

const COOKIES = path.join(__dirname, '..', 'queue', 'chrome-cookies.json');
const PROFILE = path.join(os.homedir(), 'Library/Caches/xdm-chromium-profile');
const AS = (process.env.XDM_AS || '@ravikantagrawal').replace(/^@/, '');
const EXE = path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s || '').replace(/^@/, '').trim().toLowerCase();

(async () => {
  const raw = JSON.parse(fs.readFileSync(COOKIES, 'utf8'));
  const cookies = raw.map(c => ({ name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
    expires: c.expires, httpOnly: c.httpOnly, secure: c.secure,
    sameSite: (c.sameSite === 'no_restriction' ? 'None' : (c.sameSite || 'Lax')) }));
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: false, viewport: { width: 1440, height: 950 },
    executablePath: fs.existsSync(EXE) ? EXE : undefined,
  });
  await ctx.addCookies(cookies).catch(() => {});
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(8000);

  const chip = () => page.evaluate(() => {
    const b = document.querySelector('[aria-label="Account menu"]');
    return b ? (b.innerText || '').replace(/\n+/g, ' | ') : null;
  });
  console.log('chip before:', await chip());

  await page.locator('[aria-label="Account menu"]').first().click({ timeout: 20000 });
  await sleep(2500);
  const rows = await page.locator('div[role="menu"] *, [role="menuitem"]').evaluateAll(els =>
    [...new Set(els.map(e => (e.innerText || '').replace(/\n+/g, ' | ').trim()).filter(t => t && t.length < 120))]);
  console.log('menu rows:', JSON.stringify(rows.slice(0, 25)));
  await page.screenshot({ path: '/tmp/xdm-chromium-menu.png' }).catch(() => {});

  const entry = page.locator(`text=/${AS}/i`).first();
  if (!(await entry.count())) { console.log('VERDICT: no delegate entry for', AS); await ctx.close(); process.exit(0); }
  await entry.click({ force: true, timeout: 15000 }).catch(e => console.log('click err', e.message.split('\n')[0]));
  await sleep(7000);
  console.log('chip after switch:', await chip());

  await page.locator('a[href="/i/chat"]').first().click({ force: true, timeout: 20000 }).catch(e => console.log('chat click err', e.message.split('\n')[0]));
  await sleep(7000);
  const after = await chip();
  console.log('chip in chat:', after);
  console.log('\nVERDICT:', after && norm(after).includes(AS) ? 'DELEGATE SEAT WORKS IN CHROMIUM' : 'seat NOT retained');
  await page.screenshot({ path: '/tmp/xdm-chromium-chat.png' }).catch(() => {});
  await ctx.close();
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
