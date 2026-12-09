import test from 'node:test';
import assert from 'node:assert/strict';
import { CopySocial } from '../server/copysocial.js';
import { CTraderLink } from '../server/ctraderlink.js';
import { CTraderCopyEngine } from '../server/ctradercopy.js';
import { PT } from '../server/ctraderws.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';
import { createHmac } from 'node:crypto';

const quiet = { info() {}, warn() {}, error() {} };
const KEY = 'k'.repeat(40);
const settle = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const yieldSleep = () => new Promise((r) => setTimeout(r, 1));       // a sleep that lets timers run (a plain async no-op would starve the pretend network)

// A pretend cTrader with several people. Person p has a demo account (1000+p) and a live account (2000+p). Events are pushed to every session logged in to the
// account, shaped like the real ones seen in the tests: open = ACCEPTED then FILLED; SL/TP change = ACCEPTED with orderType 4; close = FILLED with closePositionDetail.
function fakeNet() {
  const log = { urls: [], requests: [] }, accounts = new Map(), sessions = [], scopes = new Map();
  const net = { log, accounts, scopes, nextId: 100, closeFailures: 0, rejectOrders: false, closeResult: { gross: -150, commission: -20 } };
  const symbols = [{ symbolId: 1, symbolName: 'EURUSD' }, { symbolId: 2, symbolName: 'VOL30' }];
  const rules = { 1: { minVolume: 100000, stepVolume: 100000, maxVolume: 10000000 }, 2: { minVolume: 20, stepVolume: 1, maxVolume: 12000 } };
  net.addAccount = (person, { live = false, balance = 1000, hedged = true } = {}) => { const id = (live ? 2000 : 1000) + person; accounts.set(id, { id, person, live, balance, hedged, positions: new Map() }); return id; };
  const acctOf = (person, live) => accounts.get((live ? 2000 : 1000) + person);
  const pos = (p) => ({ positionId: p.id, price: p.price, stopLoss: p.sl, takeProfit: p.tp, positionStatus: 1, tradeData: { symbolId: p.symbolId, volume: p.volume, tradeSide: p.side, label: p.label } });
  const emit = (acct, payload, except) => { for (const s of sessions) if (s.account === acct.id && !s.closed) setTimeout(() => s.onmessage && s.onmessage({ data: JSON.stringify({ payloadType: PT.EXECUTION_EVENT, payload }) }), 2); };
  const openEvents = (acct, p, replyTo) => {
    const accepted = { executionType: 2, position: { positionId: p.id, positionStatus: 3, tradeData: { symbolId: p.symbolId, volume: 0, tradeSide: p.side, label: p.label } }, order: { orderId: p.id, closingOrder: false, orderType: 1 } };
    const filled = { executionType: 3, position: { ...pos(p), tradeData: { symbolId: p.symbolId, volume: p.volume, tradeSide: p.side, label: p.label } }, order: { orderId: p.id, closingOrder: false, orderType: 1 }, deal: { dealId: p.id } };
    return [accepted, filled];
  };
  net.open = (person, { live = false, symbolId = 2, side = 1, volume = 200, price = 7000, sl, tp, label, silent = false } = {}) => {
    const acct = acctOf(person, live), p = { id: ++net.nextId, symbolId, side, volume, price, sl, tp, label }; acct.positions.set(p.id, p);
    if (!silent) for (const e of openEvents(acct, p)) emit(acct, e);
    return p.id;
  };
  net.setSlTp = (person, id, sl, tp, live = false) => { const acct = acctOf(person, live), p = acct.positions.get(id); Object.assign(p, { sl, tp });
    emit(acct, { executionType: 2, position: pos(p), order: { orderId: 9, closingOrder: true, orderType: 4 } }); };
  const closeOn = (acct, p, volume) => {
    const closed = Math.min(volume, p.volume), remaining = p.volume - closed; p.volume = remaining;
    const d = { closedVolume: closed, grossProfit: net.closeResult.gross, swap: 0, commission: net.closeResult.commission, moneyDigits: 2 };
    acct.balance += (net.closeResult.gross + net.closeResult.commission) / 100;
    if (remaining <= 0) acct.positions.delete(p.id);
    return [{ executionType: 3, position: { positionId: p.id, positionStatus: remaining > 0 ? 1 : 3, tradeData: { symbolId: p.symbolId, volume: remaining, tradeSide: p.side } }, order: { orderId: 7, closingOrder: true, orderType: 1 }, deal: { dealId: 77, closePositionDetail: d } }];
  };
  net.close = (person, id, volume, live = false) => { const acct = acctOf(person, live), p = acct.positions.get(id); for (const e of closeOn(acct, p, volume ?? p.volume)) emit(acct, e); };
  class WS {
    constructor(url) { log.urls.push(url); this.url = url; this.closed = false; sessions.push(this); setTimeout(() => this.onopen && this.onopen(), 0); }
    reply(m, payloadType, payload) { setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ clientMsgId: m.clientMsgId, payloadType, payload }) }), 0); }
    send(raw) {
      const m = JSON.parse(raw); if (m.payloadType === 51) return; const p = m.payload || {}; log.requests.push({ person: this.person, account: this.account, payloadType: m.payloadType, payload: p });
      const err = (code) => this.reply(m, PT.ERROR_RES, { errorCode: code, description: code });
      switch (m.payloadType) {
        case PT.APP_AUTH_REQ: return this.reply(m, PT.APP_AUTH_RES, {});
        case PT.ACCOUNTS_BY_TOKEN_REQ: {
          this.person = Number(String(p.accessToken).slice(1));
          return this.reply(m, PT.ACCOUNTS_BY_TOKEN_RES, { permissionScope: scopes.get(this.person) || 'SCOPE_VIEW', ctidTraderAccount: [...accounts.values()].filter((a) => a.person === this.person).map((a) => ({ ctidTraderAccountId: a.id, isLive: a.live, traderLogin: a.id, brokerTitleShort: 'Deriv' })) });
        }
        case PT.ACCOUNT_AUTH_REQ: { /* like the real API, the token in the account login says who you are */ this.person = Number(String(p.accessToken).slice(1)); const a = accounts.get(p.ctidTraderAccountId); if (!a || a.person !== this.person) return err('CH_ACCESS_DENIED'); this.account = a.id; return this.reply(m, PT.ACCOUNT_AUTH_RES, {}); }
        case PT.TRADER_REQ: { const a = accounts.get(this.account); return this.reply(m, PT.TRADER_RES, { trader: { balance: Math.round(a.balance * 100), moneyDigits: 2, accountType: a.hedged ? 0 : 1 } }); }
        case PT.SYMBOLS_REQ: return this.reply(m, PT.SYMBOLS_RES, { symbol: symbols });
        case PT.SYMBOL_BY_ID_REQ: return this.reply(m, PT.SYMBOL_BY_ID_RES, { symbol: [{ symbolId: p.symbolId[0], ...rules[p.symbolId[0]] }] });
        case PT.RECONCILE_REQ: return this.reply(m, PT.RECONCILE_RES, { position: [...accounts.get(this.account).positions.values()].map(pos) });
        case PT.NEW_ORDER_REQ: {
          if (scopes.get(this.person) !== 'SCOPE_TRADE') return err('OA_AUTH_FAIL');
          if (net.rejectOrders) return err('TRADING_BAD_VOLUME');
          const a = accounts.get(this.account), id = net.open(this.person, { live: a.live, symbolId: p.symbolId, side: p.tradeSide, volume: p.volume, price: 7001, label: p.label, silent: true }), np = a.positions.get(id);
          const [acc, fill] = openEvents(a, np); this.reply(m, PT.EXECUTION_EVENT, acc); setTimeout(() => emit(a, fill), 4); return;
        }
        case PT.AMEND_POSITION_SLTP_REQ: { const a = accounts.get(this.account), q = a.positions.get(p.positionId); if (!q) return err('POSITION_NOT_FOUND'); if (p.stopLoss !== undefined) q.sl = p.stopLoss; if (p.takeProfit !== undefined) q.tp = p.takeProfit;
          return this.reply(m, PT.EXECUTION_EVENT, { executionType: 2, position: pos(q), order: { orderId: 9, closingOrder: true, orderType: 4 } }); }
        case PT.CLOSE_POSITION_REQ: {
          const a = accounts.get(this.account), q = a.positions.get(p.positionId); if (!q) return err('POSITION_NOT_FOUND');
          if (net.closeFailures > 0) { net.closeFailures--; return err('TRADING_BAD_STOPS'); }
          const [fill] = closeOn(a, q, p.volume);
          this.reply(m, PT.EXECUTION_EVENT, { executionType: 2, position: pos({ ...q, volume: q.volume + p.volume }), order: { closingOrder: true, orderType: 1 } }); setTimeout(() => emit(a, fill), 4); return;
        }
        default: return err('INVALID_REQUEST');
      }
    }
    close() { this.closed = true; this.onclose && this.onclose(); }
  }
  net.WS = WS; net.requests = (t) => log.requests.filter((r) => r.payloadType === t);
  return net;
}

// The world: master 1 (cTrader, demo feed, balance 10000), follower 2 (auto, demo balance 1000, trading link), follower 3 (manual, demo balance 2000, trading link).
async function world({ mode = 'demo', follower2 = {}, follower3 = {}, f2Scope = 'trading', feed = 'demo', engineOver = {}, before = null, net = fakeNet(), hedged2 = true } = {}) {
  const clock = { t: 1_800_000_000_000 }, notes = [];
  net.addAccount(1, { balance: 10000 }); net.addAccount(1, { live: true, balance: 10000 });
  net.addAccount(2, { balance: 1000, hedged: hedged2 }); net.addAccount(2, { live: true, balance: 1000 }); net.addAccount(3, { balance: 2000 });
  net.scopes.set(1, 'SCOPE_VIEW'); net.scopes.set(2, f2Scope === 'trading' ? 'SCOPE_TRADE' : 'SCOPE_VIEW'); net.scopes.set(3, 'SCOPE_TRADE');
  const fetchImpl = async (u) => ({ ok: true, status: 200, json: async () => ({ accessToken: 'T' + new URL(u).searchParams.get('code').slice(1), refreshToken: 'R', expiresIn: 864000 }) });
  const link = new CTraderLink({ clientId: 'cid', clientSecret: 'SECRET', redirect: 'https://x/ctrader/callback', key: KEY, fetchImpl, wsImpl: net.WS, now: () => clock.t });
  for (const [id, scope] of [[1, 'accounts'], [2, f2Scope], [3, 'trading']]) await link.finish({ nonce: link.start(id, scope).nonce, code: 'c' + id });
  const social = new CopySocial({ now: () => clock.t });
  for (const [id, n] of [[1, 'Alice'], [2, 'Bob'], [3, 'Cara']]) social.touch(id, n);
  social.activate(1, 'master', { headline: 'VOL', feed, platform: 'ctrader' }); social.activate(2, 'follower'); social.activate(3, 'follower');
  social.follow(2, 1); social.setSettings(2, 1, { mode: 'auto', ...follower2 });
  social.follow(3, 1); social.setSettings(3, 1, { mode: 'manual', ...follower3 });
  if (before) before(net);                                                       // positions the master already had before watching started
  const engine = new CTraderCopyEngine({ social, ctrader: link, mode, now: () => clock.t, sleep: yieldSleep, log: quiet, notify: async (id, text) => notes.push([id, text]), settleMs: 400, ...engineOver });
  await engine.sync(); await settle(30);
  return { net, link, social, engine, clock, notes };
}
const ordersBy = (net, person) => net.log.requests.filter((r) => r.payloadType === PT.NEW_ORDER_REQ && r.person === person);
const posOf = (net, id) => [...net.accounts.get(id).positions.values()];

test('auto copy: the master opens a position and the follower gets a proportional one on their demo account; the master\'s account is only listened to', async () => {
  const { net, engine, notes } = await world();
  net.open(1, { volume: 200 }); await settle();
  const o = ordersBy(net, 2); assert.equal(o.length, 1);
  assert.deepEqual([o[0].payload.symbolId, o[0].payload.orderType, o[0].payload.tradeSide, o[0].payload.volume, o[0].payload.label], [2, 1, 1, 20, 'bjeff-copy']);   // 200 x (1000 / 10000) = 20
  assert.equal(posOf(net, 1002).length, 1); assert.equal(posOf(net, 1002)[0].volume, 20);
  assert.equal(net.log.requests.filter((r) => r.person === 1 && [PT.NEW_ORDER_REQ, PT.CLOSE_POSITION_REQ, PT.AMEND_POSITION_SLTP_REQ].includes(r.payloadType)).length, 0);   // watching never trades
  assert.deepEqual(net.log.urls.filter((u) => u.includes('live.')), []);                                           // everything on the demo connection
  const v = engine.view(2); assert.deepEqual([v.open.length, v.open[0].type, v.open[0].volume, v.open[0].symbol, v.open[0].platform], [1, 'BUY', 20, 'VOL30', 'ctrader']);
  assert.ok(notes.some(([id, t]) => id === 2 && /Copied Alice: BUY VOL30/.test(t)));
  assert.equal(ordersBy(net, 3).length, 0); assert.equal(engine.view(3).offers.length, 1);                          // the manual follower gets an offer instead
});

test('sizing: proportional x scale, a fixed multiple, rounded down to the step; a share below the smallest size is skipped, never rounded up', async () => {
  const a = await world({ follower2: { scale: 2 } }); a.net.open(1, { volume: 205 }); await settle();
  assert.equal(ordersBy(a.net, 2)[0].payload.volume, 41);                                                          // 205 x 0.1 x 2 = 41
  const b = await world({ follower2: { sizing: 'multiple', scale: 0.5 } }); b.net.open(1, { volume: 333 }); await settle();
  assert.equal(ordersBy(b.net, 2)[0].payload.volume, 166);                                                         // 333 x 0.5 = 166.5 -> 166, whatever the balances are
  const c = await world(); c.net.open(1, { volume: 100 }); await settle();                                          // 100 x 0.1 = 10, the smallest is 20
  assert.equal(ordersBy(c.net, 2).length, 0); assert.match(c.engine.view(2).recent[0].reason, /below the smallest size/);
  const d = await world({ follower2: { sizing: 'multiple', scale: 10 } }); d.net.open(1, { volume: 5000 }); await settle();
  assert.equal(ordersBy(d.net, 2)[0].payload.volume, 12000);                                                       // capped at the symbol's maximum
});

test('stop loss and take profit: mirrored when the master sets or changes them, and applied after the fill when the master already had them', async () => {
  const a = await world(); const id = a.net.open(1, { volume: 200 }); await settle();
  a.net.setSlTp(1, id, 6900, 7100); await settle();
  const mine = posOf(a.net, 1002)[0]; assert.deepEqual([mine.sl, mine.tp], [6900, 7100]);
  a.net.setSlTp(1, id, 6950, 7100); await settle(); assert.equal(posOf(a.net, 1002)[0].sl, 6950);
  const amends = a.net.requests(PT.AMEND_POSITION_SLTP_REQ).filter((r) => r.person === 2); assert.equal(amends.length, 2); assert.equal(amends[0].payload.positionId, mine.id);
  const b = await world(); b.net.open(1, { volume: 200, sl: 6800, tp: 7300 }); await settle(200);                 // the fill already carries them
  assert.deepEqual([posOf(b.net, 1002)[0].sl, posOf(b.net, 1002)[0].tp], [6800, 7300]);
});

test('close: a full close of the master closes the follower\'s copy, records the money result and the day\'s loss', async () => {
  const { net, engine, notes } = await world();
  const id = net.open(1, { volume: 200 }); await settle();
  net.close(1, id); await settle(200);
  assert.equal(posOf(net, 1002).length, 0);
  const cl = net.requests(PT.CLOSE_POSITION_REQ).filter((r) => r.person === 2); assert.equal(cl.length, 1); assert.equal(cl[0].payload.volume, 20);
  assert.equal(engine.view(2).open.length, 0); assert.deepEqual([engine.view(2).recent[0].state, engine.view(2).recent[0].profit], ['closed', -1.7]); assert.equal(engine.view(2).lostToday, 1.7);
  assert.ok(notes.some(([i, t]) => i === 2 && /Closed your copy.*-1\.7/.test(t)));
});

test('close: a partial close of the master closes the same share of the copy; the last close takes whatever is left', async () => {
  const { net, engine } = await world({ follower2: { sizing: 'multiple', scale: 1 } });
  const id = net.open(1, { volume: 400 }); await settle();
  assert.equal(posOf(net, 1002)[0].volume, 400);
  net.close(1, id, 100); await settle(200);                                                                         // a quarter
  assert.equal(posOf(net, 1002)[0].volume, 300); assert.equal(engine.view(2).open[0].volume, 300);
  net.close(1, id, 150); await settle(200);                                                                         // 150 of the remaining 300 = half
  assert.equal(posOf(net, 1002)[0].volume, 150);
  net.close(1, id); await settle(200);                                                                              // the rest
  assert.equal(posOf(net, 1002).length, 0); assert.equal(engine.view(2).open.length, 0);
});

test('close: if the follower\'s position is already gone (their own stop loss or a manual close), the copy is just finished', async () => {
  const { net, engine } = await world();
  const id = net.open(1, { volume: 200 }); await settle();
  net.accounts.get(1002).positions.clear();                                                                         // closed on their side
  net.close(1, id); await settle(250);
  assert.equal(engine.view(2).open.length, 0); assert.equal(engine.view(2).recent[0].state, 'closed');
});

test('close: a failed close is retried and finally done on the next tick', async () => {
  const net = fakeNet(); net.closeFailures = 9;
  const { engine } = await world({ net, follower2: {} });
  const id = net.open(1, { volume: 200 }); await settle();
  net.close(1, id); await settle(500);
  assert.equal(engine.view(2).open[0].state, 'close_failed');
  net.closeFailures = 0; await engine.sync(); await settle(200);
  assert.equal(engine.view(2).open.length, 0);
});

test('manual copy: an offer is made and nothing is placed until it is accepted; it can be skipped, expires after 60 seconds, and ends when the master closes', async () => {
  const { net, engine, clock } = await world();
  const id = net.open(1, { volume: 500 }); await settle();
  const offers = engine.view(3).offers; assert.equal(offers.length, 1); assert.deepEqual([offers[0].symbol, offers[0].type, offers[0].volume, offers[0].secondsLeft, offers[0].platform], ['VOL30', 'BUY', 500, 60, 'ctrader']);
  assert.equal(ordersBy(net, 3).length, 0);
  assert.equal((await engine.acceptOffer(2, offers[0].id)).ok, false);                                              // someone else's offer
  const r = await engine.acceptOffer(3, offers[0].id); assert.equal(r.ok, true);
  assert.equal(ordersBy(net, 3)[0].payload.volume, 100);                                                            // 500 x (2000 / 10000)
  assert.equal((await engine.acceptOffer(3, offers[0].id)).ok, false);
  const id2 = net.open(1, { volume: 500 }); await settle(); const o2 = engine.view(3).offers[0];
  assert.equal(engine.skipOffer(3, o2.id), true); assert.equal(engine.skipOffer(3, o2.id), false);
  net.open(1, { volume: 500 }); await settle(); const o3 = engine.view(3).offers[0]; clock.t += 61_000;
  assert.match((await engine.acceptOffer(3, o3.id)).reason, /ended/);
  clock.t -= 61_000; const id4 = net.open(1, { volume: 500 }); await settle(); const o4 = engine.view(3).offers[0]; net.close(1, id4); await settle(100);
  assert.match((await engine.acceptOffer(3, o4.id)).reason, /ended|closed/);
  assert.ok(id && id2);
});

test('safety: with the engine off nothing is watched; positions already open when watching starts are never copied; a repeated fill is copied once', async () => {
  const off = await world({ mode: 'off' }); assert.deepEqual(off.net.log.urls, []);
  const { net, engine } = await world({ before: (n) => n.open(1, { volume: 400, silent: true }) });
  net.open(1, { volume: 200 }); await settle();
  assert.equal(ordersBy(net, 2).length, 1); assert.equal(ordersBy(net, 2)[0].payload.volume, 20);                    // the older 400 position was not copied
  const again = net.open(1, { volume: 300 }); await settle();
  const p = net.accounts.get(1001).positions.get(again), fill = { executionType: 3, position: { positionId: again, price: 7000, positionStatus: 1, tradeData: { symbolId: 2, volume: 300, tradeSide: 1 } }, order: { closingOrder: false, orderType: 1 }, deal: { dealId: again } };
  for (const s of net.log.requests.length ? [] : []) void s;                                                        // (the duplicate is injected below)
  assert.ok(p); const before = ordersBy(net, 2).length;
  for (const sess of [...engine.watchers.values()]) sess.ses.ws.onmessage({ data: JSON.stringify({ payloadType: PT.EXECUTION_EVENT, payload: fill }) });
  await settle(); assert.equal(ordersBy(net, 2).length, before);
});

test('safety: demo mode never touches a live account; live needs mode live AND a live master feed; read-only links, netting accounts and missing links are skipped with a reason', async () => {
  const a = await world({ mode: 'demo', follower2: { account: 'live' }, feed: 'live' }); a.net.open(1, { live: true, volume: 200 }); await settle();
  assert.equal(ordersBy(a.net, 2).length, 0); assert.match(a.engine.view(2).recent[0].reason, /Live copying is not switched on/); assert.equal(a.net.log.requests.some((r) => r.account === 2002), false);
  const b = await world({ mode: 'live', follower2: { account: 'live' }, feed: 'demo' }); b.net.open(1, { volume: 200 }); await settle();
  assert.equal(ordersBy(b.net, 2).length, 0); assert.match(b.engine.view(2).recent[0].reason, /demo trades/);
  const c = await world({ mode: 'live', follower2: { account: 'live' }, feed: 'live' }); c.net.open(1, { live: true, volume: 200 }); await settle();
  assert.equal(ordersBy(c.net, 2).length, 1); assert.equal(ordersBy(c.net, 2)[0].account, 2002);
  const d = await world({ f2Scope: 'accounts' }); d.net.open(1, { volume: 200 }); await settle();
  assert.equal(ordersBy(d.net, 2).length, 0); assert.match(d.engine.view(2).recent[0].reason, /read-only/);
  const e = await world({ hedged2: false }); e.net.open(1, { volume: 200 }); await settle();
  assert.equal(ordersBy(e.net, 2).length, 0); assert.match(e.engine.view(2).recent[0].reason, /hedging/);
  const f = await world(); f.link.unlink(2); f.net.open(1, { volume: 200 }); await settle(); assert.match(f.engine.view(2).recent[0].reason, /not linked/);
});

test('safety: a rejected order is reported to the follower and nothing is recorded as open', async () => {
  const net = fakeNet(); net.rejectOrders = true;
  const { engine, notes } = await world({ net }); net.open(1, { volume: 200 }); await settle();
  assert.equal(engine.view(2).open.length, 0); assert.match(engine.view(2).recent[0].reason, /TRADING_BAD_VOLUME/); assert.ok(notes.some(([i, t]) => i === 2 && /Could not copy/.test(t)));
});

test('risk: the most open copies stops more; there is no daily loss stop, losses are only counted for the day', async () => {
  const a = await world({ follower2: { maxOpen: 1 } });
  const id1 = a.net.open(1, { volume: 200 }); await settle(); a.net.open(1, { volume: 200 }); await settle();
  assert.equal(ordersBy(a.net, 2).length, 1); assert.match(a.engine.view(2).recent[0].reason, /limit/);
  a.net.close(1, id1); await settle(200); a.net.open(1, { volume: 250 }); await settle(); assert.equal(ordersBy(a.net, 2).length, 2);      // 250 leaves room above the minimum even after the small loss changed the balances
  const b = await world({});
  for (let i = 0; i < 2; i++) { const id = b.net.open(1, { volume: 250 }); await settle(); b.net.close(1, id); await settle(200); }       // two losses of 1.70
  assert.equal(b.engine.view(2).lostToday, 3.4); b.net.open(1, { volume: 250 }); await settle();
  assert.equal(ordersBy(b.net, 2).length, 3);                      // no daily loss stop: copying carries on after the losses
  b.clock.t += 86_400_000; assert.equal(b.engine.view(2).lostToday, 0);
});

test('restart: saved copies are closed if the master closed while the server was down, and kept if still open', async () => {
  const a = await world(); const id1 = a.net.open(1, { volume: 200 }); await settle(); const id2 = a.net.open(1, { volume: 200 }); await settle();
  const saved = JSON.parse(JSON.stringify(a.engine.exportState())); assert.equal(saved.copies.length, 2);
  a.engine.stop(); a.net.close(1, id1); a.net.accounts.get(1001).positions.delete(id1);                              // closed on the master while we are down (no one is listening)
  const b = new CTraderCopyEngine({ social: a.social, ctrader: a.link, mode: 'demo', now: () => a.clock.t, sleep: yieldSleep, log: quiet, settleMs: 400 });
  assert.equal(b.importState(saved), 2);
  await b.sync(); await settle(300);
  const open = b.view(2).open; assert.equal(open.length, 1); assert.equal(open[0].key.split(':')[1], String(id2));
  assert.equal(a.net.requests(PT.CLOSE_POSITION_REQ).filter((r) => r.person === 2).length, 1);
});

test('orphans: a master who can no longer be watched leaves copies open and tells the follower once', async () => {
  const { net, link, engine, notes } = await world();
  net.open(1, { volume: 200 }); await settle();
  link.unlink(1); await engine.sync(); await engine.sync();
  assert.equal(notes.filter(([i, t]) => i === 2 && /can no longer be watched/.test(t)).length, 1); assert.equal(engine.view(2).open.length, 1);
});

test('feed switch: when the master moves between demo and live the other account is watched', async () => {
  const { net, social, engine } = await world({ mode: 'live' });
  assert.deepEqual(net.log.urls.map((u) => u.includes('demo.') ? 'demo' : 'live'), ['demo']);
  social.activate(1, 'master', { feed: 'live' }); await engine.sync(); await settle(30);
  assert.deepEqual(net.log.urls.map((u) => u.includes('demo.') ? 'demo' : 'live'), ['demo', 'live']);
});

test('platform: a Deriv Options master is ignored by this engine', async () => {
  const { net, social, engine } = await world();
  social.activate(1, 'master', { platform: 'deriv' }); await engine.sync(); net.open(1, { volume: 200 }); await settle();
  assert.equal(ordersBy(net, 2).length, 0);
});

test('saving: open copies, losses and recent results survive; junk and old losses are dropped', async () => {
  const a = await world(); const id = a.net.open(1, { volume: 200 }); await settle(); a.net.close(1, id); await settle(200); a.net.open(1, { volume: 250 }); await settle();
  const saved = JSON.parse(JSON.stringify(a.engine.exportState()));
  assert.equal(saved.copies.length, 1); assert.equal(saved.loss[2].spent, 1.7); assert.equal(saved.recent[2][0].state, 'closed');
  const e = new CTraderCopyEngine({ social: a.social, ctrader: a.link, now: () => a.clock.t, log: quiet });
  assert.equal(e.importState(saved), 1); assert.equal(e.view(2).lostToday, 1.7); assert.equal(e.view(2).open.length, 1);
  const j = new CTraderCopyEngine({ social: a.social, ctrader: a.link, now: () => a.clock.t, log: quiet });
  assert.equal(j.importState(null), 0);
  assert.equal(j.importState({ copies: [null, { follower: 'x' }, { ...saved.copies[0], account: 'paper' }, { ...saved.copies[0], volume: 'abc' }, { ...saved.copies[0], symbolId: 0 }], loss: { 2: { day: '1999-01-01', spent: 5 } }, recent: { 2: 'no' } }), 0);
  assert.equal(j.view(2).lostToday, 0);
});

// ---- the routes: roles with a platform, sizing settings, link scopes, merged activity, offers and closes by prefix
const TOKEN = '123456:TEST';
const login = (id) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: 'T' + id }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex'));
  return p.toString();
};
test('routes: a cTrader master and followers end to end: platform, sizing, scope, balances, activity, offers, close', async () => {
  const w = await world();
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1' };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, ctrader: w.link, social: w.social, ctEngine: w.engine, bot: { send() {}, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const call = async (id, path, body) => { const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-telegram-init-data': login(id), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  try {
    const me = (await call(2, '/api/copy/me')).body; assert.deepEqual([me.ctLinked, me.ctScope, me.following[0].platform, me.following[0].sizing, me.following[0].scale], [true, 'trading', 'ctrader', 'proportional', 1]);
    assert.equal((await call(1, '/api/copy/role', { role: 'master', platform: 'mt5' })).status, 400);
    assert.equal((await call(1, '/api/copy/role', { role: 'master', platform: 'ctrader' })).body.master.platform, 'ctrader');
    const s = await call(2, '/api/copy/settings', { master: 1, sizing: 'multiple', scale: 0.5 }); assert.deepEqual([s.body.following[0].sizing, s.body.following[0].scale], ['multiple', 0.5]);
    assert.equal((await call(2, '/api/copy/settings', { master: 1, scale: 50 })).status, 400); assert.equal((await call(2, '/api/copy/settings', { master: 1, sizing: 'lots' })).status, 400);
    // automatic copying for a cTrader master needs a cTrader link with the trading permission
    w.link.unlink(3); assert.equal((await call(3, '/api/copy/settings', { master: 1, mode: 'auto' })).status, 400);
    await w.link.finish({ nonce: w.link.start(3, 'accounts').nonce, code: 'c3' }); assert.match((await call(3, '/api/copy/settings', { master: 1, mode: 'auto' })).body.error, /trading permission/);
    await w.link.finish({ nonce: w.link.start(3, 'trading').nonce, code: 'c3' }); assert.equal((await call(3, '/api/copy/settings', { master: 1, mode: 'auto' })).status, 200);
    await call(2, '/api/copy/settings', { master: 1, sizing: 'proportional', scale: 1 }); await call(3, '/api/copy/settings', { master: 1, mode: 'manual' });
    // the light account list for the card
    const bal = (await call(2, '/api/ctrader/balances')).body; assert.deepEqual([bal.linked, bal.scope, bal.accounts.map((a) => [a.live, a.balance, a.hedged])], [true, 'trading', [[true, 1000, true], [false, 1000, true]]]);
    assert.equal((await call(9, '/api/ctrader/balances')).body.linked, false);
    // the start route takes the scope, and the login address carries it
    const urlOf = async (id, q) => { const { body } = await call(id, '/api/ctrader/start' + q); const n = new URL(body.url).searchParams.get('n'); return new URL(w.link.authUrlFor(n)).searchParams.get('scope'); };
    assert.deepEqual([await urlOf(2, '?scope=trading'), await urlOf(2, '?scope=accounts'), await urlOf(2, '?scope=bogus'), await urlOf(2, '')], ['trading', 'accounts', 'accounts', 'accounts']);
    // merged activity: an offer for the manual follower, an open copy for the auto one
    const posId = w.net.open(1, { volume: 500 }); await settle(200);
    const act2 = (await call(2, '/api/copy/activity')).body, act3 = (await call(3, '/api/copy/activity')).body;
    assert.equal(act2.open.length, 1); assert.equal(act2.open[0].platform, 'ctrader'); assert.equal(act3.offers.length, 1); assert.match(act3.offers[0].id, /^ct-/);
    assert.equal((await call(3, '/api/copy/me')).body.pendingOffers, 1);
    assert.equal((await call(2, '/api/copy/offer', { offer: act3.offers[0].id })).status, 400);                    // not theirs
    const acc = await call(3, '/api/copy/offer', { offer: act3.offers[0].id }); assert.equal(acc.status, 200); assert.equal(acc.body.open.length, 1);
    assert.equal((await call(3, '/api/copy/close', { copy: act2.open[0].key })).status, 400);                      // not theirs
    const closed = await call(2, '/api/copy/close', { copy: act2.open[0].key }); assert.equal(closed.status, 200); assert.equal(closed.body.open.length, 0);
    assert.equal((await call(3, '/api/copy/offer', { offer: 'ct-nope', action: 'skip' })).body.ok, false);
    assert.ok(posId);
  } finally { await app.stop(); }
});

// ---- being a master AND a follower at the same time
// Person 2 follows master 1 (automatic) and is also a master with follower 4. Copies placed on person 2 carry the engine's label and must never be copied on to 4.
async function both(extra = {}) {
  const w = await world(extra), { net, link, social } = w;
  net.addAccount(4, { balance: 500 }); net.scopes.set(4, 'SCOPE_TRADE'); net.scopes.set(2, 'SCOPE_TRADE');
  await link.finish({ nonce: link.start(4, 'trading').nonce, code: 'c4' });
  social.touch(4, 'Dan'); social.activate(4, 'follower'); social.activate(2, 'master', { headline: 'both', feed: 'demo', platform: 'ctrader' });
  social.follow(4, 2); social.setSettings(4, 2, { mode: 'auto' });
  await w.engine.sync(); await settle(60);                                                                           // person 2's own account is now watched as well
  return w;
}
test('both roles: a copy placed on a person who is also a master is NOT copied on to their followers; their own trades are', async () => {
  const { net, engine } = await both();
  net.open(1, { volume: 500 }); await settle(250);                                                                    // master 1 trades, follower 2 copies it
  assert.equal(ordersBy(net, 2).length, 1); assert.equal(ordersBy(net, 2)[0].payload.label, 'bjeff-copy');
  assert.equal(ordersBy(net, 4).length, 0);                                                                           // ...and 2's copy is not passed on to 4
  net.open(2, { volume: 300 }); await settle(250);                                                                    // person 2 now makes a real trade of their own
  assert.equal(ordersBy(net, 4).length, 1); assert.equal(ordersBy(net, 4)[0].payload.volume, 150);                    // 300 x (500 / 1000)
  assert.equal(engine.view(4).open.length, 1); assert.equal(engine.view(2).open.length, 1);                           // each sees only what they own
});

test('both roles: two people following each other never bounce a trade back and forth', async () => {
  const { net, link, social, engine } = await both();
  net.scopes.set(1, 'SCOPE_TRADE'); await link.finish({ nonce: link.start(1, 'trading').nonce, code: 'c1' });
  social.activate(1, 'follower'); social.follow(1, 2); social.setSettings(1, 2, { mode: 'auto' });                  // 1 follows 2, and 2 follows 1
  await engine.sync(); await settle(60);
  net.open(1, { volume: 500 }); await settle(350);
  assert.equal(net.requests(PT.NEW_ORDER_REQ).length, 1);                                                            // one copy (onto 2) and nothing more: no loop
  assert.equal(ordersBy(net, 1).length, 0); assert.equal(ordersBy(net, 4).length, 0);
  net.open(2, { volume: 300 }); await settle(350);
  assert.equal(ordersBy(net, 1).length, 1); assert.equal(ordersBy(net, 4).length, 1); assert.equal(net.requests(PT.NEW_ORDER_REQ).length, 3);   // 2's own trade goes to both 1 and 4, once
});

test('both roles: a copy that closes is not mistaken for a master trade closing, and the roles work independently', async () => {
  const { net, social, engine } = await both();
  const id1 = net.open(1, { volume: 500 }); await settle(250);
  net.close(1, id1); await settle(300);
  assert.equal(engine.view(2).open.length, 0); assert.equal(net.requests(PT.CLOSE_POSITION_REQ).filter((r) => r.person === 4).length, 0);   // 4 had nothing to close
  social.deactivate(2, 'follower'); assert.deepEqual([social.me(2).follower, !!social.me(2).master], [false, true]);   // switching one role off leaves the other on
  assert.equal(social.copyTargets(2).length, 1);
});

// ---- the copy-trading experience features (see copyledger.js and copysocial.js)
test('stats: the engine records the master\'s own trades with their result, and each copy placed (count, volume, lag)', async () => {
  const { net, engine } = await world();
  const id = net.open(1, { volume: 5000 }); await settle(); net.close(1, id); await settle(200);
  const s = engine.ledger.stats(1, 0); assert.deepEqual([s.trades, s.profit, s.wins, s.losses], [1, -1.7, 0, 1]);
  const i = engine.ledger.info(1); assert.deepEqual([i.copiedTrades, i.copiedVolume, i.avgLagMs], [1, 5, 0]);        // 5 units copied, placed 0 ms after the master (the test clock stands still)
  assert.equal(engine.ledger.closedCopies(2, 'demo'), 1); assert.equal(engine.ledger.net(2, 1), -1.7);
  assert.equal(engine.ledger.recent(1)[0].symbol, 'VOL30');
});

test('filters: symbols to copy or skip and the biggest trade to copy; each skip says why and is sent to Telegram unless muted', async () => {
  const a = await world({ follower2: { symbolMode: 'only', symbols: 'EURUSD' } });
  a.net.open(1, { volume: 200 }); await settle();
  assert.equal(ordersBy(a.net, 2).length, 0); assert.match(a.engine.view(2).recent[0].reason, /not in your list of symbols to copy/);
  assert.ok(a.notes.some(([i, t]) => i === 2 && /Skipped Alice's VOL30/.test(t)));
  a.social.setNotify(2, { skipped: false }); const mine = () => a.notes.filter(([i]) => i === 2).length, before = mine(); a.net.open(1, { volume: 200 }); await settle();
  assert.equal(mine(), before);                                                              // muted: still recorded in Activity, not sent
  const b = await world({ follower2: { symbolMode: 'skip', symbols: 'vol30, xauusd' } }); b.net.open(1, { volume: 200 }); await settle();
  assert.equal(ordersBy(b.net, 2).length, 0); assert.match(b.engine.view(2).recent[0].reason, /in your list of symbols to skip/);
  const c = await world({ follower2: { skipAbove: 1 } }); c.net.open(1, { volume: 200 }); await settle();     // 200 = 2 units, above the limit of 1
  assert.equal(ordersBy(c.net, 2).length, 0); assert.match(c.engine.view(2).recent[0].reason, /bigger than your limit of 1 units/);
});

test('pause and panic: a paused follow copies nothing, and the panic button closes every copy (and can pause everything)', async () => {
  const a = await world(); a.social.pause(2, null, true);
  a.net.open(1, { volume: 200 }); await settle(); assert.equal(ordersBy(a.net, 2).length, 0);
  a.social.pause(2, 1, false); a.net.open(1, { volume: 200 }); await settle(); a.net.open(1, { volume: 200 }); await settle();
  assert.equal(ordersBy(a.net, 2).length, 2);
  const r = await a.engine.closeAll(2); assert.deepEqual([r.closed, r.failed], [2, 0]); assert.equal(posOf(a.net, 1002).length, 0); assert.equal(a.engine.view(2).open.length, 0);
  a.net.open(1, { volume: 250 }); await settle(); const r2 = await a.engine.closeAll(2, { pause: true });   // 250: the two small losses above shrank the follower's balance assert.equal(r2.closed, 1); assert.equal(a.social.followOf(2, 1).paused, true);
});

test('reverse: the follower takes the other side, and the master\'s stop loss / take profit are not copied onto it', async () => {
  const a = await world({ follower2: { reverse: true } });
  a.net.open(1, { volume: 200, side: 1, sl: 6900, tp: 7100 }); await settle(200);
  const mine = posOf(a.net, 1002)[0]; assert.equal(mine.side, 2); assert.equal(a.net.requests(PT.AMEND_POSITION_SLTP_REQ).filter((r) => r.person === 2).length, 0);
  assert.equal(a.engine.view(2).open[0].reversed, true); assert.equal(a.engine.view(2).open[0].type, 'SELL');
});

test('total loss stop: when the net result with a master reaches the follower\'s own limit the follow is paused, and resuming starts a fresh count', async () => {
  const a = await world({ follower2: { stopTotal: 3 } });
  a.social.onResume = (f, m) => a.engine.ledger.resetNet(f, m);
  for (let i = 0; i < 2; i++) { const id = a.net.open(1, { volume: 250 }); await settle(); a.net.close(1, id); await settle(200); }       // two losses of 1.70
  assert.equal(a.engine.ledger.net(2, 1), -3.4); assert.equal(a.social.followOf(2, 1).paused, true);
  assert.ok(a.notes.some(([i, t]) => i === 2 && /Paused copying Alice/.test(t)));
  a.net.open(1, { volume: 250 }); await settle(); assert.equal(ordersBy(a.net, 2).length, 2);                       // nothing new while paused
  a.social.setSettings(2, 1, { paused: false }); assert.equal(a.engine.ledger.net(2, 1), 0);
});

test('notes, preview and admin view: copiers of a trade are known, the typical copy size is shown, the admin view lists watchers, copies and errors', async () => {
  const a = await world(); const id = a.net.open(1, { volume: 5000 }); await settle();
  assert.deepEqual(a.engine.copiersOf(1, id), [2]); assert.equal(a.engine.ledger.setNote(1, id, 'London open breakout <b>').note, 'London open breakout b');
  assert.equal(a.engine.view(2).open[0].note, 'London open breakout b');
  const p = a.engine.preview(2, 1); assert.deepEqual([p.known, p.masterUnits, p.yourUnits], [true, 50, 5]);
  const v = a.engine.adminView(); assert.equal(v.watchers[0].master, 1); assert.equal(v.open[0].followerName, 'Bob'); assert.ok(Array.isArray(v.errors));
  assert.equal((await world()).engine.preview(2, 1).known, false);                                           // no trade seen yet
});

// ---- "pass on": a master who copies someone can choose to share those trades with their own followers
test('pass on: with the switch on, a trade a master copies from another master reaches their followers; the note says where it came from', async () => {
  const { net, social, engine } = await both();
  assert.equal(social.rulesOf(2).passOn, false);                                                                       // off to start
  assert.ok(social.setRules(2, { passOn: true }).ok); assert.equal(social.rulesOf(2).passOn, true); assert.equal(social.me(2).master.rules.passOn, true);
  const id1 = net.open(1, { volume: 500 }); await settle(500);                                                         // master 1 trades, 2 copies it, and 2's copy is passed on to 4
  assert.equal(ordersBy(net, 2).length, 1); assert.equal(ordersBy(net, 4).length, 1); assert.equal(ordersBy(net, 4)[0].payload.label, 'bjeff-copy');
  assert.equal(engine.view(4).open.length, 1); assert.match(engine.view(4).open[0].note, /Copied from Alice/);
  net.close(1, id1); await settle(700);                                                                                // 1 closes: 2's copy closes, and so does 4's
  assert.equal(engine.view(2).open.length, 0); assert.equal(engine.view(4).open.length, 0);
  assert.ok(net.requests(PT.CLOSE_POSITION_REQ).filter((r) => r.person === 4).length >= 1);
});
test('pass on: switched back off, copies are not passed on again; the switch is refused for non-masters and kept in a saved state', async () => {
  const { net, social } = await both();
  social.setRules(2, { passOn: true }); social.setRules(2, { passOn: false });
  net.open(1, { volume: 500 }); await settle(400); assert.equal(ordersBy(net, 2).length, 1); assert.equal(ordersBy(net, 4).length, 0);
  assert.equal(social.setRules(4, { passOn: true }).ok, false);                                                        // 4 is not a master
  social.setRules(2, { passOn: true }); const s2 = JSON.parse(JSON.stringify(social.exportState())); const again = new CopySocial({}); again.importState(s2); assert.equal(again.rulesOf(2).passOn, true);
});
test('pass on: two masters who copy each other with the switch on never loop, and a trade is never passed back to a master it came through', async () => {
  const { net, link, social, engine } = await both();
  net.scopes.set(1, 'SCOPE_TRADE'); await link.finish({ nonce: link.start(1, 'trading').nonce, code: 'c1' });
  social.activate(1, 'follower'); social.follow(1, 2); social.setSettings(1, 2, { mode: 'auto' });                      // 1 follows 2, and 2 follows 1
  social.setRules(2, { passOn: true }); social.setRules(1, { passOn: true });
  await engine.sync(); await settle(60);
  net.open(1, { volume: 500 }); await settle(800);
  assert.equal(ordersBy(net, 2).length, 1); assert.equal(ordersBy(net, 4).length, 1);                                   // onto 2, then on to 4
  assert.equal(ordersBy(net, 1).length, 0);                                                                           // never back onto 1
  assert.equal(net.requests(PT.NEW_ORDER_REQ).length, 2);
});
