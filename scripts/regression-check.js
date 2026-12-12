#!/usr/bin/env node
// Automatic checks over a regression report (tests/regression/reports/*.json).
// Judging tone and sales quality stays manual; this catches the facts that must
// never be wrong:
//   1. every case answered (HTTP 200, non-empty reply)
//   2. every store product link points to a live product in the catalog
//   3. every quoted price ("<number> ريال" / "SAR <number>") equals the current
//      price of a product in the catalog (no invented or stale prices)
//   4. the dialect filter has nothing left to fix (enforceSaudi finds no change)
//   5. no phrase from the set's `forbidden` list (owner decisions, e.g. Nalo:
//      no "١٠٠٪" or "حصري") or the case's own `forbidden` list, and no link
//      to a hidden product
//
//   node scripts/regression-check.js <report.json> --store=<store_id> [--catalog=<file.json>]
//     [--max-ms=8000 --categories=similar,by_name]   (5. latency budget per case)
//
// Catalog source: --catalog (a JSON array of {salla_product_id, name, price,
// is_available}) or, without it, the Supabase Management API query endpoint
// (works from the agent's cloud session, where the proxy injects the token).
// Exit code 1 if any check fails.
const fs = require('fs');
const { enforceSaudi } = require('../lib/dialect');

const args = process.argv.slice(2);
const reportPath = args.find(a => !a.startsWith('--'));
const opt = k => (args.find(a => a.startsWith(`--${k}=`)) || '').slice(k.length + 3);
const STORE = opt('store');
const PROJECT = process.env.SUPABASE_PROJECT_REF || 'cjwrmrpacgqaekvddqvk';
if (!reportPath || !STORE) {
  console.error('usage: node scripts/regression-check.js <report.json> --store=<store_id> [--catalog=<file.json>]');
  process.exit(2);
}

const toLatin = s => s.replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/٫/g, '.').replace(/٬/g, '');

async function loadCatalog() {
  if (opt('catalog')) return JSON.parse(fs.readFileSync(opt('catalog'), 'utf8'));
  const query = `select salla_product_id, name, price, is_available, status from products where store_id = '${STORE.replace(/'/g, "''")}' and removed_at is null`;
  // curl, not fetch: Node's fetch ignores HTTPS_PROXY, and the proxy is what
  // authenticates api.supabase.com in the agent's session.
  const out = require('child_process').execFileSync('curl', ['-sf', '-X', 'POST',
    `https://api.supabase.com/v1/projects/${PROJECT}/database/query`,
    '-H', 'Content-Type: application/json', '--data-binary', JSON.stringify({ query })], { encoding: 'utf8' });
  return JSON.parse(out);
}

function prices(text) {
  const t = toLatin(text);
  const out = [];
  const re = /(\d+(?:\.\d+)?)\s*(?:ريال|ر\.س|SAR\b)|SAR\s*(\d+(?:\.\d+)?)/g;
  let m;
  while ((m = re.exec(t))) out.push(Number(m[1] || m[2]));
  return out;
}

function productIds(text) {
  const ids = [];
  const re = /\]\((https?:\/\/[^)\s]+)\)/g;
  let m;
  while ((m = re.exec(text))) {
    const id = /\/p(\d+)(?:[/?#]|$)/.exec(m[1]);
    if (id) ids.push(id[1]);
  }
  return ids;
}

(async () => {
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const catalog = await loadCatalog();
  const byId = new Map(catalog.map(p => [String(p.salla_product_id), p]));
  const priceSet = catalog.map(p => Number(p.price));
  const rows = [];
  let failures = 0;
  for (const r of report.results) {
    const issues = [];
    const reply = r.reply || '';
    if (r.status !== 200 || !reply.trim()) issues.push(`no answer (HTTP ${r.status})`);
    for (const id of productIds(reply)) {
      const p = byId.get(id);
      if (!p) issues.push(`link p${id} is not a live product`);
      else if (p.is_available === false) issues.push(`link p${id} (${p.name}) is out of stock`);
      else if (p.status && p.status !== 'sale') issues.push(`link p${id} (${p.name}) is ${p.status}`);
    }
    for (const v of prices(reply)) {
      if (!priceSet.some(x => Math.abs(x - v) < 0.011)) issues.push(`price ${v} ريال matches no catalog price`);
    }
    const maxMs = Number(opt('max-ms')) || 0;
    const cats = opt('categories').split(',').filter(Boolean);
    if (maxMs && (!cats.length || cats.includes(r.category)) && r.ms > maxMs) issues.push(`slow: ${r.ms} ms > ${maxMs} ms`);
    // Set-wide forbidden phrases plus the case's own (e.g. no filter offer to an xbloom owner).
    for (const f of [...(report.forbidden || []), ...(r.forbidden || [])]) if (reply.includes(f)) issues.push(`forbidden phrase: ${f}`);
    const dialect = enforceSaudi(reply);
    if (dialect.changes.length) issues.push(`dialect: ${dialect.changes.map(c => `${c.wrong}→${c.right}`).join(', ')}`);
    if (issues.length) failures++;
    rows.push({ id: r.id, prices: prices(reply).length, links: productIds(reply).length, issues });
  }
  const totalPrices = rows.reduce((s, r) => s + r.prices, 0);
  const totalLinks = rows.reduce((s, r) => s + r.links, 0);
  console.log(`Store ${STORE}: ${report.results.length} cases, ${totalPrices} quoted prices, ${totalLinks} product links checked against ${catalog.length} catalog rows.`);
  for (const r of rows) if (r.issues.length) console.log(`✗ ${r.id}: ${r.issues.join(' | ')}`);
  console.log(failures ? `${failures} case(s) failed automatic checks.` : 'All automatic checks passed.');
  process.exitCode = failures ? 1 : 0;
})().catch(err => { console.error(err.message); process.exitCode = 2; });
