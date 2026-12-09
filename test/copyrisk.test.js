import test from 'node:test';
import assert from 'node:assert/strict';
import { CopySocial } from '../server/copysocial.js';
import { CTraderLink } from '../server/ctraderlink.js';
import { CTraderCopyEngine } from '../server/ctradercopy.js';
import { PT } from '../server/ctraderws.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';
import { createHmac } from 'node:crypto';
import { symbolOff, RISK_DEFAULTS, GUARD_DEFAULTS, MASTER_RULES_DEFAULTS, normRisk, normGuard, normRules, parseFixedLots, pipSize, effectiveExits, riskVolume, capVolume, inSessions, weekendClosed, weekendCloseAt, newsState, parseNewsTime, trailStart, breakEvenStop, improvesStop, profitPips } from '../server/copyrisk.js';

// Optional risk rules for copy trading. Part 1: the pure rules. Part 2: the engine against a pretend cTrader (same pretend network as ctradercopy.test.js, plus prices, margins and floating results).
const quiet = { info() {}, warn() {}, error() {} };
const KEY = 'k'.repeat(40);
const settle = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const yieldSleep = () => new Promise((r) => setTimeout(r, 1));       // a sleep that lets timers run (a plain async no-op would starve the pretend network)

// A pretend cTrader with several people. Person p has a demo account (1000+p) and a live account (2000+p). Events are pushed to every session logged in to the
// account, shaped like the real ones seen in the tests: open = ACCEPTED then FILLED; SL/TP change = ACCEPTED with orderType 4; close = FILLED with closePositionDetail.
function fakeNet() {
  const log = { urls: [], requests: [] }, accounts = new Map(), sessions = [], scopes = new Map();
  const net = { log, accounts, scopes, nextId: 100, closeFailures: 0, rejectOrders: false, closeResult: { gross: -150, commission: -20 }, fillPrice: 7001, prices: {} };
  const symbols = [{ symbolId: 1, symbolName: 'EURUSD', baseAssetId: 2, quoteAssetId: 1 }, { symbolId: 2, symbolName: 'VOL30', baseAssetId: 3, quoteAssetId: 1 }, { symbolId: 3, symbolName: 'USDJPY', baseAssetId: 1, quoteAssetId: 4 }, { symbolId: 4, symbolName: 'GBPJPY', baseAssetId: 5, quoteAssetId: 4 }];
  const lot = { lotSize: 10000000, pipPosition: 4 };
  const rules = { 1: { minVolume: 100000, stepVolume: 100000, maxVolume: 10000000, ...lot }, 2: { minVolume: 20, stepVolume: 1, maxVolume: 12000, lotSize: 1000, pipPosition: 2 }, 3: { minVolume: 100000, stepVolume: 100000, maxVolume: 10000000, lotSize: 10000000, pipPosition: 2 }, 4: { minVolume: 100000, stepVolume: 100000, maxVolume: 10000000, lotSize: 10000000, pipPosition: 2 } };
  net.addAccount = (person, { live = false, balance = 1000, hedged = true } = {}) => { const id = (live ? 2000 : 1000) + person; accounts.set(id, { id, person, live, balance, hedged, positions: new Map() }); return id; };
  const acctOf = (person, live) => accounts.get((live ? 2000 : 1000) + person);
  const pos = (p) => ({ positionId: p.id, price: p.price, stopLoss: p.sl, takeProfit: p.tp, trailingStopLoss: !!p.trailing, usedMargin: Math.round((p.margin || 0) * 100), moneyDigits: 2, positionStatus: 1, tradeData: { symbolId: p.symbolId, volume: p.volume, tradeSide: p.side, label: p.label } });
  const emit = (acct, payload, except) => { for (const s of sessions) if (s.account === acct.id && !s.closed) setTimeout(() => s.onmessage && s.onmessage({ data: JSON.stringify({ payloadType: PT.EXECUTION_EVENT, payload }) }), 2); };
  const openEvents = (acct, p, replyTo) => {
    const accepted = { executionType: 2, position: { positionId: p.id, positionStatus: 3, tradeData: { symbolId: p.symbolId, volume: 0, tradeSide: p.side, label: p.label } }, order: { orderId: p.id, closingOrder: false, orderType: 1 } };
    const filled = { executionType: 3, position: { ...pos(p), tradeData: { symbolId: p.symbolId, volume: p.volume, tradeSide: p.side, label: p.label } }, order: { orderId: p.id, closingOrder: false, orderType: 1 }, deal: { dealId: p.id } };
    return [accepted, filled];
  };
  net.open = (person, { live = false, symbolId = 2, side = 1, volume = 200, price = 7000, sl, tp, label, silent = false, margin = 0 } = {}) => {
    const acct = acctOf(person, live), p = { id: ++net.nextId, symbolId, side, volume, price, sl, tp, label, margin }; acct.positions.set(p.id, p);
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
        case PT.TRADER_REQ: { const a = accounts.get(this.account); return this.reply(m, PT.TRADER_RES, { trader: { balance: Math.round(a.balance * 100), moneyDigits: 2, accountType: a.hedged ? 0 : 1, depositAssetId: 1, leverageInCents: 10000 } }); }
        case PT.SYMBOLS_REQ: return this.reply(m, PT.SYMBOLS_RES, { symbol: symbols });
        case PT.SYMBOL_BY_ID_REQ: return this.reply(m, PT.SYMBOL_BY_ID_RES, { symbol: [{ symbolId: p.symbolId[0], ...rules[p.symbolId[0]] }] });
        case PT.RECONCILE_REQ: return this.reply(m, PT.RECONCILE_RES, { position: [...accounts.get(this.account).positions.values()].map(pos) });
        case PT.NEW_ORDER_REQ: {
          if (scopes.get(this.person) !== 'SCOPE_TRADE') return err('OA_AUTH_FAIL');
          if (net.rejectOrders) return err('TRADING_BAD_VOLUME');
          const a = accounts.get(this.account), id = net.open(this.person, { live: a.live, symbolId: p.symbolId, side: p.tradeSide, volume: p.volume, price: net.fillPrice, label: p.label, silent: true }), np = a.positions.get(id);
          const [acc, fill] = openEvents(a, np); this.reply(m, PT.EXECUTION_EVENT, acc); setTimeout(() => emit(a, fill), 4); return;
        }
        case PT.AMEND_POSITION_SLTP_REQ: { const a = accounts.get(this.account), q = a.positions.get(p.positionId); if (!q) return err('POSITION_NOT_FOUND'); q.sl = p.stopLoss; q.tp = p.takeProfit; q.trailing = !!p.trailingStopLoss;
          return this.reply(m, PT.EXECUTION_EVENT, { executionType: 2, position: pos(q), order: { orderId: 9, closingOrder: true, orderType: 4 } }); }
        case PT.CLOSE_POSITION_REQ: {
          const a = accounts.get(this.account), q = a.positions.get(p.positionId); if (!q) return err('POSITION_NOT_FOUND');
          if (net.closeFailures > 0) { net.closeFailures--; return err('TRADING_BAD_STOPS'); }
          const [fill] = closeOn(a, q, p.volume);
          this.reply(m, PT.EXECUTION_EVENT, { executionType: 2, position: pos({ ...q, volume: q.volume + p.volume }), order: { closingOrder: true, orderType: 1 } }); setTimeout(() => emit(a, fill), 4); return;
        }
        case PT.SUBSCRIBE_SPOTS_REQ: { this.subs = this.subs || new Set(); p.symbolId.forEach((x) => this.subs.add(x)); this.reply(m, PT.SUBSCRIBE_SPOTS_RES, {});
          for (const x of p.symbolId) if (net.prices[x]) setTimeout(() => this.onmessage && !this.closed && this.onmessage({ data: JSON.stringify({ payloadType: PT.SPOT_EVENT, payload: { ctidTraderAccountId: this.account, symbolId: x, bid: Math.round(net.prices[x].bid * 1e5), ask: Math.round(net.prices[x].ask * 1e5) } }) }), 3); return; }
        case PT.UNSUBSCRIBE_SPOTS_REQ: { p.symbolId.forEach((x) => this.subs && this.subs.delete(x)); return this.reply(m, PT.UNSUBSCRIBE_SPOTS_RES, {}); }
        case PT.GET_POSITION_UNREALIZED_PNL_REQ: { if (net.noPnl) return err('INVALID_REQUEST'); return this.reply(m, PT.GET_POSITION_UNREALIZED_PNL_RES, { moneyDigits: 2, positionUnrealizedPnL: [...accounts.get(this.account).positions.values()].map((q) => ({ positionId: q.id, netUnrealizedPnL: Math.round((q.pnl || 0) * 100) })) }); }
        default: return err('INVALID_REQUEST');
      }
    }
    close() { this.closed = true; this.onclose && this.onclose(); }
  }
  net.tick = (symbolId, bid, ask) => { net.prices[symbolId] = { bid, ask }; for (const s of sessions) if (!s.closed && s.subs && s.subs.has(symbolId)) setTimeout(() => s.onmessage && !s.closed && s.onmessage({ data: JSON.stringify({ payloadType: PT.SPOT_EVENT, payload: { ctidTraderAccountId: s.account, symbolId, bid: Math.round(bid * 1e5), ask: Math.round(ask * 1e5) } }) }), 1); };
  net.set = (person, id, fields, live = false) => Object.assign(acctOf(person, live).positions.get(id), fields);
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


// ============ part 1: validation and maths ============
test('every rule is off by default, and a follow starts with all of them off', () => {
  const r = normRisk().risk, g = normGuard().guard, m = normRules().rules;
  assert.deepEqual(r, RISK_DEFAULTS); assert.deepEqual(g, GUARD_DEFAULTS); assert.deepEqual(m, MASTER_RULES_DEFAULTS);
  assert.deepEqual([r.maxLot, r.riskPct, r.trailPips, r.beAt, r.partialPips, r.closeAfterHours, r.ownSl.mode, r.ownTp.mode, r.smallShare, r.copySlTp, r.mirrorPartial], [0, 0, 0, 0, 0, 0, 'off', 'off', 'skip', true, true]);
  assert.deepEqual([g.equityStopPct, g.minMarginLevel, g.dailyLoss, g.maxTradesDay, g.cooldownLosses, g.sessions.length, g.skipWeekends, g.maxSlipPips, g.maxSpreadPips], [0, 0, 0, 0, 0, 0, false, 0, 0]);
  const s = new CopySocial(); s.touch(1, 'A'); s.touch(2, 'B'); s.activate(1, 'master', { headline: 'h' }); s.activate(2, 'follower'); s.follow(2, 1);
  assert.deepEqual(s.following(2)[0].risk, RISK_DEFAULTS); assert.deepEqual(s.guardOf(2), GUARD_DEFAULTS); assert.deepEqual(s.rulesOf(1), MASTER_RULES_DEFAULTS);
});
test('validation: numbers are range checked with a plain message, and a patch changes only what it names', () => {
  assert.match(normRisk({ maxLot: -1 }).reason, /Max lot per trade must be between/);
  assert.match(normRisk({ riskPct: 50 }).reason, /Risk per trade/);
  assert.match(normRisk({ smallShare: 'round' }).reason, /one of: skip, min/);
  assert.match(normRisk({ ownSl: { mode: 'rr', value: 2 } }).reason, /mode must be one of/);       // a stop loss cannot be a risk:reward ratio
  assert.match(normRisk({ ownTp: { mode: 'pips', value: 0 } }).reason, /between 1 and/);
  assert.match(normRisk({ fixedLots: 'EURUSD=0' }).reason, /not valid/);
  assert.match(normRisk({ maxLot: 'abc' }).reason, /between/); assert.match(normRisk({ maxLot: true }).reason, /between/);
  assert.match(normGuard({ equityStopPct: 95 }).reason, /Equity drawdown stop/);
  assert.match(normGuard({ sessions: ['mars'] }).reason, /Sessions must be from/);
  assert.match(normGuard({ weekendCloseUtc: '25:00' }).reason, /20:30/);
  assert.match(normGuard({ newsTimes: ['2027-02-30 10:00'] }).reason, /not a valid news time/);
  assert.match(normRules({ requireSl: 'maybe' }).reason, /one of: off, flag, block/);
  const a = normRisk({ maxLot: 0.5, trailPips: 12 }).risk, b = normRisk({ beAt: 8 }, a).risk;
  assert.deepEqual([b.maxLot, b.trailPips, b.beAt], [0.5, 12, 8]);                                   // earlier choices stay
  assert.deepEqual(normRisk({ fixedLots: 'eurusd=0.05, xauusd:0.01' }).risk.fixedLots, { EURUSD: 0.05, XAUUSD: 0.01 });
  assert.deepEqual(parseFixedLots({ eurusd: '0.05' }).v, { EURUSD: 0.05 });
  assert.deepEqual(normGuard({ sessions: 'newyork london', newsTimes: '2027-03-01 13:30, 2027-02-01T08:00' }).guard.newsTimes, ['2027-02-01 08:00', '2027-03-01 13:30']);
  assert.deepEqual(normGuard({ sessions: ['newyork', 'london'] }).guard.sessions, ['london', 'newyork']);
  assert.equal(normGuard({ weekendCloseUtc: '9:05' }).guard.weekendCloseUtc, '09:05');
  assert.equal(normRisk({ ownSl: { mode: 'off', value: 30, override: true } }).risk.ownSl.value, 0);   // off clears the rest
});
test('pips and exits: own stop loss and take profit in pips, percent or risk:reward; the master\'s levels are used unless they are missing or overridden', () => {
  assert.equal(pipSize(4), 0.0001); assert.equal(pipSize(2), 0.01); assert.equal(pipSize(-1), null); assert.equal(pipSize(undefined), null);
  const base = { entry: 1.1, pip: 0.0001 };
  const own = normRisk({ ownSl: { mode: 'pips', value: 20 }, ownTp: { mode: 'rr', value: 2 } }).risk;
  let e = effectiveExits({ side: 1, ...base, risk: own });
  assert.deepEqual([e.stopLoss, e.takeProfit], [1.098, 1.104]);                                       // BUY: stop below, target above
  e = effectiveExits({ side: 2, ...base, risk: own }); assert.deepEqual([e.stopLoss, e.takeProfit], [1.102, 1.096]);
  e = effectiveExits({ side: 1, ...base, risk: own, master: { stopLoss: 1.095, takeProfit: 1.12 } }); assert.deepEqual([e.stopLoss, e.takeProfit, e.from.sl, e.from.tp], [1.095, 1.12, 'master', 'master']);
  const ov = normRisk({ ownSl: { mode: 'pips', value: 20, override: true }, ownTp: { mode: 'pct', value: 1, override: true } }).risk;
  e = effectiveExits({ side: 1, ...base, risk: ov, master: { stopLoss: 1.095, takeProfit: 1.12 } }); assert.deepEqual([e.stopLoss, e.takeProfit, e.from.sl], [1.098, 1.111, 'own']);
  e = effectiveExits({ side: 1, ...base, risk: normRisk({ copySlTp: false }).risk, master: { stopLoss: 1.095, takeProfit: 1.12 } }); assert.deepEqual([e.stopLoss, e.takeProfit], [null, null]);
  e = effectiveExits({ side: 2, ...base, risk: RISK_DEFAULTS, reversed: true, master: { stopLoss: 1.095, takeProfit: 1.12 } }); assert.deepEqual([e.stopLoss, e.takeProfit], [null, null]);   // a reversed copy never takes the master's levels
  e = effectiveExits({ side: 1, ...base, risk: normRisk({ ownTp: { mode: 'rr', value: 2 } }).risk }); assert.equal(e.takeProfit, null);   // risk:reward needs a stop loss to measure from
  assert.equal(trailStart(1, 1.1, 0.0001, 15), 1.0985); assert.equal(trailStart(2, 1.1, 0.0001, 15), 1.1015);
  assert.equal(breakEvenStop(1, 1.1, 0.0001, 2), 1.1002); assert.equal(breakEvenStop(2, 1.1, 0.0001, 2), 1.0998);
  assert.equal(improvesStop(1, null, 1.1), true); assert.equal(improvesStop(1, 1.098, 1.1), true); assert.equal(improvesStop(1, 1.1, 1.098), false); assert.equal(improvesStop(2, 1.102, 1.1), true);
  assert.ok(Math.abs(profitPips(1, 1.1, { bid: 1.1012, ask: 1.1014 }, 0.0001) - 12) < 1e-6);        // a BUY is measured at the bid
  assert.ok(Math.abs(profitPips(2, 1.1, { bid: 1.0988, ask: 1.0990 }, 0.0001) - 10) < 1e-6);         // a SELL at the ask
});
test('risk per trade: the size comes from the stop loss distance, in the account\'s own currency, and says so when it cannot be worked out', () => {
  const eu = { baseAssetId: 2, quoteAssetId: 1, depositAssetId: 1 };
  assert.equal(riskVolume({ riskPct: 1, balance: 1000, entry: 1.1, stopLoss: 1.09, ...eu }).volume, 100000);       // $10 over 0.01 = 1000 units = 100000 in hundredths
  assert.equal(riskVolume({ riskPct: 2, balance: 1000, entry: 150, stopLoss: 149, baseAssetId: 1, quoteAssetId: 4, depositAssetId: 1 }).volume, 300000);   // base = account currency: 20 / (1/150) = 3000 units
  assert.match(riskVolume({ riskPct: 1, balance: 1000, entry: 190, stopLoss: 189, baseAssetId: 5, quoteAssetId: 4, depositAssetId: 1 }).reason, /both different from your account currency/);
  assert.match(riskVolume({ riskPct: 1, balance: 1000, entry: 1.1, stopLoss: null, ...eu }).reason, /needs a stop loss/);
  assert.match(riskVolume({ riskPct: 1, balance: 0, entry: 1.1, stopLoss: 1.09, ...eu }).reason, /balance/);
  assert.match(riskVolume({ riskPct: 1, balance: 1000, entry: 1.1, stopLoss: 1.1, ...eu }).reason, /at the entry price/);
});
test('size caps: max lot, per symbol, in total; rounded down to the step; the small-share rule; the smallest size above a cap is skipped', () => {
  const sym = { stepVolume: 100000, minVolume: 100000, maxVolume: 10000000, lotSize: 10000000 }, lot = 10000000;
  const cap = (v, risk = {}, guard = {}, open = {}) => capVolume(v, { risk: normRisk(risk).risk, guard: normGuard(guard).guard, sym, symbol: 'EURUSD', open });
  assert.equal(cap(0.8 * lot).volume, 0.8 * lot);
  assert.equal(cap(0.8 * lot, { maxLot: 0.25 }).volume, 2500000);
  assert.equal(cap(0.8 * lot, {}, { maxLotSymbol: 1 }, { symbolLots: 0.7 }).volume, 3000000);       // only what is left under the symbol cap
  assert.match(cap(0.8 * lot, {}, { maxLotSymbol: 1 }, { symbolLots: 1 }).reason, /per symbol/);
  assert.equal(cap(0.8 * lot, {}, { maxTotalLots: 1 }, { totalLots: 0.55 }).volume, 4500000);
  assert.match(cap(0.8 * lot, {}, { maxTotalLots: 1 }, { totalLots: 0.995 }).reason, /in total/);
  assert.equal(cap(1234567).volume, 1200000);                                                       // rounded DOWN to the step
  assert.match(cap(50000).reason, /below the smallest size/);                                       // skipped by default
  assert.equal(cap(50000, { smallShare: 'min' }).volume, 100000);                                   // or rounded up when the person says so
  assert.match(cap(50000, { smallShare: 'min', maxLot: 0.005 }).reason, /above one of your lot limits/);
  assert.equal(cap(50 * lot).volume, 10000000);                                                     // the symbol's own largest size still applies
  assert.match(capVolume(5, { risk: normRisk({ maxLot: 1 }).risk, sym: { stepVolume: 1, minVolume: 1, maxVolume: 100 }, symbol: 'X' }).reason, /lot size of X is not known/);
});
test('time rules: sessions wrap past midnight, the weekend is Friday 21:00 to Sunday 22:00 UTC, news windows', () => {
  const at = (d, h, mi = 0) => Date.UTC(2027, 0, d, h, mi);                                          // 2027-01-15 is a Friday
  assert.equal(inSessions([], at(15, 3)), true); assert.equal(inSessions(['london'], at(15, 6, 59)), false); assert.equal(inSessions(['london'], at(15, 7)), true); assert.equal(inSessions(['london'], at(15, 16)), false);
  assert.equal(inSessions(['sydney'], at(15, 23)), true); assert.equal(inSessions(['sydney'], at(15, 2)), true); assert.equal(inSessions(['sydney'], at(15, 12)), false);
  assert.equal(inSessions(['london', 'newyork'], at(15, 15)), true);
  assert.deepEqual([weekendClosed(at(15, 20, 59)), weekendClosed(at(15, 21)), weekendClosed(at(16, 12)), weekendClosed(at(17, 21, 59)), weekendClosed(at(17, 22)), weekendClosed(at(18, 9))], [false, true, true, true, false, false]);
  const g = normGuard({ closeBeforeWeekend: true, weekendCloseUtc: '20:30' }).guard;
  assert.equal(weekendCloseAt(g, at(15, 20, 29)), null); assert.equal(weekendCloseAt(g, at(15, 20, 30)), at(15, 20, 30)); assert.equal(weekendCloseAt(g, at(17, 10)), at(15, 20, 30)); assert.equal(weekendCloseAt(g, at(17, 22)), null);
  const n = normGuard({ newsTimes: ['2027-01-15 13:30'], newsBufferMin: 15, newsClose: true }).guard;
  assert.deepEqual([newsState(n, at(15, 13, 10)).near, newsState(n, at(15, 13, 10)).closeNow], [null, false]);
  assert.deepEqual([newsState(n, at(15, 13, 15)).near, newsState(n, at(15, 13, 15)).closeNow], ['2027-01-15 13:30', true]);
  assert.equal(newsState(n, at(15, 13, 40)).near, '2027-01-15 13:30'); assert.equal(newsState(n, at(15, 13, 40)).closeNow, false);   // after the news: no new copies, but nothing to close
  assert.equal(newsState(n, at(15, 13, 46)).near, null);
  assert.equal(parseNewsTime('2027-01-15 25:00'), null); assert.equal(parseNewsTime('tomorrow'), null);
});
test('saving: guard, per-follow rules, master rules, sharing state and the equity peak all survive export and import', () => {
  const s = new CopySocial(); s.touch(1, 'A'); s.touch(2, 'B'); s.activate(1, 'master', { headline: 'h' }); s.activate(2, 'follower'); s.follow(2, 1);
  assert.equal(s.setSettings(2, 1, { risk: { maxLot: 0.3, ownSl: { mode: 'pips', value: 25 }, fixedLots: 'EURUSD=0.05' } }).ok, true);
  assert.equal(s.setGuard(2, { dailyLoss: 50, sessions: ['london'], equityStopPct: 12 }).ok, true); s.setPeak(2, 1234.5);
  assert.equal(s.setRules(1, { requireSl: 'block', minBalance: 500, autoPauseDdPct: 20, declaredDdPct: 15 }).ok, true);
  s.noteMasterBalance(1, 10000); s.setSharing(1, true, 'drawdown');
  const saved = JSON.parse(JSON.stringify(s.exportState())), r = new CopySocial(); r.importState(saved);
  assert.deepEqual(r.following(2)[0].risk, s.following(2)[0].risk); assert.equal(r.following(2)[0].risk.ownSl.value, 25);
  assert.deepEqual(r.guardOf(2), s.guardOf(2)); assert.equal(r.peakOf(2), 1234.5);
  assert.deepEqual(r.rulesOf(1), s.rulesOf(1)); assert.deepEqual(r.shareOf(1), { paused: true, why: 'drawdown', peak: 10000 });
  const j = new CopySocial(); j.importState({ profiles: { 1: { name: 'A', master: { headline: 'h', since: 1, rules: { requireSl: 'bogus', maxOpen: 9999 } } }, 2: { name: 'B', follower: { since: 1 }, guard: { dailyLoss: -5 } } }, follows: [{ follower: 2, master: 1, risk: { maxLot: 'x' } }] });
  assert.deepEqual(j.rulesOf(1), MASTER_RULES_DEFAULTS); assert.deepEqual(j.guardOf(2), GUARD_DEFAULTS); assert.deepEqual(j.following(2)[0].risk, RISK_DEFAULTS);   // junk falls back to everything off
});
test('master page: rules are public (without the running peak), and resuming sharing starts a fresh peak', () => {
  const s = new CopySocial(); s.touch(1, 'A'); s.activate(1, 'master', { headline: 'h' });
  s.setRules(1, { minBalance: 300, recLeverage: 100, declaredDdPct: 10 }); s.noteMasterBalance(1, 5000); s.setSharing(1, true, 'x');
  const card = s.me(1).master; assert.deepEqual([card.rules.minBalance, card.rules.recLeverage, card.sharingPaused], [300, 100, true]); assert.equal('peak' in card.rules, false);
  s.setSharing(1, false); assert.equal(s.shareOf(1).peak, null); assert.equal(s.shareOf(1).paused, false);
  assert.equal(s.setRules(2, {}).ok, false); assert.equal(s.setGuard(2, {}).ok, false);
  const n = s.noteMasterBalance(1, 4000); assert.equal(n.peak, 4000); assert.equal(s.noteMasterBalance(1, 3600).ddPct, 10);
});

// ============ part 2: the engine ============

const FRI = Date.UTC(2027, 0, 15, 8, 0);                                                            // the test clock starts at 1_800_000_000_000 = Friday 2027-01-15 08:00 UTC
const W = async (over = {}) => { const net = fakeNet(); net.fillPrice = 1.1; const w = await world({ net, engineOver: { slGraceMs: 20, equityEveryMs: 0 }, ...over }); assert.equal(w.clock.t, FRI); return w; };
const LOT = 10000000;
const mopen = (net, o = {}) => net.open(1, { symbolId: 1, volume: LOT, price: 1.1, ...o });
const lastRecent = (engine, f = 2) => engine.view(f).recent[0];
const fpos = (net) => posOf(net, 1002);

test('engine: fixed lot per symbol replaces the scaling, and is capped like any size', async () => {
  const a = await W({ follower2: { risk: { fixedLots: 'EURUSD=0.05' } } }); mopen(a.net); await settle();
  assert.equal(ordersBy(a.net, 2)[0].payload.volume, 500000);
  const b = await W({ follower2: { risk: { fixedLots: 'XAUUSD=0.05' } } }); mopen(b.net); await settle();
  assert.equal(ordersBy(b.net, 2)[0].payload.volume, 1000000);                                       // another symbol: scaled as before (1 lot x 0.1)
  const c = await W({ follower2: { risk: { fixedLots: 'EURUSD=0.5', maxLot: 0.2 } } }); mopen(c.net); await settle();
  assert.equal(ordersBy(c.net, 2)[0].payload.volume, 2000000);
});
test('engine: max lot per trade is a hard cap; max lots per symbol and in total count what is already open', async () => {
  const a = await W({ follower2: { risk: { maxLot: 0.05 } } }); mopen(a.net); await settle();
  assert.equal(ordersBy(a.net, 2)[0].payload.volume, 500000);
  const b = await W(); b.social.setGuard(2, { maxLotSymbol: 0.15 });
  mopen(b.net); await settle(); mopen(b.net); await settle(); mopen(b.net); await settle();
  assert.deepEqual(ordersBy(b.net, 2).map((o) => o.payload.volume), [1000000, 500000]);             // 0.10, then the 0.05 that was left, then nothing
  assert.equal(lastRecent(b.engine).state, 'skipped'); assert.match(lastRecent(b.engine).reason, /limit of 0.15 lot per symbol/);
  const c = await W(); c.social.setGuard(2, { maxTotalLots: 0.12 });
  mopen(c.net); await settle(); mopen(c.net); await settle();
  assert.deepEqual(ordersBy(c.net, 2).map((o) => o.payload.volume), [1000000, 200000]);
});
test('engine: max copies per symbol', async () => {
  const { net, engine, social } = await W(); social.setGuard(2, { maxPerSymbol: 1 });
  mopen(net); await settle(); mopen(net); await settle();
  assert.equal(ordersBy(net, 2).length, 1); assert.match(lastRecent(engine).reason, /already have 1 open copy on EURUSD/);
});
test('engine: risk per trade sizes the copy from the master\'s stop loss; no stop loss means skipped with the reason; unsupported currency pairs say so', async () => {
  const a = await W({ follower2: { risk: { riskPct: 2 } } }); mopen(a.net, { sl: 1.09 }); await settle();
  assert.equal(ordersBy(a.net, 2)[0].payload.volume, 200000);                                        // 2% of 1000 = $20 over a 0.01 stop = 2000 units
  const b = await W({ follower2: { risk: { riskPct: 2 } } }); mopen(b.net); await settle(200);
  assert.equal(ordersBy(b.net, 2).length, 0); assert.equal(lastRecent(b.engine).state, 'skipped'); assert.match(lastRecent(b.engine).reason, /needs a stop loss/);
  const b2 = await W({ follower2: { risk: { riskPct: 2, ownSl: { mode: 'pips', value: 50 } } } }); mopen(b2.net); await settle(200);   // their own stop loss is enough
  assert.equal(ordersBy(b2.net, 2)[0].payload.volume, 400000);                                        // $20 over 0.005 = 4000 units
  const c = await W({ follower2: { risk: { riskPct: 2 } } }); c.net.fillPrice = 150; c.net.open(1, { symbolId: 3, volume: LOT, price: 150, sl: 149 }); await settle();
  assert.equal(ordersBy(c.net, 2)[0].payload.volume, 300000);                                         // USDJPY: base currency is the account's
  const d = await W({ follower2: { risk: { riskPct: 2 } } }); d.net.open(1, { symbolId: 4, volume: LOT, price: 190, sl: 189 }); await settle();
  assert.equal(ordersBy(d.net, 2).length, 0); assert.match(lastRecent(d.engine).reason, /both different from your account currency/);
});
test('engine: the small-share rule skips by default and rounds up to the smallest size when chosen', async () => {
  const a = await W(); mopen(a.net, { volume: 100000 }); await settle();
  assert.equal(ordersBy(a.net, 2).length, 0); assert.match(lastRecent(a.engine).reason, /below the smallest size/);
  const b = await W({ follower2: { risk: { smallShare: 'min' } } }); mopen(b.net, { volume: 100000 }); await settle();
  assert.equal(ordersBy(b.net, 2)[0].payload.volume, 100000);
});
test('engine: own stop loss and take profit fill in when the master has none, and replace theirs when asked', async () => {
  const a = await W({ follower2: { risk: { ownSl: { mode: 'pips', value: 20 }, ownTp: { mode: 'rr', value: 2 } } } }); mopen(a.net); await settle();
  const p = fpos(a.net)[0]; assert.ok(Math.abs(p.sl - 1.098) < 1e-9 && Math.abs(p.tp - 1.104) < 1e-9);
  const b = await W({ follower2: { risk: { ownSl: { mode: 'pips', value: 20 } } } }); mopen(b.net, { sl: 1.095, tp: 1.12 }); await settle();
  assert.deepEqual([fpos(b.net)[0].sl, fpos(b.net)[0].tp], [1.095, 1.12]);                            // the master's wins unless override is on
  const c = await W({ follower2: { risk: { ownSl: { mode: 'pips', value: 20, override: true } } } }); mopen(c.net, { sl: 1.095, tp: 1.12 }); await settle();
  assert.deepEqual([fpos(c.net)[0].sl, fpos(c.net)[0].tp], [1.098, 1.12]);
  c.net.setSlTp(1, c.net.accounts.get(1001).positions.keys().next().value, 1.09, 1.13); await settle();      // the master moves them: their stop stays, the target follows
  assert.deepEqual([fpos(c.net)[0].sl, fpos(c.net)[0].tp], [1.098, 1.13]);
  const d = await W({ follower2: { risk: { ownSl: { mode: 'pct', value: 1 } } } }); d.net.open(1, { symbolId: 1, side: 2, volume: LOT, price: 1.1 }); await settle();   // a SELL: stop above
  assert.ok(Math.abs(fpos(d.net)[0].sl - 1.111) < 1e-9);
});
test('engine: copy the master\'s stop loss and take profit can be turned off, changes included', async () => {
  const { net, engine } = await W({ follower2: { risk: { copySlTp: false } } }); const id = mopen(net, { sl: 1.09, tp: 1.12 }); await settle();
  assert.deepEqual([fpos(net)[0].sl, fpos(net)[0].tp], [undefined, undefined]);
  net.setSlTp(1, id, 1.095, 1.125); await settle(); assert.equal(net.requests(PT.AMEND_POSITION_SLTP_REQ).filter((r) => r.person === 2).length, 0);
  assert.equal(engine.view(2).open.length, 1);
});
test('engine: trailing stop is set on the position natively and the master\'s stop no longer moves it', async () => {
  const { net } = await W({ follower2: { risk: { trailPips: 15 } } }); const id = mopen(net, { sl: 1.09 }); await settle();
  const p = fpos(net)[0]; assert.ok(Math.abs(p.sl - 1.0985) < 1e-9); assert.equal(p.trailing, true);
  const am = net.requests(PT.AMEND_POSITION_SLTP_REQ).filter((r) => r.person === 2); assert.equal(am[0].payload.trailingStopLoss, true);
  net.setSlTp(1, id, 1.08, 1.13); await settle(); assert.ok(Math.abs(fpos(net)[0].sl - 1.0985) < 1e-9);
});
test('engine: break-even moves the stop to entry once the trade is the chosen pips in profit, once', async () => {
  const { net, engine, notes } = await W({ follower2: { risk: { beAt: 10, beOffset: 2 } } }); mopen(net, { sl: 1.09 }); await settle();
  await engine.sync(); await settle(60);                                                             // price watching starts while a copy needs it
  net.tick(1, 1.1005, 1.1007); await settle(60); assert.equal(fpos(net)[0].sl, 1.09);                // 5 pips: not yet
  net.tick(1, 1.1012, 1.1014); await settle(80); assert.ok(Math.abs(fpos(net)[0].sl - 1.1002) < 1e-9);   // 12 pips: stop at entry + 2 pips
  assert.ok(notes.some(([id, t]) => id === 2 && /break-even/.test(t)));
  const n = net.requests(PT.AMEND_POSITION_SLTP_REQ).filter((r) => r.person === 2).length; net.tick(1, 1.1030, 1.1032); await settle(60);
  assert.equal(net.requests(PT.AMEND_POSITION_SLTP_REQ).filter((r) => r.person === 2).length, n);    // not again
  await engine.sync(); await settle(30); assert.equal(engine.mon.size, 0);                           // nothing left to watch: the price connection is closed
});
test('engine: partial take profit closes the chosen share at the target and lets the rest run', async () => {
  const { net, engine } = await W({ follower2: { risk: { partialPips: 10, partialPct: 50 } } }); const id = mopen(net); await settle();
  await engine.sync(); await settle(60);
  net.tick(1, 1.1012, 1.1014); await settle(300);
  const cl = net.requests(PT.CLOSE_POSITION_REQ).filter((r) => r.person === 2); assert.equal(cl.length, 1); assert.equal(cl[0].payload.volume, 500000);
  assert.equal(fpos(net)[0].volume, 500000); assert.equal(engine.view(2).open[0].volume, 500000);
  net.tick(1, 1.1040, 1.1042); await settle(100); assert.equal(net.requests(PT.CLOSE_POSITION_REQ).filter((r) => r.person === 2).length, 1);   // once
  net.close(1, id); await settle(300); assert.equal(fpos(net).length, 0); assert.equal(engine.view(2).open.length, 0);     // the master's close takes the rest
});
test('engine: mirror partial closes can be turned off; the master\'s final close still closes the copy', async () => {
  const { net, engine } = await W({ follower2: { risk: { mirrorPartial: false } } }); const id = mopen(net); await settle();
  net.close(1, id, LOT / 2); await settle(200); assert.equal(fpos(net)[0].volume, 1000000);
  net.close(1, id); await settle(300); assert.equal(fpos(net).length, 0);
  const on = await W(); const id2 = mopen(on.net); await settle(); on.net.close(1, id2, LOT / 2); await settle(300); assert.equal(fpos(on.net)[0].volume, 500000);   // on by default
});
test('engine: time exit after N hours, before the weekend, before a news time', async () => {
  const a = await W({ follower2: { risk: { closeAfterHours: 1 } } }); mopen(a.net); await settle();
  a.clock.t += 30 * 60_000; await a.engine.sync(); await settle(100); assert.equal(fpos(a.net).length, 1);
  a.clock.t += 40 * 60_000; await a.engine.sync(); await settle(300); assert.equal(fpos(a.net).length, 0);
  assert.ok(a.notes.some(([id, t]) => id === 2 && /time exit after 1 h/.test(t)));
  const b = await W(); b.social.setGuard(2, { closeBeforeWeekend: true, weekendCloseUtc: '20:30' }); mopen(b.net); await settle();
  b.clock.t = Date.UTC(2027, 0, 15, 20, 0); await b.engine.sync(); await settle(100); assert.equal(fpos(b.net).length, 1);
  b.clock.t = Date.UTC(2027, 0, 15, 20, 45); await b.engine.sync(); await settle(300); assert.equal(fpos(b.net).length, 0); assert.ok(b.notes.some(([id, t]) => id === 2 && /before the weekend/.test(t)));
  const c = await W(); c.social.setGuard(2, { newsTimes: '2027-01-15 13:30', newsBufferMin: 15, newsClose: true }); mopen(c.net); await settle();
  c.clock.t = Date.UTC(2027, 0, 15, 13, 10); await c.engine.sync(); await settle(100); assert.equal(fpos(c.net).length, 1);
  c.clock.t = Date.UTC(2027, 0, 15, 13, 16); await c.engine.sync(); await settle(300); assert.equal(fpos(c.net).length, 0);
  mopen(c.net); await settle(); assert.equal(ordersBy(c.net, 2).length, 1); assert.match(lastRecent(c.engine).reason, /news time you set/);     // and no new copy inside the window
});
test('engine: trading hours and weekends', async () => {
  const a = await W(); a.social.setGuard(2, { sessions: ['london'] }); a.clock.t = Date.UTC(2027, 0, 15, 3, 0); mopen(a.net); await settle();
  assert.equal(ordersBy(a.net, 2).length, 0); assert.match(lastRecent(a.engine).reason, /outside your trading hours \(London/);
  a.clock.t = Date.UTC(2027, 0, 15, 9, 0); mopen(a.net); await settle(); assert.equal(ordersBy(a.net, 2).length, 1);
  const b = await W(); b.social.setGuard(2, { skipWeekends: true }); b.clock.t = Date.UTC(2027, 0, 16, 12, 0); mopen(b.net); await settle();
  assert.equal(ordersBy(b.net, 2).length, 0); assert.match(lastRecent(b.engine).reason, /closed for the weekend/);
});
test('symbols settings: the list is cleaned up, off by default, and only applies when switched on', () => {
  assert.deepEqual([normGuard().guard.symbolsOnly, normGuard().guard.symbols], [false, []]);
  assert.deepEqual(normGuard({ symbolsOnly: true, symbols: 'eurusd, XAU/USD;eurusd x' }).guard.symbols, ['EURUSD', 'XAUUSD']);
  assert.equal(symbolOff(normGuard({ symbols: ['EURUSD'] }).guard, 'GBPUSD'), false);                       // list saved but the switch is off: everything is copied
  const g = normGuard({ symbolsOnly: true, symbols: ['EURUSD'] }).guard;
  assert.deepEqual([symbolOff(g, 'eurusd'), symbolOff(g, 'GBPUSD')], [false, true]);
  assert.equal(symbolOff(normGuard({ symbolsOnly: true }).guard, 'EURUSD'), true);                           // on with nothing picked copies nothing
  assert.match(normGuard({ symbols: Array.from({ length: 5001 }, (_, i) => 'S' + i) }).reason, /At most 5000/);
});
test('engine: a symbol that is switched off in Symbols settings is skipped, one that is on is copied', async () => {
  const a = await W(); a.social.setGuard(2, { symbolsOnly: true, symbols: ['GBPUSD'] }); mopen(a.net); await settle();
  assert.equal(ordersBy(a.net, 2).length, 0); assert.match(lastRecent(a.engine).reason, /not switched on in your Symbols settings/);
  const b = await W(); b.social.setGuard(2, { symbolsOnly: true, symbols: ['EURUSD'] }); mopen(b.net); await settle(); assert.equal(ordersBy(b.net, 2).length, 1);
});
test('engine: entry-price guard and spread filter read the price before copying', async () => {
  const a = await W(); a.social.setGuard(2, { maxSlipPips: 5 }); a.net.prices[1] = { bid: 1.1020, ask: 1.1022 }; mopen(a.net); await settle(150);
  assert.equal(ordersBy(a.net, 2).length, 0); assert.match(lastRecent(a.engine).reason, /pips from the master's entry, further than your limit of 5/);
  a.net.prices[1] = { bid: 1.1001, ask: 1.1003 }; mopen(a.net); await settle(150); assert.equal(ordersBy(a.net, 2).length, 1);               // 3 pips away: copied
  const b = await W(); b.social.setGuard(2, { maxSlipPips: 5 }); mopen(b.net); await settle(700);                                         // no price at all: skipped, and says why
  assert.equal(ordersBy(b.net, 2).length, 0); assert.match(lastRecent(b.engine).reason, /current price could not be read/);
  const c = await W(); c.social.setGuard(2, { maxSpreadPips: 1 }); c.net.prices[1] = { bid: 1.1000, ask: 1.1003 }; mopen(c.net); await settle(150);
  assert.equal(ordersBy(c.net, 2).length, 0); assert.match(lastRecent(c.engine).reason, /spread on EURUSD is 3 pips, wider than your limit of 1/);
  c.net.prices[1] = { bid: 1.1000, ask: 1.10005 }; mopen(c.net); await settle(150); assert.equal(ordersBy(c.net, 2).length, 1);
});
test('engine: equity drawdown stop pauses every follow when equity falls the chosen percent from its peak (or closes everything)', async () => {
  const a = await W(); a.social.setGuard(2, { equityStopPct: 10 }); mopen(a.net); await settle();
  await a.engine.sync(); await settle(60); assert.equal(a.social.peakOf(2), 1000);                  // the first reading sets the peak
  a.net.set(2, fpos(a.net)[0].id, { pnl: -50 }); await a.engine.sync(); await settle(60); assert.equal(a.social.following(2)[0].paused, false);   // 5% down: fine
  a.net.set(2, fpos(a.net)[0].id, { pnl: -150 }); await a.engine.sync(); await settle(60);
  assert.equal(a.social.following(2)[0].paused, true); assert.ok(a.notes.some(([id, t]) => id === 2 && /Paused all copying: your equity is 15% below its peak/.test(t)));
  assert.equal(fpos(a.net).length, 1);                                                                // pause keeps open copies open
  a.social.pause(2, null, false); assert.equal(a.social.peakOf(2), null);                             // resuming starts a fresh count
  const b = await W(); b.social.setGuard(2, { equityStopPct: 10, equityStopAction: 'close' }); mopen(b.net); await settle();
  await b.engine.sync(); await settle(60); b.net.set(2, fpos(b.net)[0].id, { pnl: -300 }); await b.engine.sync(); await settle(400);
  assert.equal(b.social.following(2)[0].paused, true); assert.equal(fpos(b.net).length, 0);
  const c = await W(); c.social.setGuard(2, { equityStopPct: 10 }); c.net.noPnl = true; mopen(c.net); await settle();                // floating result unreadable: balance is used and it says so
  await c.engine.sync(); await settle(60); c.net.accounts.get(1002).balance = 800; await c.engine.sync(); await settle(60);
  assert.equal(c.social.following(2)[0].paused, true); assert.ok(c.notes.some(([id, t]) => /Floating results could not be read/.test(t)));
});
test('engine: margin guard and leverage cap skip new copies, using the margin the broker reports', async () => {
  const a = await W(); a.social.setGuard(2, { minMarginLevel: 150 }); a.net.open(2, { symbolId: 1, volume: 100000, price: 1.1, silent: true, margin: 900 });
  mopen(a.net); await settle(150); assert.equal(ordersBy(a.net, 2).length, 0); assert.match(lastRecent(a.engine).reason, /margin level is 111%, below your minimum of 150%/);
  const b = await W(); b.social.setGuard(2, { minFreeMarginPct: 20 }); b.net.open(2, { symbolId: 1, volume: 100000, price: 1.1, silent: true, margin: 900 });
  mopen(b.net); await settle(150); assert.match(lastRecent(b.engine).reason, /free margin is 10% of your equity, below your minimum of 20%/);
  const c = await W(); c.social.setGuard(2, { maxLeverage: 40 }); c.net.open(2, { symbolId: 1, volume: 100000, price: 1.1, silent: true, margin: 500 });
  mopen(c.net); await settle(150); assert.match(lastRecent(c.engine).reason, /effective leverage is already 50x, at your limit of 40x/);
  const d = await W(); d.social.setGuard(2, { maxLeverage: 60, minMarginLevel: 150 }); d.net.open(2, { symbolId: 1, volume: 100000, price: 1.1, silent: true, margin: 500 });
  mopen(d.net); await settle(150); assert.equal(ordersBy(d.net, 2).length, 1);                        // 50x is under 60x and the margin level is 200%
  const e = await W(); e.social.setGuard(2, { minMarginLevel: 150 }); mopen(e.net); await settle(150); assert.equal(ordersBy(e.net, 2).length, 1);   // nothing open: no margin used
});
test('engine: daily loss limit, daily profit limit, most trades per day and the cooldown after losses in a row', async () => {
  const a = await W(); a.social.setGuard(2, { dailyLoss: 1 });
  const id = mopen(a.net); await settle(); a.net.close(1, id); await settle(400);                     // the copy closes with -1.70
  assert.equal(a.engine.view(2).today.net, -1.7); mopen(a.net); await settle(); assert.equal(ordersBy(a.net, 2).length, 1);
  assert.match(lastRecent(a.engine).reason, /daily loss limit of 1/); assert.ok(a.notes.some(([i, t]) => i === 2 && /reached your daily loss limit/.test(t)));
  a.clock.t += 24 * 3_600_000; mopen(a.net); await settle(); assert.equal(ordersBy(a.net, 2).length, 2);   // the next UTC day starts clean
  const b = await W(); b.net.closeResult = { gross: 500, commission: 0 }; b.social.setGuard(2, { dailyProfit: 3 });
  const id2 = mopen(b.net); await settle(); b.net.close(1, id2); await settle(400); mopen(b.net); await settle();
  assert.equal(ordersBy(b.net, 2).length, 1); assert.match(lastRecent(b.engine).reason, /daily profit limit of 3/);
  const c = await W(); c.social.setGuard(2, { maxTradesDay: 2 }); mopen(c.net); await settle(); mopen(c.net); await settle(); mopen(c.net); await settle();
  assert.equal(ordersBy(c.net, 2).length, 2); assert.match(lastRecent(c.engine).reason, /already opened 2 copies today, and your limit is 2/);
  const d = await W(); d.social.setGuard(2, { cooldownLosses: 2, cooldownMin: 30 });
  for (let i = 0; i < 2; i++) { const x = mopen(d.net); await settle(); d.net.close(1, x); await settle(400); }
  mopen(d.net); await settle(); assert.equal(ordersBy(d.net, 2).length, 2); assert.match(lastRecent(d.engine).reason, /Cooling down after 2 losses in a row/);
  assert.ok(d.engine.view(2).cooldownUntil > d.clock.t);
  d.clock.t += 31 * 60_000; mopen(d.net); await settle(); assert.equal(ordersBy(d.net, 2).length, 3);
});
test('engine: a win resets the losses-in-a-row count', async () => {
  const { net, social, engine } = await W(); social.setGuard(2, { cooldownLosses: 2, cooldownMin: 30 });
  let x = mopen(net); await settle(); net.close(1, x); await settle(400);
  net.closeResult = { gross: 500, commission: 0 }; x = mopen(net); await settle(); net.close(1, x); await settle(400);
  net.closeResult = { gross: -150, commission: -20 }; x = mopen(net); await settle(); net.close(1, x); await settle(400);
  mopen(net); await settle(); assert.equal(ordersBy(net, 2).length, 4); assert.equal(engine.view(2).cooldownUntil, 0);
});
test('engine: master rules: required stop loss (not shared, or shared with a flag), most open trades, biggest lot', async () => {
  const a = await W(); a.social.setRules(1, { requireSl: 'block' }); mopen(a.net); await settle(200);
  assert.equal(ordersBy(a.net, 2).length, 0); assert.match(lastRecent(a.engine).reason, /only shares trades that have a stop loss/); assert.ok(a.notes.some(([i, t]) => i === 1 && /not shared/.test(t)));
  mopen(a.net, { sl: 1.09 }); await settle(200); assert.equal(ordersBy(a.net, 2).length, 1);
  const b = await W(); b.social.setRules(1, { requireSl: 'flag' }); const id = mopen(b.net); await settle(200);
  assert.equal(ordersBy(b.net, 2).length, 1); assert.equal(b.engine.ledger.tradeOf(1, id).noSl, true); assert.ok(b.notes.some(([i, t]) => i === 2 && /without a stop loss/.test(t)));
  const c = await W(); c.social.setRules(1, { maxOpen: 1 }); mopen(c.net); await settle(); mopen(c.net); await settle();
  assert.equal(ordersBy(c.net, 2).length, 1); assert.match(lastRecent(c.engine).reason, /more than the 1 open trades Alice limits themselves to/);
  const d = await W(); d.social.setRules(1, { maxLot: 0.5 }); mopen(d.net); await settle(); assert.equal(ordersBy(d.net, 2).length, 0); assert.match(lastRecent(d.engine).reason, /bigger than the 0.5 lot/);
  mopen(d.net, { volume: 4000000 }); await settle(); assert.equal(ordersBy(d.net, 2).length, 1);
});
test('engine: the master\'s auto-pause stops sharing when their balance falls the chosen percent from its peak, until they resume', async () => {
  const { net, social, engine, notes } = await W(); social.setRules(1, { autoPauseDdPct: 5 });
  net.closeResult = { gross: -100000, commission: 0 };                                               // -1000 on 10000 = 10%
  const id = mopen(net); await settle(); net.close(1, id); await settle(500);
  assert.equal(social.shareOf(1).paused, true); assert.match(social.shareOf(1).why, /10% below its peak/);
  assert.ok(notes.some(([i, t]) => i === 1 && /no longer shared/.test(t))); assert.ok(notes.some(([i, t]) => i === 2 && /Alice paused sharing trades/.test(t)));
  net.accounts.get(1002).balance = 1000;                                                              // (the pretend broker also charged the follower's copy of that loss)
  const before = ordersBy(net, 2).length; mopen(net); await settle(200);
  assert.equal(ordersBy(net, 2).length, before); assert.match(lastRecent(engine).reason, /has paused sharing trades/);
  social.setSharing(1, false); mopen(net); await settle(200); assert.equal(ordersBy(net, 2).length, before + 1);
});
test('engine: with no rule set everything behaves as before, and rules saved with a copy survive a restart', async () => {
  const a = await W({ follower2: { risk: { closeAfterHours: 5, beAt: 10 } } }); mopen(a.net, { sl: 1.09, tp: 1.12 }); await settle();
  const saved = JSON.parse(JSON.stringify(a.engine.exportState())); assert.equal(saved.copies.length, 1); assert.equal(saved.copies[0].busy, undefined);
  assert.ok(saved.copies[0].pip > 0 && saved.copies[0].entry > 0 && saved.copies[0].lots === 0.1);
  const r = await W(); assert.equal(r.engine.importState(saved), 1); assert.equal(r.engine.copies.size, 1);
  const x = await W(); const id = mopen(x.net, { sl: 1.09, tp: 1.12 }); await settle();
  assert.deepEqual([fpos(x.net)[0].sl, fpos(x.net)[0].tp, ordersBy(x.net, 2)[0].payload.volume], [1.09, 1.12, 1000000]);   // defaults: the master's levels, proportional size
  x.net.close(1, id); await settle(300); assert.equal(fpos(x.net).length, 0);
  const y = await W(); y.social.setGuard(2, { dailyLoss: 10, cooldownLosses: 3 }); const sid = mopen(y.net); await settle(); y.net.close(1, sid); await settle(400);
  const st = JSON.parse(JSON.stringify(y.engine.exportState())); assert.equal(st.loss[2].net, -1.7); assert.equal(st.streak[2].losses, 1);
  const z = await W(); z.engine.importState(st); assert.equal(z.engine.view(2).today.net, -1.7);
});

const TOKEN = '123456:TEST';
const login = (id) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: 'T' + id }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex'));
  return p.toString();
};
test('routes: risk rules are saved per follow, protection per person, promises per master; bad values are refused with a reason', async () => {
  const w = await W();
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1' };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, ctrader: w.link, social: w.social, ctEngine: w.engine, bot: { send() {}, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const call = async (id, path, body) => { const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-telegram-init-data': login(id), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  try {
    const first = (await call(2, '/api/copy/me')).body; assert.deepEqual(first.following[0].risk, RISK_DEFAULTS); assert.deepEqual(first.guard, GUARD_DEFAULTS);
    const a = await call(2, '/api/copy/settings', { master: 1, risk: { maxLot: 0.2, trailPips: 12, ownSl: { mode: 'pips', value: 30 } } });
    assert.deepEqual([a.status, a.body.following[0].risk.maxLot, a.body.following[0].risk.trailPips, a.body.following[0].risk.ownSl.value], [200, 0.2, 12, 30]);
    const bad = await call(2, '/api/copy/settings', { master: 1, risk: { riskPct: 99 } }); assert.equal(bad.status, 400); assert.match(bad.body.error, /Risk per trade/);
    assert.equal((await call(2, '/api/copy/me')).body.following[0].risk.riskPct, 0);                    // a refused change changes nothing
    const g = await call(2, '/api/copy/guard', { guard: { dailyLoss: 25, sessions: ['london', 'newyork'], equityStopPct: 8 } }); assert.deepEqual([g.status, g.body.guard.dailyLoss, g.body.guard.sessions, g.body.guard.equityStopPct], [200, 25, ['london', 'newyork'], 8]);
    assert.equal((await call(2, '/api/copy/guard', { guard: { sessions: ['mars'] } })).status, 400);
    assert.equal((await call(9, '/api/copy/guard', { guard: { dailyLoss: 1 } })).status, 400);              // needs the follower role
    const r = await call(1, '/api/copy/rules', { rules: { requireSl: 'block', declaredDdPct: 12, minBalance: 400 } }); assert.deepEqual([r.status, r.body.master.rules.requireSl, r.body.master.rules.declaredDdPct], [200, 'block', 12]);
    assert.equal((await call(1, '/api/copy/rules', { rules: { requireSl: 'x' } })).status, 400);
    assert.equal((await call(2, '/api/copy/rules', { rules: { maxOpen: 3 } })).status, 400);                // not a master
    const pub = (await call(2, '/api/copy/master?id=1')).body; assert.deepEqual([pub.rules.declaredDdPct, pub.rules.minBalance, pub.rules.sharingPaused], [12, 400, false]);
    w.social.setSharing(1, true, 'test'); assert.equal((await call(1, '/api/copy/me')).body.master.sharingPaused, true);
    const res = await call(1, '/api/copy/rules', { paused: false }); assert.equal(res.body.master.sharingPaused, false);
  } finally { await app.stop(); }
});
test('engine: the person\'s rules are checked again when they accept an offer by hand', async () => {
  const { net, engine, social, clock } = await W(); social.setGuard(3, { sessions: ['london'] });
  mopen(net); await settle(); const o = engine.view(3).offers[0]; assert.ok(o);                       // 08:00 UTC is inside London hours: the offer is made
  clock.t = Date.UTC(2027, 0, 15, 3, 0);                                                              // by the time they tap Copy it is outside their hours
  const r = await engine.acceptOffer(3, o.id); assert.equal(r.ok, false); assert.match(r.reason, /outside your trading hours/);
  assert.equal(ordersBy(net, 3).length, 0);
});
