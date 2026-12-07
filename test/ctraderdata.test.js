import test from 'node:test';
import assert from 'node:assert/strict';
import { CTraderData, trendbarToCandle, isCtCode } from '../server/ctraderdata.js';
import { PriceSource } from '../server/pricesource.js';
import { PT } from '../server/ctraderws.js';
import { SYMBOLS, CTRADER_DEFAULT } from '../server/symbols.js';
import { loadConfig } from '../server/config.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';

const quiet = { info() {}, warn() {}, error() {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A bar as cTrader sends it: low + deltas in 1/100000, time in minutes.
const bar = (tSec, o, h, l, c) => ({ low: Math.round(l * 1e5), deltaOpen: Math.round((o - l) * 1e5), deltaHigh: Math.round((h - l) * 1e5), deltaClose: Math.round((c - l) * 1e5), utcTimestampInMinutes: tSec / 60 });

// Stand-in for the cTrader Open API socket: answers the login calls, the symbol list, trendbar history and the subscriptions.
class FakeCt {
  static last = null; static history = []; static symbols = [];
  constructor() { this.readyState = 0; this.sent = []; FakeCt.last = this; setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 1); }
  send(txt) {
    const m = JSON.parse(txt); this.sent.push(m);
    if (m.payloadType === PT.HEARTBEAT) return;
    const reply = (payloadType, payload = {}) => setTimeout(() => this.onmessage({ data: JSON.stringify({ clientMsgId: m.clientMsgId, payloadType, payload }) }), 1);
    switch (m.payloadType) {
      case PT.APP_AUTH_REQ: return reply(PT.APP_AUTH_RES);
      case PT.ACCOUNTS_BY_TOKEN_REQ: return reply(PT.ACCOUNTS_BY_TOKEN_RES, { ctidTraderAccount: [{ ctidTraderAccountId: 11, isLive: true }, { ctidTraderAccountId: 22, isLive: false }] });
      case PT.ACCOUNT_AUTH_REQ: return reply(PT.ACCOUNT_AUTH_RES);
      case PT.SYMBOLS_REQ: return reply(PT.SYMBOLS_RES, { symbol: FakeCt.symbols });
      case PT.GET_TRENDBARS_REQ: return reply(PT.GET_TRENDBARS_RES, { trendbar: FakeCt.history.filter((b) => b.utcTimestampInMinutes * 60000 >= m.payload.fromTimestamp && b.utcTimestampInMinutes * 60000 <= m.payload.toTimestamp) });
      case PT.SUBSCRIBE_SPOT_EVENTS_REQ: return reply(PT.SUBSCRIBE_SPOT_EVENTS_RES);
      case PT.SUBSCRIBE_LIVE_TRENDBAR_REQ: return reply(2165);
      default: return reply(m.payloadType + 1);
    }
  }
  push(payloadType, payload) { this.onmessage({ data: JSON.stringify({ payloadType, payload }) }); }
  close() { this.readyState = 3; this.onclose && this.onclose(); }
}
const mk = (over = {}) => new CTraderData({ clientId: 'cid', clientSecret: 'sec', tokenFor: async () => 'TOK', wsImpl: FakeCt, log: quiet, gapMs: 0, ...over });

test('trendbarToCandle: low + deltas become open / high / low / close, minutes become seconds', () => {
  const c = trendbarToCandle({ low: 1234500, deltaOpen: 200, deltaHigh: 900, deltaClose: 500, utcTimestampInMinutes: 100 });
  assert.deepEqual(c, { t: 6000, o: 12.347, h: 12.354, l: 12.345, c: 12.35 });
  assert.equal(trendbarToCandle({ low: 'x', utcTimestampInMinutes: 1 }), null);
  assert.ok(isCtCode('ct:42')); assert.ok(!isCtCode('R_75')); assert.ok(!isCtCode(undefined));
});

test('cTrader data: logs in once (demo account by default), resolves a symbol by name, a map entry wins', async () => {
  FakeCt.symbols = [{ symbolId: 7, symbolName: 'Volatility 20 (1s) Index', description: '' }, { symbolId: 8, symbolName: 'HF10', description: 'High Frequency Vol 10 Index' }, { symbolId: 9, symbolName: 'XYZ', description: 'Other' }];
  const d = mk({ symbolMap: { V5: 'xyz' } });
  assert.equal(await d.resolve('Volatility 20 (1s) Index', 'V20s'), 7);
  assert.equal(await d.resolve('High Frequency Vol 10 Index', 'HF10'), 8);       // found by description
  assert.equal(await d.resolve('Volatility 5 Index', 'V5'), 9);                  // the symbol map (CTRADER_NAMES) wins
  assert.equal(await d.resolve('Volatility 40 (1s) Index', 'V40s'), null);
  const auth = FakeCt.last.sent.filter((m) => m.payloadType === PT.ACCOUNT_AUTH_REQ);
  assert.equal(auth.length, 1); assert.equal(auth[0].payload.ctidTraderAccountId, 22);       // the demo one
  assert.equal(FakeCt.last.sent.filter((m) => m.payloadType === PT.APP_AUTH_REQ).length, 1);
  assert.equal((await mk({ env: 'live' }).resolve('Volatility 20 (1s) Index', 'V20s')), 7);
  assert.equal(FakeCt.last.sent.find((m) => m.payloadType === PT.ACCOUNT_AUTH_REQ).payload.ctidTraderAccountId, 11);
  d.close();
});

test('cTrader data: no token means a clear error, not a hang', async () => {
  await assert.rejects(mk({ tokenFor: async () => null }).resolve('x'), /no cTrader token/);
});

test('cTrader data: candles come back oldest first, the forming candle only when asked, long ranges are asked in windows', async () => {
  const now = Math.floor(Date.now() / 1000), g = 300, cur = Math.floor(now / g) * g;
  FakeCt.symbols = [{ symbolId: 7, symbolName: 'V', description: '' }];
  FakeCt.history = [];
  for (let i = 0; i < 1200; i++) FakeCt.history.push(bar(cur - i * g, 1 + i * 0.001, 2 + i * 0.001, 0.5, 1.5));    // 1200 M5 candles = 4+ days: more than one request window
  FakeCt.history.reverse();
  const d = mk();
  const closed = await d.candles('ct:7', g, 1150);          // more than one M5 window (3.5 days = 1008 candles)
  assert.equal(closed.length, 1149);                       // like Deriv: the count includes the forming candle, which is then dropped
  assert.ok(closed.every((c, i) => i === 0 || c.t > closed[i - 1].t), 'sorted, no duplicates');
  assert.ok(closed[closed.length - 1].t + g <= now + 1, 'the forming candle is dropped');
  assert.ok(FakeCt.last.sent.filter((m) => m.payloadType === PT.GET_TRENDBARS_REQ).length >= 2, 'asked in more than one window');
  const live = await d.candles('ct:7', g, 5, true);
  assert.equal(live[live.length - 1].t, cur); assert.equal(live[live.length - 1].forming, true);
  await assert.rejects(d.candles('ct:7', 60, 5), /unsupported/);
  d.close();
});

test('cTrader data: subscribeCandles returns the history, streams the forming candle as ohlc, stops cleanly and reports a dropped socket', async () => {
  const now = Math.floor(Date.now() / 1000), g = 3600, cur = Math.floor(now / g) * g;
  FakeCt.symbols = [{ symbolId: 7, symbolName: 'V', description: '' }];
  FakeCt.history = [bar(cur - g, 1, 2, 1, 2), bar(cur, 2, 2.5, 1.9, 2.2)];
  const d = mk(), got = []; let closed = 0;
  const { first, stop } = await d.subscribeCandles('ct:7', g, 10, (m) => got.push(m), () => closed++);
  assert.equal(first.candles.length, 2); assert.equal(first.candles[1].epoch, cur); assert.equal(first.candles[1].close, 2.2);
  const sent = FakeCt.last.sent;
  assert.equal(sent.find((m) => m.payloadType === PT.SUBSCRIBE_SPOT_EVENTS_REQ).payload.symbolId[0], 7);
  assert.deepEqual(sent.find((m) => m.payloadType === PT.SUBSCRIBE_LIVE_TRENDBAR_REQ).payload.period, 9);              // H1
  FakeCt.last.push(PT.SPOT_EVENT, { symbolId: 7, bid: 1, trendbar: [{ period: 'H1', ...bar(cur, 2, 2.9, 1.9, 2.8) }] });
  FakeCt.last.push(PT.SPOT_EVENT, { symbolId: 7, trendbar: [{ period: 'M5', ...bar(cur, 5, 5, 5, 5) }] });             // another timeframe: ignored
  FakeCt.last.push(PT.SPOT_EVENT, { symbolId: 8, trendbar: [{ period: 9, ...bar(cur, 5, 5, 5, 5) }] });               // another symbol: ignored
  assert.equal(got.length, 1);
  assert.deepEqual(got[0], { msg_type: 'ohlc', ohlc: { open_time: cur, open: 2, high: 2.9, low: 1.9, close: 2.8 } });
  stop(); await sleep(10);
  assert.ok(FakeCt.last.sent.some((m) => m.payloadType === PT.UNSUBSCRIBE_LIVE_TRENDBAR_REQ));
  assert.ok(FakeCt.last.sent.some((m) => m.payloadType === PT.UNSUBSCRIBE_SPOT_EVENTS_REQ));
  FakeCt.last.push(PT.SPOT_EVENT, { symbolId: 7, trendbar: [{ period: 9, ...bar(cur, 9, 9, 9, 9) }] });
  assert.equal(got.length, 1, 'nothing after stop()');
  const again = await d.subscribeCandles('ct:7', g, 10, () => {}, () => closed++);
  FakeCt.last.close();                                                                                                 // the connection drops
  assert.equal(closed, 1);
  assert.ok(again.stop);
  d.close();
});

test('price source: the cTrader symbols get a ct: code, the rest keep the Deriv code, calls go to the right feed', async () => {
  FakeCt.symbols = [{ symbolId: 7, symbolName: 'Volatility 20 (1s) Index', description: '' }, { symbolId: 8, symbolName: 'High Frequency Vol 10 Index', description: '' }];
  FakeCt.history = [];
  const calls = [];
  const deriv = { symbolCodes: async () => ({ 'volatility 75 index': 'R_75', 'volatility 20 (1s) index': '1HZ20V', 'high frequency vol 10 index': 'HF10X' }),
    candles: async (c) => { calls.push(['deriv', c]); return []; }, subscribeCandles: async (c) => { calls.push(['deriv-sub', c]); return { first: { candles: [] }, stop() {} }; }, close() { calls.push(['deriv-close']); } };
  const ct = mk();
  const p = new PriceSource({ deriv, ct, ids: ['V20s', 'HF10', 'V5s'], log: quiet });
  const codes = await p.symbolCodes();
  assert.equal(codes['volatility 75 index'], 'R_75');                                  // Deriv stays Deriv
  assert.equal(codes['volatility 20 (1s) index'], 'ct:7');
  assert.equal(codes['high frequency vol 10 index'], 'ct:8');
  assert.equal(p.sourceOf('V20s'), 'cTrader'); assert.equal(p.sourceOf('V75'), 'Deriv');
  await p.candles('R_75', 300, 5); await p.subscribeCandles('R_75', 300, 5, () => {});
  await p.candles('ct:7', 300, 5, true);
  assert.deepEqual(calls.map((c) => c[0]), ['deriv', 'deriv-sub']);
  assert.ok(FakeCt.last.sent.some((m) => m.payloadType === PT.GET_TRENDBARS_REQ && m.payload.symbolId === 7));
  p.close(); assert.ok(calls.some((c) => c[0] === 'deriv-close'));
});

test('price source: not set up or not ready leaves the symbols on Deriv and is retried later', async () => {
  const deriv = { symbolCodes: async () => ({ 'volatility 20 (1s) index': '1HZ20V' }), candles: async () => [], subscribeCandles: async () => ({}) };
  const off = new PriceSource({ deriv, ct: null, ids: ['V20s'], log: quiet });
  assert.equal((await off.symbolCodes())['volatility 20 (1s) index'], '1HZ20V');
  assert.equal(off.needsRetry(), false);
  const noTok = new PriceSource({ deriv, ct: mk({ tokenFor: async () => null }), ids: ['V20s'], log: quiet, retryMs: 0 });
  assert.equal((await noTok.symbolCodes())['volatility 20 (1s) index'], '1HZ20V');   // falls back to Deriv for now
  assert.equal(noTok.needsRetry(), true);                                              // and tries cTrader again on the next pass
});

test('config and symbols: the cTrader list is fixed in the code (no environment variable)', () => {
  const keep = process.env.CTRADER_SYMBOLS;
  try {
    process.env.CTRADER_SYMBOLS = 'V5';                                                // ignored
    assert.deepEqual(loadConfig().ctraderSymbols, CTRADER_DEFAULT);
    const ids = new Set(SYMBOLS.map((s) => s.id));
    for (const id of CTRADER_DEFAULT) assert.ok(ids.has(id), `${id} is on the watchlist`);
    for (const id of ['V5', 'V5s', 'V20s', 'V40s', 'V60s', 'V80s', 'V120s', 'V150s', 'V250s', 'HF10', 'HF25', 'HF50', 'HF75', 'HF100']) assert.ok(CTRADER_DEFAULT.includes(id), `${id} comes from cTrader`);
    for (const id of ['V10', 'V25', 'V50', 'V75', 'V100']) assert.ok(!CTRADER_DEFAULT.includes(id), `${id} stays on Deriv`);
  } finally { if (keep === undefined) delete process.env.CTRADER_SYMBOLS; else process.env.CTRADER_SYMBOLS = keep; }
});

test('app: a cTrader symbol is read from cTrader, a Deriv symbol from Deriv, through the same service', async () => {
  FakeCt.symbols = [{ symbolId: 7, symbolName: 'Volatility 20 (1s) Index', description: '' }];
  const g = 300, cur = Math.floor(Date.now() / 1000 / g) * g;
  FakeCt.history = Array.from({ length: 60 }, (_, i) => bar(cur - (60 - i) * g, 1, 2, 0.5, 1.5));
  const asked = [];
  const deriv = { symbolCodes: async () => ({ 'volatility 75 index': 'R_75', 'volatility 20 (1s) index': '1HZ20V' }), candles: async (c) => { asked.push(c); return []; }, close() {} };
  const cfg = { ...loadConfig(), botToken: '', ctraderClientId: 'cid', ctraderClientSecret: 'sec', ctraderDataToken: 'TOK', ctraderSymbols: ['V20s'], ctraderSymbolMap: {}, requireAuth: false };
  const prev = globalThis.WebSocket; globalThis.WebSocket = FakeCt;
  const app = createApp({ cfg, store: new Store(':memory:'), deriv, log: quiet, background: false });
  try {
    const codes = await app.prices.symbolCodes();
    app.svc.setCodes(codes);
    const v20 = app.svc.byId.get('V20s'), v75 = app.svc.byId.get('V75');
    assert.equal(v20.code, 'ct:7'); assert.equal(v75.code, 'R_75');
    const cs = await app.prices.candles(v20.code, 300, 30);
    assert.equal(cs.length, 30);
    await app.prices.candles(v75.code, 300, 30);
    assert.deepEqual(asked, ['R_75']);
  } finally { globalThis.WebSocket = prev; await app.stop(); }
});

test('cTrader data: a differently spelled name is found when it is the only one with the same family, number and 1s flag; otherwise the log lists the near names', async () => {
  FakeCt.symbols = [{ symbolId: 1, symbolName: 'Vol120_1s', description: 'Volatility 120 (1s)' }, { symbolId: 2, symbolName: 'HFVol25', description: 'High Frequency 25' },
    { symbolId: 3, symbolName: 'Vol10', description: 'Volatility 10 Index' }, { symbolId: 4, symbolName: 'Vol100', description: 'Volatility 100 Index' }, { symbolId: 5, symbolName: 'Vol10_1s', description: '' }, { symbolId: 6, symbolName: 'HF10', description: '' }, { symbolId: 7, symbolName: 'HF10b', description: 'High Frequency Vol 10' }];
  const d = mk();
  assert.equal(await d.resolve('Volatility 120 (1s) Index', 'V120s'), 1);
  assert.equal(await d.resolve('High Frequency Vol 25 Index', 'HF25'), 2);
  assert.equal(await d.resolve('Volatility 10 Index', 'V10'), 3);                      // 10 is not 100, and not the 1s one
  assert.equal(await d.resolve('Volatility 40 (1s) Index', 'V40s'), null);
  assert.equal(await d.resolve('High Frequency Vol 10 Index', 'HF10'), null);          // two loose hits (HF10 and HF10b): refused, the log lists them instead
  assert.equal(await d.resolve('High Frequency Vol 10 Index', 'hf10x'), null);
  const m = mk({ symbolMap: { HF10: 'hf10' } }); assert.equal(await m.resolve('High Frequency Vol 10 Index', 'HF10'), 6); m.close();     // a name map entry settles it
  assert.deepEqual(d.suggest('High Frequency Vol 10 Index'), ['Vol10 (Volatility 10 Index)', 'Vol10_1s', 'HF10', 'HF10b (High Frequency Vol 10)']);
  assert.deepEqual(d.suggest('Volatility 120 (1s) Index'), ['Vol120_1s (Volatility 120 (1s))']);
  d.close();
});
