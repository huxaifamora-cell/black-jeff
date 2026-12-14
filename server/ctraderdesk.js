// Cockpit desk: the person's own cTrader account, used from the app (Terminal > Cockpit).
//   Arsenal (instruments + live prices), Intel (candles + a small analysis), Operations (open positions / pending orders / history), Service profile (account figures),
//   and the trade actions: place an order, close, change stop loss / take profit, cancel / change a pending order.
// It sits on top of CTraderLink (the login, the encrypted token, the app id) and talks to cTrader with the same CtSession as the rest of the app.
// Unlike the one-shot calls in ctraderlink.js, a session is KEPT per person and environment for a while (idleMs), so prices and the order screen are quick.
// Safety (all of it is in this file, the screens only ask):
//   - mode: 'off' = nothing is traded, 'demo' = demo accounts only (default), 'live' = live accounts too (STATION_MODE).
//   - the login must have the trading permission, and the account must be the one the person picked (demo or live, never both at once).
//   - there is no lot limit of ours (only the broker's own minimum / maximum for the symbol); lots are snapped to the symbol's step, and the stop loss / take profit must be on the right side of the price.
//   - one order per second per person, and the same order token is never sent twice (a double tap cannot open two trades).
// Every order carries the label STATION_LABEL, so the trade can be told apart from copies (bjeff-copy) in cTrader.
import { CtSession, PT, isError, errorText } from './ctraderws.js';
import { EXEC, nameOf } from './ctraderlink.js';
import { trendbarToCandle } from './ctraderdata.js';
import { COPY_LABEL } from './ctradercopy.js';

export const STATION_LABEL = 'bjeff-station';
const SCALE = 100000;                                                     // prices in spot events are integers of 1/100000
const PERIOD = { m1: 1, m5: 5, m15: 7, m30: 8, h1: 9, h4: 10, d1: 12 };   // ProtoOATrendbarPeriod
const IVL = { m1: 60, m5: 300, m15: 900, m30: 1800, h1: 3600, h4: 14400, d1: 86400 };
const MAX_RANGE_MS = { 1: 302400000, 5: 302400000, 7: 302400000, 8: 302400000, 9: 21168000000, 10: 31622400000, 12: 31622400000 };
export const TIMEFRAMES = Object.keys(PERIOD);
const TYPE = { market: 1, limit: 2, stop: 3 }, TYPE_NAME = { 1: 'MARKET', 2: 'LIMIT', 3: 'STOP', 4: 'STOP LIMIT', 5: 'MARKET RANGE', 6: 'STOP LOSS TAKE PROFIT' };
const SIDE_NAME = { 1: 'BUY', 2: 'SELL', BUY: 'BUY', SELL: 'SELL' };

export class DeskError extends Error { constructor(status, message) { super(message); this.status = status; } }
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;
const bad = (m, s = 400) => new DeskError(s, m);

// ---------------------------------------------------------------- the small analysis for the Intel screen (pure: candles are [t, o, h, l, c])
const ema = (xs, n) => { if (!xs.length) return null; const k = 2 / (n + 1); let e = xs[0]; for (let i = 1; i < xs.length; i++) e = xs[i] * k + e * (1 - k); return e; };
export function analyse(cs) {
  if (!Array.isArray(cs) || cs.length < 20) return null;
  const close = cs.map((c) => c[4]), last = close[close.length - 1];
  const e20 = ema(close, 20), e50 = ema(close, Math.min(50, close.length));
  let tr = 0, n = 0;
  for (let i = Math.max(1, cs.length - 14); i < cs.length; i++) { tr += Math.max(cs[i][2] - cs[i][3], Math.abs(cs[i][2] - cs[i - 1][4]), Math.abs(cs[i][3] - cs[i - 1][4])); n++; }
  const atr = n ? tr / n : 0;
  let gain = 0, loss = 0;
  for (let i = cs.length - 14; i < cs.length; i++) { const d = close[i] - close[i - 1]; if (d >= 0) gain += d; else loss -= d; }
  const rsi = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  const tail = cs.slice(-60), K = 3, highs = [], lows = [];
  for (let i = K; i < tail.length - K; i++) {
    const h = tail[i][2], l = tail[i][3]; let isH = true, isL = true;
    for (let j = i - K; j <= i + K; j++) { if (j === i) continue; if (tail[j][2] >= h) isH = false; if (tail[j][3] <= l) isL = false; }
    if (isH) highs.push(h); if (isL) lows.push(l);
  }
  const resistance = highs.filter((h) => h > last).sort((a, b) => a - b)[0] ?? null, support = lows.filter((l) => l < last).sort((a, b) => b - a)[0] ?? null;
  const win = cs.slice(-24), hi = Math.max(...win.map((c) => c[2])), lo = Math.min(...win.map((c) => c[3]));
  const trend = e20 > e50 && last > e20 ? 'up' : e20 < e50 && last < e20 ? 'down' : 'range';
  const chg = close.length > 10 ? (last / close[close.length - 11] - 1) * 100 : 0;
  const notes = [];
  notes.push(trend === 'up' ? 'Price is above the 20 and 50 averages: buyers lead.' : trend === 'down' ? 'Price is below the 20 and 50 averages: sellers lead.' : 'Price is between the averages: no clear lead, a range.');
  if (rsi >= 70) notes.push('RSI is high (overbought): a pullback is more likely than a push.'); else if (rsi <= 30) notes.push('RSI is low (oversold): a bounce is more likely than a drop.');
  if (resistance !== null && atr && (resistance - last) < atr) notes.push('Price is under a recent swing high: resistance is close.');
  if (support !== null && atr && (last - support) < atr) notes.push('Price is over a recent swing low: support is close.');
  return { trend, last, ema20: e20, ema50: e50, atr, rsi: round(rsi, 1), support, resistance, high: hi, low: lo, rangePos: hi > lo ? round((last - lo) / (hi - lo) * 100, 0) : 50, change10: round(chg, 2), notes };
}

export class CTraderDesk {
  // link: the CTraderLink. botOf(name) -> { id, short, status, dir, entry } | null  (ties a cTrader instrument to a symbol the bot analyses).
  constructor({ link, mode = 'demo', idleMs = 120000, maxSessions = 150, botOf = () => null, copyOf = () => null, now = () => Date.now(), log = console, settleMs = 6000 } = {}) {
    Object.assign(this, { link, mode: ['off', 'demo', 'live'].includes(mode) ? mode : 'demo', idleMs, maxSessions, botOf, copyOf, now, log, settleMs });
    this.pool = new Map(); this.lastOrder = new Map(); this.tokens = new Map();
    this.sweeper = setInterval(() => this.sweep(), 30000); this.sweeper.unref?.();
  }
  get enabled() { return !!this.link && this.link.enabled; }
  info(tgId) {
    const st = this.link.status(tgId);
    return { mode: this.mode, enabled: this.enabled, linked: st.linked, canTrade: !!st.linked && st.scope === 'trading', live: this.mode === 'live' };
  }
  sweep() { const t = this.now(); for (const [k, e] of this.pool) if (t - e.used > this.idleMs) this.#drop(k); }
  shutdown() { clearInterval(this.sweeper); for (const k of [...this.pool.keys()]) this.#drop(k); }
  #drop(k) { const e = this.pool.get(k); this.pool.delete(k); if (e && e.ses) e.ses.close(); }

  // ---------------------------------------------------------------- the kept session
  async #entry(tgId, env, acct) {
    if (!this.enabled) throw bad('cTrader linking is not set up on this server yet.', 503);
    if (!this.link.status(tgId).linked) throw bad('Link your cTrader account first (Service profile).', 400);
    env = env === 'live' ? 'live' : 'demo';
    const key = `${tgId}|${env}|${acct || ''}`;
    let e = this.pool.get(key);
    if (e && e.ses && e.ses.closed) { this.#drop(key); e = null; }
    if (!e) {
      if (this.pool.size >= this.maxSessions) throw bad('The station is busy. Try again in a minute.', 503);
      e = { key, tgId, env, used: this.now(), quotes: new Map(), subs: new Map(), details: new Map(), listeners: new Set(), ses: null };
      e.ready = this.#connect(e, acct);
      this.pool.set(key, e);
    }
    e.used = this.now();
    try { await e.ready; } catch (err) { this.#drop(key); throw err instanceof DeskError ? err : bad(err.message || 'Could not reach cTrader.', 502); }
    return e;
  }
  async #connect(e, wantId) {
    const token = await this.link.accessToken(e.tgId);
    if (!token) throw bad('Your cTrader login ended. Link cTrader again (Service profile).', 401);
    const ses = new CtSession(this.link.wsImpl, this.link.urlFor(e.env), { onEvent: (d) => this.#event(e, d) });
    e.ses = ses;
    await ses.connect();
    const app = await ses.ask(PT.APP_AUTH_REQ, { clientId: this.link.clientId, clientSecret: this.link.clientSecret });
    if (isError(app)) throw bad('cTrader refused the app login: ' + errorText(app), 502);
    const l = await ses.ask(PT.ACCOUNTS_BY_TOKEN_REQ, { accessToken: token });
    if (isError(l)) throw bad('Could not list your cTrader accounts: ' + errorText(l), 502);
    e.scope = String(l.payload.permissionScope);
    e.canTrade = e.scope === '1' || e.scope === 'SCOPE_TRADE';
    const mine = (l.payload.ctidTraderAccount || []).filter((x) => !!x.isLive === (e.env === 'live'));
    e.accounts = mine.map((a) => ({ id: Number(a.ctidTraderAccountId), live: !!a.isLive, login: a.traderLogin, broker: a.brokerTitleShort }));
    const a = (wantId && mine.find((x) => String(x.ctidTraderAccountId) === String(wantId))) || mine[0];
    if (!a) throw bad(`This cTrader login has no ${e.env} account.`, 404);
    e.acct = { id: Number(a.ctidTraderAccountId), live: !!a.isLive, login: a.traderLogin, broker: a.brokerTitleShort };
    const au = await ses.ask(PT.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: e.acct.id, accessToken: token });
    if (isError(au)) throw bad('Could not open the account: ' + errorText(au), 502);
    const sy = await ses.ask(PT.SYMBOLS_REQ, { ctidTraderAccountId: e.acct.id });
    if (isError(sy)) throw bad('Could not read the instruments: ' + errorText(sy), 502);
    const cls = new Map(), cat = new Map();
    try {
      const ac = await ses.ask(PT.ASSET_CLASS_LIST_REQ, { ctidTraderAccountId: e.acct.id }, 5000);
      if (!isError(ac)) for (const x of ac.payload.assetClass || []) cls.set(String(x.id), String(x.name || ''));
      const sc = await ses.ask(PT.SYMBOL_CATEGORY_REQ, { ctidTraderAccountId: e.acct.id }, 5000);
      if (!isError(sc)) for (const x of sc.payload.symbolCategory || []) cat.set(String(x.id), { sub: String(x.name || ''), group: cls.get(String(x.assetClassId)) || '' });
    } catch { /* ungrouped */ }
    e.symbols = (sy.payload.symbol || []).filter((x) => x.symbolName && x.enabled !== false).map((x) => {
      const c = cat.get(String(x.symbolCategoryId)) || {}, name = String(x.symbolName);
      return { id: Number(x.symbolId), name, description: String(x.description || ''), group: c.group || '', sub: c.sub || '', baseAssetId: x.baseAssetId, quoteAssetId: x.quoteAssetId };
    }).sort((p, q) => p.name.localeCompare(q.name, undefined, { numeric: true, sensitivity: 'base' }));
    e.byId = new Map(e.symbols.map((s) => [s.id, s]));
    return e;
  }
  #event(e, d) {
    const p = d.payload || {};
    if (d.payloadType === PT.SPOT_EVENT) {
      const q = e.quotes.get(Number(p.symbolId)) || {};
      if (p.bid !== undefined) q.bid = Number(p.bid) / SCALE;
      if (p.ask !== undefined) q.ask = Number(p.ask) / SCALE;
      q.at = this.now(); e.quotes.set(Number(p.symbolId), q);
    } else if ([2147, 2148, 2164].includes(d.payloadType)) { this.#drop(e.key); return; }          // login ended / disconnected: the next call opens a fresh one
    for (const f of [...e.listeners]) { try { f(d); } catch { /* a waiter must not break the feed */ } }
  }
  #waitFor(e, pred, ms) {
    return new Promise((resolve) => {
      const f = (d) => { if (pred(d)) { done(d); } }, t = setTimeout(() => done(null), ms);
      const done = (d) => { clearTimeout(t); e.listeners.delete(f); resolve(d); };
      e.listeners.add(f);
    });
  }
  async #detail(e, id) {
    id = Number(id);
    if (e.details.has(id)) return e.details.get(id);
    const r = await e.ses.ask(PT.SYMBOL_BY_ID_REQ, { ctidTraderAccountId: e.acct.id, symbolId: [id] });
    const s = !isError(r) && r.payload.symbol && r.payload.symbol[0];
    if (!s) throw bad('cTrader does not know this instrument on this account.', 404);
    const lot = num(s.lotSize) || 100, d = {
      id, name: (e.byId.get(id) || {}).name || String(id), digits: num(s.digits) ?? 5, pipPosition: num(s.pipPosition),
      lotSize: lot, minVolume: num(s.minVolume) || 1, stepVolume: num(s.stepVolume) || 1, maxVolume: num(s.maxVolume) || 1e12,
      unitsPerLot: lot / 100, minLots: (num(s.minVolume) || 1) / lot, stepLots: (num(s.stepVolume) || 1) / lot, maxLots: (num(s.maxVolume) || 1e12) / lot,       // the broker's own largest order
    };
    e.details.set(id, d); return d;
  }
  async #subscribe(e, ids) {
    const want = [...new Set(ids.map(Number).filter((x) => e.byId.has(x)))].slice(0, 40);
    for (const i of want) e.subs.set(i, this.now());
    const fresh = want.filter((i) => !e.quotes.has(i) && !e.subbed?.has(i));
    e.subbed ||= new Set();
    if (fresh.length) {
      const r = await e.ses.ask(PT.SUBSCRIBE_SPOTS_REQ, { ctidTraderAccountId: e.acct.id, symbolId: fresh, subscribeToSpotTimestamp: false }).catch(() => null);
      if (r && !isError(r)) fresh.forEach((i) => e.subbed.add(i));
      const end = Date.now() + 1500;
      while (Date.now() < end && fresh.some((i) => !e.quotes.has(i))) await sleep(60);
    }
    if (e.subs.size > 60) {                                                // keep at most 60 live prices: let go of the oldest
      const old = [...e.subs].sort((a, b) => a[1] - b[1]).slice(0, e.subs.size - 60).map((x) => x[0]);
      old.forEach((i) => { e.subs.delete(i); e.subbed.delete(i); e.quotes.delete(i); });
      await e.ses.ask(PT.UNSUBSCRIBE_SPOTS_REQ, { ctidTraderAccountId: e.acct.id, symbolId: old }).catch(() => null);
    }
  }
  #quote(e, id) { const q = e.quotes.get(Number(id)); return q && q.bid !== undefined && q.ask !== undefined ? { bid: q.bid, ask: q.ask } : q && q.bid !== undefined ? { bid: q.bid, ask: q.bid } : null; }

  // ---------------------------------------------------------------- ARSENAL
  async arsenal(tgId, env, acct) {
    const e = await this.#entry(tgId, env, acct), bot = {};
    for (const s of e.symbols) { const b = this.botOf(s.name); if (b) bot[s.id] = b; }
    return { account: e.acct, accounts: e.accounts, canTrade: e.canTrade, mode: this.mode, symbols: e.symbols.map(({ baseAssetId, quoteAssetId, ...s }) => s), bot };
  }
  // The Arsenal for a person who has not linked cTrader: the server's shared symbol list (ctraderdata.js catalogue), browse only. The ids are the price account's, so there are no quotes and no trading until the person links.
  browse(list) {
    const bot = {};
    for (const s of list) { const b = this.botOf(s.name); if (b) bot[s.id] = b; }
    return { shared: true, account: null, accounts: [], canTrade: false, mode: this.mode, symbols: list.map((s) => ({ ...s })), bot };
  }
  async quotes(tgId, env, acct, ids) {
    const e = await this.#entry(tgId, env, acct);
    await this.#subscribe(e, ids);
    const out = {};
    for (const i of ids.map(Number)) { const q = this.#quote(e, i); if (q) out[i] = q; }
    return { quotes: out };
  }
  async instrument(tgId, env, acct, id) {
    const e = await this.#entry(tgId, env, acct), d = await this.#detail(e, id);
    await this.#subscribe(e, [d.id]);
    const s = e.byId.get(d.id);
    return { ...d, description: s.description, group: s.group, sub: s.sub, quote: this.#quote(e, d.id), bot: this.botOf(s.name) };
  }

  // ---------------------------------------------------------------- INTEL
  async #bars(e, d, tf, count) {                                                    // candle objects { t, o, h, l, c }, oldest first, the forming candle last
    const period = PERIOD[tf], to = this.now(), span = Math.min(MAX_RANGE_MS[period], count * IVL[tf] * 1000 * 2.3);
    const r = await e.ses.ask(PT.GET_TRENDBARS_REQ, { ctidTraderAccountId: e.acct.id, fromTimestamp: Math.floor(to - span), toTimestamp: to, period, symbolId: d.id, count }, 20000);
    if (isError(r)) throw bad('No candles: ' + errorText(r), 502);
    return (r.payload.trendbar || []).map(trendbarToCandle).filter(Boolean).sort((a, b) => a.t - b.t).slice(-count);
  }
  async intel(tgId, env, acct, id, tf = 'h1', count = 300) {
    if (!PERIOD[tf]) throw bad('Unknown timeframe.');
    const e = await this.#entry(tgId, env, acct), d = await this.#detail(e, id);
    await this.#subscribe(e, [d.id]);
    const candles = (await this.#bars(e, d, tf, count)).map((c) => [c.t, c.o, c.h, c.l, c.c]);
    const q = this.#quote(e, d.id);
    return { id: d.id, name: d.name, digits: d.digits, tf, candles, price: q ? q.bid : (candles.length ? candles[candles.length - 1][4] : null), quote: q, analysis: analyse(candles), bot: this.botOf(d.name) };
  }

  // ---------------------------------------------------------------- ON-CHART TOOLS of instruments the bot has no symbol for (server/stnwatch.js)
  // A price alert or a drawing tool (Sniper Mode) on a Cockpit instrument that has no Deriv match is checked against THIS price: the person's own cTrader quote.
  // spots: the live price (bid, the price the chart draws), the name and the digits of each instrument. Asking also keeps the session and the price subscription alive.
  async spots(tgId, env, acct, ids) {
    const e = await this.#entry(tgId, env, acct), out = new Map();
    const details = [];
    for (const i of [...new Set(ids.map(Number))]) { try { details.push(await this.#detail(e, i)); } catch (err) { if (!(err instanceof DeskError) || err.status !== 404) throw err; } }   // an instrument this account does not have is skipped
    await this.#subscribe(e, details.map((d) => d.id));
    for (const d of details) { const q = this.#quote(e, d.id); out.set(d.id, { id: d.id, name: d.name, digits: d.digits, bid: q ? q.bid : null, ask: q ? q.ask : null }); }
    return out;
  }
  // bars: candles { t, o, h, l, c } of one instrument. Closed candles only unless `forming` (then the candle still forming is the last one, with forming: true).
  async bars(tgId, env, acct, id, tf, count = 300, forming = false) {
    if (!PERIOD[tf]) throw bad('Unknown timeframe.');
    const e = await this.#entry(tgId, env, acct), d = await this.#detail(e, id);
    const rows = await this.#bars(e, d, tf, count), now = this.now() / 1000, ivl = IVL[tf];
    return rows.filter((c) => forming || c.t + ivl <= now + 1).map((c) => (c.t + ivl > now + 1 ? { ...c, forming: true } : c));
  }

  // ---------------------------------------------------------------- OPERATIONS
  async #book(e) {
    const r = await e.ses.ask(PT.RECONCILE_REQ, { ctidTraderAccountId: e.acct.id });
    if (isError(r)) throw bad('Could not read your trades: ' + errorText(r), 502);
    return { positions: r.payload.position || [], orders: r.payload.order || [] };
  }
  async #pnl(e) {
    try {
      const r = await e.ses.ask(PT.GET_POSITION_UNREALIZED_PNL_REQ, { ctidTraderAccountId: e.acct.id }, 8000);
      if (isError(r)) return new Map();
      const dg = Number(r.payload.moneyDigits) || 2;
      return new Map((r.payload.positionUnrealizedPnL || []).map((x) => [String(x.positionId), Number(x.netUnrealizedPnL ?? x.grossUnrealizedPnL) / 10 ** dg]));
    } catch { return new Map(); }
  }
  // Copied or personal? A copy placed by the copy engine carries COPY_LABEL; the engine also knows which master it came from (open copies, recently closed ones, or the order comment).
  // Returns { copied, master } where master is the name of the trader that was copied (null when it is a personal trade or the master is not known).
  #origin(tgId, positionId, td = {}, extra = null) {
    const label = (extra && extra.label) || td.label || '', comment = (extra && extra.comment) || td.comment || '';
    let cp = null; try { cp = positionId !== undefined && positionId !== null ? this.copyOf(tgId, positionId, comment) : null; } catch { cp = null; }
    const copied = label === COPY_LABEL || !!cp;
    return { copied, master: copied && cp ? cp.masterName : null };
  }
  // For the trail guards (server/trailguard.js): the open positions with the price that closes each one (a buy closes at the bid, a sell at the ask) and its profit in money. Reading only; it keeps the session and the prices alive.
  async watch(tgId, env, acct) {
    const e = await this.#entry(tgId, env, acct), { positions } = await this.#book(e);
    await this.#subscribe(e, positions.map((p) => Number((p.tradeData || {}).symbolId)));
    const pnl = await this.#pnl(e), out = [];
    for (const p of positions) {
      const td = p.tradeData || {}, sid = Number(td.symbolId), d = await this.#detail(e, sid).catch(() => null), side = SIDE_NAME[td.tradeSide] || '', q = this.#quote(e, sid);
      out.push({ id: String(p.positionId), symbolId: sid, symbol: (e.byId.get(sid) || {}).name || String(sid), side, entry: num(p.price), sl: num(p.stopLoss) || null, tp: num(p.takeProfit) || null, digits: d ? d.digits : 5, price: q ? (side === 'BUY' ? q.bid : q.ask) : null, pnl: pnl.has(String(p.positionId)) ? pnl.get(String(p.positionId)) : null });   // pnl: the trade's profit in account money, for the profit triggers
    }
    return out;
  }
  // may this person's trail guards act (trading allowed, mode, live switch)? Throws the same plain messages as a trade would.
  async check(tgId, env, acct) { const e = await this.#entry(tgId, env, acct); this.#gate(tgId, e, true); return true; }
  async operations(tgId, env, acct) {
    const e = await this.#entry(tgId, env, acct), { positions, orders } = await this.#book(e);
    const ids = [...new Set([...positions, ...orders].map((p) => Number(p.tradeData && p.tradeData.symbolId)).filter(Boolean))];
    await this.#subscribe(e, ids);
    const pnl = await this.#pnl(e), out = { positions: [], orders: [], pnl: 0, margin: 0, account: e.acct, canTrade: e.canTrade };
    for (const p of positions) {
      const td = p.tradeData || {}, sid = Number(td.symbolId), d = await this.#detail(e, sid).catch(() => null), side = SIDE_NAME[td.tradeSide] || '', q = this.#quote(e, sid);
      const lot = d ? d.lotSize : 100, dg = Number(p.moneyDigits) || 2, profit = pnl.has(String(p.positionId)) ? pnl.get(String(p.positionId)) : null;
      const row = { id: p.positionId, symbolId: sid, symbol: (e.byId.get(sid) || {}).name || String(sid), digits: d ? d.digits : 5, side, lots: Number(td.volume) / lot, entry: num(p.price), sl: num(p.stopLoss) || null, tp: num(p.takeProfit) || null,
        price: q ? (side === 'BUY' ? q.bid : q.ask) : null, pnl: profit, swap: p.swap !== undefined ? Number(p.swap) / 10 ** dg : null, opened: num(td.openTimestamp), label: td.label || '', mine: td.label === STATION_LABEL, ...this.#origin(tgId, p.positionId, td),
        margin: p.usedMargin !== undefined ? Number(p.usedMargin) / 10 ** dg : null };
      out.positions.push(row); if (profit !== null) out.pnl += profit; if (row.margin !== null) out.margin += row.margin;
    }
    for (const o of orders) {
      if (o.closingOrder) continue;                                          // the stop loss / take profit of a position are orders too: they are shown on the position
      const td = o.tradeData || {}, sid = Number(td.symbolId), d = await this.#detail(e, sid).catch(() => null), lot = d ? d.lotSize : 100, ty = Number(o.orderType) || o.orderType;
      out.orders.push({ id: o.orderId, symbolId: sid, symbol: (e.byId.get(sid) || {}).name || String(sid), digits: d ? d.digits : 5, side: SIDE_NAME[td.tradeSide] || '', type: TYPE_NAME[ty] || String(ty),
        lots: Number(td.volume) / lot, price: num(o.limitPrice) || num(o.stopPrice), sl: num(o.stopLoss) || null, tp: num(o.takeProfit) || null, created: num(td.openTimestamp), expires: num(o.expirationTimestamp) || null, mine: td.label === STATION_LABEL, ...this.#origin(tgId, o.positionId, td) });
    }
    out.pnl = round(out.pnl, 2); out.margin = round(out.margin, 2);
    return out;
  }
  async history(tgId, env, acct, days = 7) {
    const e = await this.#entry(tgId, env, acct), to = this.now(), from = to - Math.min(7, Math.max(1, Number(days) || 7)) * 86400000;
    const r = await e.ses.ask(PT.DEAL_LIST_REQ, { ctidTraderAccountId: e.acct.id, fromTimestamp: from, toTimestamp: to, maxRows: 100 }, 20000);
    if (isError(r)) throw bad('Could not read your history: ' + errorText(r), 502);
    const trades = [], opens = new Map();                                      // when each position was opened = its earliest deal that is not a close (if that deal is inside the period)
    for (const x of r.payload.deal || []) { if (x.closePositionDetail || x.positionId === undefined) continue; const k = String(x.positionId), t = num(x.executionTimestamp); if (t !== null && (!opens.has(k) || t < opens.get(k))) opens.set(k, t); }
    for (const x of r.payload.deal || []) {
      const c = x.closePositionDetail; if (!c) continue;
      const sid = Number(x.symbolId), d = await this.#detail(e, sid).catch(() => null), dg = Number(c.moneyDigits) || 2;
      trades.push({ id: x.dealId, positionId: x.positionId, symbolId: sid, opened: opens.get(String(x.positionId)) ?? null, symbol: (e.byId.get(sid) || {}).name || String(sid), digits: d ? d.digits : 5,
        side: SIDE_NAME[x.tradeSide] === 'BUY' ? 'SELL' : 'BUY',               // the deal that closes a trade goes the other way
        lots: Number(c.closedVolume) / (d ? d.lotSize : 100), entry: num(c.entryPrice), exit: num(x.executionPrice), time: num(x.executionTimestamp),
        pnl: round((Number(c.grossProfit) + Number(c.swap || 0) + Number(c.commission || 0)) / 10 ** dg, 2) });
    }
    // The deals do not say who placed the trade: the orders of the same period do (label / comment). Best effort: when they cannot be read, the copy engine's own record is used.
    const tags = new Map();
    try {
      const ro = await e.ses.ask(PT.ORDER_LIST_REQ, { ctidTraderAccountId: e.acct.id, fromTimestamp: from - 6 * 3600000, toTimestamp: to }, 15000);
      if (!isError(ro)) for (const o of ro.payload.order || []) { const td = o.tradeData || {}; if (o.positionId !== undefined && !tags.has(String(o.positionId)) && (td.label || td.comment)) tags.set(String(o.positionId), { label: td.label || '', comment: td.comment || '' }); }
    } catch { /* the engine's record below still tells copies apart */ }
    for (const t of trades) Object.assign(t, this.#origin(tgId, t.positionId, {}, tags.get(String(t.positionId)) || null));
    trades.sort((a, b) => b.time - a.time);
    const sum = (xs) => round(xs.reduce((s, t) => s + t.pnl, 0), 2);
    return { trades, total: sum(trades), copiedTotal: sum(trades.filter((t) => t.copied)), mineTotal: sum(trades.filter((t) => !t.copied)) };
  }

  // ---------------------------------------------------------------- SERVICE PROFILE
  async profile(tgId, env, acct) {
    const e = await this.#entry(tgId, env, acct);
    const tr = await e.ses.ask(PT.TRADER_REQ, { ctidTraderAccountId: e.acct.id });
    if (isError(tr) || !tr.payload.trader) throw bad('Could not read the account: ' + errorText(tr), 502);
    const t = tr.payload.trader, dg = Number(t.moneyDigits) || 2, balance = Number(t.balance) / 10 ** dg;
    if (e.currency === undefined) {
      e.currency = '';
      try {
        const al = await e.ses.ask(PT.ASSET_LIST_REQ, { ctidTraderAccountId: e.acct.id }, 5000);
        const as = !isError(al) && (al.payload.asset || []).find((x) => String(x.assetId) === String(t.depositAssetId));
        if (as && as.name) e.currency = String(as.name).toUpperCase();
      } catch { /* no currency shown */ }
    }
    const { positions } = await this.#book(e), pnl = await this.#pnl(e);
    let unreal = 0, margin = 0; for (const p of positions) { unreal += pnl.get(String(p.positionId)) || 0; if (p.usedMargin !== undefined) margin += Number(p.usedMargin) / 10 ** (Number(p.moneyDigits) || dg); }
    const equity = balance + unreal;
    return { account: e.acct, accounts: e.accounts, currency: e.currency, balance: round(balance, 2), equity: round(equity, 2), unrealized: round(unreal, 2), margin: round(margin, 2),
      freeMargin: round(equity - margin, 2), marginLevel: margin > 0 ? round(equity / margin * 100, 1) : null, leverage: t.leverageInCents ? Number(t.leverageInCents) / 100 : null,
      hedged: t.accountType === 0 || t.accountType === 'HEDGED', openPositions: positions.length, permission: e.canTrade ? 'trading' : 'read-only', broker: e.acct.broker || t.brokerName || '', mode: this.mode };
  }

  // ---------------------------------------------------------------- TRADE ACTIONS
  #gate(tgId, e, quiet = false) {
    if (this.mode === 'off') throw bad('Trading from the station is switched off on this server (STATION_MODE).', 403);
    if (e.env === 'live' && this.mode !== 'live') throw bad('Live trading is not switched on on this server. Use your demo account (STATION_MODE=live to allow live).', 403);
    if (!e.canTrade) throw bad('Your cTrader link is read-only. Link again with the trading permission (Service profile).', 403);
    if (quiet) return;
    const wait = 1000 - (this.now() - (this.lastOrder.get(tgId) || 0));
    if (wait > 0) throw bad('One order per second. Try again.', 429);
    this.lastOrder.set(tgId, this.now());
  }
  #token(tgId, token) {
    if (typeof token !== 'string' || !/^[\w-]{8,64}$/.test(token)) throw bad('This order has no valid token. Reload the screen.');
    const t = this.now(); for (const [k, v] of this.tokens) if (t - v.at > 120000) this.tokens.delete(k);
    const k = `${tgId}|${token}`, seen = this.tokens.get(k);
    if (seen) return seen.result || { ok: true, duplicate: true, message: 'That order was already sent.' };
    this.tokens.set(k, { at: t }); return null;
  }
  #sideCheck(side, ref, sl, tp) {
    const dir = side === 'BUY' ? 1 : -1;
    if (sl !== null && dir * (ref - sl) <= 0) throw bad(side === 'BUY' ? 'Stop loss must be below the price for a buy.' : 'Stop loss must be above the price for a sell.');
    if (tp !== null && dir * (tp - ref) <= 0) throw bad(side === 'BUY' ? 'Take profit must be above the price for a buy.' : 'Take profit must be below the price for a sell.');
  }
  async place(tgId, env, acct, o = {}) {
    const e = await this.#entry(tgId, env, acct);
    const side = String(o.side).toUpperCase(), type = String(o.type || 'market').toLowerCase();
    if (!['BUY', 'SELL'].includes(side)) throw bad('Pick buy or sell.');
    if (!TYPE[type]) throw bad('Unknown order type.');
    const dup = this.#token(tgId, o.token); if (dup) return dup;
    const forget = () => this.tokens.delete(`${tgId}|${o.token}`);
    try {
      this.#gate(tgId, e);
      const d = await this.#detail(e, o.symbolId), lots = num(o.lots);
      if (lots === null || lots <= 0) throw bad('Enter the volume in lots.');
      let volume = Math.round(lots * d.lotSize / d.stepVolume) * d.stepVolume;
      if (volume < d.minVolume) throw bad(`The smallest volume for ${d.name} is ${d.minLots} lot.`);
      if (volume > d.maxVolume) throw bad(`The largest volume for ${d.name} is ${round(d.maxVolume / d.lotSize, 4)} lot.`);
      await this.#subscribe(e, [d.id]);
      const q = this.#quote(e, d.id); if (!q) throw bad('No live price for this instrument right now (market closed?).', 409);
      const price = num(o.price), sl = num(o.sl) || null, tp = num(o.tp) || null, ask = q.ask, bid = q.bid;
      let ref = side === 'BUY' ? ask : bid;
      if (type !== 'market') {
        if (price === null || price <= 0) throw bad('Enter the order price.');
        if (side === 'BUY' && type === 'limit' && price >= ask) throw bad('A buy limit must be below the current price.');
        if (side === 'BUY' && type === 'stop' && price <= ask) throw bad('A buy stop must be above the current price.');
        if (side === 'SELL' && type === 'limit' && price <= bid) throw bad('A sell limit must be above the current price.');
        if (side === 'SELL' && type === 'stop' && price >= bid) throw bad('A sell stop must be below the current price.');
        ref = price;
      }
      this.#sideCheck(side, ref, sl, tp);
      const req = { ctidTraderAccountId: e.acct.id, symbolId: d.id, orderType: TYPE[type], tradeSide: side === 'BUY' ? 1 : 2, volume, label: STATION_LABEL, comment: 'combat station' };
      if (type === 'limit') req.limitPrice = round(price, d.digits);
      if (type === 'stop') req.stopPrice = round(price, d.digits);
      if (type !== 'market') { if (sl !== null) req.stopLoss = round(sl, d.digits); if (tp !== null) req.takeProfit = round(tp, d.digits); }   // a market order cannot carry absolute stops: they are set on the position below
      const isFill = (d2) => d2.payloadType === PT.EXECUTION_EVENT && d2.payload && nameOf(EXEC, d2.payload.executionType) === 'ORDER_FILLED' && d2.payload.position && !(d2.payload.order && d2.payload.order.closingOrder);
      const waiting = type === 'market' ? this.#waitFor(e, isFill, this.settleMs) : null;
      const r = await e.ses.ask(PT.NEW_ORDER_REQ, req, 15000);
      if (isError(r)) { if (waiting) waiting.catch?.(() => {}); throw bad('cTrader refused the order: ' + errorText(r), 422); }
      const out = { ok: true, symbol: d.name, side, type: type.toUpperCase(), lots: round(volume / d.lotSize, 4), orderId: r.payload.order && r.payload.order.orderId };
      if (type !== 'market') { out.message = `${out.type} ${side} placed.`; return this.#remember(tgId, o.token, out); }
      const fill = isFill(r) ? r : await waiting;
      if (!fill) { out.pending = true; out.message = 'The order was accepted but no fill came back yet. Check Operations.'; return this.#remember(tgId, o.token, out); }
      const pos = fill.payload.position; out.positionId = pos.positionId; out.price = num(pos.price); out.message = `${side} ${d.name} filled at ${out.price}.`;
      if (sl !== null || tp !== null) {
        const am = await e.ses.ask(PT.AMEND_POSITION_SLTP_REQ, { ctidTraderAccountId: e.acct.id, positionId: pos.positionId, ...(sl !== null ? { stopLoss: round(sl, d.digits) } : {}), ...(tp !== null ? { takeProfit: round(tp, d.digits) } : {}) });
        if (isError(am)) { out.stopsFailed = errorText(am); out.message += ' The trade is open but the stop loss / take profit were NOT set: ' + out.stopsFailed; } else { out.sl = sl; out.tp = tp; }
      }
      return this.#remember(tgId, o.token, out);
    } catch (err) { forget(); throw err; }                                // nothing was sent: the same screen may try again with the same token
  }
  #remember(tgId, token, result) { this.tokens.set(`${tgId}|${token}`, { at: this.now(), result: { ...result, duplicate: true } }); return result; }

  async close(tgId, env, acct, { positionId, lots } = {}, { quiet = false } = {}) {
    const e = await this.#entry(tgId, env, acct); this.#gate(tgId, e, quiet);
    const { positions } = await this.#book(e), p = positions.find((x) => String(x.positionId) === String(positionId));
    if (!p) throw bad('That position is already closed.', 404);
    const d = await this.#detail(e, p.tradeData.symbolId), have = Number(p.tradeData.volume);
    let volume = have;
    if (num(lots) !== null && lots > 0) { volume = Math.min(have, Math.round(lots * d.lotSize / d.stepVolume) * d.stepVolume); if (volume < d.minVolume) throw bad('That is below the smallest volume.'); }
    const isClose = (d2) => d2.payloadType === PT.EXECUTION_EVENT && d2.payload && nameOf(EXEC, d2.payload.executionType) === 'ORDER_FILLED' && d2.payload.deal && d2.payload.deal.closePositionDetail && String(d2.payload.position && d2.payload.position.positionId) === String(positionId);
    const waiting = this.#waitFor(e, isClose, this.settleMs);
    const r = await e.ses.ask(PT.CLOSE_POSITION_REQ, { ctidTraderAccountId: e.acct.id, positionId: p.positionId, volume }, 15000);
    if (isError(r)) throw bad('cTrader refused the close: ' + errorText(r), 422);
    const fill = isClose(r) ? r : await waiting;
    if (!fill) return { ok: true, pending: true, message: 'Close sent. No fill came back yet: check Operations.' };
    const c = fill.payload.deal.closePositionDetail, dg = Number(c.moneyDigits) || 2, profit = round((Number(c.grossProfit) + Number(c.swap || 0) + Number(c.commission || 0)) / 10 ** dg, 2);
    return { ok: true, closedLots: round(Number(c.closedVolume) / d.lotSize, 4), profit, message: `Closed ${round(Number(c.closedVolume) / d.lotSize, 4)} lot, result ${profit >= 0 ? '+' : ''}${profit}.` };
  }
  async closeAll(tgId, env, acct) {
    const e = await this.#entry(tgId, env, acct);
    if (this.mode === 'off' || (e.env === 'live' && this.mode !== 'live') || !e.canTrade) this.#gate(tgId, e);
    const { positions } = await this.#book(e); let closed = 0, failed = 0, profit = 0;
    for (const p of positions) {
      this.lastOrder.delete(tgId);
      try { const r = await this.close(tgId, env, acct, { positionId: p.positionId }); closed++; profit += r.profit || 0; } catch { failed++; }
      await sleep(1000);
    }
    return { ok: failed === 0, closed, failed, profit: round(profit, 2), message: `Closed ${closed} position(s)${failed ? `, ${failed} could not be closed` : ''}.` };
  }
  async amend(tgId, env, acct, { positionId, sl, tp } = {}, { quiet = false } = {}) {
    const e = await this.#entry(tgId, env, acct); this.#gate(tgId, e, quiet);
    const { positions } = await this.#book(e), p = positions.find((x) => String(x.positionId) === String(positionId));
    if (!p) throw bad('That position is already closed.', 404);
    const d = await this.#detail(e, p.tradeData.symbolId), side = SIDE_NAME[p.tradeData.tradeSide];
    const pick = (v, cur) => v === undefined ? (num(cur) || null) : v === null || v === '' || Number(v) === 0 ? null : num(v);   // undefined keeps it, null / 0 removes it
    const nsl = pick(sl, p.stopLoss), ntp = pick(tp, p.takeProfit);
    await this.#subscribe(e, [d.id]); const q = this.#quote(e, d.id), live = q ? (side === 'BUY' ? q.bid : q.ask) : null;   // judged against the price that closes the trade (a trailing stop can sit past the entry once in profit); the entry only if there is no quote
    this.#sideCheck(side, live > 0 ? live : num(p.price), nsl, ntp);
    const r = await e.ses.ask(PT.AMEND_POSITION_SLTP_REQ, { ctidTraderAccountId: e.acct.id, positionId: p.positionId, ...(nsl !== null ? { stopLoss: round(nsl, d.digits) } : {}), ...(ntp !== null ? { takeProfit: round(ntp, d.digits) } : {}) });
    if (isError(r)) throw bad('cTrader refused the change: ' + errorText(r), 422);
    return { ok: true, sl: nsl, tp: ntp, message: 'Stop loss and take profit updated.' };
  }
  async cancelOrder(tgId, env, acct, { orderId } = {}) {
    const e = await this.#entry(tgId, env, acct); this.#gate(tgId, e);
    const r = await e.ses.ask(PT.CANCEL_ORDER_REQ, { ctidTraderAccountId: e.acct.id, orderId }, 15000);
    if (isError(r)) throw bad('cTrader refused the cancel: ' + errorText(r), 422);
    return { ok: true, message: 'Order cancelled.' };
  }
  async amendOrder(tgId, env, acct, { orderId, price, sl, tp } = {}) {
    const e = await this.#entry(tgId, env, acct); this.#gate(tgId, e);
    const { orders } = await this.#book(e), o = orders.find((x) => String(x.orderId) === String(orderId));
    if (!o) throw bad('That order is no longer pending.', 404);
    const d = await this.#detail(e, o.tradeData.symbolId), side = SIDE_NAME[o.tradeData.tradeSide], isLimit = Number(o.orderType) === 2 || o.orderType === 'LIMIT';
    const np = price === undefined ? (num(o.limitPrice) || num(o.stopPrice)) : num(price);
    const pick = (v, cur) => v === undefined ? (num(cur) || null) : v === null || v === '' || Number(v) === 0 ? null : num(v);
    const nsl = pick(sl, o.stopLoss), ntp = pick(tp, o.takeProfit);
    if (!np || np <= 0) throw bad('Enter the order price.');
    this.#sideCheck(side, np, nsl, ntp);
    const req = { ctidTraderAccountId: e.acct.id, orderId: o.orderId, volume: o.tradeData.volume, ...(isLimit ? { limitPrice: round(np, d.digits) } : { stopPrice: round(np, d.digits) }), ...(nsl !== null ? { stopLoss: round(nsl, d.digits) } : {}), ...(ntp !== null ? { takeProfit: round(ntp, d.digits) } : {}) };
    const r = await e.ses.ask(PT.AMEND_ORDER_REQ, req, 15000);
    if (isError(r)) throw bad('cTrader refused the change: ' + errorText(r), 422);
    return { ok: true, message: 'Order updated.' };
  }
}
