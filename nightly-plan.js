#!/usr/bin/env node
/**
 * nightly-plan.js - turn approved plans into tomorrow's queue.
 *
 *   node nightly-plan.js --dry     # show what would be queued
 *   node nightly-plan.js
 *
 * Input : queue/plans/<YYYY-MM-DD>.json   (date = the day it RUNS)
 *           {"date":"2026-12-17","targets":[{to,text,type}]}
 * Output: queue/pending.jsonl items, spaced by a random gap inside
 *         daily-plan.json gap_seconds, starting at window.start.
 *
 * Skips: anyone on queue/denylist.txt, anyone already delivered (logs/sends.jsonl),
 *        anyone messaged >= max_attempts_per_recipient times today or yesterday,
 *        anything not marked approved in the plan file, anything past the window.
 * Never sends. The long-lived worker.js does the sending.
 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PLAN = path.join(ROOT, 'queue', 'daily-plan.json');
const PLANS = path.join(ROOT, 'queue', 'plans');
const PENDING = path.join(ROOT, 'queue', 'pending.jsonl');
const SENDS = path.join(ROOT, 'logs', 'sends.jsonl');
const DENYF = path.join(ROOT, 'queue', 'denylist.txt');

const norm = h => (h || '').replace(/^@/, '').trim().toLowerCase();
const dry = process.argv.includes('--dry');
const today = new Date();
const ymd = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

const cfg = JSON.parse(fs.readFileSync(PLAN, 'utf8'));
const deny = new Set((() => {
  try { return fs.readFileSync(DENYF, 'utf8').split('\n').map(l => norm(l.replace(/#.*/, ''))).filter(Boolean); }
  catch { return []; }
})());

const sends = (() => {
  try { return fs.readFileSync(SENDS, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); }
  catch { return []; }
})();
const delivered = new Set(sends.filter(s => s.ok && !s.dry).map(s => norm(s.to)));
const recentCount = new Map();
const since = new Date(Date.now() - 36 * 3600 * 1000).toISOString();
for (const s of sends) {
  if (s.at >= since) recentCount.set(norm(s.to), (recentCount.get(norm(s.to)) || 0) + 1);
}

// which plan runs: the one whose date is today, else the next future one
const files = fs.existsSync(PLANS) ? fs.readdirSync(PLANS).filter(f => f.endsWith('.json')).sort() : [];
let planFile = files.find(f => f.startsWith(ymd(today)));
if (!planFile) planFile = files.find(f => f.slice(0, 10) > ymd(today));
if (!planFile) { console.log('no plan for today or later in queue/plans/'); process.exit(0); }
const plan = JSON.parse(fs.readFileSync(path.join(PLANS, planFile), 'utf8'));
const runDate = planFile.slice(0, 10);

const [hh, mm] = cfg.window.start.split(':').map(Number);
const startAt = new Date(runDate + 'T00:00:00');
startAt.setHours(hh, mm, 0, 0);
if (startAt.getTime() < Date.now()) startAt.setTime(Date.now() + 60000);

const [eh, em] = cfg.window.end.split(':').map(Number);
const endAt = new Date(runDate + 'T00:00:00');
endAt.setHours(eh, em, 0, 0);

const maxAttempts = cfg.max_attempts_per_recipient || 2;
const seen = new Set();
const picked = [];
const skipped = [];
for (const t of (plan.targets || [])) {
  const h = norm(t.to);
  if (!h) { skipped.push(['<empty>', 'no handle']); continue; }
  if (t.approved === false || (cfg.require_approval && t.approved !== true)) { skipped.push([h, 'not approved']); continue; }
  if (deny.has(h)) { skipped.push([h, 'denylist']); continue; }
  if (delivered.has(h)) { skipped.push([h, 'already delivered']); continue; }
  if (seen.has(h)) { skipped.push([h, 'duplicate in plan']); continue; }
  if ((recentCount.get(h) || 0) >= maxAttempts) { skipped.push([h, 'attempt cap (36h)']); continue; }
  if (!t.text || t.text.length < 80) { skipped.push([h, 'text too short']); continue; }
  seen.add(h);
  picked.push(t);
}

// first-person sample gate: on the first run of a plan day, cap at sample size
const sampleN = cfg.first_person_sample ? 5 : 0;
const alreadyThisDay = sends.filter(s => s.at.slice(0, 10) === runDate).length;
let batch = picked;
let gateNote = '';
if (sampleN && alreadyThisDay === 0 && picked.length > sampleN) {
  batch = picked.slice(0, sampleN);
  gateNote = `first-person sample: ${sampleN} of ${picked.length}`;
}
// never queue more than a day's cap, even if the plan carries more
const cap = cfg.per_day || 100;
if (batch.length > cap) { batch = batch.slice(0, cap); gateNote += (gateNote ? ', ' : '') + `capped at ${cap}/day`; }

let t = startAt.getTime();
const out = [];
for (const item of batch) {
  if (t > endAt.getTime()) { skipped.push([norm(item.to), 'past window end']); continue; }
  out.push({
    id: `${t}-${Math.random().toString(36).slice(2, 7)}`,
    to: item.to,
    text: item.text,
    type: item.type || 'buyer',
    dry: false,
    send_after: new Date(t).toISOString(),
    queued_at: new Date().toISOString(),
    plan: planFile,
  });
  const g = cfg.gap_seconds.min + Math.random() * (cfg.gap_seconds.max - cfg.gap_seconds.min);
  t += Math.round(g * 1000);
}

console.log(`plan ${planFile}: ${picked.length} eligible, queuing ${out.length}, skipped ${skipped.length}${gateNote ? ' | ' + gateNote : ''}`);
for (const [h, why] of skipped) console.log('  skip', h.padEnd(18), why);

if (!dry && out.length) {
  fs.appendFileSync(PENDING, out.map(o => JSON.stringify(o) + '\n').join(''));
  console.log('appended', out.length, 'items to queue/pending.jsonl');
}
if (dry) console.log(JSON.stringify(out.slice(0, 1), null, 1), '\n(dry: nothing written)');
