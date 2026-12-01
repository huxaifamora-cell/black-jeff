import test from 'node:test';
import assert from 'node:assert/strict';
import { CTraderLink, AUTH_URL, TOKEN_URL } from '../server/ctraderlink.js';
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
