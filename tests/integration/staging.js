// APP_ENV=staging guard test: with a store whose token is about to expire,
// a product webhook, a logged-in shopper and failing alerts, staging must not
// call Salla or Telegram, and must not write tokens. Run via run.sh.
const https = require('https'); const fs = require('fs'); const Module = require('module');
const db = { stores: [{ salla_store_id: '676367158', store_domain: 'https://driponcoffeesa.com/ar', is_active: true, access_token: 'AT_LIVE',
  refresh_token: 'RT_LIVE', expires_at: new Date(Date.now() + 86400000).toISOString(), salla_app: 'private', updated_at: '2026-01-01T00:00:00Z' }],
  products: [], salla_events: [], store_config: [], conversations: [], session_identities: [], orders: [], alert_state: [], session_context: [] };
const outbound = [];
const srv = https.createServer({ key: fs.readFileSync('k.pem'), cert: fs.readFileSync('c.pem') }, (req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const u = new URL(req.url, 'https://x'); const t = u.pathname.replace('/rest/v1/', '').split('?')[0];
    if (req.method === 'GET') return res.end(JSON.stringify(db[t] || []));
    const body = b ? JSON.parse(b) : null;
    if (req.method === 'POST' && db[t]) for (const item of (Array.isArray(body) ? body : [body])) {
      const ex = t === 'stores' && db.stores.find(r => r.salla_store_id === item.salla_store_id);
      if (ex) Object.assign(ex, item); else db[t].push(item);
    }
    if (req.method === 'PATCH' && t === 'stores') db.stores.forEach(r => Object.assign(r, body));
    res.statusCode = req.method === 'POST' ? 201 : 204; res.end();
  });
});
const realReq = https.request;
https.request = function(opts, cb) {
  if (opts.hostname !== 'localhost') { outbound.push(opts.hostname); throw new Error('outbound ' + opts.hostname); }
  return realReq.apply(this, arguments);
};
global.fetch = async (url) => { outbound.push(String(url)); throw new Error('outbound fetch ' + url); };
const origResolve = Module._resolveFilename;
Module._resolveFilename = function(r, ...a) { return r === '@anthropic-ai/sdk' ? '/fake-anthropic' : origResolve.call(this, r, ...a); };
require.cache['/fake-anthropic'] = { id: '/fake-anthropic', filename: '/fake-anthropic', loaded: true,
  exports: class { constructor() { this.messages = { create: async () => ({ usage: {}, content: [{ type: 'text', text: 'هلا' }] }) }; } } };
function call(h, method, url, headers, body) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; },
      json(o) { resolve({ status: this.statusCode, body: o }); }, send(o) { resolve({ status: this.statusCode, body: o }); }, redirect() {},
      write() {}, end() { resolve({ status: this.statusCode }); } };
    h({ method, url, headers, body }, res);
  });
}
srv.listen(8444, async () => {
  Object.assign(process.env, { APP_ENV: 'staging', VERCEL_ENV: 'preview', SUPABASE_URL: 'https://localhost:8444', SUPABASE_KEY: 'test',
    SALLA_PRIVATE_WEBHOOK_SECRET: 'privatesecret', SALLA_PRIVATE_CLIENT_ID: 'id', SALLA_PRIVATE_CLIENT_SECRET: 'secret',
    TELEGRAM_BOT_TOKEN: 'tg', TELEGRAM_CHAT_ID: '1' });
  const h = require(process.argv[2]);
  const ok = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + 'staging: ' + name); if (!cond) process.exitCode = 1; };
  let r = await call(h, 'GET', '/api/cron/refresh-tokens', {});
  ok('cron refresh skipped', r.body && r.body.skipped === 'staging');
  r = await call(h, 'GET', '/api/cron/alerts', {});
  ok('cron alerts skipped', r.body && r.body.skipped === 'staging');
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' },
    { event: 'app.store.authorize', merchant: 676367158, data: { access_token: 'AT_STAGING', refresh_token: 'RT_STAGING', expires: 1800000000 } });
  ok('webhook skipped, token untouched', r.body && r.body.skipped === 'staging' && db.stores[0].access_token === 'AT_LIVE' && db.stores[0].refresh_token === 'RT_LIVE');
  r = await call(h, 'POST', '/api/salla/webhook', { authorization: 'Bearer privatesecret' }, { event: 'product.updated', merchant: 676367158, data: { id: 1, name: 'x' } });
  ok('product webhook skipped', r.body && r.body.skipped === 'staging' && db.products.length === 0);
  r = await call(h, 'POST', '/api/internal/sync', {}, { store: '676367158', page: 1 });
  ok('internal sync skipped', r.body && r.body.skipped === 'staging');
  r = await call(h, 'POST', '/api/identify', { origin: 'https://driponcoffeesa.com' },
    { sessionId: 'session_1_abcdefgh', customerId: '123', customerToken: 'tok_valid_123_xxxxxxxxxxxxxxxxxxxx' });
  ok('identify reached (link saved)', db.session_identities.length === 1);
  ok('identify does not verify with Salla', !db.session_identities.some(x => x.verified_at));
  r = await call(h, 'POST', '/api/admin/staging-import', {}, { table: 'stores', rows: [{ salla_store_id: '71470216', store_domain: 'https://naloksa.com', is_active: true, access_token: 'LEAK', refresh_token: 'LEAK' }] });
  const nalo = db.stores.find(s => s.salla_store_id === '71470216');
  ok('staging-import strips tokens', r.status === 200 && nalo && nalo.access_token === '' && nalo.refresh_token === null);
  r = await call(h, 'POST', '/api/admin/staging-import', {}, { table: 'conversations', rows: [{ x: 1 }] });
  ok('staging-import refuses other tables', r.status === 400);
  await new Promise(res => setTimeout(res, 300));
  ok('no outbound call to Salla/Telegram (' + outbound.join(',') + ')', !outbound.some(x => /salla|telegram/i.test(x)));
  srv.close(); setTimeout(() => process.exit(), 50);
});
