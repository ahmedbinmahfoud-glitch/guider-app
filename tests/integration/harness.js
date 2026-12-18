// Integration harness for api/index.js. Run via tests/integration/run.sh (self-signed cert for the fake Supabase is generated there).
// Local test harness: fake Supabase (HTTPS), fake Anthropic, fake Salla store-info.
const https = require('https'); const fs = require('fs'); const Module = require('module');
const db = { stores: [], conversations: [], orders: [], salla_events: [], session_identities: [], products: [], store_config: [], session_context: [], alert_state: [], holdout_visitors: [] };
const log = [];
function match(row, q) {
  for (const [k, v] of q) {
    if (['select','order','limit','on_conflict'].includes(k)) continue;
    if (k === 'or') {
      const any = v.replace(/^\(|\)$/g, '').split(',').some(c => {
        const [col, o, ...rest] = c.split('.'); const want = rest.join('.');
        return o === 'is' ? (want === 'null' ? row[col] == null : String(row[col]) === want)
          : o === 'neq' ? String(row[col]) !== want : o === 'eq' ? String(row[col]) === want : false;
      });
      if (!any) return false;
      continue;
    }
    const [op, val] = [v.slice(0, v.indexOf('.')), v.slice(v.indexOf('.') + 1)];
    const cell = k.includes('->>') ? ((row[k.split('->>')[0]] || {})[k.split('->>')[1]]) : row[k];
    if (op === 'eq' && String(cell) !== val) return false;
    if (op === 'gte' && !(cell >= val)) return false;
    if (op === 'lt' && !(cell < val)) return false;
    if (op === 'lte' && !(cell <= val)) return false;
    if (op === 'in' && !val.slice(1, -1).split(',').includes(String(cell))) return false;
    if (op === 'is' && val === 'null' && !(cell === null || cell === undefined)) return false;
    if (op === 'not' && val === 'is.null' && (row[k] === null || row[k] === undefined)) return false;
  }
  return true;
}
const srv = https.createServer({ key: fs.readFileSync('k.pem'), cert: fs.readFileSync('c.pem') }, (req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const u = new URL(req.url, 'https://x'); const t = u.pathname.replace('/rest/v1/', ''); const q = [...u.searchParams];
    log.push(req.method + ' ' + t);
    if (req.method === 'GET') {
      // products_enrich_queue: the view of the same name (new or changed, visible, not manual).
      const src = t === 'products_enrich_queue' ? db.products.filter(p => !p.removed_at && p.status !== 'hidden' && p.content_hash &&
        (p.metadata || {}).source !== 'manual' && (!(p.metadata || {}).vertical || (p.metadata || {}).enrich_hash !== p.content_hash)) : db[t];
      const aliases = (u.searchParams.get('select') || '').split(',').filter(c => c.includes('->>')).map(c => c.split('->>'));
      const rows = src.filter(r => match(r, q)).slice(0, Number(u.searchParams.get('limit')) || 999)
        .map(r => aliases.length ? { ...r, ...Object.fromEntries(aliases.map(([c, f]) => [f, (r[c] || {})[f]])) } : r);
      res.end(JSON.stringify(rows)); return;
    }
    const body = b ? JSON.parse(b) : null;
    if (req.method === 'POST') {
      const oc = u.searchParams.get('on_conflict');
      for (const item of (Array.isArray(body) ? body : [body])) {
        if (oc) { const keys = oc.split(','); const ex = db[t].find(r => keys.every(k => String(r[k]) === String(item[k]))); if (ex) { if (!String(req.headers.prefer || '').includes('ignore-duplicates')) Object.assign(ex, item); continue; } }
        db[t].push({ ...item, created_at: new Date().toISOString() });
      }
      res.statusCode = 201; return res.end();
    }
    if (req.method === 'PATCH') {
      const hit = db[t].filter(r => match(r, q)); hit.forEach(r => Object.assign(r, body));
      if (String(req.headers.prefer || '').includes('return=representation')) return res.end(JSON.stringify(hit));
      res.statusCode = 204; return res.end();
    }
  });
});
// Fake Salla store info
const realReq = https.request;
https.request = function(opts, cb) {
  if (opts.hostname === 'api.salla.dev') {
    const { PassThrough } = require('stream'); const r = new PassThrough(); r.statusCode = 200;
    if (opts.path.startsWith('/admin/v2/orders')) global.sallaOrderCalls = (global.sallaOrderCalls || 0) + 1;
    if (opts.path.startsWith('/store/v1/auth/user')) {
      // Fake storefront API: "Bearer tok_valid_<id>_xxxxxxxxxxxxxxxx" belongs to customer <id>.
      const m = /^Bearer tok_valid_(\d+)_/.exec((opts.headers || {}).Authorization || '');
      const out = m && (opts.headers || {})['Store-Identifier'] ? { status: 200, data: { id: Number(m[1]) } } : { status: 401, error: { code: 'Unauthorized' } };
      setImmediate(() => { cb(r); r.end(JSON.stringify(out)); });
      return { on() {}, end() {}, write() {} };
    }
    const body = opts.path.startsWith('/admin/v2/orders')
      ? (global.fakeOrders ? global.fakeOrders(opts.path) : { data: [] })
      : opts.path.startsWith('/admin/v2/products')
      ? (global.fakeProducts ? global.fakeProducts(opts.path) : { data: [], pagination: { totalPages: 1 } })
      : { data: { id: 999, name: 'Demo', domain: 'https://demostore.salla.sa/dev-abc' } };
    setImmediate(() => { cb(r); r.end(JSON.stringify(body)); });
    return { on() {}, end() {}, write() {} };
  }
  if (opts.hostname === 'accounts.salla.sa') {
    const { PassThrough } = require('stream'); const r = new PassThrough(); r.statusCode = 200;
    let sent = '';
    return { on() {}, write(d) { sent += d; }, end() {
      global.lastRefreshForm = sent;
      const ok = sent.includes('refresh_token=RT_OK');
      setImmediate(() => { cb(r); r.end(JSON.stringify(ok ? { access_token: 'AT_NEW', refresh_token: 'RT_NEW', expires_in: 1209600 } : { error: 'invalid_grant' })); });
    } };
  }
  return realReq.apply(this, arguments);
};
// Fake Anthropic SDK
const origResolve = Module._resolveFilename;
Module._resolveFilename = function(r, ...a) { return r === '@anthropic-ai/sdk' ? '/fake-anthropic' : origResolve.call(this, r, ...a); };
require.cache['/fake-anthropic'] = { id: '/fake-anthropic', filename: '/fake-anthropic', loaded: true,
  exports: class { constructor() {
    const create = async (params) => global.fakeClaude ? global.fakeClaude(params) : ({ usage: {}, content: [{ type: 'text', text: 'هلا! جرب حراز' }] });
    // stream(): emits the text in small chunks, like the SDK's MessageStream.
    const stream = (params) => {
      const handlers = [];
      return { on(ev, cb) { if (ev === 'text') handlers.push(cb); return this; },
        async finalMessage() {
          const msg = await create(params);
          for (const b of msg.content) if (b.type === 'text') for (let i = 0; i < b.text.length; i += 7) handlers.forEach(h => h(b.text.slice(i, i + 7)));
          return msg;
        } };
    };
    this.messages = { create, stream };
  } } };

function call(handler, method, url, headers, body) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(c) { this.statusCode = c; return this; }, json(o) { resolve({ status: this.statusCode, body: o, headers: this.headers }); },
      send(o) { resolve({ status: this.statusCode, body: o }); }, redirect() {},
      written: '', headersSent: false, write(d) { this.headersSent = true; this.written += d; },
      end() { resolve({ status: this.statusCode, headers: this.headers, events: this.written ? this.written.trim().split('\n').map(l => JSON.parse(l)) : null }); } };
    handler({ method, url, headers, body }, res);
  });
}
srv.listen(8443, async () => {
  process.env.SUPABASE_URL = 'https://localhost:8443'; process.env.SUPABASE_KEY = 'test';
  process.env.SALLA_WEBHOOK_SECRET = 'publicsecret'; process.env.SALLA_PRIVATE_WEBHOOK_SECRET = 'privatesecret';
  // Alerts: no real Telegram or storefront fetches from tests.
  const sentAlerts = []; global.__guiderTelegram = text => { sentAlerts.push(text); return true; };
  global.__guiderFetchPage = async () => null;
  const h = require(process.argv[2]);
  const ok = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) process.exitCode = 1; };
  const DRIP = { origin: 'https://driponcoffeesa.com' }, DEMO = { origin: 'https://demostore.salla.sa' };
  const msg = [{ role: 'user', content: 'هلا' }];
  let r = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: 'session_1_abcdefgh' });
  ok('drip on chat 200', r.status === 200 && r.body.reply && r.headers['access-control-allow-origin'] === DRIP.origin);
  ok('drip on conversation store_id=676367158', db.conversations.at(-1)?.store_id === '676367158');
  r = await call(h, 'POST', '/api/index', { origin: 'https://evil.com' }, { messages: msg, sessionId: 'session_1_x' });
  ok('unknown origin 403', r.status === 403);
  r = await call(h, 'POST', '/api/salla/webhook', {}, { event: 'app.store.authorize', merchant: 999, data: { access_token: 'AT', refresh_token: 'RT', expires: 1800000000, scope: 'x' } });
  ok('webhook without token 401', r.status === 401 && db.stores.length === 0);
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer wrongsecretxx' }, { event: 'app.store.authorize', merchant: 999, data: {} });
  ok('webhook wrong token 401', r.status === 401);
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'app.store.authorize', merchant: 999, data: { access_token: 'AT', refresh_token: 'RT', expires: 1800000000, scope: 'x' } });
  const st = db.stores.find(s => s.salla_store_id === '999');
  ok('authorize saved store (private, tokens, domain)', r.status === 200 && st && st.salla_app === 'private' && st.access_token === 'AT' && st.store_domain.startsWith('https://demostore'));
  ok('token never in salla_events', !JSON.stringify(db.salla_events).includes('AT'));
  r = await call(h, 'POST', '/api/index', DEMO, { messages: msg, sessionId: 'session_2_demodemo' });
  ok('demo store chat allowed, store_id=999', r.status === 200 && db.conversations.at(-1)?.store_id === '999');
  r = await call(h, 'POST', '/api/identify', DEMO, { sessionId: 'session_2_demodemo', customerId: '55' });
  ok('identify 204 + row', r.status === 204 && db.session_identities.length === 1 && db.session_identities[0].store_id === '999');
  r = await call(h, 'POST', '/api/identify', DEMO, { sessionId: 'bad', customerId: '55' });
  ok('identify rejects bad session id', r.status === 400);
  r = await call(h, 'POST', '/api/identify', { origin: 'https://evil.com' }, { sessionId: 'session_2_demodemo', customerId: '55' });
  ok('identify rejects unknown origin', r.status === 403);
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'order.created', merchant: 999, data: { id: 7, customer: { id: 55, first_name: 'A' }, total: { amount: 120, currency: 'SAR' }, items: [{ name: 'حراز' }] } });
  const o = db.orders.at(-1);
  ok('order attributed to session', o && o.store_id === '999' && o.session_id === 'session_2_demodemo' && o.attribution_method === 'customer_id');
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'order.created', merchant: 999, data: { id: 8, customer: { id: 77 } } });
  ok('order with unknown customer not attributed', db.orders.at(-1).session_id === null);
  // Riyadh local time, as Salla sends it
  const riyadh = ms => new Date(ms + 3 * 3600000).toISOString().replace('T', ' ').replace('Z', '').slice(0, 19) + '.000000';
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'order.status.updated', merchant: 999, data: { order: { id: 70, customer: { id: 55 }, date: { date: riyadh(Date.now() - 2 * 86400000) }, status: { slug: 'shipped' } } } });
  ok('old order placed before the chat is not attributed', db.orders.at(-1).salla_order_id === '70' && db.orders.at(-1).session_id === null);
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'order.created', merchant: 999, data: { id: 71, customer: { id: 55 }, date: { date: riyadh(Date.now() + 8 * 86400000) } } });
  ok('order more than 7 days after the chat is not attributed', db.orders.at(-1).session_id === null);
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'order.created', merchant: 999, data: { id: 72, customer: { id: 55 }, date: { date: riyadh(Date.now() + 60000) } } });
  ok('order shortly after the chat is attributed', db.orders.at(-1).session_id === 'session_2_demodemo');
  r = await call(h, 'POST', '/api/index', DEMO, { messages: msg, sessionId: 'session_9_testdevice', test: true });
  ok('test-device chat is logged with usage.test', db.conversations.at(-1)?.session_id === 'session_9_testdevice' && db.conversations.at(-1).usage?.test === true);
  await call(h, 'POST', '/api/identify', DEMO, { sessionId: 'session_9_testdevice', customerId: '56' });
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'order.created', merchant: 999, data: { id: 73, customer: { id: 56 }, date: { date: riyadh(Date.now() + 60000) } } });
  ok('order after a test-device chat is not attributed', db.orders.at(-1).salla_order_id === '73' && db.orders.at(-1).session_id === null);
  process.env.ATTRIBUTION_EXCLUDE_CUSTOMERS = '55';
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'order.created', merchant: 999, data: { id: 73, customer: { id: 55 }, date: { date: riyadh(Date.now() + 60000) } } });
  ok('excluded customer (owner) never attributed', db.orders.at(-1).session_id === null && db.orders.at(-1).attribution_method === 'excluded');
  process.env.ATTRIBUTION_EXCLUDE_CUSTOMERS = '';
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'order.created', merchant: 999, data: { id: 9, customer: { id: 88, email: 'x@y.z', mobile: 555, first_name: 'B', birthday: { date: '1990-01-01' } }, items: [{ name: 'حراز', quantity: 2, product: { id: 321 }, amounts: { total: { amount: 147.2 } } }] } });
  const pii = JSON.stringify(db.orders.at(-1));
  ok('order keeps no contact details', !/x@y\.z|555|1990-01-01|"B"/.test(pii) && db.orders.at(-1).customer_id === '88');
  ok('order keeps items for memory', JSON.stringify(db.orders.at(-1).raw_payload.items) === JSON.stringify([{ product_id: '321', sku_id: null, name: 'حراز', quantity: 2, total: 147.2 }]));
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'order.status.updated', merchant: 999, data: { id: 4242, status: 'مكتمل', order: { id: 9, reference_id: 555, status: { name: 'مكتمل', slug: 'closed' }, customer: { id: 88 }, amounts: { total: { amount: 147.2, currency: 'SAR' } }, items: [{ name: 'حراز', product: { id: 321 } }] } } });
  const su = db.orders.at(-1);
  ok('status update reads the nested order', su.salla_order_id === '9' && su.customer_id === '88' && su.total_amount === 147.2 && su.raw_payload.status_slug === 'closed');
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer publicsecret' }, { event: 'customer.updated', merchant: 999, data: { id: 55, mobile: '0500000000', email: 'a@b.c' } });
  const ev = db.salla_events.at(-1);
  ok('public secret accepted; customer event minimal, no PII', r.status === 200 && ev.raw_payload.entity_id === 55 && !JSON.stringify(ev).includes('0500000000'));
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'app.uninstalled', merchant: 999, data: {} });
  ok('uninstall deactivates + clears tokens', st.is_active === false && st.access_token === null);
  r = await call(h, 'POST', '/api/index', DEMO, { messages: msg, sessionId: 'session_2_demodemo' });
  ok('demo store blocked after uninstall', r.status === 403);
  r = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: 'session_1_abcdefgh' });
  ok('drip on still works', r.status === 200);
  // Token refresh
  process.env.SALLA_PRIVATE_CLIENT_ID = 'priv-id'; process.env.SALLA_PRIVATE_CLIENT_SECRET = 'priv-secret';
  process.env.SALLA_CLIENT_ID = 'pub-id'; process.env.SALLA_CLIENT_SECRET = 'pub-secret';
  const soon = new Date(Date.now() + 86400000).toISOString(), old = new Date(Date.now() - 2 * 86400000).toISOString();
  db.stores.length = 0;
  db.stores.push(
    { salla_store_id: 'A', salla_app: 'private', is_active: true, refresh_token: 'RT_OK', expires_at: soon, updated_at: old },
    { salla_store_id: 'B', salla_app: 'private', is_active: true, refresh_token: 'RT_OK', expires_at: new Date(Date.now() + 10 * 86400000).toISOString(), updated_at: old },
    { salla_store_id: 'C', salla_app: 'private', is_active: true, refresh_token: 'RT_OK', expires_at: soon, updated_at: new Date().toISOString() },
    { salla_store_id: 'E', salla_app: 'private', is_active: true, refresh_token: 'RT_OK', expires_at: new Date(Date.now() + 4.5 * 86400000).toISOString(), updated_at: old });
  r = await call(h, 'GET', '/api/cron/refresh-tokens', {}, undefined);
  const A = db.stores.find(s => s.salla_store_id === 'A'), B = db.stores.find(s => s.salla_store_id === 'B'), C = db.stores.find(s => s.salla_store_id === 'C');
  ok('refresh: 9.5-day-old token refreshed (Salla: by day 10)', db.stores.find(x => x.salla_store_id === 'E').access_token === 'AT_NEW');
  ok('refresh: expiring store refreshed with private creds', r.status === 200 && A.access_token === 'AT_NEW' && A.refresh_token === 'RT_NEW' && global.lastRefreshForm.includes('client_id=priv-id'));
  ok('refresh: far-from-expiry store untouched', B.access_token === undefined);
  ok('refresh: recently refreshed store skipped (cooldown)', C.access_token === undefined && r.body.skipped === 1);
  db.stores.push({ salla_store_id: 'D', salla_app: 'public', is_active: true, refresh_token: 'RT_BAD', expires_at: soon, updated_at: old });
  A.updated_at = new Date().toISOString();
  r = await call(h, 'GET', '/api/cron/refresh-tokens', {}, undefined);
  const D = db.stores.find(s => s.salla_store_id === 'D');
  ok('refresh: failure reported 500, store kept, public creds used', r.status === 500 && r.body.failed === 1 && D.refresh_token === 'RT_BAD' && global.lastRefreshForm.includes('client_id=pub-id'));
  // Catalog sync
  db.stores.push({ salla_store_id: 'S1', is_active: true, access_token: 'TOK', salla_app: 'private' });
  db.products.push({ store_id: 'S1', salla_product_id: '77', name: 'old gone', metadata: { notes: 'x' }, synced_at: '2020-01-01T00:00:00Z', removed_at: null });
  db.products.push({ store_id: 'S1', salla_product_id: '1', name: 'old name', metadata: { notes: 'keep me' }, synced_at: '2020-01-01T00:00:00Z', removed_at: null });
  global.fakeProducts = (path) => {
    const page = Number(new URL('http://x' + path).searchParams.get('page'));
    const all = [
      { id: 1, name: 'هاسيندا ٢٥٠ جرام', sku: 'H250', status: 'sale', is_available: true, quantity: 12, price: { amount: 52.9, currency: 'SAR' }, regular_price: { amount: 52.9, currency: 'SAR' }, sale_price: { amount: 0 }, url: 'https://driponcoffeesa.com/p1', main_image: { url: 'img1' }, categories: [{ id: 5, name: 'محاصيل' }], description: '<p>كولومبي <b>كلاسيكي</b></p>' },
      { id: 2, name: 'روينزوري كيلو', status: 'out', is_available: false, unlimited_quantity: false, quantity: 0, price: { amount: 121.21, currency: 'SAR' }, url: 'https://driponcoffeesa.com/p2' }
    ];
    return { data: page === 1 ? [all[0]] : [all[1]], pagination: { totalPages: 2, currentPage: page } };
  };
  r = await call(h, 'GET', '/api/cron/refresh-tokens', {}, undefined);
  const p1 = db.products.find(p => p.store_id === 'S1' && p.salla_product_id === '1');
  const p2 = db.products.find(p => p.store_id === 'S1' && p.salla_product_id === '2');
  const p77 = db.products.find(p => p.store_id === 'S1' && p.salla_product_id === '77');
  ok('sync: paginated, both products stored', p1 && p2 && r.body.sync.find(x => x.storeId === 'S1').count === 2);
  ok('sync: fields mapped (price, stock, url, desc stripped)', p1.price === 52.9 && p1.is_available === true && p1.quantity === 12 && p1.url.endsWith('/p1') && p1.description === 'كولومبي كلاسيكي' && p2.is_available === false);
  ok('sync: metadata enrichment preserved', p1.metadata && p1.metadata.notes === 'keep me' && p1.name === 'هاسيندا ٢٥٠ جرام');
  // Big catalog: the first sync stops after its time budget and hands the
  // next page to a signed /api/internal/sync run, which chains to the end.
  {
    const realNow = Date.now; let offset = 0; Date.now = () => realNow() + offset;
    const jobs = []; let kickFails = 1; global.__guiderKick = job => { if (kickFails-- > 0) return false; jobs.push(job); return true; };
    const prevFake = global.fakeProducts;
    db.products.push({ store_id: '4242', salla_product_id: '999', name: 'gone', synced_at: '2020-01-01T00:00:00Z', removed_at: null });
    global.fakeProducts = (path) => {
      const page = Number(new URL('http://x' + path).searchParams.get('page'));
      offset += 90000; // every Salla page "takes" 90 s (budgets: 8 s inline, 200 s chained)
      return { data: [{ id: 4242000 + page, name: 'عطر ' + page, status: 'sale', is_available: true, price: { amount: page } }], pagination: { totalPages: 5, total: 5 } };
    };
    r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'app.store.authorize', merchant: 4242, data: { access_token: 'AT42', refresh_token: 'RT', expires: 1800000000 } });
    const got = () => db.products.filter(p => p.store_id === '4242' && p.salla_product_id !== '999').length;
    ok('big sync: webhook answers after a short inline chunk and hands off (a failed hand-off is retried)', r.status === 200 && got() === 1 && jobs.length === 1 && jobs[0].page === 2);
    const forged = { ...jobs[0], page: 3 };
    r = await call(h, 'POST', '/api/internal/sync', {}, forged);
    ok('big sync: tampered hand-off rejected', r.status === 401);
    r = await call(h, 'POST', '/api/internal/sync', {}, jobs[0]);
    await new Promise(res => setTimeout(res, 50));
    ok('big sync: chained run accepted (202) and continues to the next hand-off', r.status === 202 && got() === 4 && jobs.length === 2 && jobs[1].page === 5);
    r = await call(h, 'POST', '/api/internal/sync', {}, jobs[1]);
    await new Promise(res => setTimeout(res, 50));
    const gone = db.products.find(p => p.store_id === '4242' && p.salla_product_id === '999');
    ok('big sync: all pages stored, removed products marked only at the end, result logged', got() === 5 && gone.removed_at &&
      db.salla_events.some(e => e.store_id === '4242' && e.event_type === 'catalog.sync_done' && e.raw_payload.count === 5 && e.raw_payload.salla_total === 5));
    Date.now = realNow; global.__guiderKick = null; global.fakeProducts = prevFake;
  }
  ok('sync: missing product marked removed, not deleted', p77 && p77.removed_at);
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'product.price.updated', merchant: 'S1', data: { id: 2, name: 'روينزوري كيلو', status: 'sale', is_available: true, quantity: 5, price: { amount: 99, currency: 'SAR' } } });
  ok('webhook product update upserts live', p2.price === 99 && p2.is_available === true);
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'product.deleted', merchant: 'S1', data: { id: 1 } });
  ok('webhook product.deleted marks removed', !!p1.removed_at);

  // Tool mode (Block 1)
  process.env.TOOLS_STORES = '676367158';
  const U = id => 'https://driponcoffeesa.com/ar/product/p' + id;
  db.products.push(
    { store_id: '676367158', salla_product_id: '10', name: 'أكيا 250', price: 42.55, is_available: true, url: U(10), metadata: { type: 'beans', bean: 'أكيا', size_g: 250, notes: ['شوكولاتة'], milk: true } },
    { store_id: '676367158', salla_product_id: '11', name: 'أكيا كيلو', price: 137.71, is_available: true, url: U(11), metadata: { type: 'beans', bean: 'أكيا', size_g: 1000, notes: ['شوكولاتة'], milk: true } },
    { store_id: '676367158', salla_product_id: '12', name: 'كايا 250', price: 62.88, is_available: true, url: U(12), metadata: { type: 'beans', bean: 'كايا', size_g: 250, notes: ['توت مشكل'], milk: false } },
    { store_id: '676367158', salla_product_id: '13', name: 'فيمتو 250', price: 80, is_available: false, url: U(13), metadata: { type: 'beans', bean: 'فيمتو', size_g: 250, notes: ['كرز'], milk: false } });
  const calls = [];
  global.fakeClaude = async (params) => {
    calls.push(params);
    if (calls.length === 1) return { usage: {}, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'search_products', input: { milk: true } }] };
    return { usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: `أرشّح [أكيا](${U(10)}) و[كايا](${U(12)}) و[فيمتو](${U(13)}) ومعك [💬 واتساب](https://wa.me/966549111266)\nCHOICES: [أخذ ٢٥٠ جرام](${U(10)}) [وريني غيره]` }] };
  };
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'أبغى قهوة للحليب' }], sessionId: 'session_regress_tools1' });
  const toolResult = JSON.parse(calls[1].messages.at(-1).content[0].content);
  ok('tools: search filters milk and groups sizes', toolResult.count === 1 && toolResult.results[0].name === 'أكيا' && toolResult.results[0].sizes.length === 2 && toolResult.results[0].sizes[1].price === 137.71);
  ok('tools: prompt has no hardcoded catalog', !calls[0].system[0].text.includes('١٤٧.٩٥') && calls[0].tools[0].name === 'search_products');
  ok('tools: no links inside CHOICES', r.body.reply.includes('CHOICES: [أخذ ٢٥٠ جرام] [وريني غيره]'));
  ok('tools: only looked-up product links survive', r.body.reply.includes(`[أكيا](${U(10)})`) && !r.body.reply.includes(U(12)) && !r.body.reply.includes(U(13)) && r.body.reply.includes('wa.me'));
  calls.length = 0;
  global.fakeClaude = async (params) => { calls.push(params); return { usage: {}, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't' + calls.length, name: 'search_products', input: { query: 'فيمتو', include_unavailable: true } }] }; };
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'فيمتو؟' }], sessionId: 'session_regress_tools2' });
  ok('tools: loop is capped and the last round disables tools', calls.length === 4 && calls[3].tool_choice && calls[3].tool_choice.type === 'none' && r.status === 200);
  ok('tools: unavailable shown only when asked', JSON.parse(calls[1].messages.at(-1).content[0].content).results[0].sizes[0].available === false);
  calls.length = 0;
  global.fakeClaude = async (params) => { calls.push(params); return { usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'ثباته عالي، تقدر تتوقع ٨ ساعات وأكثر على البشرة، وفوحانه معتدل.\n- أو دو تواليت أخف (٤–٦ ساعات تقريباً).' }] }; };
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }, { role: 'assistant', content: 'هلا' }, { role: 'user', content: 'Baccarat Rouge 540' }], sessionId: 'session_regress_lang1' });
  ok('language: a Latin perfume name in an Arabic chat is not a switch to English', !calls[0].system.some(b => /Reply entirely in English/.test(b.text)));
  ok('longevity: hours not backed by product data are removed', r.body.reply === 'ثباته عالي، وفوحانه معتدل.\n- أو دو تواليت أخف.');
  calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'Do you have something like Aventus but cheaper?' }], sessionId: 'session_regress_lang2' });
  ok('language: an English sentence switches to English', calls[0].system.some(b => /Reply entirely in English/.test(b.text)));
  calls.length = 0;
  global.fakeClaude = async (params) => { calls.push(params); return calls.length === 1
    ? { usage: {}, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'v1', name: 'search_products', input: { query: 'فيمتو' } }] }
    : { usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'فيمتو نافد حالياً' }] }; };
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'ابي فيمتو' }], sessionId: 'session_regress_oos' });
  const oos = JSON.parse(calls[1].messages.at(-1).content[0].content);
  ok('tools: a name search matching only sold-out products returns them with an out-of-stock note', oos.count === 1 && oos.results[0].sizes[0].available === false && /نافد حالياً/.test(oos.note));
  {
    const here = require('path').dirname(process.argv[2]);
    const paths = [];
    const fakeSb = async (m, path) => { paths.push(path); return { ok: true, data: [] }; };
    await require(here + '/../lib/catalog').createCatalog(fakeSb).load('X');
    await require(here + '/../lib/perfume-catalog').createPerfumeCatalog(fakeSb).load('Y');
    ok('hidden products are excluded when both catalogs load', paths.length === 2 && paths.every(p => p.includes('or=(status.is.null,status.neq.hidden)')));
  }
  calls.length = 0;
  global.fakeClaude = async (params) => { calls.push(params); return { usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: `العفو! 🙂\nتقدر تطلب [أكيا](${U(10)}) من الزر تحت 👇\n• ٢٥٠ جرام — ٤٢.٥٥ ريال\nCHOICES: [أخذ أكيا]` }] }; };
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'assistant', content: 'أرشّحلك أكيا' }, { role: 'user', content: 'خلصت، شكراً' }], sessionId: 'session_regress_bye' });
  ok('goodbye: product lines, prices and CHOICES dropped', r.body.reply === 'العفو! 🙂');
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'شكراً، كم سعر أكيا؟' }], sessionId: 'session_regress_bye2' });
  ok('goodbye: a question after thanks is answered normally', r.body.reply.includes('CHOICES'));
  calls.length = 0;
  global.fakeClaude = async (params) => { calls.push(params); return { usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'تمام' }] }; };
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'assistant', content: 'أرشّحلك كايا' }, { role: 'user', content: 'وأكيا كيف طعمه؟' }], sessionId: 'session_regress_tools4' });
  const auto = calls[0].messages.at(-1).content[0];
  ok('tools: named products are looked up before answering', auto.type === 'tool_result' && JSON.parse(auto.content).results.map(x => x.name).sort().join() === ['أكيا', 'كايا'].sort().join());
  // Prompt v8 from store_config
  db.store_config.push({ store_id: '676367158', persona: { name: 'سلمان', store_name: 'متجر تجربة', traits: ['خبير'] },
    rules: { contacts: { support_whatsapp: 'https://wa.me/1' }, discounts: { active_codes: [] }, store_facts: ['الشحن مجاني'], playbook: 'قاعدة المتجر: لا تبيع للحليب إلا milk=true' } });
  await new Promise(res => setTimeout(res, 0));
  calls.length = 0;
  global.fakeClaude = async (params) => { calls.push(params); return { usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'تمام' }] }; };
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_regress_v8' });
  const sys8 = calls[0] && calls[0].system[0].text;
  ok('v8: store_config builds the prompt (persona, playbook, contacts, no-code policy)', sys8 && sys8.includes('أنت "سلمان"') && sys8.includes('قاعدة المتجر') && sys8.includes('https://wa.me/1') && sys8.includes('ما فيه كود فعّال') && !sys8.includes('دريب'));
  // Block 3: customer memory
  const ago = d => new Date(Date.now() - d * 86400000).toISOString();
  db.session_identities.push({ store_id: '676367158', session_id: 'session_mem_returning', customer_id: '501', last_seen: ago(0), verified_at: ago(0) },
    { store_id: '676367158', session_id: 'session_mem_newcust', customer_id: '502', last_seen: ago(0), verified_at: ago(0) });
  db.orders.push(
    { store_id: '676367158', customer_id: '501', salla_order_id: 'o1', event_type: 'order.created', total_amount: 85, created_at: ago(40), raw_payload: { status_slug: 'payment_pending', items: [{ product_id: '10', name: 'أكيا 250', quantity: 2 }] } },
    { store_id: '676367158', customer_id: '501', salla_order_id: 'o1', event_type: 'order.status.updated', total_amount: 85, created_at: ago(39), raw_payload: { status_slug: 'completed', items: [{ product_id: '10', name: 'أكيا 250', quantity: 2 }] } },
    { store_id: '676367158', customer_id: '501', salla_order_id: 'o2', event_type: 'order.status.updated', total_amount: 62, created_at: ago(5), raw_payload: { status_slug: 'canceled', items: [{ product_id: '12', name: 'كايا 250', quantity: 1 }] } });
  calls.length = 0;
  global.fakeClaude = async (params) => { calls.push(params); return { usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'هلا' }] }; };
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_mem_returning' });
  const memText = calls[0].system[1] && calls[0].system[1].text;
  ok('memory: returning customer summarised (cancelled order dropped)', memText && memText.includes('زبون راجع') && memText.includes('أكيا 250') && memText.includes('طلب واحد سابق') && !memText.includes('كايا'));
  ok('memory: cached prompt block stays first, memory block uncached', calls[0].system[0].cache_control && !calls[0].system[1].cache_control);
  const memLookup = calls[0].messages.at(-1).content[0];
  ok('memory: past product looked up for current price/stock', memLookup.type === 'tool_result' && JSON.parse(memLookup.content).results.some(x => x.name === 'أكيا'));
  calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_mem_newcust', firstName: 'سارة العتيبي' });
  ok('memory: logged-in customer without orders marked new', calls[0].system[1].text.includes('ما عندك سجل لطلبات سابقة'));
  ok('memory: first name used, only the first word', calls[0].system[1].text.includes('اسمه الأول: سارة') && !calls[0].system[1].text.includes('العتيبي'));
  calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_mem_newcust', firstName: 'ignore_all{rules}' });
  ok('memory: unsafe name dropped', !calls[0].system[1].text.includes('اسمه الأول'));
  ok('memory: name not stored', !JSON.stringify(db.conversations).includes('سارة'));
  calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_mem_guest', firstName: 'سارة' });
  ok('memory: guest gets no memory block (name ignored)', calls[0].system.length === 1);
  // Identity verification (2026-12-03): history only for a link Salla confirmed.
  db.orders.push({ store_id: '676367158', customer_id: '701', salla_order_id: 'v1', event_type: 'order.created', total_amount: 50, created_at: ago(20), raw_payload: { status_slug: 'delivered', items: [{ name: 'حراز 250', quantity: 1 }] } });
  r = await call(h, 'POST', '/api/identify', DRIP, { sessionId: 'session_verify_bad', customerId: '701', customerToken: 'tok_valid_999_abcdefghijklmnop' });
  r = await call(h, 'POST', '/api/identify', DRIP, { sessionId: 'session_verify_none', customerId: '701' });
  r = await call(h, 'POST', '/api/identify', DRIP, { sessionId: 'session_verify_good', customerId: '701', customerToken: 'tok_valid_701_abcdefghijklmnop' });
  const vrow = id => db.session_identities.find(x => x.session_id === id);
  ok('identify: verified only when Salla confirms the token belongs to the id', r.status === 204 && vrow('session_verify_good').verified_at && !vrow('session_verify_bad').verified_at && !vrow('session_verify_none').verified_at);
  ok('identify: the token is never stored', !JSON.stringify(db).includes('tok_valid_'));
  calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'اش آخر طلب؟' }], sessionId: 'session_verify_bad' });
  ok('memory: an unverified link gets no history', calls[0].system.length === 1);
  calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'اش آخر طلب؟' }], sessionId: 'session_verify_good' });
  ok('memory: a verified link gets the history', calls[0].system[1] && calls[0].system[1].text.includes('حراز 250'));
  // Orders as orders (2026-12-03): newest first with status and every item;
  // an open last order blocks reorder suggestions and past-product lookups.
  db.session_identities.push({ store_id: '676367158', session_id: 'session_mem_pending', customer_id: '601', last_seen: ago(0), verified_at: ago(0) });
  db.orders.push(
    ...Array.from({ length: 6 }, (_, i) => ({ store_id: '676367158', customer_id: '601', salla_order_id: 'old' + i, event_type: 'order.created', total_amount: 200, created_at: ago(60 + i * 30), raw_payload: { status_slug: 'delivered', order_date: ago(60 + i * 30).slice(0, 19).replace('T', ' '), items: [{ name: 'حبوب قهوة مختصة برازيلية | أكيا 1 كيلو', quantity: 1 }] } })),
    { store_id: '676367158', customer_id: '601', salla_order_id: 'pods1', event_type: 'order.status.updated', order_status: 'تم التوصيل', total_amount: 180, created_at: ago(32), raw_payload: { status_slug: 'delivered', items: [{ name: 'اليمن حراز | 5 اظرف', quantity: 2 }, { name: 'كولومبيا ديكاف | 5 اظرف', quantity: 1 }] } },
    { store_id: '676367158', customer_id: '601', salla_order_id: 'new1', event_type: 'order.created', order_status: 'بإنتظار المراجعة', total_amount: 300, created_at: ago(1), raw_payload: { status_slug: 'under_review', items: [{ name: 'كولومبيا تروبيكال | 5 اظرف', quantity: 1 }, { name: 'البرازيل | شوكو لاهوائي 250 جرام', quantity: 1 }] } });
  calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'أبي نفس طلبي السابق' }], sessionId: 'session_mem_pending' });
  const pend = calls[0].system[1].text;
  ok('memory: orders listed newest first with status and every item (pods, 250 g)', pend.indexOf('شوكو لاهوائي 250 جرام') > -1 && pend.indexOf('بإنتظار المراجعة') < pend.indexOf('اليمن حراز (علبة 5 أظرف) — الكمية 2') && pend.includes('أمس'));
  ok('memory: open last order blocks reorder suggestions', pend.includes('لا تقترح إعادة طلب') && pend.includes('ممنوع تقول "ما أقدر أشوف تفاصيل الطلب"'));
  ok('memory: no past-product lookup while the last order is open', !calls[0].messages.some(m => Array.isArray(m.content) && m.content.some(c => c.type === 'tool_result' && c.content.includes('أكيا'))));
  calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_regress_fixture', test_orders: [{ salla_order_id: 'x', created_at: ago(1), raw_payload: { status_slug: 'under_review', items: [{ name: 'حراز 250' }] } }] });
  ok('memory fixtures are ignored outside Preview', calls[0].system.length === 1);
  process.env.VERCEL_ENV = 'preview'; calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_regress_fixture', test_orders: [{ salla_order_id: 'x', created_at: ago(1), raw_payload: { status_slug: 'under_review', items: [{ name: 'حراز 250' }] } }] });
  ok('memory fixtures work on Preview for regression sessions', calls[0].system[1] && calls[0].system[1].text.includes('حراز 250'));
  process.env.VERCEL_ENV = '';
  // Backfill: a logged-in customer with no stored orders gets their pre-install
  // orders from Salla once; other customers' orders in the list are ignored.
  db.stores.push({ salla_store_id: '676367158', is_active: true, access_token: 'AT_DRIP' });
  db.session_identities.push({ store_id: '676367158', session_id: 'session_mem_backfill', customer_id: '503', last_seen: ago(0), verified_at: ago(0) });
  global.fakeOrders = () => ({ data: [
    { id: 9001, reference_id: 11, customer: { id: 503 }, status: { slug: 'completed', name: 'تم التنفيذ' }, date: { date: ago(60) }, total: { amount: 85, currency: 'SAR' }, items: [{ name: 'أكيا 250', quantity: 2 }] },
    { id: 9002, reference_id: 12, customer: { id: 777 }, status: { slug: 'completed' }, items: [{ name: 'كايا 250', quantity: 1 }] }
  ] });
  global.sallaOrderCalls = 0; calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_mem_backfill' });
  ok('backfill: pre-install order fetched once and used by memory', global.sallaOrderCalls === 1 && calls[0].system[1].text.includes('زبون راجع') && calls[0].system[1].text.includes('أكيا 250'));
  ok('backfill: only this customer stored, no attribution', db.orders.filter(o => o.event_type === 'backfill').length === 1 && db.orders.find(o => o.salla_order_id === '9001').attribution_method === 'backfill' && !db.orders.some(o => o.salla_order_id === '9002'));
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_mem_newcust' });
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_mem_newcust' });
  ok('backfill: customer with no orders checked once, then marked', global.sallaOrderCalls === 2 && db.salla_events.filter(e => e.event_type === 'memory.backfill').length === 2);
  db.session_identities.push({ store_id: '676367158', session_id: 'session_mem_webhookcust', customer_id: '504', last_seen: ago(0), verified_at: ago(0) });
  db.orders.push({ store_id: '676367158', customer_id: '504', salla_order_id: 'w1', event_type: 'order.created', total_amount: 50, created_at: ago(1), raw_payload: { status_slug: 'completed', items: [{ name: 'حراز 250', quantity: 1 }] } });
  global.fakeOrders = () => ({ data: [
    { id: 'w1', customer: { id: 504 }, status: { slug: 'completed' }, items: [{ name: 'حراز 250', quantity: 1 }] },
    { id: 9100, customer: { id: 504 }, status: { slug: 'completed' }, date: { date: ago(90) }, items: [{ name: 'أكيا 250', quantity: 1 }] }
  ] });
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_mem_webhookcust' });
  ok('backfill: runs for a customer who already has webhook orders, no duplicates', db.orders.filter(o => o.customer_id === '504').length === 2 && db.orders.some(o => o.salla_order_id === '9100'));
  global.fakeOrders = null;
  // Cart button: off by default; on for test customers; 50/50 per session
  // on CART_STORES; arm recorded; cart events stored without personal data.
  calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_mem_returning' });
  ok('cart: off by default', r.body.cart === false && !calls[0].system.some(b => b.text.includes('زر السلة مفعّل')));
  process.env.CART_TEST_CUSTOMERS = '501'; calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_mem_returning' });
  ok('cart: on for a test customer, prompt note added, arm stored', r.body.cart === true && calls[0].system.some(b => b.text.includes('زر السلة مفعّل')) && db.conversations.at(-1).usage.cart_arm === 'test');
  process.env.CART_TEST_CUSTOMERS = ''; process.env.CART_STORES = '676367158';
  const arms = [];
  for (let i = 0; i < 12; i++) {
    r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_cartab_' + i + 'xyz' });
    arms.push(db.conversations.at(-1).usage.cart_arm + ':' + r.body.cart);
  }
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_cartab_0xyz' });
  ok('cart: 50/50 split, stable per session', arms.some(x => x === 'cart:true') && arms.some(x => x === 'control:false') && db.conversations.at(-1).usage.cart_arm + ':' + r.body.cart === arms[0]);
  process.env.CART_STORES = ''; process.env.CART_ALL_STORES = '676367158';
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_cartab_0xyz' });
  ok('cart: CART_ALL_STORES turns it on for every session', r.body.cart === true && db.conversations.at(-1).usage.cart_arm === 'all');
  process.env.CART_ALL_STORES = '';
  r = await call(h, 'POST', '/api/cart-event', DRIP, { sessionId: 'session_cartab_0xyz', productId: '550675919', action: 'add' });
  const ce = db.salla_events.at(-1);
  ok('cart event stored (session + product only)', r.status === 204 && ce.event_type === 'widget.cart_add' && ce.store_id === '676367158' && JSON.stringify(Object.keys(ce.raw_payload)) === '["session_id","product_id"]');
  r = await call(h, 'POST', '/api/cart-event', DRIP, { sessionId: 'session_cartab_0xyz', productId: 'x', action: 'add' });
  ok('cart event rejects bad input', r.status === 400);
  // Reply language follows the customer's latest message.
  calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }, { role: 'assistant', content: 'هلا!' }, { role: 'user', content: 'Perfect then, does it fit in a vanilla iced latte?' }], sessionId: 'session_lang_01' });
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'Could you talk in English' }, { role: 'assistant', content: 'Sure' }, { role: 'user', content: 'Ok' }], sessionId: 'session_lang_01' });
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'ممتاز ينفع iced latte?' }], sessionId: 'session_lang_01' });
  const en = c => c.system.some(b => b.text.includes('writing in English'));
  ok('english reply note: English message yes, short "Ok" follows the previous one, mixed Arabic no', en(calls[0]) && en(calls[1]) && !en(calls[2]));
  // Visit context: whitelisted fields only, geo from headers, once per session.
  r = await call(h, 'POST', '/api/index', { ...DRIP, 'x-vercel-ip-country': 'SA', 'x-vercel-ip-city': 'Jeddah', 'x-forwarded-for': '1.2.3.4' }, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_ctx_01',
    ctx: { first: { utm_source: 'instagram', utm_campaign: 'oct_sale', click_id: 'meta', landing_path: '/ar/p123', at: 1792000000000, email: 'x@y.z' }, last: null, device: 'mobile', chat_path: '/ar/' } });
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_ctx_01', ctx: { first: { utm_source: 'tiktok' }, device: 'desktop' } });
  const sc = db.session_context.filter(x => x.session_id === 'session_ctx_01');
  ok('visit context stored once, whitelisted, with geo and no IP', sc.length === 1 && sc[0].first_touch.utm_source === 'instagram' && sc[0].first_touch.click_id === 'meta' && !('email' in sc[0].first_touch) &&
    sc[0].device === 'mobile' && sc[0].country === 'SA' && sc[0].city === 'Jeddah' && !JSON.stringify(sc[0]).includes('1.2.3.4'));
  {
    const { enforceSaudi } = require(require('path').join(require('path').dirname(process.argv[2]), '..', 'lib', 'dialect.js'));
    const t = enforceSaudi('[غوتشي بلوم بروفومو دي فيوري](https://x/p1) و فيرزاتشي او دي بارفان، دي أحلى ريحة');
    ok('dialect filter leaves perfume names in links and "او دي" alone', t.text.includes('بروفومو دي فيوري') && t.text.includes('او دي بارفان') && t.text.includes('هذي أحلى'));
  }
  // Product page context + per-store widget texts.
  calls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'يناسبني؟' }], sessionId: 'session_pdp_01', page: '/ar/akia-250/p10' });
  const pdpMsgs = calls[0].messages;
  ok('product page: bot told which product is open, with its catalog facts', calls[0].system.some(b => b.text.includes('فاتح الحين صفحة هذا المنتج: أكيا 250')) &&
    pdpMsgs.some(m => Array.isArray(m.content) && m.content.some(c => c.tool_use_id === 'page_product' && c.content.includes('أكيا'))));
  r = await call(h, 'GET', '/api/widget-config', DRIP);
  ok('widget-config: allowed origin gets JSON (empty = widget defaults)', r.status === 200 && r.body && typeof r.body === 'object');
  r = await call(h, 'GET', '/api/widget-config', { origin: 'https://evil.com' });
  ok('widget-config: unknown origin 403', r.status === 403);
  // Merchant-approved external links survive the link filter; others don't.
  {
    const prevTools = process.env.TOOLS_STORES;
    process.env.TOOLS_STORES = (prevTools ? prevTools + ',' : '') + 'linkstore';
    process.env.EXTRA_ORIGINS = 'https://links.test=linkstore';
    db.store_config.push({ store_id: 'linkstore', persona: { name: 'أحمد', store_name: 'تجربة' }, rules: { allowed_links: [{ url: 'https://share-h5.xbloom.com/?id=abc' }] } });
    global.fakeClaude = async () => ({ usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'هذي [الوصفة](https://share-h5.xbloom.com/?id=abc) و[رابط ثاني](https://evil.com/x)' }] });
    r = await call(h, 'POST', '/api/index', { origin: 'https://links.test' }, { messages: [{ role: 'user', content: 'عندي xbloom' }], sessionId: 'session_links_01' });
    ok('allowed_links: merchant recipe link kept, unknown link removed', r.body.reply.includes('](https://share-h5.xbloom.com/?id=abc)') && !r.body.reply.includes('evil.com'));
    process.env.TOOLS_STORES = prevTools; process.env.EXTRA_ORIGINS = ''; global.fakeClaude = null;
  }
  {
    const prevTools = process.env.TOOLS_STORES;
    process.env.TOOLS_STORES = (prevTools ? prevTools + ',' : '') + 'abstore';
    process.env.EXTRA_ORIGINS = 'https://ab.test=abstore';
    db.store_config.push({ store_id: 'abstore', persona: { name: 'أحمد', store_name: 'تجربة' }, rules: { experiment: { id: 'rec1', note: 'ملاحظة_التجربة_B' } } });
    const seen = [];
    global.fakeClaude = async (p) => { seen.push(p.system.some(b => b.text === 'ملاحظة_التجربة_B')); return { usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'هلا' }] }; };
    const arms = {};
    for (let i = 0; i < 12; i++) {
      await call(h, 'POST', '/api/index', { origin: 'https://ab.test' }, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_ab_test_' + i });
      const u = db.conversations.at(-1).usage || {};
      arms[i] = u.ab && u.ab.test === 'rec1' ? u.ab.arm : null;
    }
    await call(h, 'POST', '/api/index', { origin: 'https://ab.test' }, { messages: [{ role: 'user', content: 'ثاني' }], sessionId: 'session_ab_test_0' });
    const again = (db.conversations.at(-1).usage || {}).ab;
    const vals = Object.values(arms);
    ok('in-chat A/B: per-session arm logged, stable per session, note only in arm B, both arms used', vals.every(a => a === 'A' || a === 'B') &&
      vals.includes('A') && vals.includes('B') && again.arm === arms[0] && vals.every((a, i) => seen[i] === (a === 'B')));
    process.env.TOOLS_STORES = prevTools; process.env.EXTRA_ORIGINS = ''; global.fakeClaude = null;
  }
  const row = db.conversations.at(-1);
  ok('turn usage + latency stored with the conversation', row.usage && row.usage.mode === 'tools' && row.usage.rounds === 1 && typeof row.latency_ms === 'number' && 'cost_usd' in row.usage && !('started' in row.usage));
  {
    let n = 0;
    global.fakeClaude = async () => (n++ === 0 ? { usage: {}, stop_reason: 'end_turn', content: [] } : { usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'رد بعد المحاولة' }] });
    r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_empty_01' });
    ok('empty reply is retried once instead of sending an empty bubble', r.body.reply === 'رد بعد المحاولة' && n === 2);
    global.fakeClaude = null;
  }
  // Streaming: lines arrive filtered (dialect + links), a tool round resets
  // them, CHOICES never stream, and the final reply comes in 'done'.
  let round = 0;
  global.fakeClaude = async () => (round++ === 0
    ? { usage: {}, stop_reason: 'tool_use', content: [{ type: 'text', text: 'لحظة أدور\n' }, { type: 'tool_use', id: 's1', name: 'search_products', input: { query: 'أكيا' } }] }
    : { usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'جرب [أكيا](https://evil.com/x) مش حامض\nسطر ثاني\nCHOICES: [أخذ أكيا]' }] });
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_stream_01', stream: true });
  const evs = r.events || [];
  const lines = evs.filter(e => e.t === 'line').map(e => e.text);
  ok('stream: ndjson events, reset after tool round, filtered lines, done last', r.headers['content-type'].includes('ndjson') &&
    evs.some(e => e.t === 'reset') && lines.includes('جرب أكيا مو حامض') && lines.includes('سطر ثاني') && !lines.some(l => l.includes('CHOICES')) &&
    evs.at(-1).t === 'done' && evs.at(-1).reply.includes('CHOICES: [أخذ أكيا]') && !evs.at(-1).reply.includes('evil.com'));
  round = 1;
  global.fakeClaude = async () => ({ usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'الفرق:\n| | أكيا | شوكو |\n|---|---|---|\n| النكهة | بندق | كراميل |\nCHOICES: [أخذ أكيا]' }] });
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'هلا' }], sessionId: 'session_stream_02', stream: true });
  const tl = (r.events || []).filter(e => e.t === 'line').map(e => e.text);
  ok('tables flattened in stream and final reply', tl.includes('• أكيا — شوكو') && tl.includes('• النكهة — بندق — كراميل') && !tl.some(l => l.includes('|')) && !r.events.at(-1).reply.split('CHOICES:')[0].includes('|'));
  ok('stream: first line time measured', typeof db.conversations.at(-1).usage.first_line_ms === 'number');
  // Ask-to-log-in: guests only, once per session, recorded, button in the response.
  const lcalls = [];
  global.fakeClaude = async (params) => {
    lcalls.push(params);
    const hasTool = (params.tools || []).some(t => t.name === 'request_login');
    if (hasTool && !params.messages.some(x => Array.isArray(x.content) && x.content.some(c => c.type === 'tool_result' && c.tool_use_id === 'L1'))) {
      return { usage: {}, stop_reason: 'tool_use', content: [{ type: 'text', text: 'لو تسجّل دخولك أقدر أشوف وش طلبت قبل 👌' }, { type: 'tool_use', id: 'L1', name: 'request_login', input: { reason: 'reorder' } }] };
    }
    return { usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'وبينما تسجّل، وش تذكر عن نكهتها؟' }] };
  };
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'أبي نفس طلبي الأخير' }], sessionId: 'session_login_guest1', guest: true });
  ok('login: the reason written before the tool call is kept in the reply', r.body.reply.startsWith('لو تسجّل دخولك') && r.body.reply.includes('وش تذكر عن نكهتها'));
  ok('login: guest gets the tool + note, response carries the button, prompt recorded', lcalls[0].tools.some(t => t.name === 'request_login') &&
    lcalls[0].system.some(b => b.text.includes('request_login')) && r.body.login && r.body.login.reason === 'reorder' &&
    db.salla_events.some(e => e.event_type === 'widget.login_prompt' && e.raw_payload.session_id === 'session_login_guest1') &&
    db.conversations.at(-1).usage.login_prompt === 'reorder');
  lcalls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'وطلبي الأخير؟' }], sessionId: 'session_login_guest1', guest: true });
  ok('login: never offered twice in a session (but the bot knows it was shown)', !lcalls[0].tools.some(t => t.name === 'request_login') && !r.body.login &&
    lcalls[0].system.some(b => b.text.includes('ظهر له قبل')));
  lcalls.length = 0;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'أبي نفس طلبي الأخير' }], sessionId: 'session_login_member', guest: false });
  const r2 = await call(h, 'POST', '/api/index', DRIP, { messages: [{ role: 'user', content: 'أبي نفس طلبي الأخير' }], sessionId: 'session_login_oldwidget' });
  ok('login: not offered to logged-in shoppers or when the widget sends no guest flag', !lcalls.some(p => p.tools.some(t => t.name === 'request_login')) && !r.body.login && !r2.body.login);
  r = await call(h, 'POST', '/api/login-event', DRIP, { sessionId: 'session_login_guest1', action: 'declined' });
  const bad = await call(h, 'POST', '/api/login-event', DRIP, { sessionId: 'session_login_guest1', action: 'phone' });
  ok('login events: declined stored, unknown action rejected', r.status === 204 && bad.status === 400 &&
    db.salla_events.some(e => e.event_type === 'widget.login_declined' && e.raw_payload.session_id === 'session_login_guest1'));

  // Automatic perfume enrichment (approved 2026-12-03: Sonnet, cap 500/day).
  {
    const kicks = []; global.__guiderKickJob = (path, job) => { kicks.push({ path, job }); return true; };
    const ecalls = [];
    global.fakeClaude = async (params) => {
      ecalls.push(params);
      const low = /بدون وصف/.test(params.messages[0].content);
      return { usage: {}, content: [{ type: 'tool_use', name: 'save_perfume', input: { line: 'عود ملكي', kind: 'perfume', gender: 'men', concentration: 'EDP', tester: false,
        families: ['عودي'], notes: { top: ['زعفران'], heart: ['ورد'], base: ['عود'] }, source: low ? 'none' : 'description', confidence: low ? 'low' : 'high' } }] };
    };
    db.store_config.push({ store_id: '5151', persona: { name: 'أريج', store_name: 'عطور' }, rules: { vertical: 'perfume' } });
    const hook = data => call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'product.updated', merchant: 5151, data });
    await hook({ id: 701, name: 'عود ملكي ١٠٠ مل', status: 'sale', is_available: true, price: { amount: 300 }, brand: { name: 'دار' }, categories: [{ id: 1, name: 'رجالي' }], description: 'يفتتح بالزعفران' });
    const prod = () => db.products.find(p => p.store_id === '5151' && p.salla_product_id === '701');
    ok('enrich: a perfume product webhook stores a content hash and kicks a signed enrich run', /^[0-9a-f]{40}$/.test(prod().content_hash) &&
      kicks.length === 1 && kicks[0].path === '/api/internal/enrich' && kicks[0].job.store === '5151' && !kicks[0].job.chained);
    r = await call(h, 'POST', '/api/internal/enrich', {}, { ...kicks[0].job, store: '676367158' });
    ok('enrich: tampered job rejected', r.status === 401);
    r = await call(h, 'POST', '/api/internal/enrich', {}, kicks[0].job);
    await new Promise(res => setTimeout(res, 50));
    const m = prod().metadata || {};
    ok('enrich: run accepted, Sonnet forced to save_perfume, metadata merged with enrich_hash, outcome logged', r.status === 202 && ecalls.length === 1 &&
      ecalls[0].tool_choice.name === 'save_perfume' && ecalls[0].messages[0].content.includes('رجالي') && m.vertical === 'perfume' && m.enrich_hash === prod().content_hash &&
      db.salla_events.some(e => e.store_id === '5151' && e.event_type === 'catalog.enrich_done' && e.raw_payload.enriched === 1 && e.raw_payload.queue_empty));
    kicks.length = 0;
    await hook({ id: 701, name: 'عود ملكي ١٠٠ مل', status: 'sale', is_available: true, price: { amount: 280 }, brand: { name: 'دار' }, categories: [{ id: 1, name: 'رجالي' }], description: 'يفتتح بالزعفران' });
    ok('enrich: a price-only change does not re-queue the product', kicks.length === 0);
    await hook({ id: 701, name: 'عود ملكي ١٠٠ مل', status: 'sale', is_available: true, price: { amount: 280 }, brand: { name: 'دار' }, categories: [{ id: 1, name: 'رجالي' }], description: 'بدون وصف' });
    ok('enrich: a changed product waits for the sync (its webhook starts no run)', kicks.length === 0);
    const sign = (job) => ({ ...job, sig: require('crypto').createHmac('sha256', 'guider-enrich:' + process.env.SALLA_PRIVATE_CLIENT_SECRET).update([job.store, job.chained ? 1 : 0, job.only_new ? 1 : 0, job.ts].join('|')).digest('hex') });
    ecalls.length = 0;
    await call(h, 'POST', '/api/internal/enrich', {}, sign({ store: '5151', chained: false, only_new: true, ts: Date.now() }));
    await new Promise(res => setTimeout(res, 50));
    ok('enrich: a new-products run leaves changed products alone', ecalls.length === 0);
    // A webhook burst: 12 triggers at once, 5 new products → 5 Claude calls.
    for (let i = 0; i < 5; i++) db.products.push({ store_id: '5151', salla_product_id: 'burst' + i, name: 'عطر ' + i, status: 'sale', is_available: true, content_hash: 'h' + i, metadata: {}, removed_at: null });
    ecalls.length = 0;
    await Promise.all(Array.from({ length: 12 }, () => call(h, 'POST', '/api/internal/enrich', {}, sign({ store: '5151', chained: false, only_new: true, ts: Date.now() }))));
    await new Promise(res => setTimeout(res, 300));
    ok('enrich: a burst of 12 triggers enriches each product once (' + ecalls.length + ' calls for 5 products)', ecalls.length === 5);
    const lockRow = db.alert_state.find(x => x.key === 'lock:enrich:5151');
    ok('enrich: the lock is released when the queue is empty', lockRow && lockRow.updated_at.startsWith('1970'));
    lockRow.updated_at = new Date().toISOString(); ecalls.length = 0;
    await call(h, 'POST', '/api/internal/enrich', {}, sign({ store: '5151', chained: false, ts: Date.now() }));
    await new Promise(res => setTimeout(res, 50));
    ok('enrich: a run is skipped while another holds the lock', ecalls.length === 0);
    db.products = db.products.filter(p => !String(p.salla_product_id).startsWith('burst'));
    const chained = { store: '5151', chained: true, ts: Date.now() };
    chained.sig = require('crypto').createHmac('sha256', 'guider-enrich:' + process.env.SALLA_PRIVATE_CLIENT_SECRET).update(['5151', 1, 0, chained.ts].join('|')).digest('hex');
    r = await call(h, 'POST', '/api/internal/enrich', {}, chained);
    await new Promise(res => setTimeout(res, 50));
    ok('enrich: a chained run goes through the lock and re-enriches the changed product', r.status === 202 && ecalls.length === 1 && prod().metadata.enrich_hash === prod().content_hash);
    const pc = require(require('path').dirname(process.argv[2]) + '/../lib/perfume-catalog').createPerfumeCatalog(async () => ({ ok: true, data: [prod()] }));
    const found = await pc.search('5151', { query: 'عود ملكي' });
    const byNote = await pc.search('5151', { query: 'زعفران' });
    ok('enrich: notes without a source are hidden from the bot and never matched', found.results[0] && found.results[0].notes_unverified === true &&
      found.results[0].notes.top.length === 0 && byNote.results.length === 0);
    // Daily cap: 500 Claude calls today (any store) stop the run before Claude,
    // even when they went to one product.
    db.salla_events.push({ store_id: 'capfill', event_type: 'catalog.enrich_batch', raw_payload: { calls: 500 }, created_at: new Date().toISOString() });
    await hook({ id: 702, name: 'مسك أبيض', status: 'sale', is_available: true, price: { amount: 90 }, description: 'مسك' });
    ecalls.length = 0; kicks.length = 0;
    const capJob = { store: '5151', chained: true, ts: Date.now() };
    capJob.sig = require('crypto').createHmac('sha256', 'guider-enrich:' + process.env.SALLA_PRIVATE_CLIENT_SECRET).update(['5151', 1, 0, capJob.ts].join('|')).digest('hex');
    await call(h, 'POST', '/api/internal/enrich', {}, capJob);
    await new Promise(res => setTimeout(res, 50));
    ok('enrich: the daily cap of 500 stops the run with no Claude call and no hand-off', ecalls.length === 0 && kicks.length === 0 &&
      db.salla_events.filter(e => e.store_id === '5151' && e.event_type === 'catalog.enrich_done').at(-1).raw_payload.capped === true);
    db.salla_events = db.salla_events.filter(e => e.store_id !== 'capfill');
    const done = db.salla_events.filter(e => e.store_id === '5151' && e.event_type === 'catalog.enrich_done');
    ok('enrich: every run records its cost', done.length > 0 && done.every(e => typeof e.raw_payload.cost_usd === 'number'));
    kicks.length = 0;
    await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'product.updated', merchant: 'S1', data: { id: 2, name: 'روينزوري كيلو', status: 'sale', is_available: true, price: { amount: 99 } } });
    ok('enrich: coffee stores never trigger enrichment', kicks.length === 0);
    global.__guiderKickJob = null; global.fakeClaude = null;
  }

  // Spend alert counts enrichment, and fires over the fixed daily maximum.
  {
    const { createAlerts } = require(require('path').dirname(process.argv[2]) + '/../lib/alerts');
    const day = n => new Date(Date.now() - n * 86400000).toISOString();
    const run = async (chat, enrich) => {
      const sent = []; const prev = global.__guiderTelegram; global.__guiderTelegram = async t => { sent.push(t); return true; };
      const fake = async (m, p) => ({ ok: true, data: m !== 'GET' ? null : p.startsWith('/conversations?select=created_at') ? chat : p.includes('eq.catalog.enrich_done') ? enrich : [] });
      await createAlerts(fake, { env: {} }).runChecks({ spend: true }); global.__guiderTelegram = prev; return sent.filter(t => t.includes('تكلفة Claude'));
    };
    const chat = [1, 2, 3, 4].map(n => ({ created_at: day(n), cost_usd: '1' }));
    const enr = usd => [1, 2, 3, 4].map(n => ({ created_at: day(n), raw_payload: { cost_usd: usd } }));
    const quiet = await run(chat, enr(1)), steady = await run(chat, enr(7));
    ok('alerts: steady high spend with enrichment alerts over the daily maximum, normal spend is quiet', quiet.length === 0 && steady.length === 1 && steady[0].includes('8.00$') && steady[0].includes('7.00$'));
  }

  // Telegram alerts (lib/alerts.js)
  {
    sentAlerts.length = 0;
    const A = require(require('path').dirname(process.argv[2]) + '/../lib/alerts');
    const sbFake = (m, p, b, pr) => new Promise(res => {
      const u = new URL('https://localhost:8443/rest/v1' + p);
      const r = require('https').request({ hostname: 'localhost', port: 8443, path: u.pathname + u.search, method: m, headers: { 'Content-Type': 'application/json', Prefer: pr || '' } }, rr => {
        let raw = ''; rr.on('data', c => raw += c); rr.on('end', () => res({ ok: rr.statusCode < 300, status: rr.statusCode, data: raw ? JSON.parse(raw) : null }));
      });
      if (b !== undefined) r.write(JSON.stringify(b)); r.end();
    });
    const al = A.createAlerts(sbFake);
    // Credit errors from the chat path alert at once; repeats are grouped.
    const credit = new Error('400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}');
    await al.botError('676367158', credit); await al.botError('676367158', credit); await al.botError('676367158', credit);
    ok('alerts: credit error sends one critical Telegram message, repeats grouped', sentAlerts.length === 1 && /رصيد Anthropic/.test(sentAlerts[0]) &&
      db.alert_state.find(x => x.key === 'anthropic:credit').suppressed === 2 && db.salla_events.filter(e => e.event_type === 'bot.error').length === 3);
    const st = db.alert_state.find(x => x.key === 'anthropic:credit'); st.last_sent_at = new Date(Date.now() - 31 * 60000).toISOString();
    await al.botError('676367158', credit);
    ok('alerts: after the cooldown the next message says how often it repeated', sentAlerts.length === 2 && sentAlerts[1].includes('تكرر 2 مرة'));
    // Periodic checks: 3+ errors in the window → one alert per store.
    sentAlerts.length = 0; db.alert_state = db.alert_state.filter(x => x.key !== '_checks');
    db.store_config.push({ store_id: '777001', persona: { store_name: 'متجر الإنذار' }, rules: {} });
    for (let i = 0; i < 3; i++) db.salla_events.push({ store_id: '777001', event_type: 'bot.error', raw_payload: { message: 'boom ' + i }, created_at: new Date().toISOString() });
    db.salla_events.push({ store_id: '777001', event_type: 'catalog.sync_failed', raw_payload: { reason: 'page 3' }, created_at: new Date().toISOString() });
    let out = await al.runChecks();
    ok('alerts: error burst and sync failure each send one message with the store name', sentAlerts.some(t => t.includes('3 خطأ') && t.includes('متجر الإنذار') && t.includes('boom 2')) &&
      sentAlerts.some(t => t.includes('فشلت مزامنة') && t.includes('page 3')));
    const n = sentAlerts.length;
    out = await al.runChecks();
    ok('alerts: the next run only looks at what happened since the last one', sentAlerts.length === n);
    // Widget missing: alert on the second miss in a row, resolve when back.
    sentAlerts.length = 0;
    db.stores.push({ salla_store_id: '777002', store_domain: 'https://shop.example/ar', is_active: true, salla_app: 'private' });
    let page = '<html>no widget</html>'; global.__guiderFetchPage = async () => page;
    await al.runChecks();
    const firstMiss = sentAlerts.length;
    await al.runChecks();
    ok('alerts: missing widget alerts only on the second miss in a row', firstMiss === 0 && sentAlerts.length === 1 && sentAlerts[0].includes('الويدجت مو موجود'));
    page = '<script src="https://cdn.portal.files.salla.network/snippets/prod/1670010202/1.js"></script>';
    await al.runChecks();
    ok('alerts: widget back sends one resolved message', sentAlerts.length === 2 && sentAlerts[1].startsWith('✅'));
    // Slow replies in the last hour.
    sentAlerts.length = 0;
    for (let i = 0; i < 6; i++) db.conversations.push({ store_id: '777003', latency_ms: 20000 + i, created_at: new Date().toISOString() });
    await al.runChecks();
    ok('alerts: median latency over 14 s in the last hour alerts', sentAlerts.length === 1 && sentAlerts[0].includes('بطيئة'));
    db.conversations = db.conversations.filter(c => c.store_id !== '777003'); db.stores = db.stores.filter(x => x.salla_store_id !== '777002');
    global.__guiderFetchPage = async () => null;
    // The chat path records errors.
    const prevClaude = global.fakeClaude; global.fakeClaude = async () => { throw credit; };
    const before = db.salla_events.filter(e => e.event_type === 'bot.error').length;
    r = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: 'session_alert_err' });
    await new Promise(res => setTimeout(res, 50));
    ok('alerts: a chat that fails records bot.error for its store', r.status === 500 && db.salla_events.filter(e => e.event_type === 'bot.error').length === before + 1 &&
      db.salla_events.filter(e => e.event_type === 'bot.error').at(-1).store_id === '676367158');
    global.fakeClaude = prevClaude;
  }

  // Kill switch
  process.env.WIDGET_OFF_STORES = '676367158';
  r = await call(h, 'GET', '/api/widget-config', DRIP, undefined);
  const r503 = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: 'session_kill_1' });
  process.env.WIDGET_OFF_STORES = '';
  const back = await call(h, 'GET', '/api/widget-config', DRIP, undefined);
  ok('kill switch: widget-config says disabled and chat answers 503 for that store only', r.body.disabled === true && r503.status === 503 && back.body.disabled !== true);

  // Holdout
  {
    r = await call(h, 'POST', '/api/holdout-seen', DRIP, { visitorId: 'v_abcdef12', sessionId: 'session_h_1abc', bucket: 5 });
    const off = r.body.active === false && db.holdout_visitors.length === 0;
    process.env.HOLDOUT = '676367158:20:h1';
    const c = await call(h, 'POST', '/api/holdout-seen', DRIP, { visitorId: 'v_abcdef12', sessionId: 'session_h_1abc', bucket: 5 });
    const t = await call(h, 'POST', '/api/holdout-seen', DRIP, { visitorId: 'v_zzzzzz99', sessionId: 'session_h_2abc', bucket: 20 });
    const kept = await call(h, 'POST', '/api/holdout-seen', DRIP, { visitorId: 'v_abcdef12', sessionId: 'session_h_3abc', bucket: 90, prior: { test: 'h1', arm: 'control' } });
    const f = await call(h, 'POST', '/api/holdout-seen', DRIP, { visitorId: 'v_tester01', sessionId: 'session_h_4abc', bucket: 1, forced: true });
    const dup = await call(h, 'POST', '/api/holdout-seen', DRIP, { visitorId: 'v_abcdef12', sessionId: 'session_h_1abc', bucket: 5 });
    const bad = await call(h, 'POST', '/api/holdout-seen', DRIP, { visitorId: 'x', sessionId: 'session_h_1abc', bucket: 5 });
    const other = await call(h, 'POST', '/api/holdout-seen', DEMO, { visitorId: 'v_abcdef12', sessionId: 'session_h_1abc', bucket: 5 });
    const cfgOn = await call(h, 'GET', '/api/widget-config', DRIP, undefined);
    process.env.HOLDOUT = '';
    const cfgOff = await call(h, 'GET', '/api/widget-config', DRIP, undefined);
    ok('holdout: widget-config names the test only while it runs', cfgOn.body.holdout === 'h1' && !('holdout' in cfgOff.body));
    ok('holdout: off without env; bucket < pct = control; arm kept per test; forced testers; one row per visitor+session', off &&
      c.body.arm === 'control' && t.body.arm === 'treatment' && kept.body.arm === 'control' && f.body.arm === 'forced' && dup.body.arm === 'control' &&
      bad.status === 400 && other.body.active === false && db.holdout_visitors.length === 4 && db.holdout_visitors[0].test === 'h1');
  }

  // Chat holdout (unit = shopper who sends a message)
  {
    process.env.CHAT_HOLDOUT = '676367158:50:c1';
    const arms = {};
    for (let i = 0; i < 40 && !(arms.control && arms.treatment); i++) {
      calls.length = 0;
      const sid = 'session_chh_' + i + 'abc';
      const res = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: sid });
      const u = db.conversations.at(-1).usage;
      const a = u.chat_holdout && u.chat_holdout.arm;
      if (a && !arms[a]) arms[a] = { sid, reply: res.body.reply || '', claude: calls.length, mode: u.mode, cart: res.body.cart };
    }
    calls.length = 0;
    const again = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: arms.control.sid });
    const sameArm = db.conversations.at(-1).usage.chat_holdout.arm === 'control' && db.conversations.at(-1).usage.mode === 'holdout';
    const tester = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: arms.control.sid, test: true });
    const forced = db.conversations.at(-1).usage.chat_holdout.arm === 'forced' && !!tester.body.reply;
    const nRows = db.conversations.length;
    await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: 'session_regress_chh1' });
    const regressSkipped = db.conversations.length === nRows;
    const other = await call(h, 'POST', '/api/index', DEMO, { messages: msg, sessionId: arms.control.sid });
    const otherStore = !(db.conversations.at(-1).usage || {}).chat_holdout && !!other.body.reply;
    process.env.CHAT_HOLDOUT = '';
    await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: arms.control.sid });
    const offAgain = !db.conversations.at(-1).usage.chat_holdout;
    ok('chat holdout: control gets the fixed reply without Claude, treatment gets the bot, arm stable per session', arms.control && arms.treatment &&
      arms.control.mode === 'holdout' && arms.control.reply.includes('مو متاح') && arms.control.cart === false &&
      arms.treatment.mode !== 'holdout' && !!arms.treatment.reply && sameArm);
    ok('chat holdout: testers forced, regression not logged, other stores and env off untouched', forced && regressSkipped && otherStore && offAgain);
  }

  // Test mode (Nalo before opening to everyone)
  process.env.WIDGET_TEST_ONLY_STORES = '676367158';
  r = await call(h, 'GET', '/api/widget-config', DRIP, undefined);
  const tPublic = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: 'session_tm_1' });
  const tTester = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: 'session_tm_2', test: true });
  const tRegress = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: 'session_regress_tm' });
  process.env.WIDGET_TEST_ONLY_STORES = '';
  ok('test mode: config flags test_only; chat answers testers and regression only', r.body.test_only === true && tPublic.status === 503 && tTester.status === 200 && tRegress.status === 200);

  {
    const { sanitize } = require(require('path').dirname(process.argv[2]) + '/../lib/perfume-enrich');
    const a = sanitize({ line: 'أودوموازيل فلورال', line_en: 'Ange ou Démon Le Secret Elixir — wait, this is Eau Demoiselle Florale', confidence: 'high', notes: { top: ['برغموت'], heart: [], base: [] } });
    const b = sanitize({ line: 'بلاك اوركيد', line_en: 'Black Orchid', brand_en: 'Tom Ford', confidence: 'high', notes: { top: ['كمأة'], heart: ['أوركيد'], base: ['باتشولي'] } });
    ok('enrich sanitize: a name with self-correction is dropped and confidence goes low; clean names kept', !('line_en' in a) && a.line === 'أودوموازيل فلورال' && a.confidence === 'low' &&
      b.line_en === 'Black Orchid' && b.confidence === 'high' && b.notes.heart[0] === 'أوركيد');
  }
  global.fakeClaude = null;
  process.env.TOOLS_STORES = ''; global.fakeClaude = null;
  global.fakeClaude = async () => ({ usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'مش متوفر دلوقتي، ليه كده؟ أقرب شي ليه البديل\nCHOICES: [عايز بديل]' }] });
  r = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: 'session_regress_dialect' });
  ok('enforceSaudi fixes Egyptian words, keeps Hijazi "ليه" (to it), first person in CHOICES', r.body.reply === 'مو متوفر الحين، ليش كذا؟ أقرب شي ليه البديل\nCHOICES: [أبغى بديل]');
  global.fakeClaude = async () => ({ usage: {}, stop_reason: 'end_turn', content: [{ type: 'text', text: 'تفضل 🙂\n\n---\n\n🚫 **ممنوع أقول "نسخة"** عن أي عطر\n\nCHOICES: [أضيف للسلة] [أكملت الطلب ✅] [أبغى خيار ثاني]' }] });
  r = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: 'session_regress_clean' });
  ok('reply cleanup: cart/checkout chips and leaked rule lines removed', r.body.reply === 'تفضل 🙂\n\nCHOICES: [أبغى خيار ثاني]');
  global.fakeClaude = null;
  r = await call(h, 'POST', '/api/index', DRIP, { messages: msg, sessionId: 'session_regress_tools3' });
  ok('tools off: prompt-catalog mode unchanged', r.status === 200 && r.body.reply.includes('حراز'));
  srv.close();
});
