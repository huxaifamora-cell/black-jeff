import test from 'node:test';
import assert from 'node:assert/strict';
import { CTraderLink, AUTH_URL, TOKEN_URL, matchSymbols } from '../server/ctraderlink.js';
import { CtSession, PT } from '../server/ctraderws.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';
import { createHmac } from 'node:crypto';

const quiet = { info() {}, warn() {}, error() {} };
const KEY = 'k'.repeat(40);
const mk = (over = {}) => new CTraderLink({ clientId: 'cid', clientSecret: 'SECRET123', redirect: 'https://x.test/ctrader/callback', key: KEY, ...over });
const tokenFetch = (calls = [], over = {}) => async (u) => {
  calls.push(String(u));
  const q = new URL(u).searchParams;
  if (q.get('grant_type') === 'refresh_token') return { ok: true, status: 200, json: async () => ({ accessToken: 'ACC2', refreshToken: 'REF2', expiresIn: 3600, tokenType: 'bearer' }) };
  return { ok: true, status: 200, json: async () => ({ accessToken: 'ACC1', refreshToken: 'REF1', expiresIn: 3600, tokenType: 'bearer', ...over }) };
};

test('start: the login address has the app, redirect, scope; a new start replaces the old; the nonce is one time', () => {
  const l = mk(), { nonce, authUrl } = l.start(7), u = new URL(authUrl), q = u.searchParams;
  assert.equal(u.origin + u.pathname, AUTH_URL);
  assert.deepEqual([q.get('client_id'), q.get('redirect_uri'), q.get('scope'), q.get('product'), q.get('state')], ['cid', 'https://x.test/ctrader/callback', 'accounts', 'web', nonce]);
  assert.match(nonce, /^[0-9a-f]{32}$/);
  assert.equal(l.authUrlFor(nonce), authUrl); assert.equal(l.authUrlFor('nope'), null); assert.equal(l.authUrlFor(undefined), null);
  const n2 = l.start(7).nonce; assert.equal(l.authUrlFor(nonce), null); assert.ok(l.authUrlFor(n2));
  assert.ok(!authUrl.includes('SECRET123'));                                                    // the app secret never goes to the browser
});

test('enabled needs app id, secret, redirect and a long key', () => {
  assert.equal(mk().enabled, true);
  for (const o of [{ clientId: '' }, { clientSecret: '' }, { redirect: '' }, { key: 'short' }]) assert.equal(mk(o).enabled, false);
});

test('callback: success stores the encrypted tokens (never plain), the nonce works once, the secret is only sent to cTrader', async () => {
  const calls = [], l = mk({ fetchImpl: tokenFetch(calls) });
  const { nonce } = l.start(7);
  assert.deepEqual(await l.finish({ nonce, code: 'CODE1' }), { ok: true, tgId: 7 });
  const u = new URL(calls[0]); assert.equal(u.origin + u.pathname, TOKEN_URL);
  assert.deepEqual([u.searchParams.get('grant_type'), u.searchParams.get('code'), u.searchParams.get('client_id'), u.searchParams.get('client_secret'), u.searchParams.get('redirect_uri')], ['authorization_code', 'CODE1', 'cid', 'SECRET123', 'https://x.test/ctrader/callback']);
  assert.ok(!JSON.stringify([...l.links.values()]).includes('ACC1'));
  assert.equal(await l.accessToken(7), 'ACC1');
  assert.equal((await l.finish({ nonce, code: 'CODE1' })).ok, false);                           // replay
});

test('callback checks: wrong, missing, unknown, expired nonce, mismatched state, cancel, no code, cTrader refusing', async () => {
  let t = 1000; const l = mk({ now: () => t, fetchImpl: tokenFetch() });
  for (const nonce of [undefined, '', 'nope', 'g'.repeat(32), '0'.repeat(32)]) assert.equal((await l.finish({ nonce, code: 'c' })).ok, false);
  let n = l.start(1).nonce; assert.equal((await l.finish({ nonce: n, state: 'other', code: 'c' })).ok, false);
  n = l.start(1).nonce; assert.equal((await l.finish({ nonce: n, error: 'access_denied', code: 'c' })).ok, false);
  n = l.start(1).nonce; assert.equal((await l.finish({ nonce: n })).ok, false);
  n = l.start(1).nonce; t += 11 * 60 * 1000; assert.equal((await l.finish({ nonce: n, code: 'c' })).ok, false);
  const bad = mk({ fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ errorCode: 'ACCESS_DENIED', description: 'x' }) }) });
  const r = await bad.finish({ nonce: bad.start(2).nonce, code: 'c' }); assert.equal(r.ok, false); assert.match(r.reason, /400 ACCESS_DENIED/);
  const bad2 = mk({ fetchImpl: tokenFetch([], { errorCode: 'BAD' }) }); assert.equal((await bad2.finish({ nonce: bad2.start(2).nonce, code: 'c' })).ok, false);
  const down = mk({ fetchImpl: async () => { throw new Error('boom https://x?client_secret=SECRET123'); } });
  const d = await down.finish({ nonce: down.start(3).nonce, code: 'c' }); assert.equal(d.ok, false); assert.ok(!JSON.stringify(d).includes('SECRET123'));
  assert.equal(l.links.size, 0);
});

test('refresh: an access token about to end is renewed with the refresh token; a refused refresh means linking again; a network error keeps the link', async () => {
  let t = 0; const calls = [];
  const l = mk({ now: () => t, fetchImpl: tokenFetch(calls) });
  await l.finish({ nonce: l.start(5).nonce, code: 'c' });
  t += 3600_000 - 30_000;                                                                       // 30 seconds left
  assert.equal(await l.accessToken(5), 'ACC2');
  assert.equal(new URL(calls.at(-1)).searchParams.get('refresh_token'), 'REF1');
  assert.ok(l.status(5).expiresAt > t + 3000_000);
  t += 3600_000 - 30_000; assert.equal(await l.accessToken(5), 'ACC2');                                          // renewed again, with the new refresh token
  assert.equal(new URL(calls.at(-1)).searchParams.get('refresh_token'), 'REF2');

  const f = mk({ now: () => t, fetchImpl: async (u) => new URL(u).searchParams.get('grant_type') === 'refresh_token' ? { ok: false, status: 400, json: async () => ({ errorCode: 'INVALID_REFRESH_TOKEN' }) } : { ok: true, status: 200, json: async () => ({ accessToken: 'A', refreshToken: 'R', expiresIn: 100 }) } });
  await f.finish({ nonce: f.start(6).nonce, code: 'c' }); t += 100_000;
  assert.equal(await f.accessToken(6), null); assert.equal(f.status(6).linked, false);
  const n = mk({ now: () => t, fetchImpl: async (u) => { if (new URL(u).searchParams.get('grant_type') === 'refresh_token') throw new Error('net'); return { ok: true, status: 200, json: async () => ({ accessToken: 'A', refreshToken: 'R', expiresIn: 100 }) }; } });
  await n.finish({ nonce: n.start(8).nonce, code: 'c' }); t += 100_000;
  assert.equal(await n.accessToken(8), null); assert.equal(n.status(8).linked, true);
});

test('saving: only encrypted tokens are exported; import restores; wrong key, damaged and junk are skipped; the hook fires on changes', async () => {
  const a = mk({ fetchImpl: tokenFetch() }); let n = 0; a.onChange = () => n++;
  await a.finish({ nonce: a.start(11).nonce, code: 'c' }); assert.equal(n, 1);
  const saved = JSON.parse(JSON.stringify(a.exportLinks()));
  assert.ok(!JSON.stringify(saved).includes('ACC1') && !JSON.stringify(saved).includes('REF1'));
  const b = mk(); assert.equal(b.importLinks(saved), 1); assert.equal(await b.accessToken(11), 'ACC1');
  assert.equal(mk({ key: 'q'.repeat(40) }).importLinks(saved), 0);
  assert.equal(b.importLinks({ x: saved[11], 5: { enc: 'AAAA' }, 6: null }), 0); assert.equal(mk({ key: '' }).importLinks(saved), 0);
  a.unlink(11); assert.equal(n, 2); assert.equal(a.unlink(11), false); assert.equal(n, 2);
});

// A pretend cTrader Open API (JSON): one live account and one demo account, each with an open position.
function fakeCt(opts = {}) {
  const log = { urls: [], requests: [] };
  class WS {
    constructor(url) { log.urls.push(url); this.env = url.includes('live.') ? 'live' : 'demo'; setTimeout(() => this.onopen && this.onopen(), 0); }
    reply(m, payloadType, payload) { setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ clientMsgId: m.clientMsgId, payloadType, payload }) }), 0); }
    send(raw) {
      const m = JSON.parse(raw); if (m.payloadType === 51) return; log.requests.push({ env: this.env, payloadType: m.payloadType, payload: m.payload });
      const p = m.payload || {};
      if (m.payloadType === PT.APP_AUTH_REQ) return opts.badApp ? this.reply(m, PT.ERROR_RES, { errorCode: 'CH_CLIENT_AUTH_FAILURE', description: 'bad secret' }) : this.reply(m, PT.APP_AUTH_RES, {});
      if (m.payloadType === PT.ACCOUNTS_BY_TOKEN_REQ) return this.reply(m, PT.ACCOUNTS_BY_TOKEN_RES, { accessToken: p.accessToken, permissionScope: 'SCOPE_VIEW',
        ctidTraderAccount: [{ ctidTraderAccountId: 111, isLive: true, traderLogin: 5001, brokerTitleShort: 'Deriv' }, { ctidTraderAccountId: 222, isLive: false, traderLogin: 9001, brokerTitleShort: 'Deriv' }] });
      if (m.payloadType === PT.ACCOUNT_AUTH_REQ) return opts.denyAccount === p.ctidTraderAccountId ? this.reply(m, PT.ERROR_RES, { errorCode: 'CANT_ROUTE_REQUEST', description: 'no' }) : this.reply(m, PT.ACCOUNT_AUTH_RES, { ctidTraderAccountId: p.ctidTraderAccountId });
      if (m.payloadType === PT.TRADER_REQ) return this.reply(m, PT.TRADER_RES, { ctidTraderAccountId: p.ctidTraderAccountId, trader: { balance: p.ctidTraderAccountId === 111 ? 123456 : 1000000, moneyDigits: 2, accountType: 'HEDGED', leverageInCents: 50000, brokerName: 'Deriv', accessToken: 'LEAK' } });
      if (m.payloadType === PT.SYMBOLS_REQ) return this.reply(m, PT.SYMBOLS_RES, { symbol: [{ symbolId: 1, symbolName: 'EURUSD' }, { symbolId: 2, symbolName: 'XAUUSD' }] });
      if (m.payloadType === PT.RECONCILE_REQ) return this.reply(m, PT.RECONCILE_RES, { position: p.ctidTraderAccountId === 111 ? [{ positionId: 77, price: 1.0845, stopLoss: 1.08, takeProfit: 1.09, tradeData: { symbolId: 1, volume: 100000, tradeSide: 'BUY', openTimestamp: 1700000000000 } }] : [] });
      this.reply(m, PT.ERROR_RES, { errorCode: 'INVALID_REQUEST', description: 'unknown' });
    }
    close() { this.onclose && this.onclose(); }
  }
  return { WS, log };
}
const linked = async (fake, over = {}) => {
  const l = mk({ fetchImpl: tokenFetch(), wsImpl: fake.WS, ...over });
  await l.finish({ nonce: l.start(5).nonce, code: 'c' }); return l;
};

test('report: lists live and demo accounts, balances, open positions with names; read-only calls only; secrets stay out', async () => {
  const fake = fakeCt(), l = await linked(fake);
  const r = await l.report(5);
  assert.deepEqual(fake.log.urls, ['wss://live.ctraderapi.com:5036', 'wss://demo.ctraderapi.com:5036']);        // the two environments are separate connections
  assert.deepEqual(r.steps.filter((s) => !s.ok), []);
  assert.deepEqual(r.accounts.map((a) => [a.id, a.live, a.balance]), [[111, true, 1234.56], [222, false, 10000]]);
  assert.deepEqual(r.accounts[0].positions, [{ positionId: 77, symbol: 'EURUSD', side: 'BUY', volume: 100000, price: 1.0845, stopLoss: 1.08, takeProfit: 1.09, openTimestamp: 1700000000000 }]);
  assert.deepEqual(r.accounts[1].positions, []); assert.ok(r.accounts[0].positionFields.includes('tradeData'));
  assert.equal(r.permissionScope, 'SCOPE_VIEW');
  const types = new Set(fake.log.requests.map((q) => q.payloadType));
  assert.deepEqual([...types].sort(), [PT.APP_AUTH_REQ, PT.ACCOUNT_AUTH_REQ, PT.SYMBOLS_REQ, PT.TRADER_REQ, PT.RECONCILE_REQ, PT.ACCOUNTS_BY_TOKEN_REQ].sort());   // never an order
  assert.ok(!types.has(PT.NEW_ORDER_REQ));
  assert.deepEqual(fake.log.requests.find((q) => q.payloadType === PT.APP_AUTH_REQ).payload, { clientId: 'cid', clientSecret: 'SECRET123' });
  assert.ok(!JSON.stringify(r).includes('LEAK') && !JSON.stringify(r).includes('ACC1') && !JSON.stringify(r).includes('SECRET123'));
  const n = fake.log.requests.length; await l.report(5); assert.equal(fake.log.requests.length, n);                      // cached for 10 seconds
});

test('report: a refused app login or account login is shown, not hidden; not linked is plain', async () => {
  const bad = await linked(fakeCt({ badApp: true })); const r = await bad.report(5);
  assert.ok(r.steps.some((s) => !s.ok && /CH_CLIENT_AUTH_FAILURE/.test(s.detail))); assert.deepEqual(r.accounts, []);
  const denied = await linked(fakeCt({ denyAccount: 111 })); const d = await denied.report(5);
  assert.ok(d.steps.some((s) => !s.ok && /CANT_ROUTE_REQUEST/.test(s.detail))); assert.equal(d.accounts.find((a) => a.id === 222).balance, 10000);
  assert.deepEqual(await mk().report(9), { linked: false });
});

test('CtSession: matches replies by clientMsgId, sends heartbeats, passes events on, times out, rejects on close', async () => {
  const sent = [], events = [];
  class W { constructor() { setTimeout(() => this.onopen(), 0); } send(m) { const d = JSON.parse(m); sent.push(d); if (d.clientMsgId) setTimeout(() => this.onmessage({ data: JSON.stringify({ clientMsgId: d.clientMsgId, payloadType: d.payloadType + 1, payload: { ok: 1 } }) }), 0); } close() { this.onclose && this.onclose(); } }
  const s = new CtSession(W, 'wss://x', { heartbeatMs: 10, onEvent: (d) => events.push(d) }); await s.connect();
  const r = await s.ask(2100, { a: 1 }); assert.deepEqual([r.payloadType, r.payload.ok], [2101, 1]);
  s.ws.onmessage({ data: JSON.stringify({ payloadType: 2126, payload: { x: 1 } }) }); s.ws.onmessage({ data: JSON.stringify({ payloadType: 51 }) });
  assert.deepEqual(events.map((e) => e.payloadType), [2126]);
  await new Promise((x) => setTimeout(x, 40)); assert.ok(sent.some((d) => d.payloadType === 51));
  class Q { constructor() { setTimeout(() => this.onopen(), 0); } send() {} close() { this.onclose && this.onclose(); } }
  const q = new CtSession(Q, 'wss://x'); await q.connect(); await assert.rejects(q.ask(2100, {}, 20), /no answer in time/);
  const slow = q.ask(2100, {}, 5000); q.close(); await assert.rejects(slow, /connection closed/); await assert.rejects(q.ask(2100, {}), /connection closed/);
});

// ---- the routes
const TOKEN = '123456:TEST';
const login = (id) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: 'T' }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex'));
  return p.toString();
};
test('routes: start needs a login; go sets the cookie and sends the browser to cTrader; callback needs that cookie; unlink; page served', async () => {
  const fake = fakeCt(), ct = mk({ fetchImpl: tokenFetch(), wsImpl: fake.WS });
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1' };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, ctrader: ct, bot: { send() {}, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const api = (path, id, method = 'GET') => fetch(base + path, { method, headers: { 'x-telegram-init-data': login(id) } });
  try {
    assert.equal((await fetch(`${base}/api/ctrader/start`)).status, 401);
    const { url } = await (await api('/api/ctrader/start', 5)).json();
    assert.match(url, /^https:\/\/x\.test\/ctrader\/go\?n=[0-9a-f]{32}$/);
    const nonce = new URL(url).searchParams.get('n');
    const go = await fetch(`${base}/ctrader/go?n=${nonce}`, { redirect: 'manual' });
    assert.equal(go.status, 302); assert.ok(go.headers.get('location').startsWith(AUTH_URL)); assert.match(go.headers.get('set-cookie'), new RegExp(`ctl=${nonce}; HttpOnly; Secure; SameSite=Lax; Path=/ctrader`));
    assert.equal((await fetch(`${base}/ctrader/go?n=${'0'.repeat(32)}`, { redirect: 'manual' })).status, 400);
    const noCookie = await fetch(`${base}/ctrader/callback?code=c&state=${nonce}`); assert.equal(noCookie.status, 400); assert.equal(ct.status(5).linked, false);   // a different browser cannot finish it
    const cb = await fetch(`${base}/ctrader/callback?code=c&state=${nonce}`, { headers: { cookie: `ctl=${nonce}` } });
    assert.equal(cb.status, 200); assert.match(await cb.text(), /cTrader linked/); assert.equal(cb.headers.get('cache-control'), 'no-store'); assert.match(cb.headers.get('set-cookie'), /Max-Age=0/);
    assert.equal((await fetch(`${base}/ctrader/callback?code=c&state=${nonce}`, { headers: { cookie: `ctl=${nonce}` } })).status, 400);        // replay
    const acc = await (await api('/api/ctrader/accounts', 5)).json(); assert.equal(acc.linked, true); assert.equal(acc.accounts.length, 2);
    assert.deepEqual(await (await api('/api/ctrader/accounts', 6)).json(), { linked: false });
    assert.equal((await (await api('/api/ctrader/unlink', 5, 'POST')).json()).ok, true); assert.equal(ct.status(5).linked, false);
    assert.equal((await fetch(`${base}/static/ctrader-test.html`)).status, 200);
  } finally { await app.stop(); }
});
test('routes: linking off when not configured', async () => {
  const cfg = { botToken: '', webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: false, pollSeconds: 60, derivUrls: [], derivAppId: '1' };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  try {
    assert.equal((await fetch(`${base}/api/ctrader/start`)).status, 503);
    assert.deepEqual(await (await fetch(`${base}/api/ctrader/accounts`)).json(), { enabled: false });
    assert.equal((await fetch(`${base}/ctrader/callback?code=c`)).status, 503); assert.equal((await fetch(`${base}/ctrader/go?n=x`, { redirect: 'manual' })).status, 400);
  } finally { await app.stop(); }
});

// ---- the watch test: a pretend cTrader that pushes execution events after the account login, like the real one does when the person trades
function fakeCtWatch({ hasLive = false } = {}) {
  const log = { urls: [], requests: [] }; let open = 0;
  class WS {
    constructor(url) { log.urls.push(url); this.env = url.includes('live.') ? 'live' : 'demo'; setTimeout(() => this.onopen && this.onopen(), 0); }
    reply(m, payloadType, payload) { setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ clientMsgId: m.clientMsgId, payloadType, payload }) }), 0); }
    push(payloadType, payload) { this.onmessage && this.onmessage({ data: JSON.stringify({ payloadType, payload }) }); }
    send(raw) {
      const m = JSON.parse(raw); if (m.payloadType === 51) return; log.requests.push({ env: this.env, payloadType: m.payloadType });
      const p = m.payload || {};
      if (m.payloadType === PT.APP_AUTH_REQ) return this.reply(m, PT.APP_AUTH_RES, {});
      if (m.payloadType === PT.ACCOUNTS_BY_TOKEN_REQ) return this.reply(m, PT.ACCOUNTS_BY_TOKEN_RES, { permissionScope: 'SCOPE_VIEW',
        ctidTraderAccount: [{ ctidTraderAccountId: 222, isLive: false, traderLogin: 9001, brokerTitleShort: 'Deriv' }, ...(hasLive ? [{ ctidTraderAccountId: 111, isLive: true, traderLogin: 5001, brokerTitleShort: 'Deriv' }] : [])] });
      if (m.payloadType === PT.ACCOUNT_AUTH_REQ) {
        this.reply(m, PT.ACCOUNT_AUTH_RES, {});
        setTimeout(() => { open = 1; this.push(PT.EXECUTION_EVENT, { executionType: 'ORDER_FILLED', position: { positionId: 9, price: 1.1, stopLoss: 1.09, takeProfit: 1.12, positionStatus: 'POSITION_STATUS_OPEN', tradeData: { symbolId: 1, volume: 100000, tradeSide: 'BUY' } }, deal: { dealId: 5, access_token: 'LEAK' }, order: { orderId: 4 } }); }, 60);
        setTimeout(() => this.push(2132, { errorCode: 'X', description: 'noise' }), 80);
        return;
      }
      if (m.payloadType === PT.SYMBOLS_REQ) return this.reply(m, PT.SYMBOLS_RES, { symbol: [{ symbolId: 1, symbolName: 'EURUSD' }] });
      if (m.payloadType === PT.RECONCILE_REQ) return this.reply(m, PT.RECONCILE_RES, { position: open ? [{ positionId: 9 }] : [] });
      this.reply(m, PT.ERROR_RES, { errorCode: 'INVALID_REQUEST', description: 'unknown' });
    }
    close() { this.onclose && this.onclose(); }
  }
  return { WS, log };
}

test('watch: records the trade events pushed while listening (symbol names, side, volume, stop loss), counts positions before and after, read-only', async () => {
  const fake = fakeCtWatch(), l = await linked(fake);
  const r = await l.watch(5, { env: 'demo', ms: 250 });
  assert.deepEqual(r.steps.filter((s) => !s.ok), []);
  assert.deepEqual(fake.log.urls, ['wss://demo.ctraderapi.com:5036']);                           // only the demo connection
  assert.deepEqual(r.positions, { before: 0, after: 1 });
  assert.equal(r.readOnly, true);
  assert.equal(r.executions.length, 1);
  assert.deepEqual([r.executions[0].executionType, r.executions[0].symbol, r.executions[0].side, r.executions[0].volume, r.executions[0].price, r.executions[0].stopLoss, r.executions[0].takeProfit, r.executions[0].positionId, r.executions[0].hasDeal],
    ['ORDER_FILLED', 'EURUSD', 'BUY', 100000, 1.1, 1.09, 1.12, 9, true]);
  assert.deepEqual(r.timeline.map((t) => t.type), ['execution event', 'order error event']);
  assert.equal(r.events['execution event'].count, 1); assert.ok(r.events['execution event'].samples[0].fields.includes('position'));
  const types = new Set(fake.log.requests.map((q) => q.payloadType));
  assert.ok(!types.has(PT.NEW_ORDER_REQ));                                                         // listening only: never an order
  assert.ok(!JSON.stringify(r).includes('LEAK') && !JSON.stringify(r).includes('ACC1') && !JSON.stringify(r).includes('SECRET123'));
});

test('watch: a login with no live account, or no login at all, says so plainly and does not connect further', async () => {
  const fake = fakeCtWatch(), l = await linked(fake);
  const r = await l.watch(5, { env: 'live', ms: 50 });
  assert.equal(r.steps.at(-1).ok, false); assert.match(r.steps.at(-1).detail, /no live account/);
  assert.equal(fake.log.requests.some((q) => q.payloadType === PT.ACCOUNT_AUTH_REQ), false);
  const none = await mk().watch(9, { ms: 10 }); assert.equal(none.steps[0].ok, false); assert.match(none.steps[0].detail, /Not linked/);
  const live = fakeCtWatch({ hasLive: true }), l2 = await linked(live);
  const r2 = await l2.watch(5, { env: 'live', ms: 100 }); assert.deepEqual(live.log.urls, ['wss://live.ctraderapi.com:5036']); assert.deepEqual(r2.steps.filter((s) => !s.ok), []);
});

test('routes: watch needs a login and a linked account, runs one at a time, and waits between runs', async () => {
  const fake = fakeCtWatch(), ct = await linked(fake);
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1' };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, ctrader: ct, bot: { send() {}, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const post = (id, body) => fetch(`${base}/api/ctrader/watch`, { method: 'POST', headers: { 'x-telegram-init-data': login(id), 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  try {
    assert.equal((await fetch(`${base}/api/ctrader/watch`, { method: 'POST' })).status, 401);
    assert.equal((await post(99)).status, 400);                                                  // not linked
    const w = post(5, { env: 'demo', seconds: 1 });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await post(5)).status, 429);                                                   // one at a time
    const ok = await w; assert.equal(ok.status, 200); const body = await ok.json(); assert.equal(body.executions.length, 1); assert.equal(body.env, 'demo');
    const again = await post(5); assert.equal(again.status, 429); assert.match((await again.json()).error, /Wait \d+ seconds/);
  } finally { await app.stop(); }
});

// ---- the demo order test, against a pretend cTrader. `o` switches behaviours: scope, noDemo, minVolume, rejectOrder, noFill, closeFailures, sltpError.
function fakeCtOrder(o = {}) {
  const log = { urls: [], requests: [] }; let bal = 1000000, pos = null, closeFailures = o.closeFailures || 0;
  class WS {
    constructor(url) { log.urls.push(url); setTimeout(() => this.onopen && this.onopen(), 0); }
    reply(m, payloadType, payload) { setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ clientMsgId: m.clientMsgId, payloadType, payload }) }), 0); }
    push(payload, ms) { setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ payloadType: PT.EXECUTION_EVENT, payload }) }), ms); }
    send(raw) {
      const m = JSON.parse(raw); if (m.payloadType === 51) return; const p = m.payload || {}; log.requests.push({ payloadType: m.payloadType, payload: p });
      switch (m.payloadType) {
        case PT.APP_AUTH_REQ: return this.reply(m, PT.APP_AUTH_RES, {});
        case PT.ACCOUNTS_BY_TOKEN_REQ: return this.reply(m, PT.ACCOUNTS_BY_TOKEN_RES, { permissionScope: o.scope === undefined ? 'SCOPE_TRADE' : o.scope,
          ctidTraderAccount: [{ ctidTraderAccountId: 111, isLive: true, traderLogin: 5001, brokerTitleShort: 'Deriv' }, ...(o.noDemo ? [] : [{ ctidTraderAccountId: 222, isLive: false, traderLogin: 9001, brokerTitleShort: 'Deriv' }])] });
        case PT.ACCOUNT_AUTH_REQ: return this.reply(m, PT.ACCOUNT_AUTH_RES, { ctidTraderAccountId: p.ctidTraderAccountId });
        case PT.TRADER_REQ: return this.reply(m, PT.TRADER_RES, { trader: { balance: bal, moneyDigits: 2 } });
        case PT.SYMBOLS_REQ: return this.reply(m, PT.SYMBOLS_RES, { symbol: [{ symbolId: 7, symbolName: 'XAUUSD', description: 'Gold vs US Dollar', symbolCategoryId: 21 }, { symbolId: 1, symbolName: 'EURUSD', description: 'Euro vs US Dollar', symbolCategoryId: 20 },
          { symbolId: 301, symbolName: 'Volatility 75 Index', description: 'Volatility 75 Index' }, { symbolId: 302, symbolName: 'Volatility 75 (1s) Index', description: 'Synthetic 1 second' }, { symbolId: 303, symbolName: 'VOL10', description: 'Volatility 10 Index', symbolCategoryId: 30 }] });
        case PT.ASSET_CLASS_LIST_REQ: return this.reply(m, PT.ASSET_CLASS_LIST_RES, { assetClass: [{ id: 1, name: 'Forex' }, { id: 2, name: 'Metals' }, { id: 3, name: 'Synthetic' }] });
        case PT.SYMBOL_CATEGORY_REQ: return this.reply(m, PT.SYMBOL_CATEGORY_RES, { symbolCategory: [{ id: 20, assetClassId: 1, name: 'Majors' }, { id: 21, assetClassId: 2, name: 'Gold' }, { id: 30, assetClassId: 3, name: 'Volatility' }] });
        case PT.SYMBOL_BY_ID_REQ: return this.reply(m, PT.SYMBOL_BY_ID_RES, { symbol: [{ symbolId: p.symbolId[0], digits: 5, minVolume: o.minVolume ?? 100000, stepVolume: 100000, maxVolume: 10000000, lotSize: 10000000 }] });
        case PT.NEW_ORDER_REQ:
          if (o.rejectOrder) return this.reply(m, PT.ERROR_RES, { errorCode: 'TRADING_BAD_VOLUME', description: 'no' });
          if (o.marketClosed) return this.reply(m, PT.ERROR_RES, { errorCode: 'MARKET_CLOSED', description: 'The market is closed' });
          pos = { positionId: 900, volume: p.volume };
          this.reply(m, PT.EXECUTION_EVENT, { executionType: 2, position: { positionId: 900, positionStatus: 3, tradeData: { symbolId: p.symbolId, volume: 0, tradeSide: p.tradeSide } }, order: { orderId: 5, closingOrder: false } });
          if (!o.noFill) this.push({ executionType: 3, position: { positionId: 900, price: 1.1, positionStatus: 1, tradeData: { symbolId: p.symbolId, volume: p.volume, tradeSide: p.tradeSide } }, order: { orderId: 5, closingOrder: false }, deal: { dealId: 8 } }, 5);
          return;
        case PT.AMEND_POSITION_SLTP_REQ:
          return o.sltpError ? this.reply(m, PT.ERROR_RES, { errorCode: 'POSITION_NOT_FOUND', description: 'x' }) : this.reply(m, PT.EXECUTION_EVENT, { executionType: 4, position: { positionId: p.positionId, stopLoss: p.stopLoss, takeProfit: p.takeProfit, positionStatus: 1, tradeData: { symbolId: 1, volume: pos.volume, tradeSide: 1 } } });
        case PT.CLOSE_POSITION_REQ:
          if (closeFailures > 0) { closeFailures--; return this.reply(m, PT.ERROR_RES, { errorCode: 'TRADING_BAD_STOPS', description: 'later' }); }
          bal -= 170; pos = null;
          this.reply(m, PT.EXECUTION_EVENT, { executionType: 2, position: { positionId: p.positionId, positionStatus: 1, tradeData: { symbolId: 1, volume: p.volume, tradeSide: 1 } }, order: { orderId: 6, closingOrder: true } });
          return this.push({ executionType: 3, position: { positionId: p.positionId, price: 1.1001, positionStatus: 2, tradeData: { symbolId: 1, volume: p.volume, tradeSide: 1 } }, order: { orderId: 6, closingOrder: true },
            deal: { dealId: 9, closePositionDetail: { grossProfit: -150, swap: 0, commission: -20, moneyDigits: 2 } } }, 5);
        default: return this.reply(m, PT.ERROR_RES, { errorCode: 'INVALID_REQUEST', description: 'unknown' });
      }
    }
    close() { this.onclose && this.onclose(); }
  }
  return { WS, log, types: () => log.requests.map((r) => r.payloadType), of: (t) => log.requests.filter((r) => r.payloadType === t) };
}

test('order test: opens the smallest size on the DEMO account, sets stop loss and take profit afterwards, closes, reports the money result', async () => {
  const fake = fakeCtOrder(), l = await linked(fake);
  const r = await l.orderTest(5, { settleMs: 400 });
  assert.deepEqual(r.steps.filter((s) => !s.ok), []);
  assert.deepEqual(fake.log.urls, ['wss://demo.ctraderapi.com:5036']);                              // the demo connection only, never live
  assert.deepEqual(fake.of(PT.ACCOUNT_AUTH_REQ).map((q) => q.payload.ctidTraderAccountId), [222]);  // the demo account, never the live one (111)
  const order = fake.of(PT.NEW_ORDER_REQ); assert.equal(order.length, 1);
  assert.deepEqual([order[0].payload.symbolId, order[0].payload.orderType, order[0].payload.tradeSide, order[0].payload.volume], [1, 1, 1, 100000]);   // EURUSD, MARKET, BUY, the minimum
  assert.equal('stopLoss' in order[0].payload || 'takeProfit' in order[0].payload, false);           // a market order carries no absolute SL/TP
  const am = fake.of(PT.AMEND_POSITION_SLTP_REQ)[0].payload; assert.equal(am.positionId, 900); assert.ok(am.stopLoss < 1.1 && am.takeProfit > 1.1);
  assert.deepEqual(fake.of(PT.CLOSE_POSITION_REQ).map((q) => [q.payload.positionId, q.payload.volume]), [[900, 100000]]);
  assert.ok(fake.types().indexOf(PT.NEW_ORDER_REQ) < fake.types().indexOf(PT.AMEND_POSITION_SLTP_REQ) && fake.types().indexOf(PT.AMEND_POSITION_SLTP_REQ) < fake.types().indexOf(PT.CLOSE_POSITION_REQ));
  assert.deepEqual([r.balance.before, r.balance.after, r.balance.change], [10000, 9998.3, -1.7]);
  const closing = r.executions.find((x) => x.closingOrder && x.executionName === 'ORDER_FILLED'); assert.equal(closing.statusName, 'CLOSED'); assert.equal(closing.netProfit, -1.7);
  assert.equal(r.symbol.name, 'EURUSD'); assert.equal(r.symbol.minVolume, 100000);
  assert.ok(r.events['execution event'].count >= 4);
  assert.ok(!JSON.stringify(r).includes('ACC1') && !JSON.stringify(r).includes('SECRET123'));
});

test('order test: a read-only login is refused before anything is sent', async () => {
  for (const scope of ['SCOPE_VIEW', 0, '0']) {
    const fake = fakeCtOrder({ scope }), l = await linked(fake);
    const r = await l.orderTest(5, { settleMs: 100 });
    const last = r.steps.at(-1); assert.equal(last.ok, false); assert.match(last.detail, /CTRADER_SCOPE=trading/);
    assert.equal(fake.of(PT.NEW_ORDER_REQ).length + fake.of(PT.ACCOUNT_AUTH_REQ).length, 0);
  }
});

test('order test: a login with no demo account never trades the live one', async () => {
  const fake = fakeCtOrder({ noDemo: true }), l = await linked(fake);
  const r = await l.orderTest(5, { settleMs: 100 });
  assert.match(r.steps.at(-1).detail, /no demo account/); assert.equal(fake.of(PT.ACCOUNT_AUTH_REQ).length, 0); assert.equal(fake.of(PT.NEW_ORDER_REQ).length, 0);
  assert.equal((await mk().orderTest(9, { settleMs: 10 })).steps[0].ok, false);
});

test('order test: the symbol\'s own smallest size is always used, however large it is (no extra cap); an unusable minimum is refused', async () => {
  const big = fakeCtOrder({ minVolume: 600000 }), l = await linked(big);
  const r = await l.orderTest(5, { settleMs: 400 });
  assert.deepEqual(r.steps.filter((x) => !x.ok), []);
  assert.equal(big.of(PT.NEW_ORDER_REQ)[0].payload.volume, 600000); assert.equal(big.of(PT.CLOSE_POSITION_REQ)[0].payload.volume, 600000);
  assert.deepEqual(big.log.urls, ['wss://demo.ctraderapi.com:5036']); assert.deepEqual(big.of(PT.ACCOUNT_AUTH_REQ).map((q) => q.payload.ctidTraderAccountId), [222]);   // still demo only
  for (const minVolume of [0, -5, 'abc']) {
    const f = fakeCtOrder({ minVolume }), l2 = await linked(f);
    const x = await l2.orderTest(5, { settleMs: 100 });
    assert.equal(x.steps.at(-1).ok, false); assert.match(x.steps.at(-1).detail, /no usable minimum/); assert.equal(f.of(PT.NEW_ORDER_REQ).length, 0);
  }
});

test('order test: a rejected order is reported and nothing is closed because nothing opened', async () => {
  const fake = fakeCtOrder({ rejectOrder: true }), l = await linked(fake);
  const r = await l.orderTest(5, { settleMs: 100 });
  assert.match(r.steps.at(-1).detail, /TRADING_BAD_VOLUME/); assert.equal(fake.of(PT.CLOSE_POSITION_REQ).length, 0);
});

test('order test: if no fill is seen, the position opened by the order is still closed in a last try', async () => {
  const fake = fakeCtOrder({ noFill: true }), l = await linked(fake);
  const r = await l.orderTest(5, { settleMs: 150 });
  assert.ok(r.steps.some((s) => s.name === 'order filled' && !s.ok));
  assert.equal(fake.of(PT.CLOSE_POSITION_REQ).length, 1); assert.equal(fake.of(PT.CLOSE_POSITION_REQ)[0].payload.positionId, 900);
});

test('order test: a failed close is tried again at the end; a refused stop loss does not stop the test', async () => {
  const fake = fakeCtOrder({ closeFailures: 1, sltpError: true }), l = await linked(fake);
  const r = await l.orderTest(5, { settleMs: 150 });
  assert.equal(fake.of(PT.CLOSE_POSITION_REQ).length, 2);
  assert.ok(r.steps.some((s) => s.name === 'set stop loss and take profit on the position' && !s.ok && /POSITION_NOT_FOUND/.test(s.detail)));
  assert.ok(r.steps.some((s) => s.name === 'close (last try)' && s.ok));
});

test('routes: order test needs a login and a linked account, runs one at a time, and waits between runs', async () => {
  const fake = fakeCtOrder(), ct = await linked(fake);
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1', probeSettleMs: 400 };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, ctrader: ct, bot: { send() {}, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const post = (id) => fetch(`${base}/api/ctrader/order-test`, { method: 'POST', headers: { 'x-telegram-init-data': login(id), 'content-type': 'application/json' }, body: '{}' });
  try {
    assert.equal((await fetch(`${base}/api/ctrader/order-test`, { method: 'POST' })).status, 401);
    assert.equal((await post(99)).status, 400);
    const w = post(5); await new Promise((r) => setTimeout(r, 30));
    assert.equal((await post(5)).status, 429);
    const ok = await w; assert.equal(ok.status, 200); assert.equal((await ok.json()).demoOnly, true);
    const again = await post(5); assert.equal(again.status, 429); assert.match((await again.json()).error, /Wait \d+ seconds/);
  } finally { await app.stop(); }
});

test('symbols: typed text picks an exact name first, then names starting with it, containing it, then descriptions; blank means the default forex pairs', () => {
  const list = [{ id: 1, name: 'EURUSD', description: 'Euro vs US Dollar' }, { id: 301, name: 'Volatility 75 Index', description: '' }, { id: 302, name: 'Volatility 75 (1s) Index', description: '' },
    { id: 303, name: 'VOL10', description: 'Volatility 10 Index' }, { id: 304, name: 'Crash 500', description: 'Synthetic crash index' }];
  assert.equal(matchSymbols(list, '').pick.name, 'EURUSD');
  assert.equal(matchSymbols(list, 'volatility 75 index').pick.id, 301);                         // exact, any case
  const m = matchSymbols(list, 'Volatility 75'); assert.equal(m.pick.id, 301); assert.deepEqual(m.others.map((x) => x.id), [302]);   // starts-with, the other is listed
  assert.equal(matchSymbols(list, 'vol10').pick.id, 303);
  assert.equal(matchSymbols(list, 'volatility 10').pick.id, 303);                               // found through its description
  assert.equal(matchSymbols(list, 'crash').pick.id, 304);
  assert.equal(matchSymbols(list, 'nothing like this').pick, null);
  assert.equal(matchSymbols([{ id: 9, name: 'XAUUSD', description: '' }], '').pick, null);      // no default pair on this account
  assert.equal(matchSymbols(list, '   ').pick.name, 'EURUSD');
});

test('order test: a typed symbol (a volatility index) is traded instead of EURUSD, and what else matched is shown', async () => {
  const fake = fakeCtOrder(), l = await linked(fake);
  const r = await l.orderTest(5, { settleMs: 400, symbol: 'Volatility 75' });
  assert.deepEqual(r.steps.filter((x) => !x.ok), []);
  assert.equal(fake.of(PT.NEW_ORDER_REQ)[0].payload.symbolId, 301);
  assert.equal(r.symbol.name, 'Volatility 75 Index'); assert.equal(r.symbol.symbolId, 301);
  const find = r.steps.find((x) => /find the symbol/.test(x.name)); assert.match(find.detail, /Volatility 75 Index/); assert.match(find.detail, /also matched: Volatility 75 \(1s\) Index/);
  assert.deepEqual(fake.log.urls, ['wss://demo.ctraderapi.com:5036']);                          // still the demo connection only
});

test('order test: a symbol that matches nothing sends nothing and says how to look it up', async () => {
  const fake = fakeCtOrder(), l = await linked(fake);
  const r = await l.orderTest(5, { settleMs: 100, symbol: 'Zzz Nothing' });
  assert.equal(r.steps.at(-1).ok, false); assert.match(r.steps.at(-1).detail, /Search symbols/); assert.equal(fake.of(PT.NEW_ORDER_REQ).length, 0);
});

test('order test: a closed market (the weekend) is reported plainly and nothing is left open', async () => {
  const fake = fakeCtOrder({ marketClosed: true }), l = await linked(fake);
  const r = await l.orderTest(5, { settleMs: 100 });
  assert.match(r.steps.at(-1).detail, /MARKET_CLOSED/); assert.equal(fake.of(PT.CLOSE_POSITION_REQ).length, 0);
});

test('symbol search: read-only, demo account only, filters by name or description, and shows the total', async () => {
  const fake = fakeCtOrder({ scope: 'SCOPE_VIEW' }), l = await linked(fake);                    // works with the read-only login
  const r = await l.symbols(5, 'volatility');
  assert.deepEqual(r.steps.filter((x) => !x.ok), []);
  assert.deepEqual(r.matches.map((m) => m.name).sort(), ['VOL10', 'Volatility 75 (1s) Index', 'Volatility 75 Index']); assert.equal(r.total, 5);
  assert.equal((await l.symbols(5, '')).matches.length, 5);
  assert.deepEqual(fake.log.urls, ['wss://demo.ctraderapi.com:5036', 'wss://demo.ctraderapi.com:5036']);
  assert.deepEqual([...new Set(fake.of(PT.ACCOUNT_AUTH_REQ).map((q) => q.payload.ctidTraderAccountId))], [222]);
  const types = new Set(fake.log.requests.map((q) => q.payloadType)); assert.ok(!types.has(PT.NEW_ORDER_REQ) && !types.has(PT.CLOSE_POSITION_REQ) && !types.has(PT.AMEND_POSITION_SLTP_REQ));
  assert.equal((await mk().symbols(9, 'x')).steps[0].ok, false);
  const none = fakeCtOrder({ noDemo: true }); assert.match((await (await linked(none)).symbols(5, 'x')).steps.at(-1).detail, /no demo account/);
});

test('all symbols: the whole demo list, sorted, read-only, kept for an hour and asked for once at a time', async () => {
  const fake = fakeCtOrder({ scope: 'SCOPE_VIEW' }), l = await linked(fake);
  const [a, b] = await Promise.all([l.allSymbols(5), l.allSymbols(5)]);
  assert.equal(a.ok, true); const names = a.symbols.map((x) => x.name); assert.deepEqual(names, [...names].sort((x, y) => x.localeCompare(y))); assert.ok(names.includes('EURUSD') && names.includes('VOL10'));
  assert.equal(a.symbols.length, 5); assert.deepEqual(b, a);
  const of = (n) => a.symbols.find((x) => x.name === n); assert.deepEqual([of('EURUSD').group, of('EURUSD').sub, of('XAUUSD').group, of('XAUUSD').sub, of('VOL10').group, of('VOL10').sub], ['Forex', 'Majors', 'Metals', 'Gold', 'Synthetic', 'Volatility']);
  assert.deepEqual([of('Volatility 75 Index').group, of('Volatility 75 Index').sub], ['', '']);                  // no category from cTrader: left ungrouped assert.equal(fake.of(PT.SYMBOLS_REQ).length, 1);
  await l.allSymbols(5); assert.equal(fake.of(PT.SYMBOLS_REQ).length, 1);                                    // from the cache
  const types = new Set(fake.log.requests.map((q) => q.payloadType)); assert.ok(!types.has(PT.NEW_ORDER_REQ) && !types.has(PT.CLOSE_POSITION_REQ));
  assert.equal((await mk().allSymbols(9)).ok, false);
});

test('routes: symbol search needs a login and a linked account, is throttled, and the order test takes a symbol', async () => {
  const fake = fakeCtOrder(), ct = await linked(fake);
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1', probeSettleMs: 400 };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, ctrader: ct, bot: { send() {}, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const hdr = (id) => ({ 'x-telegram-init-data': login(id), 'content-type': 'application/json' });
  try {
    assert.equal((await fetch(`${base}/api/ctrader/symbols?q=vol`)).status, 401);
    assert.equal((await fetch(`${base}/api/ctrader/symbols?q=vol`, { headers: hdr(99) })).status, 400);
    const ok = await fetch(`${base}/api/ctrader/symbols?q=volatility%2075`, { headers: hdr(5) }); assert.equal(ok.status, 200); assert.equal((await ok.json()).matches.length, 2);
    assert.equal((await fetch(`${base}/api/ctrader/symbols?q=vol`, { headers: hdr(5) })).status, 429);
    assert.equal((await fetch(`${base}/api/copy/symbols`)).status, 401); assert.equal((await fetch(`${base}/api/copy/symbols`, { headers: hdr(99) })).status, 400);
    const all = await fetch(`${base}/api/copy/symbols`, { headers: hdr(5) }); assert.equal(all.status, 200); assert.equal((await all.json()).symbols.length, 5);
    const t = await fetch(`${base}/api/ctrader/order-test`, { method: 'POST', headers: hdr(5), body: JSON.stringify({ symbol: 'VOL10' }) });
    assert.equal(t.status, 200); assert.equal(fake.of(PT.NEW_ORDER_REQ)[0].payload.symbolId, 303);
  } finally { await app.stop(); }
});

test('link scope: a link remembers whether it was read-only or trading; the default is the server setting; it survives refresh, saving and restoring', async () => {
  let t = 0; const l = mk({ now: () => t, fetchImpl: tokenFetch() });
  const a = l.start(1, 'trading'); assert.equal(new URL(a.authUrl).searchParams.get('scope'), 'trading'); assert.equal(a.scope, 'trading');
  assert.equal(new URL(l.authUrlFor(a.nonce)).searchParams.get('scope'), 'trading');                  // the cookie route sends the same scope
  assert.equal(l.start(2, 'bogus').scope, 'accounts'); assert.equal(l.start(3).scope, 'accounts');   // anything unknown falls back to the server setting
  assert.equal(mk({ scope: 'trading' }).start(4).scope, 'trading');
  await l.finish({ nonce: l.start(1, 'trading').nonce, code: 'c' }); await l.finish({ nonce: l.start(2, 'accounts').nonce, code: 'c' });
  assert.deepEqual([l.status(1).scope, l.canTrade(1), l.status(2).scope, l.canTrade(2), l.canTrade(9)], ['trading', true, 'accounts', false, false]);
  t += 3600_000 - 30_000; await l.accessToken(1); assert.equal(l.status(1).scope, 'trading');           // renewing the token keeps the scope
  const saved = JSON.parse(JSON.stringify(l.exportLinks())); assert.deepEqual([saved[1].scope, saved[2].scope], ['trading', 'accounts']);
  const r = mk({ now: () => t }); r.importLinks(saved); assert.deepEqual([r.canTrade(1), r.canTrade(2)], [true, false]);
  const old = mk(); old.importLinks({ 5: { enc: saved[1].enc, expiresAt: 1, linkedAt: 1 } }); assert.equal(old.status(5).scope, 'accounts');   // saved before scopes existed: read-only
  await l.finish({ nonce: l.start(2, 'trading').nonce, code: 'c' }); assert.equal(l.canTrade(2), true);                                       // linking again upgrades
});

test('accounts: a light list of live and demo accounts with balances; cached for 10 seconds and cleared when linking again', async () => {
  let t = 0, calls = 0;
  class WS {
    constructor() { setTimeout(() => this.onopen && this.onopen(), 0); }
    reply(m, payloadType, payload) { setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ clientMsgId: m.clientMsgId, payloadType, payload }) }), 0); }
    send(raw) { const m = JSON.parse(raw); if (m.payloadType === 51) return; const p = m.payload || {}; calls++;
      if (m.payloadType === PT.APP_AUTH_REQ) return this.reply(m, PT.APP_AUTH_RES, {});
      if (m.payloadType === PT.ACCOUNTS_BY_TOKEN_REQ) return this.reply(m, PT.ACCOUNTS_BY_TOKEN_RES, { permissionScope: 'SCOPE_VIEW', ctidTraderAccount: [{ ctidTraderAccountId: 1, isLive: true, traderLogin: 11 }, { ctidTraderAccountId: 2, isLive: false, traderLogin: 22 }] });
      if (m.payloadType === PT.ACCOUNT_AUTH_REQ) return this.reply(m, PT.ACCOUNT_AUTH_RES, {});
      if (m.payloadType === PT.TRADER_REQ) return this.reply(m, PT.TRADER_RES, { trader: { balance: p.ctidTraderAccountId === 1 ? 5025 : 1000000, moneyDigits: 2, accountType: p.ctidTraderAccountId === 1 ? 1 : 0, depositAssetId: p.ctidTraderAccountId === 1 ? 15 : 99, accessToken: 'LEAK' } });
      if (m.payloadType === PT.ASSET_LIST_REQ) return this.reply(m, PT.ASSET_LIST_RES, { asset: [{ assetId: 15, name: 'usd' }, { assetId: 16, name: 'EUR' }] });
      this.reply(m, PT.ERROR_RES, { errorCode: 'X', description: 'x' }); }
    close() { this.onclose && this.onclose(); }
  }
  const l = mk({ now: () => t, fetchImpl: tokenFetch(), wsImpl: WS });
  assert.deepEqual(await l.accounts(9), { linked: false, expired: undefined });
  await l.finish({ nonce: l.start(5, 'accounts').nonce, code: 'c' });
  const r = await l.accounts(5);
  assert.deepEqual([r.linked, r.scope, r.accounts.map((a) => [a.id, a.live, a.login, a.balance, a.hedged])], [true, 'accounts', [[1, true, 11, 50.25, false], [2, false, 22, 10000, true]]]);
  assert.ok(!JSON.stringify(r).includes('LEAK') && !JSON.stringify(r).includes('ACC1'));
  assert.deepEqual(r.accounts.map((x) => x.currency), ['USD', undefined]);                                // the deposit asset's name; an asset that is not listed gives no currency
  const n = calls; await l.accounts(5); assert.equal(calls, n);                                          // cached
  await l.finish({ nonce: l.start(5, 'trading').nonce, code: 'c' }); await l.accounts(5); assert.ok(calls > n);   // linking again clears the cache
  t += 11_000; const n2 = calls; await l.accounts(5); assert.ok(calls > n2);
});
