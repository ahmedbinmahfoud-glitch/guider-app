#!/usr/bin/env node
// Promote a reviewed regression run to the new baseline: each case's
// baseline_reply becomes the reply from that run. Run only after Ahmed has
// reviewed the run's report and approved it.
//
//   node scripts/regression-promote.js <report.json> [--set=dripon] [--except=<id>,<id>]
//
// --except keeps the old baseline for cases whose new reply was rejected.
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const reportPath = args.find(a => !a.startsWith('--'));
const opt = k => (args.find(a => a.startsWith(`--${k}=`)) || '').slice(k.length + 3);
const SET = opt('set') || 'dripon';
const except = new Set(opt('except').split(',').filter(Boolean));
// --only=<id prefix>: promote just those cases (e.g. --only=memory_).
const only = opt('only');
if (!reportPath) { console.error('usage: node scripts/regression-promote.js <report.json> [--set=dripon] [--except=id,id]'); process.exit(2); }

const file = path.join(__dirname, '..', 'tests', 'regression', `${SET}_baseline.json`);
const baseline = JSON.parse(fs.readFileSync(file, 'utf8'));
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const byId = new Map(report.results.map(r => [r.id, r]));
const run = path.basename(reportPath, '.json');
let promoted = 0;
for (const c of baseline.cases) {
  const r = byId.get(c.id);
  if (!r || except.has(c.id) || r.status !== 200 || (only && !c.id.startsWith(only))) continue;
  c.baseline_reply = r.reply;
  c.baseline_run = run;
  promoted++;
}
if (!only) baseline.baseline_run = run;
fs.writeFileSync(file, JSON.stringify(baseline, null, 1) + '\n');
console.log(`${promoted}/${baseline.cases.length} cases promoted from ${run}; kept old baseline for: ${[...except].join(', ') || 'none'}.`);
