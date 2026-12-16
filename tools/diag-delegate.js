// diag-delegate.js : read-only. Is the delegate seat still available?
// Opens x.com/home, opens the account menu, dumps all menu rows, then reads
// x.com/settings/delegate and dumps "Accounts delegated to you". Sends nothing.
const fs = require('fs'), path = require('path'), os = require('os');
const { chromium } = require('playwright-core');
const AP = path.join(os.homedir(), 'Library/Application Support/Google/Chrome/DevToolsActivePort');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function connect() {
  const [p, w] = fs.readFileSync(AP, 'utf8').split('\n');
  const ep = `ws://127.0.0.1:${p.trim()}${(w || '').trim()}`;
  for (let i = 1; i <= 5; i++) {
    try { return await chromium.connectOverCDP(ep, { timeout: 30000 }); }
    catch (e) { if (i === 5) throw e; await sleep(3000); }
  }
}

(async () => {
  const browser = await connect();
  const page = await browser.contexts()[0].newPage();
  await page.setViewportSize({ width: 1440, height: 950 });
  page.setDefaultTimeout(25000);
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(7000);

  const chip = await page.evaluate(() => {
    const b = document.querySelector('[aria-label="Account menu"]');
    return b ? (b.innerText || '').replace(/\n+/g, ' | ') : null;
  }).catch(() => null);
  console.log('CHIP:', chip);

  const btn = page.locator('[aria-label="Account menu"]').first();
  const visible = await btn.waitFor({ state: 'visible', timeout: 30000 }).then(() => true).catch(() => false);
  console.log('menu button visible:', visible);
  if (visible) {
    await btn.click({ timeout: 20000 }).catch(e => console.log('click err', e.message.split('\n')[0]));
    await sleep(2500);
    const rows = await page.locator('[role="menuitem"], [data-testid="HoverCard"] a, div[role="menu"] div').evaluateAll(
      els => els.map(e => (e.innerText || '').replace(/\n+/g, ' | ').trim()).filter(t => t && t.length < 120)
    ).catch(() => []);
    console.log('MENU ROWS:', JSON.stringify([...new Set(rows)].slice(0, 40), null, 1));
    await page.screenshot({ path: '/tmp/xdm-diag-menu.png' }).catch(() => {});
    await page.keyboard.press('Escape').catch(() => {});
  }

  await page.goto('https://x.com/settings/delegate', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await sleep(6000);
  const del = await page.evaluate(() => {
    const t = document.body.innerText || '';
    return { url: location.href, text: t.replace(/\n{2,}/g, '\n').slice(0, 1200) };
  }).catch(() => null);
  console.log('DELEGATE PAGE:', JSON.stringify(del, null, 1));
  await page.screenshot({ path: '/tmp/xdm-diag-delegate.png', fullPage: true }).catch(() => {});

  await page.close().catch(() => {});
  process.exit(0);
})();
