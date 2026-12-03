// Perfume catalog enrichment: turns a product's name, brand, categories and
// the merchant's own description into structured metadata (notes, families,
// gender, concentration, size) that the perfume search tool filters on.
// Notes come from the description; general knowledge is only used for
// well-known perfumes and is flagged in `source`, so nothing is invented
// silently. Merged into products.metadata, which catalog sync never overwrites.

const FAMILIES = ['شرقي', 'خشبي', 'زهري', 'فواكه', 'حمضيات', 'أروماتك', 'فوجير', 'جلدي', 'عنبري', 'عودي', 'مسكي', 'بودري', 'حلو', 'منعش', 'توابل', 'أخضر', 'شيبر', 'مائي'];

const EXTRACT_TOOL = {
  name: 'save_perfume',
  description: 'Save the structured data for one perfume product.',
  input_schema: {
    type: 'object',
    properties: {
      line: { type: 'string', description: 'Arabic perfume name only, without brand, concentration, size or "tester" (e.g. "بلو دو شانيل")' },
      line_en: { type: 'string', description: 'English perfume name only (e.g. "Bleu de Chanel")' },
      brand_en: { type: 'string' },
      kind: { type: 'string', enum: ['perfume', 'body_mist', 'hair_mist', 'gift_set', 'deodorant', 'other'] },
      gender: { type: 'string', enum: ['men', 'women', 'unisex'] },
      concentration: { type: 'string', enum: ['Extrait', 'Parfum', 'EDP', 'EDT', 'EDC', 'other'] },
      size_ml: { type: ['number', 'null'] },
      tester: { type: 'boolean', description: 'true if the name says tester / تستر / بدون كرتون' },
      families: { type: 'array', items: { type: 'string', enum: FAMILIES }, maxItems: 4 },
      notes: {
        type: 'object',
        properties: {
          top: { type: 'array', items: { type: 'string' }, maxItems: 6 },
          heart: { type: 'array', items: { type: 'string' }, maxItems: 6 },
          base: { type: 'array', items: { type: 'string' }, maxItems: 6 }
        },
        required: ['top', 'heart', 'base']
      },
      seasons: { type: 'array', items: { type: 'string', enum: ['صيف', 'شتاء', 'ربيع', 'خريف', 'كل المواسم'] } },
      occasions: { type: 'array', items: { type: 'string', enum: ['يومي', 'عمل', 'سهرة', 'مناسبات', 'رياضي'] } },
      longevity: { type: ['string', 'null'], description: 'only if the description states it' },
      source: { type: 'string', enum: ['description', 'description+knowledge', 'none'] },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] }
    },
    required: ['line', 'kind', 'gender', 'concentration', 'tester', 'families', 'notes', 'source', 'confidence'],
    additionalProperties: false
  }
};

const SYSTEM = `أنت خبير عطور تستخرج بيانات منظمة من وصف منتج في متجر عطور سعودي.
- النوتات (top/heart/base) بالعربي كما وردت في الوصف. "يفتتح/الافتتاحية" = top، "القلب" = heart، "القاعدة/يستقر" = base.
- لو الوصف ما فيه نوتات واضحة: استخدم معرفتك فقط إذا كان العطر مشهور وتعرف نوتاته بثقة، واكتب source = description+knowledge. وإلا اترك النوتات فاضية واكتب source = none.
- الجنس من تصنيف المنتج أولاً (رجالي/نسائي/للجنسين).
- التركيز: "أو دو بيرفيوم/بارفان" = EDP، "أو دو تواليت" = EDT، "بيور بيرفيوم/بارفان/Parfum" = Parfum، "إكستريه/Extrait" = Extrait.
- لا تخترع الثبات؛ اكتبه فقط إذا ذكره الوصف.
- confidence = low لو الاسم أو الوصف ناقص أو متناقض.
- كل حقل يحتوي القيمة فقط، بدون أي تعليق أو تصحيح أو تفكير. لو مو متأكد من الاسم الإنجليزي اتركه فاضي.`;

// The model sometimes thinks aloud inside a field ("Ange ou Démon — wait,
// this is Eau Demoiselle Florale"). A name with self-correction or longer
// than any real perfume name is dropped (never half-kept), and a dropped
// name lowers confidence, so notes from that run are not shown either.
const THINKING = /\b(wait|actually|hmm|i think|this is|probably|maybe|not sure)\b|\?|…|\.\.\./i;
function sanitize(input) {
  const out = { ...input };
  let dropped = false;
  for (const k of ['line', 'line_en', 'brand_en']) {
    const v = out[k];
    if (typeof v !== 'string') continue;
    const bad = THINKING.test(v) || v.length > 60 || (k === 'line' && /—/.test(v));
    if (bad) { delete out[k]; dropped = true; }
    else out[k] = v.trim();
  }
  if (out.notes && typeof out.notes === 'object') {
    for (const tier of ['top', 'heart', 'base']) {
      if (Array.isArray(out.notes[tier])) out.notes[tier] = out.notes[tier].filter(n => typeof n === 'string' && n.length <= 30 && !THINKING.test(n));
    }
  }
  if (typeof out.longevity === 'string' && (THINKING.test(out.longevity) || out.longevity.length > 120)) delete out.longevity;
  if (dropped) out.confidence = 'low';
  return out;
}

function createEnricher(sb, anthropic, model) {
  async function enrichOne(p) {
    const res = await anthropic.messages.create({
      model, max_tokens: 1000, system: SYSTEM,
      tools: [EXTRACT_TOOL], tool_choice: { type: 'tool', name: 'save_perfume' },
      messages: [{ role: 'user', content: `الاسم: ${p.name}\nالماركة: ${p.brand || ''}\nالتصنيفات: ${(p.categories || []).join('، ')}\nالوصف: ${(p.description || '').slice(0, 3000)}` }]
    });
    const block = (res.content || []).find(b => b.type === 'tool_use');
    if (!block) throw new Error('no tool output');
    return { vertical: 'perfume', ...sanitize(block.input), enriched_at: new Date().toISOString() };
  }

  // Enriches up to `limit` products of a store from products_enrich_queue:
  // never enriched, or the name/brand/description/categories changed since
  // (content_hash differs from metadata.enrich_hash). Available first.
  // Manual metadata (source 'manual') and hidden products are never touched.
  async function enrichBatch(storeId, limit = 8, onlyAvailable = true) {
    const r = await sb('GET', `/products_enrich_queue?select=salla_product_id,name,brand,categories,description,metadata,content_hash` +
      `&store_id=eq.${encodeURIComponent(storeId)}` + (onlyAvailable ? '&is_available=eq.true' : '') +
      `&order=is_available.desc.nullslast,salla_product_id.asc&limit=${limit}`);
    if (!r.ok || !Array.isArray(r.data)) return { ok: false, status: r.status };
    const results = await Promise.all(r.data.map(async p => {
      try {
        const meta = await enrichOne({ ...p, categories: (p.categories || []).map(c => (c && c.name) || c) });
        const u = await sb('PATCH', `/products?store_id=eq.${encodeURIComponent(storeId)}&salla_product_id=eq.${encodeURIComponent(p.salla_product_id)}`,
          { metadata: { ...(p.metadata || {}), ...meta, enrich_hash: p.content_hash || null } });
        return u.ok;
      } catch (err) {
        console.error('enrich failed', p.salla_product_id, err.message);
        return false;
      }
    }));
    return { ok: true, picked: r.data.length, enriched: results.filter(Boolean).length, failed: results.filter(x => !x).length };
  }

  // Products enriched since the start of today (UTC), all stores: the daily
  // cost cap (500/day, ~$0.01 each) is checked against this.
  async function enrichedToday(cap) {
    const since = new Date(); since.setUTCHours(0, 0, 0, 0);
    const r = await sb('GET', `/products?select=salla_product_id&metadata->>enriched_at=gte.${encodeURIComponent(since.toISOString())}&limit=${cap + 1}`);
    return r.ok && Array.isArray(r.data) ? r.data.length : cap; // unknown → treat as full
  }

  async function queueSize(storeId) {
    const r = await sb('GET', `/products_enrich_queue?select=salla_product_id&store_id=eq.${encodeURIComponent(storeId)}&limit=1`);
    return r.ok && Array.isArray(r.data) ? r.data.length : 0;
  }

  // Share of a store's visible, available products whose perfume metadata
  // is current (monitored by the cron; alert below 95%).
  async function coverage(storeId) {
    const base = `/products?select=content_hash,metadata->>enrich_hash,metadata->>vertical&store_id=eq.${encodeURIComponent(storeId)}` +
      `&removed_at=is.null&is_available=eq.true&or=(status.is.null,status.neq.hidden)&limit=20000`;
    const r = await sb('GET', base);
    if (!r.ok || !Array.isArray(r.data)) return null;
    const total = r.data.length;
    const done = r.data.filter(x => x.vertical && (!x.content_hash || x.enrich_hash === x.content_hash)).length;
    return { total, done, pct: total ? Math.round(1000 * done / total) / 10 : 100 };
  }

  return { enrichBatch, enrichOne, enrichedToday, queueSize, coverage };
}

module.exports = { createEnricher, FAMILIES, sanitize };
