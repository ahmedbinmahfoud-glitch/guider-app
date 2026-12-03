#!/usr/bin/env node
// Name matching check for a perfume store, offline (no Claude): for every
// enriched perfume, does the bot's name detection (mentioned) and search find
// it when the customer writes its Arabic name, its English name, or just its
// most distinctive word in Arabic or English?
//
//   node scripts/perfume-name-check.js <catalog.json>
// catalog.json: products rows (salla_product_id, name, brand, price,
// is_available, url, metadata) of one store, e.g. exported via the Supabase
// Management API query endpoint.
const fs = require('fs');
const { createPerfumeCatalog } = require('../lib/perfume-catalog');
const { norm } = require('../lib/catalog');

const rows = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const cat = createPerfumeCatalog(async () => ({ ok: true, data: rows }));
const GENERIC = new Set(['عطر', 'او', 'أو', 'دو', 'دي', 'بارفان', 'بارفيوم', 'بيرفيوم', 'انتنس', 'eau', 'de', 'du', 'parfum', 'toilette', 'intense', 'pour', 'homme', 'femme', 'the']);
const distinctive = s => norm(s).split(' ').filter(w => w.length >= 4 && !GENERIC.has(w)).sort((a, b) => b.length - a.length)[0];

(async () => {
  const lines = new Map();
  for (const p of rows) { const m = p.metadata || {}; if (m.line && !lines.has(m.line)) lines.set(m.line, m); }
  const kinds = { arabic_full: [0, 0], english_full: [0, 0], arabic_word: [0, 0], english_word: [0, 0], search_english: [0, 0] };
  const misses = [];
  const ambiguous = {};
  for (const [line, m] of lines) {
    const tries = [
      ['arabic_full', `أبي ${line}`],
      ['english_full', m.line_en ? `عندكم ${m.line_en}؟` : null],
      ['arabic_word', distinctive(line) ? `أحب ${distinctive(line)}` : null],
      ['english_word', m.line_en && distinctive(m.line_en) ? `أحب ${distinctive(m.line_en)}` : null]
    ];
    for (const [k, text] of tries) {
      if (!text) continue;
      kinds[k][1]++;
      const hits = await cat.mentioned('s', text);
      if (hits.includes(line)) { kinds[k][0]++; continue; }
      // A single word shared by many perfumes (or a generic word) is left to
      // the search tool on purpose: count it apart, it is not a wrong match.
      if (k.endsWith('_word') && !hits.length) { ambiguous[k] = (ambiguous[k] || 0) + 1; continue; }
      if (misses.length < 25) misses.push(`${k}: "${text}" → ${JSON.stringify(hits)} (want ${line})`);
    }
    if (m.line_en) {
      kinds.search_english[1]++;
      const out = await cat.search('s', { query: m.line_en, include_unavailable: true });
      if (out.results.slice(0, 3).some(r => norm(r.name).includes(norm(line)))) kinds.search_english[0]++;
      else if (misses.length < 25) misses.push(`search_english: "${m.line_en}" → ${out.results.slice(0, 3).map(r => r.name).join(' | ')} (want ${line})`);
    }
  }
  console.log(`${lines.size} distinct perfumes`);
  for (const [k, [ok, n]] of Object.entries(kinds)) {
    const amb = ambiguous[k] || 0;
    console.log(`${k.padEnd(15)} ${ok}/${n} (${n ? Math.round(100 * ok / n) : 0}%)` + (amb ? ` — ${amb} left to search (word shared by many perfumes), ${n - ok - amb} wrong/missed` : ''));
  }
  if (misses.length) console.log('\nFirst misses:\n' + misses.join('\n'));
})();
