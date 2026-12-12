// Perfume catalog tools (stores with rules.vertical = 'perfume'). Same
// interface as lib/catalog.js: { TOOLS, run, search, load, mentioned, lookup }.
// Reads products.metadata written by lib/perfume-enrich.js: line, brand_en,
// gender, concentration, size_ml, tester, families, notes {top,heart,base}.

const { norm, collectUrls, OUT_OF_STOCK_NOTE } = require('./catalog');
const { FAMILIES } = require('./perfume-enrich');

const TOOLS = [
  {
    name: 'search_products',
    description: 'يبحث في عطور المتجر ويرجع السعر الحالي (شامل الضريبة) والتوفر والرابط والنوتات لكل حجم. استخدمه قبل أي توصية أو ذكر سعر أو توفر. للعطور الشبيهة بعطر يحبه الزبون: مرّر نوتاته وعائلته في similar_notes و families. كل الحقول اختيارية.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'اسم عطر أو ماركة أو كلمات. لاسم عطر أو ماركة اكتبه بالعربي والإنجليزي معاً لو تعرف الشكلين (مثل: "سوفاج Sauvage"، "بلو دو شانيل Bleu de Chanel")؛ أسماء المتجر قد تكون بأي شكل منهم.' },
        brand: { type: 'string', description: 'الماركة بالعربي أو الإنجليزي' },
        gender: { type: 'string', enum: ['men', 'women', 'unisex'] },
        families: { type: 'array', items: { type: 'string', enum: FAMILIES }, description: 'عائلات عطرية مطلوبة (يكفي تطابق وحدة)' },
        similar_notes: { type: 'array', items: { type: 'string' }, description: 'نوتات عطر مرجعي (مثل عطر يحبه الزبون)؛ النتائج ترتّب حسب التشابه' },
        concentration: { type: 'string', enum: ['Extrait', 'Parfum', 'EDP', 'EDT', 'EDC'] },
        season: { type: 'string', enum: ['صيف', 'شتاء', 'ربيع', 'خريف'] },
        occasion: { type: 'string', enum: ['يومي', 'عمل', 'سهرة', 'مناسبات', 'رياضي'] },
        min_price: { type: 'number' },
        max_price: { type: 'number', description: 'أعلى سعر بالريال' },
        exclude_testers: { type: 'boolean', description: 'true لاستبعاد التسترات' },
        include_unavailable: { type: 'boolean', description: 'true لعرض غير المتوفر (لو الزبون سأل عن عطر بالاسم)' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'request_perfume',
    description: 'خدمة طلب عطر غير موجود أو نافد في المتجر: الفريق يدوّر عليه ويتواصل مع الزبون. استخدمها لما البحث يأكد إنه مو متوفر والزبون يبغاه، أو لما الزبون يطلب الخدمة. **ما تحتاج الاسم الكامل**: لو الزبون ما يعرف الاسم بالضبط، سجّل اللي يعرفه في description (الماركة، لون العلبة أو القزازة، الريحة، وين شمّه). يرجع رقم طلب ورابط واتساب جاهز يرسله الزبون للفريق.',
    input_schema: {
      type: 'object',
      properties: {
        perfume: { type: 'string', description: 'اسم العطر لو معروف (كما قاله الزبون أو الاسم المعروف لو متأكد)' },
        description: { type: 'string', description: 'وصف الزبون لو ما يعرف الاسم بالضبط (مثل: "دي مارلي، علبته برتقالية، رجالي")' },
        brand: { type: 'string' },
        concentration: { type: 'string' },
        size_ml: { type: 'number' },
        budget: { type: 'string', description: 'الميزانية لو ذكرها' }
      },
      additionalProperties: false
    }
  }
];

const CONC_AR = { Extrait: 'إكستريه', Parfum: 'بارفان', EDP: 'أو دو بارفان', EDT: 'أو دو تواليت', EDC: 'أو دو كولون', other: '' };

function createPerfumeCatalog(sb, { requestWhatsapp } = {}) {
  const cache = new Map();
  // Stale-while-revalidate: a catalog up to 30 min old is served at once and
  // refreshed in the background after 60 s, so only a cold instance waits for
  // the ~2,300-row load (it was most of the 'similar to X' latency).
  const refreshing = new Set();
  async function load(storeId) {
    const hit = cache.get(storeId);
    if (hit && Date.now() - hit.at < 60 * 1000) return hit.rows;
    if (hit && Date.now() - hit.at < 30 * 60 * 1000) {
      if (!refreshing.has(storeId)) {
        refreshing.add(storeId);
        fetchRows(storeId).catch(() => {}).finally(() => refreshing.delete(storeId));
      }
      return hit.rows;
    }
    return fetchRows(storeId);
  }
  async function fetchRows(storeId) {
    const hit = cache.get(storeId);
    const r = await sb('GET', `/products?select=salla_product_id,name,brand,price,is_available,url,metadata` +
      `&store_id=eq.${encodeURIComponent(storeId)}&removed_at=is.null&or=(status.is.null,status.neq.hidden)&limit=20000`);
    // Hidden products (Salla status 'hidden') are not in the store for the
    // shopper, so they don't exist for the bot either: never shown, never
    // called sold out.
    if (!r.ok || !Array.isArray(r.data)) { console.error('perfume catalog load failed:', r.status); return hit ? hit.rows : []; }
    // Rows without perfume metadata (not enriched: hidden or sold-out
    // products) stay searchable by name, so a sold-out perfume is reported as
    // sold out instead of "not in the store". Filters on notes, families,
    // gender etc. exclude them naturally.
    cache.set(storeId, { at: Date.now(), rows: r.data });
    return r.data;
  }

  // Notes the enrichment could not back (no notes in the description and no
  // confident knowledge, or low confidence) are never shown, searched on or
  // used as a "similar to" reference: the bot must not quote invented notes.
  const notesTrusted = m => !(m.confidence === 'low' || m.source === 'none');
  const notesObj = m => (notesTrusted(m) ? (m.notes || {}) : {});
  const notesOf = m => { const n = notesObj(m); return [...(n.top || []), ...(n.heart || []), ...(n.base || [])]; };
  // One-letter tolerance for longer name words ("ميليون" ~ "مليون",
  // "بلوو" ~ "بلو"): customers misspell, and a miss made the bot call a
  // whole line sold out.
  function near(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
  }
  function hasToken(h, t) {
    if (h.includes(t)) return true;
    if (t.length < 5) return false;
    return h.split(' ').some(w => w.length >= 4 && near(w, t));
  }
  function haystack(p) {
    const m = p.metadata || {};
    return norm([p.name, p.brand, m.line, m.line_en, m.brand_en, ...(m.families || []), ...notesOf(m)].join(' '));
  }
  // Token overlap between two note lists ("الورد البلغاري" matches "ورد").
  function noteScore(m, wanted) {
    const mine = norm([...notesOf(m), ...(m.families || [])].join(' '));
    return wanted.reduce((s, w) => s + (norm(w).split(' ').some(t => t.length > 2 && mine.includes(t)) ? 1 : 0), 0);
  }

  async function search(storeId, input, preset) {
    const q = input || {};
    const rows = preset || await load(storeId);
    const brand = norm(q.brand);
    let list = rows.filter(p => {
      const m = p.metadata || {};
      if (!q.include_unavailable && p.is_available === false) return false;
      if (m.kind && m.kind !== 'perfume' && !q.query) return false;
      if (q.gender && m.gender !== q.gender && !(q.gender !== 'unisex' && m.gender === 'unisex')) return false;
      if (q.concentration && m.concentration !== q.concentration) return false;
      if (q.exclude_testers && m.tester) return false;
      if (q.season && !(m.seasons || []).some(s => s === q.season || s === 'كل المواسم')) return false;
      if (q.occasion && !(m.occasions || []).includes(q.occasion)) return false;
      if (q.families && q.families.length && !(m.families || []).some(f => q.families.includes(f))) return false;
      if (q.max_price && !(Number(p.price) <= q.max_price)) return false;
      if (q.min_price && !(Number(p.price) >= q.min_price)) return false;
      if (brand && !norm([p.brand, m.brand_en].join(' ')).includes(brand)) return false;
      return true;
    });
    const tokens = norm(q.query).split(' ').filter(t => t.length > 1);
    const scored = list.map(p => {
      const h = haystack(p);
      const text = tokens.length ? tokens.filter(t => hasToken(h, t)).length : 0;
      const sim = q.similar_notes && q.similar_notes.length ? noteScore(p.metadata || {}, q.similar_notes) : 0;
      return { p, text, sim };
    }).filter(x => (!tokens.length || x.text > 0) && (!(q.similar_notes && q.similar_notes.length) || x.sim > 0));
    // Equal name match: in-stock first, so sold-out variants can't push the
    // available editions out of the 8 groups ("ون مليون": 9 sold-out vs 3 in stock).
    const avail = p => (p.is_available === false ? 0 : 1);
    scored.sort((a, b) => (b.text - a.text) || (avail(b.p) - avail(a.p)) || (b.sim - a.sim));

    // One entry per perfume (brand + line + concentration) with its sizes.
    const groups = new Map();
    for (const { p, sim } of scored) {
      const m = p.metadata || {};
      const key = norm([m.brand_en || p.brand, m.line_en || m.line || p.name, m.concentration].join('|'));
      if (!groups.has(key)) {
        if (groups.size >= 6) continue;
        groups.set(key, {
          name: [m.line || p.name, CONC_AR[m.concentration] || ''].join(' ').trim(), name_en: m.line_en || null,
          brand: p.brand, gender: m.gender, concentration: m.concentration, families: m.families || [],
          notes: { top: (notesObj(m).top || []).slice(0, 4), heart: (notesObj(m).heart || []).slice(0, 4), base: (notesObj(m).base || []).slice(0, 4) },
          ...(notesTrusted(m) ? {} : { notes_unverified: true }),
          seasons: m.seasons || [], occasions: m.occasions || [],
          ...(m.longevity ? { longevity: m.longevity } : {}),
          ...(q.similar_notes && q.similar_notes.length ? { shared_notes: sim } : {}),
          sizes: []
        });
      }
      groups.get(key).sizes.push({ size_ml: m.size_ml || null, tester: !!m.tester, price: Number(p.price), available: p.is_available !== false, url: p.url });
    }
    for (const g of groups.values()) g.sizes.sort((a, b) => (a.size_ml || 0) - (b.size_ml || 0));
    const results = [...groups.values()];
    if (!preset && tokens.length && !q.include_unavailable) {
      // A sold-out perfume that matches the name better than anything in
      // stock ("بلاك اوبيوم" vs. any "بلاك") is returned with a note.
      const best = rs => rs.reduce((mx, p) => { const h = haystack(p); return Math.max(mx, tokens.filter(t => hasToken(h, t)).length); }, 0);
      if (best(rows) > best(rows.filter(p => p.is_available !== false))) {
        const again = await search(storeId, { ...q, include_unavailable: true });
        if (again.count) return { ...again, note: OUT_OF_STOCK_NOTE };
      }
    }
    return { count: results.length, results };
  }

  // Perfume names found in text: full line names first (Arabic or English),
  // then distinctive single words of a line ("سوفاج" → "إيو سوفاج",
  // "سوفاج إيو فورتي"; "sauvage" → same). A word shared by many lines
  // (brand words, "انتنس", "eau") is not distinctive and is skipped.
  const GENERIC = new Set(['عطر', 'او', 'أو', 'دو', 'دي', 'بارفان', 'بارفيوم', 'بيرفيوم', 'برفيوم', 'تواليت', 'كولون', 'انتنس', 'إنتنس', 'اكستريه', 'إكستريه', 'اليكسير', 'الكسير', 'رجالي', 'نسائي', 'للرجال', 'للنساء', 'تستر', 'eau', 'de', 'du', 'parfum', 'perfume', 'toilette', 'cologne', 'intense', 'extrait', 'elixir', 'pour', 'homme', 'femme', 'men', 'women', 'the', 'edp', 'edt', 'absolu', 'absolute', 'noir', 'black', 'gold', 'blue', 'rouge', 'rose', 'oud', 'عود', 'wood', 'وود', 'musk', 'مسك', 'amber', 'عنبر', 'vanilla', 'فانيلا', 'collection', 'كولكشن', 'edition', 'ايديشن', 'limited']);
  const wordIndexCache = new Map();
  async function wordIndex(storeId) {
    const rows = await load(storeId);
    const hit = wordIndexCache.get(storeId);
    if (hit && hit.rows === rows) return hit;
    const full = new Map(), words = new Map(), brandOf = new Map();
    for (const p of rows) {
      const m = p.metadata || {};
      if (!m.line) continue;
      if (!brandOf.has(m.line)) brandOf.set(m.line, norm([p.brand, m.brand_en].join(' ')).split(' ').filter(w => w.length > 2));
      for (const label of [m.line, m.line_en]) {
        const k = norm(label);
        if (k.length >= 4) full.set(k, m.line);
        for (const w of k.split(' ')) {
          if (w.length < 4 || GENERIC.has(w) || /^[0-9]+$/.test(w)) continue;
          if (!words.has(w)) words.set(w, new Set());
          words.get(w).add(m.line);
        }
      }
    }
    for (const [w, set] of words) if (set.size > 4) words.delete(w);
    const out = { rows, full, words, brandOf };
    wordIndexCache.set(storeId, out);
    return out;
  }
  async function mentioned(storeId, text) {
    const t = norm(text);
    if (!t) return [];
    const { full, words, brandOf } = await wordIndex(storeId);
    const hits = [];
    let rest = ` ${t} `;
    for (const key of [...full.keys()].sort((a, b) => b.length - a.length)) {
      if (rest.includes(` ${key} `) || rest.includes(` ${key}`)) {
        if (!hits.includes(full.get(key))) hits.push(full.get(key));
        rest = rest.split(key).join(' ');
      }
    }
    for (const w of rest.split(' ')) {
      const lines = words.get(w);
      if (lines) for (const l of lines) if (!hits.includes(l)) hits.push(l);
    }
    // One-letter misspellings ("افنتوس" ~ "افينتوس") are tried when nothing
    // matched, or when the text names a brand and no match is of that brand:
    // "كريد افنتوس" must find Creed Aventus, not another brand's "أفنتوس"
    // (regression copy_request 2026-12-12: the bot said Creed's was missing).
    const textWords = new Set(t.split(' '));
    const branded = l => (brandOf.get(l) || []).some(b => textWords.has(b));
    const namesBrand = [...brandOf.values()].some(bs => bs.some(b => textWords.has(b)));
    if (!hits.length || (namesBrand && !hits.some(branded))) {
      const fuzzy = [];
      for (const w of textWords) {
        if (w.length < 5) continue;
        for (const [k, lines] of words) if (k !== w && near(k, w)) for (const l of lines) if (!fuzzy.includes(l)) fuzzy.push(l);
      }
      const pick = namesBrand && fuzzy.some(branded) ? fuzzy.filter(branded) : (hits.length ? [] : fuzzy);
      if (pick.length) return pick.slice(0, 3);
    }
    return hits.slice(0, 3);
  }

  // "Something like X" where X is in the catalog: X's own notes, families and
  // gender → the closest other perfumes, so the bot can answer in one round.
  async function similarTo(storeId, label) {
    const rows = (await load(storeId)).filter(p => norm((p.metadata || {}).line) === norm(label));
    if (!rows.length) return null;
    const m = rows[0].metadata || {};
    const notes = notesOf(m).slice(0, 8);
    if (!notes.length) return null;
    const out = await search(storeId, { similar_notes: notes, ...(m.gender && m.gender !== 'unisex' ? { gender: m.gender } : {}) });
    out.results = out.results.filter(r => norm(r.name).indexOf(norm(m.line)) !== 0).slice(0, 4);
    out.count = out.results.length;
    return { reference: m.line, reference_notes: notes, reference_families: m.families || [], ...out };
  }

  async function lookup(storeId, labels) {
    const want = new Set(labels.map(norm));
    const rows = (await load(storeId)).filter(p => want.has(norm((p.metadata || {}).line)));
    return search(storeId, { include_unavailable: true }, rows);
  }

  // Perfume request (Ahmed 2026-12-12: a core service). A name is not
  // required: shoppers often know only the brand or the bottle, so a
  // description is enough and the team identifies it. The shopper sends the
  // pre-filled WhatsApp message themselves, so their number reaches the team
  // with their consent and nothing personal is stored here. The request id
  // (NR-<event id>) lets the team match the message to the logged request.
  async function requestPerfume(storeId, input, ctx = {}) {
    const q = input || {};
    const clean = (v, n = 80) => (v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, n));
    const rec = { perfume: clean(q.perfume), description: clean(q.description, 200), brand: clean(q.brand), concentration: clean(q.concentration),
      size_ml: Number(q.size_ml) || null, budget: clean(q.budget), session_id: ctx.sessionId || null };
    if (!rec.perfume && !rec.description && !rec.brand) return { error: 'perfume name or description required' };
    let id = null;
    if (String(ctx.sessionId || '').startsWith('session_regress_')) id = 'TEST';
    else {
      const r = await sb('POST', '/salla_events', { store_id: storeId, event_type: 'widget.perfume_request', raw_payload: rec }, 'return=representation')
        .catch(() => null);
      const row = r && r.ok && Array.isArray(r.data) ? r.data[0] : null;
      if (row && row.id) id = String(row.id);
    }
    const ref = id ? `NR-${id}` : null;
    const number = ctx.requestWhatsapp || requestWhatsapp;
    const summary = [rec.perfume && `العطر: ${rec.perfume}`, rec.description && `الوصف: ${rec.description}`, rec.brand && `الماركة: ${rec.brand}`,
      rec.concentration && `التركيز: ${rec.concentration}`, rec.size_ml && `الحجم: ${rec.size_ml} مل`, rec.budget && `الميزانية: ${rec.budget}`].filter(Boolean);
    if (!number) return { ok: true, request_id: ref, note: 'سجلنا الطلب. وجّه الزبون لخدمة العملاء.' };
    const text = [`السلام عليكم، أبغى أطلب عطر مو موجود في المتجر${ref ? ` (طلب ${ref})` : ''}:`, ...summary, 'وتواصلوا معي إذا لقيتوه.'].join('\n');
    // encodeURIComponent leaves ( ) and ' as is; a raw ) would end the markdown link.
    const url = `${number}?text=${encodeURIComponent(text).replace(/[()'!*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`;
    return { ok: true, request_id: ref, summary,
      whatsapp_url: url, reply_with_link: `[📲 أرسل الطلب للفريق على واتساب](${url})`,
      how_to_reply: 'اعرض ملخص الطلب في سطرين (من summary)، ثم الرابط حرفياً (reply_with_link)، وقل إن الرسالة جاهزة ويقدر يعدّلها أو يرفق صورة العطر في واتساب قبل الإرسال. الفريق يرد على نفس المحادثة.',
      terms: 'الفريق يدوّر على العطر عند الموردين المعتمدين ويرد خلال ٤٨ ساعة: لو توفّر يضيفونه للمتجر ويرسلون رابط الشراء، ولو ما توفّر يبلّغونه. بدون عربون. لا تعد إنه أكيد يتوفر.' };
  }

  async function run(storeId, name, input, ctx) {
    if (name === 'search_products') return search(storeId, input);
    if (name === 'request_perfume') return requestPerfume(storeId, input, ctx);
    return { error: `unknown tool ${name}` };
  }

  return { TOOLS, run, search, load, mentioned, lookup, requestPerfume, similarTo };
}

module.exports = { createPerfumeCatalog, collectUrls };
