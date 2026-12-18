// Operational alerts to Ahmed on Telegram (decided 2026-12-03).
//
// notify(key, text, level): one message per problem, not per occurrence.
// A repeat of the same key inside its cooldown (critical 30 min, warning 3 h)
// is only counted; the next message after the cooldown says how many times it
// repeated. State-type problems (widget missing, slow replies) send one
// "resolved" message when they clear.
//
// runChecks(): the periodic checks, each over the window since the previous
// run (so it works whether the cron runs daily or every 15 minutes):
//   bot errors       ≥ ERROR_MIN `bot.error` events in the window for a store
//   widget missing   the store's home page has no Guider snippet, twice in a row
//   sync / enrich    `catalog.sync_failed`, enrich runs with failures
//   spend            yesterday's Claude cost (chats + catalog enrichment) > 2× the
//                    7-day daily average, or over SPEND_DAILY_MAX (env, default $5)
//   latency          last hour: median > 14 s or p90 > 25 s (≥ 5 turns)
// Credit exhaustion is alerted at once from the chat path (creditError).
// Anthropic has no API for the prepaid balance, so the balance itself cannot
// be read; the credit error and the spend jump are the signals.

const COOLDOWN_MS = { critical: 30 * 60 * 1000, warning: 3 * 60 * 60 * 1000 };
const ICON = { critical: '🔴', warning: '🟠', resolved: '✅' };
const ERROR_MIN = 3;
const SNIPPET_MARK = /snippets\/prod\/1670010202\/|guider[\w.-]*\.vercel\.app\/widget\.js/;
const LATENCY = { median: 14000, p90: 25000, minTurns: 5 };

const creditError = err => /credit balance|billing|insufficient.?credit/i.test(String((err && err.message) || err || ''));

function createAlerts(sb, opts = {}) {
  const env = opts.env || process.env;

  async function telegram(text) {
    // Staging never alerts the owner (docs/runbooks/staging.md).
    if (env.APP_ENV === 'staging') { console.log('ALERT (staging, not sent):', text); return false; }
    if (global.__guiderTelegram) return global.__guiderTelegram(text); // integration tests
    const token = env.TELEGRAM_BOT_TOKEN, chat = env.TELEGRAM_CHAT_ID;
    if (!token || !chat) { console.log('ALERT (telegram not configured):', text); return false; }
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }), signal: AbortSignal.timeout(8000)
      });
      if (!r.ok) console.error('telegram send failed:', r.status);
      return r.ok;
    } catch (err) {
      console.error('telegram send failed:', err.message);
      return false;
    }
  }

  async function state(key) {
    const r = await sb('GET', `/alert_state?select=*&key=eq.${encodeURIComponent(key)}`);
    return r.ok && Array.isArray(r.data) && r.data[0] ? r.data[0] : null;
  }
  async function save(key, fields) {
    await sb('POST', '/alert_state?on_conflict=key', [{ key, ...fields, updated_at: new Date().toISOString() }], 'resolution=merge-duplicates,return=minimal');
  }

  async function notify(key, text, level = 'warning') {
    const s = await state(key);
    const now = Date.now();
    if (s && s.active && s.last_sent_at && now - Date.parse(s.last_sent_at) < COOLDOWN_MS[level]) {
      await save(key, { suppressed: (s.suppressed || 0) + 1 });
      return 'grouped';
    }
    const repeat = s && s.active && s.suppressed ? `\n(تكرر ${s.suppressed} مرة بعد آخر تنبيه)` : '';
    await telegram(`${ICON[level]} Guider — ${text}${repeat}`);
    await save(key, { active: true, last_sent_at: new Date(now).toISOString(), suppressed: 0 });
    return 'sent';
  }

  async function resolve(key, text) {
    const s = await state(key);
    if (!s || !s.active) return false;
    await save(key, { active: false, suppressed: 0, fails: 0 });
    await telegram(`${ICON.resolved} Guider — ${text}`);
    return true;
  }

  // Each run looks at what happened since the previous one (max 24 h).
  async function windowStart() {
    const s = await state('_checks');
    const last = s && s.last_value && s.last_value.at ? Date.parse(s.last_value.at) : 0;
    return new Date(Math.max(last, Date.now() - 24 * 60 * 60 * 1000)).toISOString();
  }

  async function storeNames() {
    const r = await sb('GET', '/store_config?select=store_id,persona');
    const m = new Map();
    if (r.ok && Array.isArray(r.data)) for (const x of r.data) m.set(String(x.store_id), (x.persona || {}).store_name || x.store_id);
    return id => m.get(String(id)) || String(id);
  }

  async function checkErrors(since, name) {
    const r = await sb('GET', `/salla_events?select=store_id,raw_payload&event_type=eq.bot.error&created_at=gte.${encodeURIComponent(since)}&limit=1000`);
    if (!r.ok || !Array.isArray(r.data)) return [];
    const by = new Map();
    for (const e of r.data) by.set(e.store_id, [...(by.get(e.store_id) || []), e]);
    const out = [];
    for (const [store, list] of by) {
      if (list.length < ERROR_MIN) continue;
      const sample = String((list.at(-1).raw_payload || {}).message || '').slice(0, 120);
      out.push(await notify(`errors:${store}`, `${list.length} خطأ في ردود البوت في ${name(store)} من آخر فحص.\nآخرها: ${sample}`, 'critical'));
    }
    return out;
  }

  async function checkWidget(stores, name) {
    const out = [];
    for (const s of stores) {
      // Salla demo stores are test beds: the widget comes and goes there on purpose.
      if (!s.store_domain || /demostore\.salla\.sa/.test(s.store_domain)) continue;
      let html = null;
      try {
        if (global.__guiderFetchPage) html = await global.__guiderFetchPage(s.store_domain);
        else {
          const r = await fetch(s.store_domain, { headers: { 'User-Agent': 'Mozilla/5.0 (GuiderMonitor)' }, signal: AbortSignal.timeout(10000) });
          html = r.ok ? await r.text() : null;
        }
      } catch (err) { html = null; }
      const key = `widget:${s.salla_store_id}`;
      if (html === null) continue; // store unreachable: not a widget problem, try next run
      if (SNIPPET_MARK.test(html)) { await resolve(key, `الويدجت رجع يظهر في ${name(s.salla_store_id)}.`); out.push('ok'); continue; }
      const st = await state(key);
      const fails = ((st && st.fails) || 0) + 1;
      await save(key, { fails });
      // Two misses in a row before alerting: one odd page load is not an outage.
      if (fails >= 2) out.push(await notify(key, `الويدجت مو موجود في صفحة ${name(s.salla_store_id)} (${s.store_domain}). غالباً انحذف الـ snippet أو التطبيق انشال.`, 'critical'));
      else out.push('first-miss');
    }
    return out;
  }

  async function checkCatalog(since, name) {
    const r = await sb('GET', `/salla_events?select=store_id,event_type,raw_payload&event_type=in.(catalog.sync_failed,catalog.enrich_done)&created_at=gte.${encodeURIComponent(since)}&limit=500`);
    if (!r.ok || !Array.isArray(r.data)) return [];
    const out = [];
    for (const e of r.data) {
      const p = e.raw_payload || {};
      if (e.event_type === 'catalog.sync_failed') out.push(await notify(`sync:${e.store_id}`, `فشلت مزامنة منتجات ${name(e.store_id)}: ${String(p.reason || '').slice(0, 100)}`, 'warning'));
      else if (p.failed > 0) out.push(await notify(`enrich:${e.store_id}`, `الإثراء في ${name(e.store_id)}: ${p.failed} منتج فشل (${p.enriched || 0} نجح). يعيد المحاولة في الفحص اليومي.`, 'warning'));
    }
    return out;
  }

  async function checkSpend() {
    const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
    const from = new Date(dayStart.getTime() - 8 * 86400000).toISOString();
    const r = await sb('GET', `/conversations?select=created_at,usage->>cost_usd&created_at=gte.${encodeURIComponent(from)}&created_at=lt.${encodeURIComponent(dayStart.toISOString())}&limit=50000`);
    if (!r.ok || !Array.isArray(r.data)) return null;
    const perDay = new Map();
    for (const x of r.data) {
      const d = String(x.created_at).slice(0, 10);
      perDay.set(d, (perDay.get(d) || 0) + (Number(x.cost_usd) || 0));
    }
    // Enrichment spends on the same account; without it the alert missed a
    // week of ≈ $7/day (2026-12-10 → 12-18).
    const e = await sb('GET', `/salla_events?select=created_at,raw_payload&event_type=eq.catalog.enrich_done&created_at=gte.${encodeURIComponent(from)}&created_at=lt.${encodeURIComponent(dayStart.toISOString())}&limit=5000`);
    let enrichYesterday = 0;
    const yesterday = new Date(dayStart.getTime() - 86400000).toISOString().slice(0, 10);
    for (const x of e.ok && Array.isArray(e.data) ? e.data : []) {
      const d = String(x.created_at).slice(0, 10), usd = Number((x.raw_payload || {}).cost_usd) || 0;
      perDay.set(d, (perDay.get(d) || 0) + usd);
      if (d === yesterday) enrichYesterday += usd;
    }
    const y = perDay.get(yesterday) || 0;
    const prior = [...perDay.entries()].filter(([d]) => d < yesterday).map(([, v]) => v);
    const avg = prior.length ? prior.reduce((a, b) => a + b, 0) / prior.length : 0;
    const max = Number(env.SPEND_DAILY_MAX) || 5;
    const parts = enrichYesterday > 0 ? ` منها ${enrichYesterday.toFixed(2)}$ لتحليل المنتجات.` : '';
    if (avg > 0 && y > 2 * avg && y > 2) {
      return notify(`spend:${yesterday}`, `تكلفة Claude أمس ${y.toFixed(2)}$، أكثر من ضعف متوسط الأسبوع (${avg.toFixed(2)}$).${parts}`, 'warning');
    }
    // A jump that lasts raises the average and hides itself; this doesn't.
    if (y > max) return notify(`spend:${yesterday}`, `تكلفة Claude أمس ${y.toFixed(2)}$، فوق الحد اليومي (${max}$).${parts}`, 'warning');
    return 'ok';
  }

  async function checkLatency(name) {
    const from = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const r = await sb('GET', `/conversations?select=store_id,latency_ms&created_at=gte.${encodeURIComponent(from)}&latency_ms=not.is.null&limit=5000`);
    if (!r.ok || !Array.isArray(r.data)) return [];
    const by = new Map();
    for (const x of r.data) by.set(x.store_id, [...(by.get(x.store_id) || []), Number(x.latency_ms)]);
    const out = [];
    for (const [store, ms] of by) {
      if (ms.length < LATENCY.minTurns) continue;
      ms.sort((a, b) => a - b);
      const med = ms[Math.floor((ms.length - 1) / 2)], p90 = ms[Math.floor(0.9 * (ms.length - 1))];
      const key = `latency:${store}`;
      if (med > LATENCY.median || p90 > LATENCY.p90) {
        out.push(await notify(key, `ردود ${name(store)} بطيئة آخر ساعة: الوسيط ${(med / 1000).toFixed(1)} ث، p90 ${(p90 / 1000).toFixed(1)} ث (${ms.length} رد).`, 'warning'));
      } else if (await resolve(key, `زمن ردود ${name(store)} رجع طبيعي (الوسيط ${(med / 1000).toFixed(1)} ث).`)) out.push('resolved');
    }
    return out;
  }

  async function runChecks({ spend = false } = {}) {
    const since = await windowStart();
    const startedAt = new Date().toISOString();
    const name = await storeNames();
    const st = await sb('GET', '/stores?select=salla_store_id,store_domain&is_active=eq.true&salla_app=eq.private');
    const stores = st.ok && Array.isArray(st.data) ? st.data : [];
    const result = {
      since,
      errors: await checkErrors(since, name),
      widget: await checkWidget(stores, name),
      catalog: await checkCatalog(since, name),
      latency: await checkLatency(name),
      spend: spend ? await checkSpend() : 'skipped'
    };
    await save('_checks', { last_value: { at: startedAt } });
    return result;
  }

  // Called from the chat path's catch. Records the error; a credit error is
  // alerted at once (the bot is down for every shopper until it is topped up).
  async function botError(storeId, err) {
    const message = String((err && err.message) || err || '').replace(/sk-[\w-]+/g, '[key]').slice(0, 300);
    await sb('POST', '/salla_events', { store_id: String(storeId || 'unknown'), event_type: 'bot.error',
      raw_payload: { message, status: (err && err.status) || null } }, 'return=minimal');
    if (creditError(err)) return notify('anthropic:credit', 'رصيد Anthropic خلص أو الفوترة فيها مشكلة — البوت ما يرد على أحد. اشحن الرصيد من console.anthropic.com (Billing).', 'critical');
    return 'recorded';
  }

  return { notify, resolve, runChecks, botError, telegram };
}

module.exports = { createAlerts, creditError };
