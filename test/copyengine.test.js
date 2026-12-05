import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { CopySocial } from '../server/copysocial.js';
import { CopyEngine } from '../server/copyengine.js';
import { DerivLink } from '../server/derivlink.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';

const quiet = { info() {}, warn() {}, error() {} };
const KEY = 'k'.repeat(40);
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));

// A pretend Deriv for many people. Each connection belongs to a person (the otp is "P<id>") and is demo or live (from the address).
function fakeNet(opts = {}) {
  const b = { sellFailures: 0, profit: -0.03, rejectLimits: false, askMultiplier: 1, ...opts };
  const sockets = [], log = { opened: [], requests: [] }, contracts = new Map();
  let nextContract = 5000; const proposals = new Map();
  class WS {
    constructor(url) {
      const m = /ws\/(demo|real)\?otp=P(\d+)/.exec(url);
      this.person = Number(m[2]); this.kind = m[1] === 'real' ? 'live' : 'demo'; this.subs = {};
      log.opened.push({ person: this.person, kind: this.kind }); sockets.push(this);
      setTimeout(() => this.onopen && this.onopen(), 0);
    }
    #reply(p, body) { setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ ...body, req_id: p.req_id }) }), 0); }
    send(m) {
      const p = JSON.parse(m); log.requests.push({ person: this.person, kind: this.kind, ...p });
      if (p.ping) return this.#reply(p, { msg_type: 'ping', ping: 'pong' });
      if (p.transaction) { this.subs.tx = p.req_id; return this.#reply(p, { msg_type: 'transaction', transaction: {} }); }
      if (p.proposal_open_contract && p.subscribe) { this.subs.poc = p.req_id; return this.#reply(p, { msg_type: 'proposal_open_contract', proposal_open_contract: {} }); }
      if (p.proposal) {
        proposals.set(`pr-${p.req_id}`, p);
        if (b.rejectLimits && p.limit_order) return this.#reply(p, { error: { code: 'ContractCreationFailure', message: 'limit order not allowed' } });
        return this.#reply(p, { msg_type: 'proposal', proposal: { id: `pr-${p.req_id}`, ask_price: p.amount * b.askMultiplier } });
      }
      if (p.buy) {
        const id = ++nextContract; contracts.set(id, { id, person: this.person, kind: this.kind, buy_price: Number(p.price), sold: false });
        const st = stream(this.person), pr = proposals.get(p.buy) || {};
        if (st) st.emit({ msg_type: 'proposal_open_contract', proposal_open_contract: { contract_id: id, contract_type: pr.contract_type, multiplier: pr.multiplier, underlying_symbol: pr.underlying_symbol, buy_price: String(p.price), currency: 'USD', status: 'open', is_sold: 0, limit_order: {} } }, st.subs.poc);   // the person's own stream sees their purchase BEFORE the buy answer comes back
        setTimeout(() => this.#reply(p, { msg_type: 'buy', buy: { contract_id: id, buy_price: Number(p.price) } }), 15);
        return;
      }
      if (p.sell) {
        const c = contracts.get(p.sell);
        if (b.sellFailures > 0) { b.sellFailures--; return this.#reply(p, { error: { code: 'ContractSellValidationError', message: 'not yet' } }); }
        if (c && c.sold) return this.#reply(p, { error: { code: 'ContractAlreadySold', message: 'already sold' } });
        if (c) c.sold = true;
        return this.#reply(p, { msg_type: 'sell', sell: { contract_id: p.sell, sold_for: Math.round(((c ? c.buy_price : 1) + b.profit) * 100) / 100 } });
      }
      if (p.proposal_open_contract) { const c = contracts.get(p.contract_id); return this.#reply(p, { msg_type: 'proposal_open_contract', proposal_open_contract: { contract_id: p.contract_id, is_sold: c && c.sold ? 1 : 0, profit: String(b.profit) } }); }
      this.#reply(p, { error: { code: 'UnrecognisedRequest', message: 'unknown' } });
    }
    emit(msg, reqId) { this.onmessage && this.onmessage({ data: JSON.stringify({ ...msg, req_id: reqId }) }); }
    close() { this.closed = true; this.onclose && this.onclose(); }
  }
  const stream = (person) => sockets.filter((s) => s.person === person && s.subs.poc && !s.closed).at(-1);
  return {
    WS, log, contracts, b, sockets,
    masterOpens(person, c) { const s = stream(person); s.emit({ msg_type: 'proposal_open_contract', proposal_open_contract: c }, s.subs.poc); },
    masterSellTx(person, id) { const s = stream(person); s.emit({ msg_type: 'transaction', transaction: { action: 'sell', contract_id: id } }, s.subs.tx); },
    masterSoldUpdate(person, c) { const s = stream(person); s.emit({ msg_type: 'proposal_open_contract', proposal_open_contract: { ...c, is_sold: 1, status: 'sold' } }, s.subs.poc); },
    buysBy: (person) => log.requests.filter((r) => r.person === person && r.buy),
    proposalsBy: (person) => log.requests.filter((r) => r.person === person && r.proposal && r.proposal !== 'x' && r.contract_type),
    sellsBy: (person) => log.requests.filter((r) => r.person === person && r.sell),
  };
}

const mc = (id, over = {}) => ({ contract_id: id, contract_type: 'MULTUP', multiplier: 40, underlying_symbol: '1HZ100V', buy_price: '1.00', currency: 'USD', status: 'open', is_sold: 0,
  limit_order: { stop_loss: { order_amount: -0.5 }, take_profit: { order_amount: 0.5 } }, ...over });

// The world: master 1 (feed demo), follower 2 (auto, stake 5, demo), follower 3 (manual, demo). Everyone linked. A controllable clock.
async function world({ mode = 'demo', net = fakeNet(), feed = 'demo', f2 = {}, f3 = {}, linkedIds = [1, 2, 3], engineOver = {} } = {}) {
  const clock = { t: 1_800_000_000_000 }, notes = [];
  const fetchImpl = async (u, o = {}) => {
    if (u.endsWith('/oauth2/token')) return { ok: true, status: 200, json: async () => ({ access_token: 'T' + String(o.body.get('code')).slice(1), expires_in: 864000 }) };
    const id = Number(String(o.headers.Authorization).replace('Bearer T', ''));
    if (u.endsWith('/options/accounts')) return { status: 200, text: async () => JSON.stringify([{ account_id: `ROT${id}`, account_type: 'real', balance: '100', currency: 'USD' }, { account_id: `DOT${id}`, account_type: 'demo', balance: '10000', currency: 'USD' }]) };
    const m = /\/accounts\/([DR])OT\d+\/otp$/.exec(u);
    if (m) return { status: 200, text: async () => JSON.stringify({ data: { url: `wss://fake.test/trading/v1/options/ws/${m[1] === 'D' ? 'demo' : 'real'}?otp=P${id}` } }) };
    throw new Error('unexpected ' + u);
  };
  const link = new DerivLink({ clientId: 'app1', redirect: 'https://x/link/callback', key: KEY, fetchImpl, wsImpl: net.WS, now: () => clock.t });
  for (const id of linkedIds) await link.finish({ state: link.start(id).state, code: 'c' + id });
  const social = new CopySocial({ now: () => clock.t });
  for (const [id, n] of [[1, 'Alice'], [2, 'Bob'], [3, 'Cara']]) social.touch(id, n);
  social.activate(1, 'master', { headline: 'V100', feed, platform: 'deriv' }); social.activate(2, 'follower'); social.activate(3, 'follower');
  social.follow(2, 1); social.setSettings(2, 1, { mode: 'auto', stake: 5, ...f2 });
  social.follow(3, 1); social.setSettings(3, 1, { mode: 'manual', stake: 2, ...f3 });
  const engine = new CopyEngine({ social, link, mode, WS: net.WS, now: () => clock.t, sleep: async () => {}, log: quiet, notify: async (id, text) => notes.push([id, text]), ...engineOver });
  await engine.sync();
  clock.t += 3000;                                                                            // past the "already open when we started" window
  return { net, link, social, engine, clock, notes };
}

test('auto copy: master opens, the follower gets the same trade on the demo account with scaled limits; the master account never trades', async () => {
  const { net, engine, notes } = await world();
  assert.deepEqual(net.log.opened, [{ person: 1, kind: 'demo' }]);                              // only the master stream so far
  net.masterOpens(1, mc(900)); await settle();
  const p = net.proposalsBy(2);
  assert.equal(p.length, 1);
  assert.deepEqual([p[0].contract_type, p[0].multiplier, p[0].underlying_symbol, p[0].amount, p[0].basis, p[0].currency], ['MULTUP', 40, '1HZ100V', 5, 'stake', 'USD']);
  assert.deepEqual(p[0].limit_order, { take_profit: 2.5, stop_loss: 2.5 });                       // 0.5 x (5 / 1); stop loss sent positive
  assert.equal(net.buysBy(2).length, 1); assert.equal(net.buysBy(2)[0].kind, 'demo');
  assert.equal(net.log.requests.filter((r) => r.person === 1 && (r.buy || r.proposal)).length, 0);   // watching never trades
  assert.equal(engine.view(2).open.length, 1); assert.equal(engine.view(2).open[0].stake, 5);
  assert.ok(notes.some(([id, t]) => id === 2 && /Copied Alice/.test(t)));
});

test('manual copy: the follower gets an offer (and a message), nothing is bought until they accept', async () => {
  const { net, engine, notes } = await world();
  net.masterOpens(1, mc(901)); await settle();
  assert.equal(net.buysBy(3).length, 0);
  const o = engine.view(3).offers; assert.equal(o.length, 1);
  assert.deepEqual([o[0].symbol, o[0].type, o[0].multiplier, o[0].masterName, o[0].secondsLeft], ['1HZ100V', 'MULTUP', 40, 'Alice', 60]);
  assert.ok(notes.some(([id, t]) => id === 3 && /Open the Copy tab/.test(t)));
  assert.equal((await engine.acceptOffer(2, o[0].id)).ok, false);                               // someone else's offer
  const r = await engine.acceptOffer(3, o[0].id); assert.equal(r.ok, true);
  assert.equal(net.buysBy(3).length, 1); assert.equal(net.proposalsBy(3)[0].amount, 2); assert.equal(engine.view(3).offers.length, 0);
  assert.equal((await engine.acceptOffer(3, o[0].id)).ok, false);                               // only once
});

test('manual offers: expire after 60 seconds, can be skipped, and end when the master closes', async () => {
  const { net, engine, clock } = await world();
  net.masterOpens(1, mc(902)); await settle();
  const id1 = engine.view(3).offers[0].id;
  clock.t += 61_000; assert.equal(engine.view(3).offers.length, 0);
  assert.match((await engine.acceptOffer(3, id1)).reason, /ended/);
  net.masterOpens(1, mc(903)); await settle();
  const id2 = engine.view(3).offers[0].id; assert.equal(engine.skipOffer(3, id2), true); assert.equal(engine.skipOffer(3, id2), false);
  net.masterOpens(1, mc(904)); await settle();
  const id3 = engine.view(3).offers[0].id; net.masterSellTx(1, 904); await settle();
  assert.match((await engine.acceptOffer(3, id3)).reason, /ended|closed/);
  assert.equal(net.buysBy(3).length, 0);
});

test('close: when the master closes (sell transaction) the copy is sold and the result recorded', async () => {
  const { net, engine, notes } = await world();
  net.masterOpens(1, mc(910)); await settle();
  net.masterSellTx(1, 910); await settle();
  assert.equal(net.sellsBy(2).length, 1); assert.equal(engine.view(2).open.length, 0);
  const rec = engine.view(2).recent[0]; assert.deepEqual([rec.state, rec.profit, rec.account], ['closed', -0.03, 'demo']);
  assert.equal(engine.view(2).lostToday, 0.03);
  assert.ok(notes.some(([id, t]) => id === 2 && /Closed your copy.*-0\.03/.test(t)));
});

test('close: an updated contract marked sold closes it too, and repeated close signals sell only once', async () => {
  const { net, engine } = await world();
  net.masterOpens(1, mc(911)); await settle();
  net.masterSoldUpdate(1, mc(911)); net.masterSellTx(1, 911); net.masterSoldUpdate(1, mc(911)); await settle();
  assert.equal(net.sellsBy(2).length, 1); assert.equal(engine.view(2).open.length, 0);
});

test('close: a new contract cannot be sold at once, so it retries until Deriv allows it', async () => {
  const { net, engine } = await world({ net: fakeNet({ sellFailures: 2 }) });
  net.masterOpens(1, mc(912)); await settle(); net.masterSellTx(1, 912); await settle(150);
  assert.equal(net.sellsBy(2).length, 3); assert.equal(engine.view(2).open.length, 0);
});

test('close: if the follower\'s own stop loss already closed it, that result is recorded', async () => {
  const net = fakeNet({ profit: -0.5 });
  const { engine } = await world({ net });
  net.masterOpens(1, mc(913)); await settle();
  net.contracts.get(Math.max(...net.contracts.keys())).sold = true;                           // closed by its own stop loss
  net.masterSellTx(1, 913); await settle(150);
  assert.equal(engine.view(2).open.length, 0); assert.equal(engine.view(2).recent[0].profit, -0.5);
});

test('safety: contracts already open when watching starts are never copied, even if they stay open', async () => {
  const { net, engine, clock } = await world();
  engine.stop(); await engine.sync();                                                          // a reconnect: the replay window starts again
  net.masterOpens(1, mc(920)); await settle();                                                 // arrives at once: it was already open
  assert.equal(net.buysBy(2).length, 0); assert.equal(engine.view(3).offers.length, 0);
  clock.t += 3000; net.masterOpens(1, mc(920)); await settle();                               // later updates of that same contract: still nothing
  assert.equal(net.buysBy(2).length, 0);
  net.masterOpens(1, mc(921)); await settle();                                                 // a genuinely new one is copied
  assert.equal(net.buysBy(2).length, 1);
});

test('feed switch: when the master moves between demo and live, the other account is watched', async () => {
  const { net, social, engine } = await world({ mode: 'live' });
  assert.deepEqual(net.log.opened, [{ person: 1, kind: 'demo' }]);
  social.activate(1, 'master', { feed: 'live' }); await engine.sync();
  assert.deepEqual(net.log.opened, [{ person: 1, kind: 'demo' }, { person: 1, kind: 'live' }]);
  assert.equal(net.sockets[0].closed, true);
});

test('safety: repeated updates of the same contract copy it once', async () => {
  const { net } = await world();
  for (let i = 0; i < 5; i++) net.masterOpens(1, mc(930, { profit: String(i) }));
  await settle();
  assert.equal(net.buysBy(2).length, 1);
});

test('safety: with the engine off nothing is watched or copied', async () => {
  const { net, engine } = await world({ mode: 'off' });
  assert.deepEqual(net.log.opened, []); assert.equal(engine.view(2).mode, 'off');
});

test('safety: demo mode never touches a live account; the follow is skipped with a reason', async () => {
  const { net, engine } = await world({ mode: 'demo', f2: { account: 'live' }, feed: 'live' });
  net.masterOpens(1, mc(940)); await settle();
  assert.equal(net.log.opened.some((o) => o.person === 2), false);
  assert.match(engine.view(2).recent[0].reason, /Live copying is not switched on/);
});

test('safety: live copying needs mode live AND a live master feed', async () => {
  const a = await world({ mode: 'live', f2: { account: 'live' }, feed: 'demo' });
  a.net.masterOpens(1, mc(941)); await settle();
  assert.equal(a.net.log.opened.some((o) => o.person === 2), false); assert.match(a.engine.view(2).recent[0].reason, /demo trades/);
  const b = await world({ mode: 'live', f2: { account: 'live' }, feed: 'live' });
  assert.deepEqual(b.net.log.opened, [{ person: 1, kind: 'live' }]);                           // the master's live feed is watched
  b.net.masterOpens(1, mc(942)); await settle();
  assert.deepEqual(b.net.buysBy(2).map((x) => x.kind), ['live']); assert.equal(b.engine.view(2).open[0].account, 'live');
});

test('safety: a demo follower may copy a live master (practice), landing on demo', async () => {
  const { net } = await world({ mode: 'live', feed: 'live' });
  net.masterOpens(1, mc(943)); await settle();
  assert.deepEqual(net.buysBy(2).map((x) => x.kind), ['demo']);
});

test('risk: max open copies stops further copies until one closes', async () => {
  const { net, engine } = await world({ f2: { maxOpen: 1 } });
  net.masterOpens(1, mc(950)); await settle(); net.masterOpens(1, mc(951)); await settle();
  assert.equal(net.buysBy(2).length, 1); assert.match(engine.view(2).recent[0].reason, /limit/);
  net.masterSellTx(1, 950); await settle(); net.masterOpens(1, mc(952)); await settle();
  assert.equal(net.buysBy(2).length, 2);
});

test('risk: the daily loss limit stops copying for the day and resets the next day', async () => {
  const net = fakeNet({ profit: -1 });
  const { engine, clock } = await world({ net, f2: { dailyLoss: 2 } });
  for (const id of [960, 961]) { net.masterOpens(1, mc(id)); await settle(); net.masterSellTx(1, id); await settle(); }
  assert.equal(engine.view(2).lostToday, 2);
  net.masterOpens(1, mc(962)); await settle();
  assert.equal(net.buysBy(2).length, 2); assert.match(engine.view(2).recent[0].reason, /Daily loss limit/);
  clock.t += 86_400_000; assert.equal(engine.view(2).lostToday, 0);
  net.masterOpens(1, mc(963)); await settle(); assert.equal(net.buysBy(2).length, 3);
});

test('limits: when Deriv refuses take profit and stop loss for the follower, it copies without them and says so', async () => {
  const { net, engine, notes } = await world({ net: fakeNet({ rejectLimits: true }) });
  net.masterOpens(1, mc(970)); await settle();
  assert.equal(net.buysBy(2).length, 1); assert.equal(net.proposalsBy(2).length, 2);
  assert.ok(notes.some(([id, t]) => id === 2 && /did not accept take profit/.test(t))); assert.ok(engine.view(2).open.length === 1);
});

test('safety: a price far above the stake means nothing is bought and the follower is told', async () => {
  const { net, engine, notes } = await world({ net: fakeNet({ askMultiplier: 3 }) });
  net.masterOpens(1, mc(971)); await settle();
  assert.equal(net.buysBy(2).length, 0); assert.equal(engine.view(2).open.length, 0);
  assert.match(engine.view(2).recent[0].reason, /not close to your stake/); assert.ok(notes.some(([id, t]) => id === 2 && /Could not copy/.test(t)));
});

test('support: other contract types are ignored, a follower who is not linked is skipped', async () => {
  const { net, engine } = await world({ linkedIds: [1, 3] });
  net.masterOpens(1, mc(980, { contract_type: 'CALL' })); await settle();
  assert.equal(net.buysBy(3).length, 0); assert.equal(engine.view(3).offers.length, 0);
  net.masterOpens(1, mc(981)); await settle();
  assert.equal(net.buysBy(2).length, 0); assert.match(engine.view(2).recent[0].reason, /not linked/);
});

test('follower closes a copy themselves; only their own, only when open', async () => {
  const { net, engine } = await world();
  net.masterOpens(1, mc(990)); await settle();
  const key = engine.view(2).open[0].key;
  assert.equal((await engine.closeNow(3, key)).ok, false);
  assert.equal((await engine.closeNow(2, key)).ok, true); assert.equal(net.sellsBy(2).length, 1);
  assert.equal((await engine.closeNow(2, key)).ok, false);
});

test('restart: saved open copies are closed if the master closed while the server was down, and kept if still open', async () => {
  const a = await world();
  a.net.masterOpens(1, mc(1000)); await settle(); a.net.masterOpens(1, mc(1001)); await settle();
  const saved = JSON.parse(JSON.stringify(a.engine.exportState()));
  assert.equal(saved.copies.length, 2);

  const net = fakeNet(), b = await world({ net });
  assert.equal(b.engine.importState(saved), 2);
  b.engine.stop(); await b.engine.sync();                                                      // the server restarted: connect again, open contracts are replayed
  net.masterOpens(1, mc(1001));                                                                // only 1001 is still open on the master's account
  await settle(); b.engine.reconcile(1); await settle(150);
  const open = b.engine.view(2).open; assert.equal(open.length, 1); assert.equal(open[0].key.split(':')[1], '1001');
  assert.equal(net.sellsBy(2).length, 1);
});

test('orphans: a master who can no longer be watched leaves copies open and tells the follower once', async () => {
  const { net, link, engine, notes } = await world();
  net.masterOpens(1, mc(1010)); await settle();
  link.unlink(1); await engine.sync(); await engine.sync();
  assert.equal(notes.filter(([id, t]) => id === 2 && /can no longer be watched/.test(t)).length, 1);
  assert.equal(engine.view(2).open.length, 1);
});

test('saving: open copies, today\'s losses and recent results survive; junk and old losses are dropped', async () => {
  const net = fakeNet({ profit: -1 }), a = await world({ net });
  net.masterOpens(1, mc(1020)); await settle(); net.masterSellTx(1, 1020); await settle();
  net.masterOpens(1, mc(1021)); await settle();
  const saved = JSON.parse(JSON.stringify(a.engine.exportState()));
  assert.equal(saved.copies.length, 1); assert.equal(saved.loss[2].spent, 1); assert.equal(saved.recent[2][0].state, 'closed');
  const e = new CopyEngine({ social: a.social, link: a.link, mode: 'demo', now: () => a.clock.t, log: quiet });
  assert.equal(e.importState(saved), 1); assert.equal(e.view(2).lostToday, 1); assert.equal(e.view(2).open.length, 1);
  const j = new CopyEngine({ social: a.social, link: a.link, now: () => a.clock.t, log: quiet });
  assert.equal(j.importState(null), 0);
  assert.equal(j.importState({ copies: [null, { follower: 'x' }, { ...saved.copies[0], account: 'paper' }, { ...saved.copies[0], buyPrice: 'abc' }], loss: { 2: { day: '1999-01-01', spent: 5 } }, recent: { 2: 'no' } }), 0);
  assert.equal(j.view(2).lostToday, 0);
});

// ---- routes
const TOKEN = '123456:TEST';
const login = (id) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: 'T' + id }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex'));
  return p.toString();
};
test('routes: activity, accepting an offer, closing a copy, new settings and the feed, for signed in people', async () => {
  const w = await world();
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1' };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, link: w.link, social: w.social, engine: w.engine, bot: { send() {}, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const call = async (id, path, body) => { const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-telegram-init-data': login(id), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  try {
    assert.equal((await fetch(`${base}/api/copy/activity`)).status, 401);
    assert.equal((await call(2, '/api/copy/me')).body.engine, 'demo');
    w.net.masterOpens(1, mc(1100)); await settle();
    const act = (await call(3, '/api/copy/activity')).body; assert.equal(act.offers.length, 1); assert.equal(act.mode, 'demo');
    assert.equal((await call(2, '/api/copy/offer', { offer: act.offers[0].id })).status, 400);                      // not theirs
    const acc = await call(3, '/api/copy/offer', { offer: act.offers[0].id }); assert.equal(acc.status, 200); assert.equal(acc.body.open.length, 1);
    const key = (await call(2, '/api/copy/activity')).body.open[0].key;
    assert.equal((await call(3, '/api/copy/close', { copy: key })).status, 400);
    const closed = await call(2, '/api/copy/close', { copy: key }); assert.equal(closed.status, 200); assert.equal(closed.body.open.length, 0);
    const s = await call(2, '/api/copy/settings', { master: 1, maxOpen: 5, dailyLoss: 50 });
    assert.deepEqual([s.body.following[0].maxOpen, s.body.following[0].dailyLoss], [5, 50]);
    assert.equal((await call(2, '/api/copy/settings', { master: 1, maxOpen: 99 })).status, 400);
    assert.equal((await call(1, '/api/copy/role', { role: 'master', feed: 'live' })).body.master.feed, 'live');
    assert.equal((await call(1, '/api/copy/role', { role: 'master', feed: 'paper' })).status, 400);
    const sk = await call(3, '/api/copy/offer', { offer: 'nope', action: 'skip' }); assert.equal(sk.body.ok, false);
  } finally { await app.stop(); }
});

test('both roles (Options): a copy bought on a person who is also a master is not copied on to their followers, even when their stream shows it before the purchase is recorded', async () => {
  const { net, link, social, engine, clock } = await world({ f2: { stake: 5 } });
  social.touch(4, 'Dan'); social.activate(4, 'follower'); social.activate(2, 'master', { headline: 'both', feed: 'demo', platform: 'deriv' });
  social.follow(4, 2); social.setSettings(4, 2, { mode: 'auto', stake: 3 });
  await link.finish({ state: link.start(4).state, code: 'c4' });
  await engine.sync(); clock.t += 3000;                                                                               // person 2's account is now watched as a master as well
  net.masterOpens(1, mc(900)); await settle(250);                                                                     // master 1 opens; follower 2 copies it
  assert.equal(net.buysBy(2).length, 1); assert.equal(net.buysBy(4).length, 0);                                       // 2's copy is not passed on to 4
  net.masterOpens(2, mc(901)); await settle(250);                                                                     // person 2's own trade
  assert.equal(net.buysBy(4).length, 1); assert.equal(net.proposalsBy(4)[0].amount, 3);
});

test('both roles (Options): people following each other never bounce a trade back and forth', async () => {
  const { net, link, social, engine, clock } = await world({ f2: { stake: 5 } });
  social.activate(2, 'master', { headline: 'both', feed: 'demo', platform: 'deriv' });
  social.activate(1, 'follower'); social.follow(1, 2); social.setSettings(1, 2, { mode: 'auto', stake: 4 });          // 1 follows 2, and 2 follows 1
  await engine.sync(); clock.t += 3000;
  net.masterOpens(1, mc(910)); await settle(300);
  assert.equal(net.buysBy(2).length, 1); assert.equal(net.buysBy(1).length, 0);                                       // one copy and nothing more
  net.masterOpens(2, mc(911)); await settle(300);
  assert.equal(net.buysBy(1).length, 1);                                                                              // 2's own trade does reach 1, once
});
