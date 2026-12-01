import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { WsSession } from '../server/derivws.js';
import { demoTradeTest, demoWatch } from '../server/derivprobe.js';
import { DerivLink } from '../server/derivlink.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';

const quiet = { info() {}, warn() {}, error() {} };
const KEY = 'k'.repeat(40);
const DEMO_URL = 'wss://fake.test/trading/v1/options/ws/demo?otp=SECRETOTP';

// A pretend Deriv: answers like the documented API. `log` records every request it receives and every address it was asked to open.
function fakeDeriv(opts = {}) {
  const o = { badMultipliers: [20], askPrice: 1, sellFailures: 0, silentStreams: false, ...opts }, log = { requests: [], opened: [] };
  let sells = 0, bal = 10000;
  class FakeWS {
    constructor(url) { log.opened.push(url); this.url = url; setTimeout(() => this.onopen && this.onopen(), 0); }
    #reply(p, body) { setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ ...body, req_id: p.req_id }) }), 0); }
    send(m) {
      const p = JSON.parse(m); log.requests.push(p);
      if (p.balance) return this.#reply(p, { msg_type: 'balance', balance: { balance: bal, currency: 'USD', loginid: 'DOT1' } });
      if (p.transaction || (p.proposal_open_contract && p.subscribe)) { if (o.silentStreams && p.proposal_open_contract) return; return this.#reply(p, { msg_type: p.transaction ? 'transaction' : 'proposal_open_contract', [p.transaction ? 'transaction' : 'proposal_open_contract']: {} }); }
      if (p.proposal) {
        if (o.badMultipliers.includes(p.multiplier)) return this.#reply(p, { error: { code: 'ContractCreationFailure', message: `Multiplier ${p.multiplier} not allowed` } });
        if (o.noLimits && p.limit_order) return this.#reply(p, { error: { code: 'InvalidLimit', message: 'limit_order not allowed' } });
        return this.#reply(p, { msg_type: 'proposal', proposal: { id: 'prop-1', ask_price: o.askPrice, spot: 100 } });
      }
      if (p.buy) {
        this.#reply(p, { msg_type: 'buy', buy: { contract_id: 777, buy_price: o.askPrice, longcode: 'x' } });
        setTimeout(() => this.onmessage({ data: JSON.stringify({ msg_type: 'transaction', req_id: 2, transaction: { action: 'buy', contract_id: 777, underlying_symbol: '1HZ100V', access_token: 'LEAK' } }) }), 1);
        setTimeout(() => this.onmessage({ data: JSON.stringify({ msg_type: 'proposal_open_contract', req_id: 3, proposal_open_contract: { contract_id: 777, contract_type: 'MULTUP', multiplier: 40, profit: 0.01 } }) }), 2);
        return;
      }
      if (p.proposal_open_contract) return this.#reply(p, { msg_type: 'proposal_open_contract', proposal_open_contract: { contract_id: 777, is_valid_to_sell: 1, contract_type: 'MULTUP', multiplier: 40, limit_order: { take_profit: { order_amount: 0.5 } } } });
      if (p.sell) { sells++; if (sells <= o.sellFailures) return this.#reply(p, { error: { code: 'SellFailed', message: 'try later' } }); bal -= 0.02; return this.#reply(p, { msg_type: 'sell', sell: { contract_id: 777, sold_for: 0.98 } }); }
      this.#reply(p, { error: { code: 'UnrecognisedRequest', message: 'unknown' } });
    }
    close() { this.onclose && this.onclose(); }
  }
  return { WS: FakeWS, log, sells: () => sells, o };
}

// A linked person with a demo and a real account. otp(kind) decides which address Deriv "gives".
async function linked(fake, { demoUrl = DEMO_URL, accounts } = {}) {
  const list = accounts || [{ account_id: 'ROT1', account_type: 'real', balance: '5.00', currency: 'USD' }, { account_id: 'DOT1', account_type: 'demo', balance: '10000', currency: 'USD' }];
  const fetchImpl = async (u) => {
    if (u.endsWith('/oauth2/token')) return { ok: true, status: 200, json: async () => ({ access_token: 'T', expires_in: 3600 }) };
    if (u.endsWith('/options/accounts')) return { status: 200, text: async () => JSON.stringify(list) };
    if (u.includes('/DOT1/otp')) return { status: 200, text: async () => JSON.stringify({ data: { url: demoUrl } }) };
    if (u.includes('/ROT1/otp')) return { status: 200, text: async () => JSON.stringify({ data: { url: 'wss://fake.test/trading/v1/options/ws/real?otp=REAL' } }) };
    throw new Error('unexpected ' + u);
  };
  const link = new DerivLink({ clientId: 'app1', redirect: 'https://x/link/callback', key: KEY, fetchImpl, wsImpl: fake.WS });
  await link.finish({ state: link.start(5).state, code: 'c' });
  return link;
}
const FAST = { settleMs: 5, subscribeMs: 30 };

test('WsSession: answers matched by req_id, stream updates and unsolicited messages go to onEvent, silence times out, closing rejects', async () => {
  const got = [];
  class W { constructor() { setTimeout(() => this.onopen(), 0); } send(m) { const p = JSON.parse(m); this.last = p;
    if (p.ping) { setTimeout(() => this.onmessage({ data: JSON.stringify({ req_id: p.req_id, pong: 1 }) }), 0); setTimeout(() => this.onmessage({ data: JSON.stringify({ req_id: p.req_id, tick: 2 }) }), 2); setTimeout(() => this.onmessage({ data: JSON.stringify({ msg_type: 'x' }) }), 3); } }
    close() { this.onclose && this.onclose(); } }
  const s = new WsSession(W, 'wss://x', { onEvent: (d) => got.push(d) });
  await s.connect();
  assert.equal((await s.ask({ ping: 1 })).pong, 1);
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(got.map((d) => d.tick || d.msg_type), [2, 'x']);
  await assert.rejects(s.ask({ nothing: 1 }, 20), /no answer in time/);
  const slow = s.ask({ nothing: 2 }, 5000); s.close();
  await assert.rejects(slow, /connection closed/);
  await assert.rejects(s.ask({ ping: 1 }), /connection closed/);
  class Bad { constructor() { setTimeout(() => this.onerror(), 0); } }
  await assert.rejects(new WsSession(Bad, 'wss://x').connect(), /connection error/);
});

test('demo trade test: finds a multiplier Deriv accepts, buys on the demo endpoint, sees the streams, closes, reports the balance change', async () => {
  const fake = fakeDeriv(), link = await linked(fake);
  const r = await demoTradeTest(link, 5, FAST);
  assert.deepEqual(r.steps.filter((s) => !s.ok), []);
  assert.deepEqual(fake.log.opened, [DEMO_URL]);                                              // only ever the demo address
  const proposals = fake.log.requests.filter((q) => q.proposal);
  assert.deepEqual(proposals.map((q) => [q.multiplier, !!q.limit_order]), [[20, true], [20, false], [40, true]]);
  assert.ok(proposals.every((q) => q.contract_type === 'MULTUP' && q.amount === 1 && q.basis === 'stake' && q.underlying_symbol === '1HZ100V' && q.currency === 'USD'));
  assert.deepEqual(fake.log.requests.find((q) => q.buy), { buy: 'prop-1', price: 1, req_id: fake.log.requests.find((q) => q.buy).req_id });
  assert.equal(fake.log.requests.filter((q) => q.buy).length, 1);                              // exactly one purchase
  assert.deepEqual(fake.log.requests.find((q) => q.sell), { sell: 777, price: 0, req_id: fake.log.requests.find((q) => q.sell).req_id });
  assert.deepEqual(r.tried.map((t) => t.ok), [false, false, true]); assert.match(r.tried[0].error, /Multiplier 20 not allowed/);
  assert.equal(r.contract.id, 777); assert.equal(r.contract.multiplier, 40); assert.equal(r.contract.withLimits, true);
  assert.ok(r.contract.open.fields.includes('limit_order'));
  assert.equal(r.balance.change, -0.02);
  assert.ok(r.events.transaction.count >= 1 && r.events.proposal_open_contract.count >= 1);
  assert.ok(!JSON.stringify(r).includes('SECRETOTP') && !JSON.stringify(r).includes('LEAK'));    // secrets never in the report
});

test('demo trade test: falls back to no limits when Deriv refuses take profit and stop loss', async () => {
  const fake = fakeDeriv({ badMultipliers: [], noLimits: true }), link = await linked(fake);
  const r = await demoTradeTest(link, 5, FAST);
  assert.equal(r.contract.withLimits, false); assert.deepEqual(r.steps.filter((s) => !s.ok), []);
});

test('demo trade test: nothing accepted means nothing bought', async () => {
  const fake = fakeDeriv({ badMultipliers: [10, 20, 40, 60, 100] }), link = await linked(fake);
  const r = await demoTradeTest(link, 5, FAST);
  assert.equal(r.steps.at(-1).ok, false); assert.equal(r.tried.length, 10);
  assert.equal(fake.log.requests.some((q) => q.buy), false);
});

test('demo trade test: safety check refuses to buy if the price is far above the 1 USD stake', async () => {
  const fake = fakeDeriv({ askPrice: 25 }), link = await linked(fake);
  const r = await demoTradeTest(link, 5, FAST);
  assert.equal(r.steps.at(-1).ok, false); assert.match(r.steps.at(-1).name, /safety check/);
  assert.equal(fake.log.requests.some((q) => q.buy), false);
});

test('demo trade test: a failed close is retried, then tried once more at the end so no demo contract is left open', async () => {
  const fake = fakeDeriv({ sellFailures: 2 }), link = await linked(fake);
  const r = await demoTradeTest(link, 5, FAST);
  assert.equal(fake.sells(), 3);
  assert.ok(r.steps.some((s) => s.name === 'close it (last try)' && s.ok));
});

test('demo guard: a connection that is not Deriv\'s demo endpoint is refused and nothing is opened', async () => {
  const fake = fakeDeriv(), link = await linked(fake, { demoUrl: 'wss://fake.test/trading/v1/options/ws/real?otp=X' });
  const r = await demoTradeTest(link, 5, FAST);
  assert.equal(r.steps[0].ok, false); assert.match(r.steps[0].detail, /not a demo connection/);
  assert.deepEqual(fake.log.opened, []); assert.equal(fake.log.requests.length, 0);
  assert.equal((await link.otpUrl(5, 'demo')).ok, false);
});

test('demo guard: a login with no demo account, or no login at all, runs nothing', async () => {
  const fake = fakeDeriv(), link = await linked(fake, { accounts: [{ account_id: 'ROT1', account_type: 'real', balance: '5', currency: 'USD' }] });
  const r = await demoTradeTest(link, 5, FAST); assert.match(r.steps[0].detail, /No demo account/); assert.deepEqual(fake.log.opened, []);
  const none = new DerivLink({ clientId: 'a', redirect: 'r', key: KEY, wsImpl: fake.WS });
  assert.match((await demoWatch(none, 9, { ms: 1 })).steps[0].detail, /Not linked/); assert.deepEqual(fake.log.opened, []);
});

test('demo trade test: silent streams (nothing open yet) do not stop the test', async () => {
  const fake = fakeDeriv({ silentStreams: true }), link = await linked(fake);
  const r = await demoTradeTest(link, 5, FAST);
  assert.deepEqual(r.steps.filter((s) => !s.ok), []);
  assert.ok(r.steps.some((s) => /normal while nothing is open/.test(s.detail || '')));
});

test('watch: reports what arrives while the person trades elsewhere, demo connection only', async () => {
  const fake = fakeDeriv(), link = await linked(fake);
  const run = demoWatch(link, 5, { ms: 80, subscribeMs: 30 });
  await new Promise((r) => setTimeout(r, 40));
  const ws = fake.log.opened.length; assert.equal(ws, 1);
  const r = await run;
  assert.deepEqual(r.steps.filter((s) => !s.ok), []);
  assert.deepEqual(r.timeline, []); assert.deepEqual(r.events, {});                           // nothing happened: reported plainly
  assert.deepEqual(fake.log.opened, [DEMO_URL]); assert.equal(fake.log.requests.some((q) => q.buy || q.sell || q.proposal), false);   // watching never trades
});

// ---- the routes
const TOKEN = '123456:TEST';
const login = (id) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: 'T' }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex'));
  return p.toString();
};
test('routes: need a login and a linked account, run once at a time, and wait between runs', async () => {
  const fake = fakeDeriv(), link = await linked(fake);                                          // person 5 is linked
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1', probeSettleMs: 5 };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, link, bot: { send() {}, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const post = (path, id, body) => fetch(base + path, { method: 'POST', headers: { 'x-telegram-init-data': login(id), 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  try {
    assert.equal((await fetch(`${base}/api/link/engine-test`, { method: 'POST' })).status, 401);
    assert.equal((await post('/api/link/engine-test', 99)).status, 400);                        // not linked
    const w = post('/api/link/engine-watch', 5, { seconds: 1 });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await post('/api/link/engine-test', 5)).status, 429);                         // one at a time
    const wr = await w; assert.equal(wr.status, 200); assert.equal((await wr.json()).demoOnly, true);
    const again = await post('/api/link/engine-test', 5); assert.equal(again.status, 429); assert.match((await again.json()).error, /Wait \d+ seconds/);
  } finally { await app.stop(); }
});
