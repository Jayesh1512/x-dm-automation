#!/usr/bin/env node
/**
 * enqueue.js - add a DM to the worker queue without touching Chrome.
 *
 *   node enqueue.js @handle "text"          send
 *   node enqueue.js @handle "text" --dry    compose only, no Enter
 *
 * The worker (node worker.js) holds the single DevTools connection, so this never
 * triggers Chrome's "Allow remote debugging?" prompt.
 */
const fs = require('fs');
const path = require('path');

const [, , to, text, ...rest] = process.argv;
if (!to || !text) {
  console.error('usage: node enqueue.js @handle "text" [--dry]');
  process.exit(1);
}
const dry = rest.includes('--dry') || process.env.XDM_DRY === '1';
const dir = path.join(__dirname, 'queue');
const deny = new Set((() => {
  try {
    return fs.readFileSync(path.join(dir, 'denylist.txt'), 'utf8')
      .split('\n').map(l => l.replace(/^@/, '').trim().toLowerCase())
      .filter(l => l && !l.startsWith('#'));
  } catch { return []; }
})());
if (deny.has(to.replace(/^@/, '').trim().toLowerCase())) {
  console.error('refusing:', to, 'is on queue/denylist.txt');
  process.exit(2);
}
fs.mkdirSync(dir, { recursive: true });
const item = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, to, text, dry, queued_at: new Date().toISOString() };
fs.appendFileSync(path.join(dir, 'pending.jsonl'), JSON.stringify(item) + '\n');
console.log('queued', item.id, '->', to, dry ? '(dry)' : '');