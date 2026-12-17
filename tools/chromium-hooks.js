#!/usr/bin/env node
/**
 * tools/chromium-hooks.js - READ ONLY. Bio + recent post text per handle, from the cookie Chromium.
 * Grounds DM copy in something the recipient actually said or shipped.
 *
 *   node tools/chromium-hooks.js handle1 handle2 ...
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('playwright-core');

const HERE = __dirname;
const REPO = path.join(HERE, '..');
const COOKIES = path.join(REPO, 'queue', 'chrome-cookies.json');
const PROFILE = path.join(os.homedir(), 'Library/Caches/xdm-chromium-profile');
const EXE = path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const handles = process.argv.slice(2).map(h => h.replace(/^@/, ''));
  if (!handles.length) { console.error('usage: node tools/chromium-hooks.js handle...'); process.exit(1); }
  const cookies = JSON.parse(fs.readFileSync(COOKIES, 'utf8')).map(c => ({
    name: c.name, value: c.value, domain: c.domain, path: c.path || '/', expires: c.expires,
    httpOnly: c.httpOnly, secure: c.secure,
    sameSite: c.sameSite === 'no_restriction' ? 'None' : (c.sameSite || 'Lax') }));
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: false, viewport: { width: 1440, height: 950 }, executablePath: EXE });
  await ctx.addCookies(cookies).catch(() => {});
  const page = ctx.pages()[0] || await ctx.newPage();
  page.setDefaultTimeout(30000);

  for (const h of handles) {
    await page.goto('https://x.com/' + h, { waitUntil: 'domcontentloaded', timeout: 40000 }).catch(() => {});
    await sleep(4000);
    const d = await page.evaluate(() => {
      const t = document.body.innerText || '';
      const lines = t.split('\n').map(s => s.trim()).filter(Boolean);
      const at = lines.findIndex(l => /^@[A-Za-z0-9_]+$/.test(l));
      const name = at > 0 ? lines[at - 1] : '';
      const bio = at >= 0 ? lines.slice(at + 1, at + 5).join(' / ') : '';
      const followers = (t.match(/([\d.,]+[KM]?)\s+Followers/i) || [])[1] || '';
      const posts = lines.slice(at + 5, at + 60)
        .filter(l => l.length > 30 && !/^(Follow|Subscribe|Show more|·|Joined|Not followed|Get verified|You aren)/.test(l));
      return { name, bio: bio.slice(0, 240), followers, posts: [...new Set(posts)].slice(0, 5) };
    }).catch(() => ({}));
    console.log('\n### @' + h, '| followers', d.followers);
    console.log('  name:', d.name);
    console.log('  bio :', d.bio);
    (d.posts || []).forEach(p => console.log('  post:', p.slice(0, 220)));
  }
  await ctx.close();
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
