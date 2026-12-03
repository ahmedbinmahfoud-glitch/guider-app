// Block 3 — customer memory. For a logged-in shopper (identified through
// /api/identify), summarise their past orders at this store so the bot can
// greet a returning customer, build on their taste and suggest a reorder.
// Source: the `orders` table (Salla order webhooks). Only purchase behaviour
// is used; no contact details are stored or shown.

const DROPPED = new Set(['canceled', 'cancelled', 'refunded', 'restored', 'deleted']);
const DAY = 86400000;

// backfill(storeId, customerId), optional: fetches a customer's orders from
// before the install (once per customer; it keeps its own marker); returns
// true when it stored any.
function createMemory(sb, { backfill } = {}) {
  async function customerFor(storeId, sessionId) {
    if (!sessionId) return null;
    // Verified links only (Salla confirmed the shopper's login token); an
    // unverified browser claim never reaches the bot's history.
    const r = await sb('GET', `/session_identities?select=customer_id,last_seen` +
      `&store_id=eq.${encodeURIComponent(storeId)}&session_id=eq.${encodeURIComponent(sessionId)}&verified_at=not.is.null` +
      `&order=last_seen.desc&limit=1`);
    return r.ok && Array.isArray(r.data) && r.data[0] ? String(r.data[0].customer_id) : null;
  }

  async function ordersFor(storeId, customerId) {
    const r = await sb('GET', `/orders?select=salla_order_id,event_type,total_amount,order_status,raw_payload,created_at` +
      `&store_id=eq.${encodeURIComponent(storeId)}&customer_id=eq.${encodeURIComponent(customerId)}` +
      `&order=created_at.asc&limit=500`);
    return r.ok && Array.isArray(r.data) ? r.data : [];
  }

  // Orders as orders (2026-12-03): newest first, each with its date, status
  // and items. The earlier product-frequency summary hid one-off items (pods,
  // a 250 g bag) and the bot guessed the last order from the most-bought
  // product. Cancelled/refunded orders are dropped; pending and in-delivery
  // orders count.
  function summarise(rows, now = Date.now()) {
    const byOrder = new Map();
    for (const row of [...rows].sort((x, y) => new Date(x.created_at) - new Date(y.created_at))) {
      const prev = byOrder.get(row.salla_order_id) || {};
      const raw = row.raw_payload || {};
      byOrder.set(row.salla_order_id, {
        id: row.salla_order_id,
        at: prev.at || orderTime(raw.order_date) || row.created_at,
        total: Number(row.total_amount) || prev.total || 0,
        items: (raw.items && raw.items.length ? raw.items : prev.items) || [],
        status: raw.status_slug || prev.status || null,
        status_label: row.order_status || prev.status_label || null
      });
    }
    const orders = [...byOrder.values()].filter(o => !DROPPED.has(o.status))
      .sort((x, y) => new Date(y.at) - new Date(x.at));
    if (!orders.length) return null;
    const products = new Map();
    for (const o of orders) {
      for (const it of o.items) {
        const key = it.product_id || cleanItemName(it.name);
        if (!key) continue;
        const p = products.get(key) || { name: cleanItemName(it.name), product_id: it.product_id || null, times: 0, quantity: 0, last: null };
        p.times += 1;
        p.quantity += Number(it.quantity) || 1;
        if (!p.last || new Date(o.at) > new Date(p.last)) p.last = o.at;
        products.set(key, p);
      }
    }
    const recent = orders.slice(0, RECENT_ORDERS).map(o => ({
      date: arabicDate(o.at), days_ago: daysAgo(o.at, now),
      status: o.status, status_label: o.status_label || STATUS_AR[o.status] || o.status || 'غير معروف',
      open: isOpen(o.status),
      items: o.items.map(it => ({ name: cleanItemName(it.name), quantity: Number(it.quantity) || 1 })).filter(it => it.name)
    }));
    return {
      order_count: orders.length,
      days_since_last_order: recent[0].days_ago,
      orders: recent,
      products: [...products.values()]
        .sort((a, b) => b.times - a.times || new Date(b.last) - new Date(a.last))
        .slice(0, 8)
        .map(p => ({ name: p.name, times: p.times, quantity: p.quantity, days_ago: daysAgo(p.last, now) }))
    };
  }

  // Returns { customerId, summary, prompt } or null when the shopper is not
  // logged in. A logged-in shopper without orders gets a short "new customer"
  // note so the bot doesn't treat them as returning.
  // firstName comes from the storefront for this request only; it is never
  // stored, and it is ignored unless the session belongs to a logged-in
  // customer.
  async function forSession(storeId, sessionId, firstName) {
    const customerId = await customerFor(storeId, sessionId);
    if (!customerId) return null;
    let rows = await ordersFor(storeId, customerId);
    // Orders from before the install are fetched once per customer, even if
    // webhook orders already exist.
    if (backfill && !rows.some(r => r.event_type === 'backfill')) {
      try { if (await backfill(storeId, customerId)) rows = await ordersFor(storeId, customerId); }
      catch (err) { console.error('order backfill failed:', err.message); }
    }
    const summary = summarise(rows);
    return { customerId, summary, prompt: memoryPrompt(summary, cleanFirstName(firstName)) };
  }

  // Preview regression fixtures: the same prompt from order rows passed in
  // the request (never used in production; see api/index.js).
  function fromRows(rows, firstName) {
    const summary = summarise(rows);
    return { customerId: 'fixture', summary, prompt: memoryPrompt(summary, cleanFirstName(firstName)) };
  }

  return { forSession, summarise, customerFor, fromRows };
}

const RECENT_ORDERS = 6;
const DONE = new Set(['delivered', 'completed']);
const STATUS_AR = { payment_pending: 'بانتظار الدفع', under_review: 'بإنتظار المراجعة', in_progress: 'قيد التنفيذ',
  processing: 'قيد التنفيذ', delivering: 'جاري التوصيل', shipped: 'تم الشحن', delivered: 'تم التوصيل', completed: 'تم التنفيذ' };
const isOpen = status => !DONE.has(status) && !DROPPED.has(status);
// Days within which a new reorder suggestion is not made (also Block 5).
const REORDER_COOLDOWN_DAYS = 7;

// Salla order dates are Riyadh local time without an offset.
function orderTime(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(v)) return null;
  const d = new Date(v.replace(' ', 'T').slice(0, 19) + '+03:00');
  return isNaN(d) ? null : d.toISOString();
}
const RIYADH_MS = 3 * 3600 * 1000;
function daysAgo(at, now = Date.now()) {
  const day = t => Math.floor((new Date(t).getTime() + RIYADH_MS) / DAY);
  return Math.max(0, day(now) - day(at));
}
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
function arabicDate(at) {
  const d = new Date(new Date(at).getTime() + RIYADH_MS);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
const whenText = n => (n === 0 ? 'اليوم' : n === 1 ? 'أمس' : `قبل ${n} يوم`);
// Store names carry long category prefixes ("حبوب قهوة مختصة برازيلية | أكيا 1 كيلو").
function cleanItemName(name) {
  return String(name || '')
    .replace(/^(?:حبوب\s+قهوة\s+مختصة|قهوة\s+مختصة\s+جاهزة\s+للتقطير|اظرف\s+قهوة\s+مختصة\s+90\s+جرام)\s*[^|\-–]*?[|\-–]\s*/, '')
    // "| 5 اظرف" is the pack, not a quantity: say it so the bot can't
    // render it as "×5".
    .replace(/\s*\|\s*(\d+)\s*[اأ]ظرف\s*$/, ' (علبة $1 أظرف)')
    .replace(/\s*\|\s*/g, ' | ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

// Whether a reorder suggestion is allowed now: not while the latest order is
// open (under review, in delivery…) or was placed within the cooldown. Used by
// the bot prompt and by Block 5 reminders.
function reorderState(summary) {
  if (!summary || !summary.orders || !summary.orders.length) return { allowed: true };
  const last = summary.orders[0];
  if (last.open) return { allowed: false, reason: 'open', last };
  if (last.days_ago < REORDER_COOLDOWN_DAYS) return { allowed: false, reason: 'recent', last };
  return { allowed: true, last };
}

// One word of letters only, so the name can't carry instructions into the
// prompt.
function cleanFirstName(v) {
  if (typeof v !== 'string') return null;
  const w = v.trim().split(/\s+/)[0] || '';
  return /^[\p{L}]{2,20}$/u.test(w) ? w : null;
}

function nameLine(name) {
  return name ? `\nاسمه الأول: ${name}. ناده باسمه مرة وحدة في الترحيب (مثل: "هلا ${name}")، وبعدها لا تكرره إلا نادراً.` : '';
}

function memoryPrompt(s, name) {
  if (!s) {
    return `🧠 الزبون الحالي: مسجّل دخول، وما عندك سجل لطلبات سابقة له. لا تفترض إنه جديد ولا إنه راجع.${nameLine(name)}
لو سأل "تعرف وش أطلب؟" أو أشار لطلباته: قل إن طلباته القديمة ما توصلك للحين، واسأله وش يطلب عادة عشان تبني عليه. لا تقول إن كل محادثة تبدأ من صفر أو إنك ما تتذكر.`;
  }
  const orderLines = s.orders.map((o, i) =>
    `${i + 1}. ${o.date} (${whenText(o.days_ago)}) — ${o.status_label}${o.open ? ' 🔄 لسا ما وصل' : ''} — ` +
    (o.items.length ? o.items.map(it => `${it.name} — الكمية ${it.quantity}`).join('، ') : '(بدون تفاصيل منتجات)')).join('\n');
  const older = s.order_count - s.orders.length;
  const freq = s.products.slice(0, 6).map(p => `${p.name}${p.times > 1 ? ` (${p.times} مرات)` : ''}`).join('، ');
  const st = reorderState(s);
  const last = s.orders[0];
  const reorderRule = st.allowed
    ? '- لو مر وقت كافي على آخر طلب ومنتجه يتكرر استهلاكه، تقدر تقترح إعادة طلبه مرة وحدة، بعد ما تتأكد من توفره وسعره بالأداة.'
    : `- ⛔ **لا تقترح إعادة طلب** ولا تقول "تبغى تكرره؟": آخر طلب ${whenText(last.days_ago)} و${last.open ? `حالته "${last.status_label}" — لسا ما وصل` : 'قريب جداً'}. لو طلب "نفس طلبي السابق" أو سأل عن طلبه: وضّح بلطف إن طلبه ${whenText(last.days_ago)} ${last.open ? `"${last.status_label}"${last.status === 'delivering' || last.status === 'shipped' ? ' وبالطريق' : ''}` : 'وصل قريب'}، واذكر محتواه، واسأله: يبغى يطلب شي ثاني أو كمية إضافية في طلب جديد؟ (الطلب المرسل ما ينضاف له — لا تقول "أضيف لطلبك")`;
  return `🧠 الزبون الحالي: زبون راجع — ${s.order_count === 1 ? 'طلب واحد سابق' : `${s.order_count} طلبات سابقة`}، آخر طلب ${whenText(s.days_since_last_order)}.${nameLine(name)}
سجل طلباته (الأحدث أولاً) — هذا هو المصدر الوحيد لطلباته، وفيه تفاصيل كل طلب:
${orderLines}${older > 0 ? `\n(و${older} طلبات أقدم ما انعرضت)` : ''}
الأكثر شراءً عبر كل طلباته (للذوق فقط، مو آخر طلب): ${freq || '—'}

كيف تستخدمها:
- لو سأل عن طلباته أو آخر طلب: جاوب من السجل حرفياً — آخر طلب = رقم 1، بتاريخه وحالته ومحتواه كامل (حبوب وأظرف وغيرها). **لا تستنتج آخر طلب من "الأكثر شراءً".**
${reorderRule}
- لو صحّحك الزبون عن طلباته: اعترف إن معلومتك كانت ناقصة أو غلط ("صح، عذراً — كلامي كان ناقص")، ارجع للسجل وصحّح بدقة. **ممنوع تقول "ما أقدر أشوف تفاصيل الطلب"** — التفاصيل عندك فوق. لو اللي يقوله مو في السجل (مثلاً طلب سواه قبل دقائق)، قل إن الطلب يمكن ما وصل للنظام للحين.
- رحّب بعودته بجملة قصيرة في أول رد فقط، وابنِ توصياتك على ذوقه.
- **كن ضمني لما ما يسأل:** لا تسرد سجله ولا تواريخه من نفسك. لو سأل هو، جاوبه بالتفاصيل.
- لا تذكر أي بيانات شخصية.`;
}

module.exports = { createMemory, memoryPrompt, cleanFirstName, reorderState, cleanItemName, REORDER_COOLDOWN_DAYS };
