#!/usr/bin/env node
/**
 * chromium-chat-probe.js - READ ONLY. In the cookie Chromium, switch to the delegate and find out
 * why the Chat compose dialog does not open: what the page shows, which buttons exist, how long it takes.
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
  const cookies = JSON.parse(fs.readFileSync(COOKIES, 'utf8')).map(c => ({
    name: c.name, value: c.value, domain: c.domain, path: c.path || '/', expires: c.expires,
    httpOnly: c.httpOnly, secure: c.secure,
    sameSite: c.sameSite === 'no_restriction' ? 'None' : (c.sameSite || 'Lax') }));
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: false, viewport: { width: 1440, height: 950 }, executablePath: EXE });
  await ctx.addCookies(cookies).catch(() => {});
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(9000);

  // switch to the delegate
  const chip = () => page.evaluate(() => {
    const b = document.querySelector('[aria-label="Account menu"]');
    return b ? (b.innerText || '').replace(/\n+/g, ' | ') : null; });
  let c = await chip();
  if (!norm(c).includes(AS)) {
    await page.locator('[aria-label="Account menu"]').first().click({ timeout: 20000 });
    await sleep(2500);
    await page.locator(`text=/${AS}/i`).first().click({ force: true, timeout: 15000 });
    await sleep(7000);
    c = await chip();
  }
  console.log('acting as:', c);

  const t0 = Date.now();
  await page.locator('a[href="/i/chat"]').first().click({ force: true, timeout: 20000 });
  console.log('clicked Chat nav');
  // poll for the compose entry point instead of guessing a sleep
  let found = null;
  for (let i = 0; i < 12; i++) {
    await sleep(2000);
    const probe = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button, [role="button"]')]
        .map(b => (b.getAttribute('aria-label') || b.innerText || '').trim().replace(/\n+/g, ' '))
        .filter(Boolean);
      return { url: location.href, title: document.title, buttons: [...new Set(btn)].slice(0, 40),
               head: (document.body.innerText || '').replace(/\n{2,}/g, '\n').slice(0, 300) };
    });
    const hit = probe.buttons.find(b => /new (chat|message)/i.test(b));
    if (hit) { found = { ...probe, hit, waited: Date.now() - t0 }; break; }
    if (i === 11) found = { ...probe, hit: null, waited: Date.now() - t0 };
  }
  console.log('waited ms:', found.waited, '| url:', found.url, '| title:', found.title);
  console.log('compose entry found:', found.hit);
  console.log('buttons:', JSON.stringify(found.buttons.slice(0, 25)));
  console.log('body head:', JSON.stringify(found.head.slice(0, 200)));
  console.log('chip still:', await chip());
  await page.screenshot({ path: '/tmp/xdm-chromium-chatpage.png' }).catch(() => {});
  await ctx.close();
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
