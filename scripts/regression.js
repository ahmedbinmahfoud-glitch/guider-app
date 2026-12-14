#!/usr/bin/env node
// Replays the Drip On regression set against a Guider deployment and writes a
// side-by-side report (baseline reply vs. new reply) for review.
//
//   node scripts/regression.js [baseUrl] [--set=dripon|nalo] [--only=<case-id-substring>]
//
// baseUrl is required: the staging URL (docs/runbooks/staging.md) or another
// Preview. Production is refused (rule: never test on production). For a
// protected Vercel preview, set VERCEL_BYPASS to the automation-bypass secret.
// Each case sends its recorded history plus the user turn with a
// `session_regress_*` id, which the server never logs.
const fs = require('fs');
const path = require('path');

const BASE = (process.argv.find(a => /^https?:\/\//.test(a)) || '').replace(/\/$/, '');
if (!BASE) { console.error('usage: node scripts/regression.js <staging-or-preview-url> [--set=dripon|nalo]'); process.exit(2); }
if (/^https:\/\/guider-app\.vercel\.app$/.test(BASE)) { console.error('refusing to run against production'); process.exit(2); }
const ONLY = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7);
const SET = (process.argv.find(a => a.startsWith('--set=')) || '--set=dripon').slice(6);
const CONCURRENCY = 3;

const dir = path.join(__dirname, '..', 'tests', 'regression');
const baselineFile = JSON.parse(fs.readFileSync(path.join(dir, `${SET}_baseline.json`), 'utf8'));
const { cases } = baselineFile;
// The Origin header picks the store on the server (installed store domain, or
// EXTRA_ORIGINS on Preview for stores that are not installed yet).
const ORIGIN = baselineFile.origin || 'https://driponcoffeesa.com';
const selected = cases.filter(c => !ONLY || c.id.includes(ONLY));

// Fixture rows carry days_ago instead of dates, so "yesterday" stays
// yesterday whenever the set runs. Salla order dates are Riyadh local time.
function relativeOrder(row) {
  if (row.days_ago == null) return row;
  const at = new Date(Date.now() - row.days_ago * 86400000);
  const riyadh = new Date(at.getTime() + 3 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  const { days_ago, ...rest } = row;
  return { ...rest, created_at: at.toISOString(), raw_payload: { ...(row.raw_payload || {}), order_date: riyadh } };
}

async function run(c) {
  const started = Date.now();
  try {
    const res = await fetch(`${BASE}/api/index`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', 'Origin': ORIGIN,
        ...(process.env.VERCEL_BYPASS ? { 'x-vercel-protection-bypass': process.env.VERCEL_BYPASS } : {})
      },
      body: JSON.stringify({
        messages: [...c.history, { role: 'user', content: c.user }],
        sessionId: `session_regress_${c.source}`,
        // Memory cases: the customer's order rows (Preview only on the server).
        ...(c.test_orders ? { test_orders: c.test_orders.map(relativeOrder), firstName: c.first_name || null } : {})
      })
    });
    const body = await res.json().catch(() => ({}));
    return { ...c, status: res.status, reply: body.reply || body.error || '', ms: Date.now() - started, ...(body.debug ? { debug: body.debug } : {}) };
  } catch (err) {
    return { ...c, status: 0, reply: `ERROR: ${err.message}`, ms: Date.now() - started };
  }
}

(async () => {
  const results = [];
  for (let i = 0; i < selected.length; i += CONCURRENCY) {
    results.push(...await Promise.all(selected.slice(i, i + CONCURRENCY).map(run)));
    process.stdout.write(`${results.length}/${selected.length}\r`);
  }
  // Milliseconds + random suffix: parallel runs must not share a file.
  const stamp = `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)}-${SET}-${Math.random().toString(36).slice(2, 6)}`;
  const outDir = path.join(dir, 'reports');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${stamp}.json`), JSON.stringify({ base: BASE, set: SET, forbidden: baselineFile.forbidden || [], results }, null, 1));
  const md = [`# Regression run ${stamp}`, `Target: ${BASE}`, `Set: ${SET} (${ORIGIN})`, ''];
  for (const r of results) {
    md.push(`## ${r.id} (${r.category}) — HTTP ${r.status}, ${r.ms} ms`, '',
      `**Customer:** ${r.user}`, '', ...(r.expect ? ['**Expected:**', '', r.expect, ''] : []),
      '**Baseline:**', '', r.baseline_reply || '(none yet)', '', '**New:**', '', r.reply, '', '---', '');
  }
  fs.writeFileSync(path.join(outDir, `${stamp}.md`), md.join('\n'));
  const failed = results.filter(r => r.status !== 200).length;
  console.log(`\n${results.length} cases, ${failed} failed. Report: tests/regression/reports/${stamp}.md`);
  process.exitCode = failed ? 1 : 0;
})();
