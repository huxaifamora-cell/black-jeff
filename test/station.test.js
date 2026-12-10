import test from 'node:test';
import assert from 'node:assert/strict';
import { CTraderLink } from '../server/ctraderlink.js';
import { CTraderDesk, analyse, STATION_LABEL } from '../server/ctraderdesk.js';
import { PT } from '../server/ctraderws.js';

const KEY = 'k'.repeat(40);

// A pretend cTrader: one demo account (1001) and one live account (2001), two instruments, prices pushed when subscribed, market orders filled at once.
function fakeNet({ scope = 'trading' } = {}) {
  const net = { sent: [], positions: new Map(), orders: new Map(), nextId: 500, balance: 100000 };
  const rules = { 1: { symbolId: 1, digits: 5, pipPosition: 4, lotSize: 10000000, minVolume: 100000, stepVolume: 100000, maxVolume: 10000000000 } };
  const price = { 1: { bid: 1.1, ask: 1.10002 } };
  class WS {
    constructor(url) { this.url = url; this.closed = false; setTimeout(() => this.onopen && this.onopen(), 0); }
    push(payloadType, payload) { setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ payloadType, payload }) }), 0); }
    reply(m, payloadType, payload) { setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ clientMsgId: m.clientMsgId, payloadType, payload }) }), 0); }
    send(raw) {
      const m = JSON.parse(raw), p = m.payload || {}; if (m.payloadType === PT.HEARTBEAT) return;
      net.sent.push({ url: this.url, type: m.payloadType, payload: p });
      const live = this.url.includes('live'), acct = live ? 2001 : 1001, ok = (t, pl = {}) => this.reply(m, t, pl);
      switch (m.payloadType) {
        case PT.APP_AUTH_REQ: return ok(PT.APP_AUTH_RES);
        case PT.ACCOUNTS_BY_TOKEN_REQ: return ok(PT.ACCOUNTS_BY_TOKEN_RES, { permissionScope: scope === 'trading' ? 1 : 0, ctidTraderAccount: [{ ctidTraderAccountId: 1001, isLive: false, traderLogin: 111, brokerTitleShort: 'Deriv' }, { ctidTraderAccountId: 2001, isLive: true, traderLogin: 222, brokerTitleShort: 'Deriv' }] });
        case PT.ACCOUNT_AUTH_REQ: return ok(PT.ACCOUNT_AUTH_RES);
        case PT.SYMBOLS_REQ: return ok(PT.SYMBOLS_RES, { symbol: [{ symbolId: 1, symbolName: 'EURUSD', description: 'Euro vs Dollar', enabled: true, symbolCategoryId: 7 }, { symbolId: 2, symbolName: 'Volatility 75 Index', description: 'Vol 75', enabled: true, symbolCategoryId: 8 }] });
        case PT.ASSET_CLASS_LIST_REQ: return ok(2154, { assetClass: [{ id: 1, name: 'Forex' }, { id: 2, name: 'Synthetics' }] });
        case PT.SYMBOL_CATEGORY_REQ: return ok(2161, { symbolCategory: [{ id: 7, assetClassId: 1, name: 'Majors' }, { id: 8, assetClassId: 2, name: 'Volatility' }] });
        case PT.SYMBOL_BY_ID_REQ: return ok(2117, { symbol: p.symbolId.map((i) => rules[i] || { symbolId: i, digits: 2, lotSize: 100, minVolume: 1, stepVolume: 1, maxVolume: 100000 }) });
        case PT.SUBSCRIBE_SPOTS_REQ: ok(PT.SUBSCRIBE_SPOTS_RES); for (const i of p.symbolId) { const q = price[i] || { bid: 7000, ask: 7001 }; this.push(PT.SPOT_EVENT, { symbolId: i, bid: Math.round(q.bid * 1e5), ask: Math.round(q.ask * 1e5) }); } return;
        case PT.TRADER_REQ: return ok(PT.TRADER_RES, { trader: { balance: net.balance * 100, moneyDigits: 2, leverageInCents: 50000, accountType: 0, depositAssetId: 1 } });
        case PT.ASSET_LIST_REQ: return ok(PT.ASSET_LIST_RES, { asset: [{ assetId: 1, name: 'usd' }] });
        case PT.RECONCILE_REQ: return ok(PT.RECONCILE_RES, { position: [...net.positions.values()], order: [...net.orders.values()] });
        case PT.GET_POSITION_UNREALIZED_PNL_REQ: return ok(2188, { moneyDigits: 2, positionUnrealizedPnL: [...net.positions.keys()].map((id) => ({ positionId: id, netUnrealizedPnL: 1234 })) });
        case PT.NEW_ORDER_REQ: {
          if (net.reject) return ok(PT.ERROR_RES, { errorCode: 'TRADING_BAD_VOLUME', description: 'bad volume' });
          const id = ++net.nextId;
          if (p.orderType === 1) {
            const pos = { positionId: id, price: p.tradeSide === 1 ? 1.10002 : 1.1, usedMargin: 5000, moneyDigits: 2, tradeData: { symbolId: p.symbolId, volume: p.volume, tradeSide: p.tradeSide, label: p.label, openTimestamp: 1 } };
            net.positions.set(id, pos);
            ok(PT.EXECUTION_EVENT, { executionType: 2, order: { orderId: id } });
            this.push(PT.EXECUTION_EVENT, { executionType: 3, position: pos, order: { orderId: id, closingOrder: false } });
          } else { net.orders.set(id, { orderId: id, orderType: p.orderType, limitPrice: p.limitPrice, stopPrice: p.stopPrice, stopLoss: p.stopLoss, takeProfit: p.takeProfit, tradeData: { symbolId: p.symbolId, volume: p.volume, tradeSide: p.tradeSide, label: p.label } }); ok(PT.EXECUTION_EVENT, { executionType: 2, order: { orderId: id } }); }
          return;
        }
        case PT.AMEND_POSITION_SLTP_REQ: { const pos = net.positions.get(p.positionId); pos.stopLoss = p.stopLoss; pos.takeProfit = p.takeProfit; return ok(PT.EXECUTION_EVENT, { executionType: 2 }); }
        case PT.CLOSE_POSITION_REQ: {
          const pos = net.positions.get(p.positionId); net.positions.delete(p.positionId);
          const ev = { executionType: 3, position: { positionId: p.positionId, tradeData: pos.tradeData }, order: { closingOrder: true }, deal: { closePositionDetail: { closedVolume: p.volume, grossProfit: 2500, swap: 0, commission: -100, moneyDigits: 2, entryPrice: 1.1 } } };
          ok(PT.EXECUTION_EVENT, { executionType: 2 }); this.push(PT.EXECUTION_EVENT, ev); return;
        }
        case PT.CANCEL_ORDER_REQ: net.orders.delete(p.orderId); return ok(PT.EXECUTION_EVENT, { executionType: 5 });
        case PT.DEAL_LIST_REQ: return ok(PT.DEAL_LIST_RES, { deal: [{ dealId: 1, positionId: 9, symbolId: 1, tradeSide: 2, executionPrice: 1.12, executionTimestamp: 5, closePositionDetail: { closedVolume: 10000000, grossProfit: 1000, swap: 0, commission: -50, moneyDigits: 2, entryPrice: 1.11 } }, { dealId: 2, symbolId: 1, tradeSide: 1, tradeSideX: 1 }] });
        case PT.GET_TRENDBARS_REQ: return ok(PT.GET_TRENDBARS_RES, { trendbar: Array.from({ length: 60 }, (_, i) => ({ utcTimestampInMinutes: 1000 + i * 60, low: 110000 + i * 10, deltaOpen: 5, deltaHigh: 25, deltaClose: 15 })) });
        default: return ok(PT.ERROR_RES, { errorCode: 'UNKNOWN', description: String(m.payloadType) });
      }
    }
    close() { this.closed = true; setTimeout(() => this.onclose && this.onclose(), 0); }
  }
  net.WS = WS; return net;
}
async function mk({ mode = 'demo', scope = 'trading', botOf } = {}) {
  const net = fakeNet({ scope });
  const link = new CTraderLink({ clientId: 'cid', clientSecret: 'SECRET', redirect: 'https://x/ctrader/callback', key: KEY, wsImpl: net.WS,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ accessToken: 'ACC', refreshToken: 'REF', expiresIn: 3600 }) }) });
  await link.finish({ nonce: link.start(7, scope).nonce, code: 'c' });
  const desk = new CTraderDesk({ link, mode, botOf, settleMs: 500, log: { info() {}, warn() {}, error() {} } });
  return { net, link, desk, done: () => desk.shutdown() };
}
const order = (o = {}) => ({ symbolId: 1, side: 'buy', type: 'market', lots: 0.1, token: 't' + Math.random().toString(36).slice(2, 12), ...o });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('arsenal: instruments with their groups, the account, and the bot tie by name', async () => {
  const { desk, done } = await mk({ botOf: (n) => n === 'Volatility 75 Index' ? { id: 'V75', status: 'ready', dir: 1, entry: 7000 } : null });
  const r = await desk.arsenal(7, 'demo');
  assert.equal(r.account.id, 1001); assert.equal(r.canTrade, true);
  assert.deepEqual(r.symbols.map((s) => [s.name, s.group, s.sub]), [['EURUSD', 'Forex', 'Majors'], ['Volatility 75 Index', 'Synthetics', 'Volatility']]);
  assert.equal(r.bot[2].status, 'ready'); assert.equal(r.bot[1], undefined);
  assert.equal((await desk.arsenal(7, 'live')).account.id, 2001);
  done();
});

test('quotes: subscribes once, returns bid and ask', async () => {
  const { desk, net, done } = await mk();
  const r = await desk.quotes(7, 'demo', '', [1]);
  assert.deepEqual(r.quotes[1], { bid: 1.1, ask: 1.10002 });
  await desk.quotes(7, 'demo', '', [1]);
  assert.equal(net.sent.filter((x) => x.type === PT.SUBSCRIBE_SPOTS_REQ).length, 1);
  done();
});

test('a market buy: volume in cents of units, stop loss and take profit set after the fill, labelled, then shown in Operations', async () => {
  const { desk, net, done } = await mk();
  const r = await desk.place(7, 'demo', '', order({ lots: 0.1, sl: 1.09, tp: 1.12 }));
  assert.equal(r.ok, true); assert.equal(r.price, 1.10002); assert.equal(r.sl, 1.09);
  const n = net.sent.find((x) => x.type === PT.NEW_ORDER_REQ).payload;
  assert.deepEqual([n.volume, n.orderType, n.tradeSide, n.label, n.stopLoss], [1000000, 1, 1, STATION_LABEL, undefined]);
  const am = net.sent.find((x) => x.type === PT.AMEND_POSITION_SLTP_REQ).payload; assert.deepEqual([am.stopLoss, am.takeProfit], [1.09, 1.12]);
  const ops = await desk.operations(7, 'demo');
  assert.equal(ops.positions.length, 1); const p = ops.positions[0];
  assert.deepEqual([p.symbol, p.side, p.lots, p.sl, p.tp, p.pnl, p.mine, p.price], ['EURUSD', 'BUY', 0.1, 1.09, 1.12, 12.34, true, 1.1]);
  assert.equal(ops.pnl, 12.34); assert.equal(ops.margin, 50);
  done();
});

test('pending orders carry their own stops; wrong side prices are refused before anything is sent', async () => {
  const { desk, net, done } = await mk();
  await assert.rejects(desk.place(7, 'demo', '', order({ type: 'limit', price: 1.2 })), /below the current price/);
  await sleep(1050);
  await assert.rejects(desk.place(7, 'demo', '', order({ sl: 1.2 })), /below the price for a buy/);
  assert.equal(net.sent.filter((x) => x.type === PT.NEW_ORDER_REQ).length, 0);
  await sleep(1050);
  const r = await desk.place(7, 'demo', '', order({ type: 'limit', price: 1.05, sl: 1.04, tp: 1.08 }));
  assert.equal(r.ok, true);
  const n = net.sent.find((x) => x.type === PT.NEW_ORDER_REQ).payload; assert.deepEqual([n.orderType, n.limitPrice, n.stopLoss, n.takeProfit], [2, 1.05, 1.04, 1.08]);
  const ops = await desk.operations(7, 'demo'); assert.equal(ops.orders.length, 1); assert.equal(ops.orders[0].type, 'LIMIT');
  await sleep(1050);
  await desk.cancelOrder(7, 'demo', '', { orderId: ops.orders[0].id }); assert.equal((await desk.operations(7, 'demo')).orders.length, 0);
  done();
});

test('safety: off mode, live without live mode, read-only login, no lot limit of ours, rate limit, duplicate token', async () => {
  let c = await mk({ mode: 'off' }); await assert.rejects(c.desk.place(7, 'demo', '', order()), /switched off/); c.done();
  c = await mk({ mode: 'demo' }); await assert.rejects(c.desk.place(7, 'live', '', order()), /Live trading is not switched on/);
  assert.equal(c.net.sent.filter((x) => x.type === PT.NEW_ORDER_REQ).length, 0); c.done();
  c = await mk({ scope: 'accounts' }); await assert.rejects(c.desk.place(7, 'demo', '', order()), /read-only/); c.done();
  c = await mk(); const big = await c.desk.place(7, 'demo', '', order({ lots: 25 })); assert.equal(big.lots, 25);   // no limit of ours: 25 lots go through
  await sleep(1050); await assert.rejects(c.desk.place(7, 'demo', '', order({ lots: 5000 })), /largest volume/); await sleep(1050);
  await assert.rejects(c.desk.place(7, 'demo', '', order({ lots: 0.001 })), /smallest volume/);
  await sleep(1050); const o = order(); await c.desk.place(7, 'demo', '', o);
  const again = await c.desk.place(7, 'demo', '', o); assert.equal(again.duplicate, true);
  assert.equal(c.net.sent.filter((x) => x.type === PT.NEW_ORDER_REQ).length, 2);   // the 25 lot order and this one, the repeat was not sent
  await assert.rejects(c.desk.place(7, 'demo', '', order()), /One order per second/);
  await assert.rejects(c.desk.place(7, 'demo', '', { ...order(), token: 'x' }), /valid token/);
  c.done();
  c = await mk({ mode: 'live' }); const r = await c.desk.place(7, 'live', '', order()); assert.equal(r.ok, true);
  assert.ok(c.net.sent.filter((x) => x.type === PT.NEW_ORDER_REQ).every((x) => x.url.includes('live'))); c.done();
});

test('a refused order is reported and its token can be used again', async () => {
  const { desk, net, done } = await mk(); net.reject = true; const o = order();
  await assert.rejects(desk.place(7, 'demo', '', o), /refused the order.*bad volume/);
  net.reject = false; await sleep(1050); assert.equal((await desk.place(7, 'demo', '', o)).ok, true);
  done();
});

test('close, change stops, close all and history', async () => {
  const { desk, net, done } = await mk();
  await desk.place(7, 'demo', '', order({ lots: 0.2 })); await sleep(1050);
  let pos = (await desk.operations(7, 'demo')).positions[0];
  await desk.amend(7, 'demo', '', { positionId: pos.id, sl: 1.05 }); await sleep(1050);
  pos = (await desk.operations(7, 'demo')).positions[0]; assert.equal(pos.sl, 1.05); assert.equal(pos.tp, null);
  await assert.rejects(desk.amend(7, 'demo', '', { positionId: pos.id, tp: 1.0 }), /above the price/); await sleep(1050);
  const r = await desk.close(7, 'demo', '', { positionId: pos.id, lots: 0.1 });
  assert.equal(r.profit, 24); assert.equal(net.sent.find((x) => x.type === PT.CLOSE_POSITION_REQ).payload.volume, 1000000);
  net.positions.clear();
  const h = await desk.history(7, 'demo'); assert.equal(h.trades.length, 1); assert.deepEqual([h.trades[0].side, h.trades[0].pnl, h.trades[0].lots], ['BUY', 9.5, 1]);
  done();
});

test('profile: balance, equity from open results, margin, leverage', async () => {
  const { desk, done } = await mk(); await desk.place(7, 'demo', '', order());
  const p = await desk.profile(7, 'demo');
  assert.deepEqual([p.currency, p.balance, p.equity, p.margin, p.freeMargin, p.leverage, p.permission, p.openPositions], ['USD', 100000, 100012.34, 50, 99962.34, 500, 'trading', 1]);
  assert.equal(p.marginLevel, 200024.7);
  done();
});

test('intel: candles in the chart shape and a small analysis', async () => {
  const { desk, done } = await mk(); const r = await desk.intel(7, 'demo', '', 1, 'h1');
  assert.equal(r.candles.length, 60); assert.equal(r.candles[0].length, 5); assert.equal(r.analysis.trend, 'up'); assert.equal(r.digits, 5);
  await assert.rejects(desk.intel(7, 'demo', '', 1, 'w9'), /Unknown timeframe/);
  done();
});
test('analyse needs enough candles and calls a falling market down', () => {
  assert.equal(analyse([]), null);
  const down = Array.from({ length: 80 }, (_, i) => [i * 60, 100 - i, 101 - i, 99 - i, 100 - i]);
  assert.equal(analyse(down).trend, 'down');
});
test('not linked: a clear error', async () => {
  const { desk, done } = await mk(); await assert.rejects(desk.arsenal(99, 'demo'), /Link your cTrader/); done();
});

test('operations: copied trades are told apart from personal ones, with the master named; history does too', async () => {
  const { desk, net, done } = await mk();
  const td = (label, comment) => ({ symbolId: 1, volume: 1000000, tradeSide: 1, label, comment, openTimestamp: 1 });
  net.positions.set(601, { positionId: 601, price: 1.1, usedMargin: 5000, moneyDigits: 2, tradeData: td('bjeff-copy', 'copy 55:77') });
  net.positions.set(602, { positionId: 602, price: 1.1, usedMargin: 5000, moneyDigits: 2, tradeData: td(STATION_LABEL, 'combat station') });
  net.positions.set(603, { positionId: 603, price: 1.1, usedMargin: 5000, moneyDigits: 2, tradeData: td('', '') });
  desk.copyOf = (uid, pos, comment) => (uid === 7 && String(pos) === '601') || /^copy 55:/.test(comment) ? { master: 55, masterName: 'Alpha' } : (String(pos) === '9' ? { master: 66, masterName: 'Bravo' } : null);
  const ops = await desk.operations(7, 'demo'), by = (id) => ops.positions.find((p) => p.id === id);
  assert.deepEqual([by(601).copied, by(601).master], [true, 'Alpha']);
  assert.deepEqual([by(602).copied, by(602).master, by(602).mine], [false, null, true]);
  assert.deepEqual([by(603).copied, by(603).master], [false, null]);
  net.positions.clear();
  const h = await desk.history(7, 'demo');                                   // the fake broker cannot list orders: the copy engine's record still names the master
  assert.deepEqual([h.trades[0].copied, h.trades[0].master], [true, 'Bravo']);
  assert.equal(h.copiedTotal, h.trades[0].pnl); assert.equal(h.mineTotal, 0);
  done();
});
