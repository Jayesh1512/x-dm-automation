#!/usr/bin/env node
/**
 * status.js - one-screen read of the DM pipeline. Read-only.
 *   node status.js
 */
const fs = require('fs');
const path = require('path');
const DIR = __dirname;
const read = f => { try { return fs.readFileSync(path.join(DIR, f), 'utf8'); } catch { return ''; } };
const lines = s => s.split('\n').filter(Boolean);
const jsonl = f => lines(read(f)).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

const now = new Date();
const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const cfg = (() => { try { return JSON.parse(read('queue/daily-plan.json')); } catch { return {}; } })();
const sends = jsonl('logs/sends.jsonl');
const pending = jsonl('queue/pending.jsonl');

const todayAll = sends.filter(s => s.at.slice(0, 10) === today && !s.dry);
const todayOk = todayAll.filter(s => s.ok);
const failed = todayAll.filter(s => !s.ok);
const pausedRaw = read('queue/paused.json');
let paused = null;
try { paused = pausedRaw ? JSON.parse(pausedRaw) : null; } catch { paused = pausedRaw ? { reason: pausedRaw } : null; }

const nextAt = pending.map(p => p.send_after).filter(Boolean).sort()[0];
const planFiles = (() => { try { return fs.readdirSync(path.join(DIR, 'queue', 'plans')).filter(f => f.endsWith('.json')).sort(); } catch { return []; } })();
const todaysPlan = planFiles.find(f => f.startsWith(today));
const planCount = (() => {
  if (!todaysPlan) return 0;
  try { return (JSON.parse(fs.readFileSync(path.join(DIR, 'queue', 'plans', todaysPlan), 'utf8')).targets || []).length; } catch { return 0; }
})();

const fmt = d => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
console.log(`DM pipeline status  ${fmt(now.toISOString())} IST`);
console.log(`  target            ${cfg.per_day || 100}/day   window ${cfg.window ? cfg.window.start + '-' + cfg.window.end : 'n/a'}   gaps ${cfg.gap_seconds ? cfg.gap_seconds.min + '-' + cfg.gap_seconds.max + 's' : 'n/a'}`);
console.log(`  sent today        ${todayOk.length} verified (${todayAll.length - todayOk.length} failed attempts)`);
console.log(`  remaining today   ${Math.max(0, (cfg.per_day || 100) - todayOk.length)}`);
console.log(`  plan for today    ${todaysPlan ? todaysPlan + ' (' + planCount + ' targets)' : 'none authored'}`);
console.log(`  queued            ${pending.length}${nextAt ? ', next at ' + fmt(nextAt) : ''}`);
console.log(`  paused            ${paused ? 'YES ' + paused.reason : 'no'}`);
if (failed.length) {
  console.log('  failures today:');
  for (const f of failed.slice(-5)) console.log(`    ${f.at.slice(11, 16)}Z ${f.to} ${f.error || ''}`);
}
