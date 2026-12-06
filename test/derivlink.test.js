import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DerivLink, walletAccounts, walletTotal, encryptToken, decryptToken, challengeOf, redact, wsAsk } from '../server/derivlink.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';

const KEY = 'k'.repeat(40), quiet = { info() {}, warn() {}, error() {} };
const mk = (over = {}) => new DerivLink({ clientId: 'app123', redirect: 'https://x.test/link/callback', key: KEY, ...over });
const tokenReply = (status, body) => async () => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

test('encryption: round trip, wrong key and changed bytes fail, blob is not plain text', () => {
  const blob = encryptToken('ory_at_secret', KEY);
  assert.equal(decryptToken(blob, KEY), 'ory_at_secret');
  assert.ok(!Buffer.from(blob, 'base64').toString('latin1').includes('ory_at_secret'));
  assert.notEqual(encryptToken('ory_at_secret', KEY), blob);                   // new random iv each time
  assert.throws(() => decryptToken(blob, 'z'.repeat(40)));
  const b = Buffer.from(blob, 'base64'); b[b.length - 1] ^= 1;
  assert.throws(() => decryptToken(b.toString('base64'), KEY));
  assert.throws(() => decryptToken('AAAA', KEY));
});

test('start: login address has PKCE, state, scope; challenge matches the stored verifier', () => {
  const l = mk(), { url, state } = l.start(7), q = new URL(url).searchParams;
  assert.equal(new URL(url).origin + new URL(url).pathname, 'https://auth.deriv.com/oauth2/auth');
  assert.deepEqual([q.get('response_type'), q.get('client_id'), q.get('scope'), q.get('code_challenge_method'), q.get('redirect_uri')], ['code', 'app123', 'trade', 'S256', 'https://x.test/link/callback']);
  assert.equal(q.get('state'), state);
  assert.match(state, /^[0-9a-f]{32}$/);
  assert.equal(q.get('code_challenge'), challengeOf(l.pending.get(state).verifier));
  assert.equal(challengeOf('dBjba0vZ'), createHash('sha256').update('dBjba0vZ').digest('base64url'));
});

test('callback: success stores an encrypted token, the state works only once', async () => {
  const l = mk({ fetchImpl: tokenReply(200, { access_token: 'ory_at_abc', expires_in: 3600, token_type: 'Bearer' }) });
  const { state } = l.start(7);
  const r = await l.finish({ state, code: 'CODE' });
  assert.deepEqual(r, { ok: true, tgId: 7 });
  assert.equal(l.token(7), 'ory_at_abc');
  assert.ok(!JSON.stringify([...l.links.values()]).includes('ory_at_abc'));      // never held as plain text
  assert.equal((await l.finish({ state, code: 'CODE' })).ok, false);             // replay
});

test('callback: the exchange sends the verifier and code to Deriv and the token never appears in a result', async () => {
  let sent;
  const l = mk({ fetchImpl: async (u, o) => { sent = { u, body: o.body }; return { ok: true, status: 200, json: async () => ({ access_token: 'SECRETTOK', expires_in: 60 }) }; } });
  const { state } = l.start(1), verifier = l.pending.get(state).verifier;
  const r = await l.finish({ state, code: 'AUTHCODE' });
  assert.equal(sent.u, 'https://auth.deriv.com/oauth2/token');
  assert.equal(sent.body.get('code_verifier'), verifier);
  assert.equal(sent.body.get('code'), 'AUTHCODE');
  assert.equal(sent.body.get('grant_type'), 'authorization_code');
  assert.ok(!JSON.stringify(r).includes('SECRETTOK'));
});

test('callback checks: bad, missing, unknown, expired or cancelled all refuse', async () => {
  let t = 1000; const l = mk({ now: () => t, fetchImpl: tokenReply(200, { access_token: 'x', expires_in: 60 }) });
  for (const state of [undefined, '', 'nope', 'g'.repeat(32), '0'.repeat(32), '../../etc']) assert.equal((await l.finish({ state, code: 'c' })).ok, false);
  let s = l.start(1).state;
  assert.equal((await l.finish({ state: s })).ok, false);                        // no code
  assert.equal(l.pending.has(s), false);                                         // and the state is spent anyway
  s = l.start(1).state;
  assert.equal((await l.finish({ state: s, error: 'access_denied', code: 'c' })).ok, false);
  s = l.start(1).state; t += 10 * 60 * 1000 + 1;                                 // 10 minutes pass
  assert.equal((await l.finish({ state: s, code: 'c' })).ok, false);
  assert.equal(l.links.size, 0);
});

test('callback: Deriv refusing the code means no link', async () => {
  const l = mk({ fetchImpl: tokenReply(400, { error: 'invalid_grant' }) });
  const r = await l.finish({ state: l.start(3).state, code: 'c' });
  assert.equal(r.ok, false); assert.match(r.reason, /400 invalid_grant/);
  assert.equal(l.status(3).linked, false);
  const l2 = mk({ fetchImpl: tokenReply(200, { nothing: 1 }) });
  assert.equal((await l2.finish({ state: l2.start(3).state, code: 'c' })).ok, false);
});

test('a new start replaces the older one; link expires; unlink removes it', async () => {
  let t = 0; const l = mk({ now: () => t, fetchImpl: tokenReply(200, { access_token: 'x', expires_in: 100 }) });
  const a = l.start(1).state, b = l.start(1).state;
  assert.equal(l.pending.has(a), false); assert.equal(l.pending.has(b), true);
  await l.finish({ state: b, code: 'c' });
  assert.equal(l.status(1).linked, true);
  t += 101_000; assert.deepEqual(l.status(1), { linked: false, expired: true }); assert.equal(l.token(1), null);
  await l.finish({ state: l.start(1).state, code: 'c' }); assert.equal(l.unlink(1), true); assert.equal(l.status(1).linked, false);
});

test('enabled needs the app id, the redirect and a long key', () => {
  assert.equal(mk().enabled, true);
  assert.equal(mk({ key: 'short' }).enabled, false);
  assert.equal(mk({ clientId: '' }).enabled, false);
  assert.equal(mk({ redirect: '' }).enabled, false);
});

test('redact hides secrets and one-time addresses', () => {
  const r = redact({ id: 'A1', balance: 5, access_token: 'abc', nested: { url: 'wss://x/y?otp=123', otp: 'z' }, list: [{ authorization: 'q' }] });
  assert.deepEqual(r, { id: 'A1', balance: 5, access_token: '[hidden]', nested: { url: '[hidden address]', otp: '[hidden]' }, list: [{ authorization: '[hidden]' }] });
});

test('report: accounts, live balance and MT5 list with fake Deriv (offline)', async () => {
  const calls = [];
  const fetchImpl = async (u, o = {}) => {
    calls.push(`${o.method || 'GET'} ${u}`);
    if (u.endsWith('/oauth2/token')) return { ok: true, status: 200, json: async () => ({ access_token: 'T', expires_in: 3600 }) };
    if (u.endsWith('/options/accounts')) return { status: 200, text: async () => JSON.stringify({ data: [{ account_id: 'DOT1', account_type: 'demo', balance: 10000 }] }) };
    if (u.endsWith('/DOT1/otp')) return { status: 200, text: async () => JSON.stringify({ data: { url: 'wss://fake.test/ws?otp=ONETIME' } }) };
    throw new Error('unexpected ' + u);
  };
  class FakeWS {
    constructor(url) { assert.equal(url, 'wss://fake.test/ws?otp=ONETIME'); setTimeout(() => this.onopen(), 0); }
    send(m) { const p = JSON.parse(m); setTimeout(() => this.onmessage({ data: JSON.stringify(p.balance
      ? { req_id: p.req_id, balance: { balance: 10000, currency: 'USD', loginid: 'DOT1' } }
      : { req_id: p.req_id, mt5_login_list: [{ login: 'MTR1', balance: 250.5, currency: 'USD', account_type: 'real', market_type: 'financial' }] }) }), 0); }
    close() {}
  }
  const l = mk({ fetchImpl, wsImpl: FakeWS });
  await l.finish({ state: l.start(9).state, code: 'c' });
  const rep = await l.report(9);
  assert.equal(rep.linked, true);
  assert.deepEqual([rep.balances[0].ok, rep.balances[0].balance, rep.balances[0].currency], [true, 10000, 'USD']);
  assert.equal(rep.mt5[0].ok, true); assert.equal(rep.mt5[0].list[0].balance, 250.5); assert.ok(rep.mt5[0].list[0].fields.includes('market_type'));
  assert.ok(!JSON.stringify(rep).includes('ONETIME') && !JSON.stringify(rep).includes('"T"'));
  const n = calls.length; await l.report(9); assert.equal(calls.length, n);        // cached for 10 s
});

test('report: when Deriv has no MT5 call on this connection the error is shown, not hidden', async () => {
  const fetchImpl = async (u) => u.endsWith('/oauth2/token') ? { ok: true, status: 200, json: async () => ({ access_token: 'T', expires_in: 3600 }) }
    : u.endsWith('/options/accounts') ? { status: 200, text: async () => JSON.stringify([{ id: 'A' }]) }
    : { status: 200, text: async () => JSON.stringify({ url: 'wss://f/x' }) };
  class WS { constructor() { setTimeout(() => this.onopen(), 0); } send(m) { const p = JSON.parse(m); setTimeout(() => this.onmessage({ data: JSON.stringify(p.balance
    ? { req_id: p.req_id, balance: { balance: 1, currency: 'USD' } } : { req_id: p.req_id, error: { code: 'InvalidRequest', message: 'unknown call' } }) }), 0); } close() {} }
  const l = mk({ fetchImpl, wsImpl: WS });
  await l.finish({ state: l.start(2).state, code: 'c' });
  const rep = await l.report(2);
  assert.equal(rep.mt5[0].ok, false); assert.match(rep.mt5[0].error, /unknown call/);
});

test('report: a 401 from Deriv drops the link', async () => {
  const fetchImpl = async (u) => u.endsWith('/oauth2/token') ? { ok: true, status: 200, json: async () => ({ access_token: 'T', expires_in: 3600 }) } : { status: 401, text: async () => '{}' };
  const l = mk({ fetchImpl });
  await l.finish({ state: l.start(4).state, code: 'c' });
  assert.deepEqual(await l.report(4), { linked: false, expired: true });
  assert.equal(l.status(4).linked, false);
});

test('wsAsk: a connection that never answers ends with a timeout, never hangs', async () => {
  class Dead { constructor() {} close() {} }
  const r = await wsAsk(Dead, 'wss://x', [{ balance: 1 }], 50);
  assert.equal(r.error, 'timeout');
});

test('server: callback needs no Telegram login but refuses a bad state; API routes need login', async () => {
  const cfg = { botToken: '123456:TEST', webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1' };
  const link = mk({ fetchImpl: tokenReply(200, { access_token: 'T', expires_in: 60 }) });
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, link, bot: { send() {}, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  try {
    const bad = await fetch(`${base}/link/callback?code=x&state=${'0'.repeat(32)}`);
    assert.equal(bad.status, 400); assert.match(await bad.text(), /invalid, already used, or expired/);
    const { state } = link.start(55);
    const ok = await fetch(`${base}/link/callback?code=x&state=${state}`);
    assert.equal(ok.status, 200); assert.equal(link.status(55).linked, true);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal((await fetch(`${base}/link/callback?code=x&state=${state}`)).status, 400);   // replay
    for (const p of ['/api/link/start', '/api/link/accounts']) assert.equal((await fetch(base + p)).status, 401);
    assert.equal((await fetch(`${base}/api/link/unlink`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${base}/static/link-test.html`)).status, 200);
  } finally { await app.stop(); }
});

test('server: linking off when not configured', async () => {
  const cfg = { botToken: '', webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: false, pollSeconds: 60, derivUrls: [], derivAppId: '1' };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  try {
    assert.equal((await fetch(`${base}/api/link/start`)).status, 503);
    assert.deepEqual(await (await fetch(`${base}/api/link/accounts`)).json(), { enabled: false });
    assert.equal((await fetch(`${base}/link/callback?code=x&state=y`)).status, 503);
  } finally { await app.stop(); }
});

test('payment scope: wallets are read with one GET (with the app id), and no money-moving call is ever made', async () => {
  const calls = [];
  const fetchImpl = async (u, o = {}) => {
    calls.push({ m: o.method || 'GET', u, app: o.headers && o.headers['Deriv-App-ID'] });
    if (u.endsWith('/oauth2/token')) return { ok: true, status: 200, json: async () => ({ access_token: 'T', expires_in: 3600 }) };
    if (u.endsWith('/options/accounts')) return { status: 200, text: async () => JSON.stringify([]) };
    if (u.includes('/wallet/v1/wallets')) return { status: 200, text: async () => JSON.stringify({ data: [{ wallet_type: 'standard', balance: '5.00', currency: 'USD', access_token: 'LEAK' }] }) };
    throw new Error('unexpected ' + u);
  };
  const l = mk({ fetchImpl, scope: 'trade payment' });
  const { url, state } = l.start(5);
  assert.equal(new URL(url).searchParams.get('scope'), 'trade payment');
  await l.finish({ state, code: 'c' });
  const rep = await l.report(5);
  assert.deepEqual(rep.wallets.data[0].access_token, '[hidden]');
  assert.equal(rep.steps.at(-1).ok, true);
  const api = calls.filter((c) => !c.u.includes('/oauth2/token'));
  assert.ok(api.every((c) => c.m === 'GET' || /\/otp$/.test(c.u)));                       // only GETs (the one-time connection call is the sole POST)
  assert.ok(!api.some((c) => /transfers|payment-agents|withdraw/.test(c.u)));
  assert.ok(api.every((c) => c.app === 'app123'));
});

test('payment scope: a refused wallet call (403) is reported, not hidden', async () => {
  const fetchImpl = async (u) => u.endsWith('/oauth2/token') ? { ok: true, status: 200, json: async () => ({ access_token: 'T', expires_in: 3600 }) }
    : u.endsWith('/options/accounts') ? { status: 200, text: async () => '[]' }
    : { status: 403, text: async () => JSON.stringify({ errors: [{ status: 403, code: 'Unauthorized', message: 'The payment scope is required' }] }) };
  const l = mk({ fetchImpl, scope: 'trade payment' });
  await l.finish({ state: l.start(6).state, code: 'c' });
  const rep = await l.report(6);
  assert.equal(rep.wallets, null); assert.equal(rep.steps.at(-1).ok, false); assert.equal(rep.steps.at(-1).status, 403);
});

const okFetch = (accounts) => async (u) => u.endsWith('/oauth2/token') ? { ok: true, status: 200, json: async () => ({ access_token: 'T', expires_in: 3600 }) }
  : { status: 200, text: async () => JSON.stringify(accounts) };

test('balances: Live and Demo with the amounts as numbers, cached for 10 seconds', async () => {
  let n = 0, t = 0;
  const f = okFetch([{ account_id: 'ROT1', balance: '0.00', currency: 'USD', account_type: 'real' }, { account_id: 'DOT1', balance: '10005.91', currency: 'USD', account_type: 'demo', group: 'row' }]);
  const l = mk({ now: () => t, fetchImpl: async (u, o) => { if (!u.endsWith('/oauth2/token')) n++; return f(u, o); } });
  await l.finish({ state: l.start(8).state, code: 'c' });
  const b = await l.balances(8);
  assert.deepEqual(b.accounts, [{ id: 'ROT1', type: 'live', currency: 'USD', balance: 0 }, { id: 'DOT1', type: 'demo', currency: 'USD', balance: 10005.91 }]);
  assert.equal(b.linked, true); assert.ok(b.expiresAt > 0);
  await l.balances(8); assert.equal(n, 1);
  t += 11000; await l.balances(8); assert.equal(n, 2);
});

test('balances: not linked, Deriv error (kept short), 401 drops the link', async () => {
  const l = mk(); assert.deepEqual(await l.balances(1), { linked: false, expired: false });
  const bad = mk({ fetchImpl: async (u) => u.endsWith('/oauth2/token') ? { ok: true, status: 200, json: async () => ({ access_token: 'T', expires_in: 3600 }) } : { status: 500, text: async () => 'secret internal detail' } });
  await bad.finish({ state: bad.start(1).state, code: 'c' });
  const r = await bad.balances(1); assert.equal(r.linked, true); assert.deepEqual(r.accounts, []); assert.ok(!JSON.stringify(r).includes('secret internal'));
  const gone = mk({ fetchImpl: async (u) => u.endsWith('/oauth2/token') ? { ok: true, status: 200, json: async () => ({ access_token: 'T', expires_in: 3600 }) } : { status: 401, text: async () => '{}' } });
  await gone.finish({ state: gone.start(1).state, code: 'c' });
  assert.deepEqual(await gone.balances(1), { linked: false, expired: true }); assert.equal(gone.status(1).linked, false);
});

test('saved links: only the encrypted token is exported; import restores them; wrong key, expired and damaged are skipped', async () => {
  let t = 1_000_000;
  const a = mk({ now: () => t, fetchImpl: tokenReply(200, { access_token: 'ory_at_PLAIN', expires_in: 3600 }) });
  let changes = 0; a.onChange = () => changes++;
  await a.finish({ state: a.start(11).state, code: 'c' }); await a.finish({ state: a.start(12).state, code: 'c' });
  assert.equal(changes, 2);
  const saved = a.exportLinks();
  assert.ok(!JSON.stringify(saved).includes('ory_at_PLAIN'));
  assert.deepEqual(Object.keys(saved).sort(), ['11', '12']);
  const json = JSON.parse(JSON.stringify(saved));                                  // as read back from the backup file

  const b = mk({ now: () => t }); assert.equal(b.importLinks(json), 2); assert.equal(b.token(11), 'ory_at_PLAIN');
  assert.equal(mk({ now: () => t, key: 'q'.repeat(40) }).importLinks(json), 0);    // key changed: nothing usable
  assert.equal(mk({ now: () => t + 4_000_000 }).importLinks(json), 0);             // expired
  assert.equal(b.importLinks({ x: json['11'], '5': { enc: 'AAAA', expiresAt: t + 1e6 }, '6': null }), 0);
  assert.equal(mk({ key: '' }).importLinks(json), 0);                              // linking off
  b.unlink(11); assert.equal(changes, 2);                                          // a different instance: its own hook
  a.unlink(11); assert.equal(changes, 3); assert.deepEqual(Object.keys(a.exportLinks()), ['12']);
  t += 4_000_000; assert.deepEqual(a.exportLinks(), {});
});

test('saved links: one that cannot be decrypted is dropped and the person is asked to link again', async () => {
  const l = mk({ fetchImpl: tokenReply(200, { access_token: 'x', expires_in: 3600 }) });
  await l.finish({ state: l.start(3).state, code: 'c' });
  l.links.get(3).enc = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  assert.equal(l.token(3), null); assert.equal(l.status(3).linked, false);
});

test('server: /api/link/balances needs login, and works end to end for a logged in person (dev mode)', async () => {
  const cfg = { botToken: '', webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: false, pollSeconds: 60, derivUrls: [], derivAppId: '1' };
  const link = mk({ fetchImpl: okFetch([{ account_id: 'DOT9', balance: '5', currency: 'USD', account_type: 'demo' }]) });
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, link, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  try {
    assert.deepEqual(await (await fetch(`${base}/api/link/balances`)).json(), { linked: false, expired: false });
    await link.finish({ state: link.start(0).state, code: 'c' });                   // dev mode person has id 0
    const r = await (await fetch(`${base}/api/link/balances`)).json();
    assert.equal(r.accounts[0].type, 'demo'); assert.equal(r.accounts[0].balance, 5);
    assert.equal((await (await fetch(`${base}/api/link/unlink`, { method: 'POST' })).json()).ok, true);
    assert.equal((await (await fetch(`${base}/api/link/balances`)).json()).linked, false);
    const js = await fetch(`${base}/static/derivacct.js`); assert.equal(js.status, 200);
    assert.ok((await (await fetch(`${base}/`)).text()).includes('/static/derivacct.js'));
  } finally { await app.stop(); }
});

test('server: balances route is refused without a Telegram login, and says off when not configured', async () => {
  const cfg = { botToken: '123456:TEST', webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1' };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, link: mk(), bot: { send() {}, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0);
  try { assert.equal((await fetch(`http://127.0.0.1:${port}/api/link/balances`)).status, 401); } finally { await app.stop(); }
  const off = createApp({ cfg: { ...cfg, requireAuth: false, botToken: '' }, store: new Store(':memory:'), deriv: { close() {} }, log: quiet, background: false });
  const p2 = await off.start(0);
  try { assert.deepEqual(await (await fetch(`http://127.0.0.1:${p2}/api/link/balances`)).json(), { enabled: false }); } finally { await off.stop(); }
});

// ---- wallet balance (the Deriv home page figure), with the Options accounts as the fallback
const walletFetch = (wallet, options = []) => async (u) => u.endsWith('/oauth2/token') ? { ok: true, status: 200, json: async () => ({ access_token: 'T', expires_in: 3600 }) }
  : u.includes('/wallet/v1/wallets') ? { status: wallet.status, text: async () => JSON.stringify(wallet.body) }
  : { status: 200, text: async () => JSON.stringify(options) };

test('walletAccounts: reads several answer shapes, live vs demo, string and object amounts; skips unusable rows', () => {
  const rows = [{ account_id: 'CRW1', account_type: 'real', currency: 'USD', balance: '250.50' }, { wallet_id: 'VRW1', is_virtual: true, currency: 'USD', balance: { amount: 10000 } }, { account_id: 'X' }, null];
  const want = [{ id: 'CRW1', type: 'live', currency: 'USD', balance: 250.5 }, { id: 'VRW1', type: 'demo', currency: 'USD', balance: 10000 }];
  assert.deepEqual(walletAccounts(rows), want);
  assert.deepEqual(walletAccounts({ data: { wallets: rows } }), want);
  assert.deepEqual(walletAccounts({ wallets: rows }), want);
  assert.deepEqual(walletAccounts('nonsense'), []);
  assert.equal(walletTotal({ total: { amount: '260.5' } }), 260.5); assert.equal(walletTotal({ nothing: 1 }), null);
});

test('balances with the payment scope: wallets first (home page figure), same shape the rank promotion reads', async () => {
  const l = mk({ scope: 'trade payment', fetchImpl: walletFetch({ status: 200, body: { wallets: [{ account_id: 'CRW1', account_type: 'real', currency: 'USD', balance: 75 }], total: 75 } }, [{ account_id: 'ROT1', balance: '1', currency: 'USD', account_type: 'real' }]) });
  await l.finish({ state: l.start(9).state, code: 'c' });
  const b = await l.balances(9);
  assert.equal(b.source, 'wallet'); assert.equal(b.total, 75); assert.deepEqual(b.accounts, [{ id: 'CRW1', type: 'live', currency: 'USD', balance: 75 }]);
});

test('balances with the payment scope: falls back to the Options accounts when the wallet call is refused or unreadable', async () => {
  const opts = [{ account_id: 'ROT1', balance: '5', currency: 'USD', account_type: 'real' }];
  const refused = mk({ scope: 'trade payment', fetchImpl: walletFetch({ status: 403, body: {} }, opts) });
  await refused.finish({ state: refused.start(1).state, code: 'c' });
  const r = await refused.balances(1);
  assert.equal(r.source, 'options'); assert.equal(r.accounts[0].balance, 5); assert.match(r.walletNote, /Link Deriv again/);
  const weird = mk({ scope: 'trade payment', fetchImpl: walletFetch({ status: 200, body: { surprise: true } }, opts) });
  await weird.finish({ state: weird.start(2).state, code: 'c' });
  const w = await weird.balances(2); assert.equal(w.source, 'options'); assert.match(w.walletNote, /could not be read.*surprise/);
});
