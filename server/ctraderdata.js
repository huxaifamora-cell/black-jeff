// cTrader price source: candles (history + live) for the symbols that do not take their prices from Deriv.
// Same shape as deriv.js (candles / subscribeCandles / close), so the SORK engine and the SMC feed run on it unchanged: the rules do not know where a candle came from.
//
// Uses the cTrader Open API (JSON over WebSocket, see ctraderws.js) with ONE shared connection for the whole server:
//   app login -> list the accounts of the token -> account login -> symbol list (name -> symbolId)
//   history: GET_TRENDBARS (2137), asked in time windows the API allows, newest first, until `count` candles are in
//   live:    SUBSCRIBE_SPOT_EVENTS (2127) + SUBSCRIBE_LIVE_TRENDBAR (2135); the forming candle comes back inside SPOT_EVENT (2131) messages
// Trendbars are relative to the low: low, deltaOpen, deltaHigh, deltaClose in 1/100000 of a price unit, time in minutes (UTC). Prices are bid prices.
import { C } from './engine.js';
import { norm } from './symbols.js';
import { CtSession, PT, isError, errorText } from './ctraderws.js';

export const CT_PREFIX = 'ct:';                                         // symbol code of a cTrader symbol: "ct:<symbolId>"
export const isCtCode = (code) => typeof code === 'string' && code.startsWith(CT_PREFIX);
const PERIOD = { 300: 5, 3600: 9, 14400: 10 };                          // ProtoOATrendbarPeriod: M5, H1, H4
const PERIOD_NAME = { M1: 1, M2: 2, M3: 3, M4: 4, M5: 5, M10: 6, M15: 7, M30: 8, H1: 9, H4: 10, H12: 11, D1: 12, W1: 13, MN1: 14 };
const MAX_RANGE_MS = { 5: 302400000, 9: 21168000000, 10: 31622400000 };  // longest time range one GET_TRENDBARS may cover, per period
const PRICE_SCALE = 100000;
const hostFor = (env) => `wss://${env}.ctraderapi.com:5036`;

// One trendbar -> one candle (null when it is malformed).
export function trendbarToCandle(b) {
  const low = Number(b && b.low), t = Number(b && b.utcTimestampInMinutes) * 60;
  if (!Number.isFinite(low) || !Number.isFinite(t)) return null;
  const d = (v) => Number(v || 0);
  return C(t, (low + d(b.deltaOpen)) / PRICE_SCALE, (low + d(b.deltaHigh)) / PRICE_SCALE, low / PRICE_SCALE, (low + d(b.deltaClose)) / PRICE_SCALE);
}
// Loose name matching for when cTrader spells a symbol differently ("Vol 120 1s", "HF10"...). A name is read as: family (hf or vol), number, and whether it is a 1s index.
const toks = (x) => String(x).toLowerCase().replace(/\(1s\)/g, ' 1s ').split(/[^a-z0-9]+/).filter(Boolean);
export function shape(x) {
  const t = toks(x), joined = t.join(' ');
  const hf = t.some((w) => /^hf\d*$/.test(w)) || (t.includes('high') && t.includes('frequency'));
  const num = (t.find((w) => /^hf\d+$/.test(w)) || '').slice(2) || t.find((w) => /^\d+$/.test(w)) || (/^(?:vol|volatility)(\d+)$/.exec(t.find((w) => /^(?:vol|volatility)\d+$/.test(w)) || '') || [])[1] || '';
  return { hf, num, s1: t.includes('1s') || /\b1 s\b/.test(joined) };
}
const periodOf = (p) => (typeof p === 'string' ? PERIOD_NAME[p] : Number(p));

export class CTraderData {
  // tokenFor: async () => access token (the caller decides where it comes from and renews it).  accountId: optional ctidTraderAccountId to use.
  constructor({ clientId = '', clientSecret = '', tokenFor, accountId = '', env = 'demo', symbolMap = {}, wsImpl = globalThis.WebSocket, urlFor = hostFor, log = console, gapMs = 250 } = {}) {
    Object.assign(this, { clientId, clientSecret, tokenFor, accountId: String(accountId || ''), env: env === 'live' ? 'live' : 'demo', symbolMap, wsImpl, urlFor, log, gapMs });
    this.ses = null; this.connecting = null; this.acct = null;
    this.names = new Map();          // normalised name or description -> symbolId
    this.catalog = null;             // { at, list: [{ id, name, description, group, sub }] } the grouped symbol list shown to everybody
    this.subs = new Map();           // `${symbolId}|${period}` -> Set of { onMessage, gran, code }
    this.spots = new Map();          // symbolId -> number of live subscriptions on it
    this.ticks = new Map();          // symbolId -> { bid, ask, at }: the last price tick, so a chart can show the price at once (not the last polled candle)
    this.chain = Promise.resolve();  // history requests go one after the other, with a pause (the API allows a few per second)
    this.lastAt = 0;
  }
  get configured() { return !!(this.clientId && this.clientSecret && this.tokenFor); }

  // ------------------------------------------------------------------ connection
  async #open() {
    if (this.ses && !this.ses.closed) return this.ses;
    this.connecting ||= this.#connect().finally(() => { this.connecting = null; });
    return this.connecting;
  }
  async #connect() {
    const token = await this.tokenFor();
    if (!token) throw new Error('no cTrader token for the price feed (set CTRADER_DATA_TOKEN, or link cTrader in the app with the CTRADER_DATA_USER account)');
    const ses = new CtSession(this.wsImpl, this.urlFor(this.env), { onEvent: (d) => this.#event(d) });
    try {
      await ses.connect();
      const app = await ses.ask(PT.APP_AUTH_REQ, { clientId: this.clientId, clientSecret: this.clientSecret });
      if (isError(app)) throw new Error(`cTrader app login: ${errorText(app)}`);
      let id = this.accountId;
      if (!id) {
        const l = await ses.ask(PT.ACCOUNTS_BY_TOKEN_REQ, { accessToken: token });
        if (isError(l)) throw new Error(`cTrader accounts: ${errorText(l)}`);
        const list = l.payload.ctidTraderAccount || [], want = this.env === 'live';
        const a = list.find((x) => !!x.isLive === want) || list[0];
        if (!a) throw new Error('this cTrader login has no trading account');
        id = String(a.ctidTraderAccountId);
      }
      const au = await ses.ask(PT.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: Number(id), accessToken: token });
      if (isError(au)) throw new Error(`cTrader account login: ${errorText(au)}`);
      await this.#loadSymbols(ses, Number(id));
      this.acct = Number(id);
    } catch (e) { ses.close(); throw e; }
    const prevClose = ses.ws.onclose;
    ses.ws.onclose = (ev) => { try { prevClose && prevClose(ev); } finally { this.#dropped(ses); } };
    this.ses = ses; this.spots.clear();
    this.log.info?.(`cTrader price feed connected (${this.env}, account ${this.acct}, ${this.names.size} names)`);
    return ses;
  }
  #dropped(ses) {                                              // the socket closed: every live subscription is gone, the callers subscribe again
    if (this.ses !== ses) return;
    this.ses = null; this.spots.clear();
    const gone = [...this.subs.values()].flatMap((s) => [...s]);
    this.subs.clear();
    for (const h of gone) { try { h.onClose && h.onClose(); } catch (e) { this.log.warn?.('cTrader stream close handler failed:', e.message); } }
  }
  #event(d) {
    if (d.payloadType !== PT.SPOT_EVENT) return;
    const p = d.payload || {};
    if (p.bid > 0 || p.ask > 0) {                              // a tick carries only the side that moved: keep the other one
      const id = Number(p.symbolId), t = this.ticks.get(id) || {};
      if (p.bid > 0) t.bid = Number(p.bid) / 1e5;
      if (p.ask > 0) t.ask = Number(p.ask) / 1e5;
      t.at = Date.now(); this.ticks.set(id, t);
    }
    for (const b of p.trendbar || []) {
      const set = this.subs.get(`${Number(p.symbolId)}|${periodOf(b.period)}`);
      if (!set || !set.size) continue;
      const c = trendbarToCandle(b);
      if (!c) continue;
      const msg = { msg_type: 'ohlc', ohlc: { open_time: c.t, open: c.o, high: c.h, low: c.l, close: c.c } };
      for (const h of [...set]) { try { h.onMessage(msg); } catch (e) { this.log.warn?.('cTrader stream handler failed:', e.message); } }
    }
  }

  // Reads the account's symbol list (names for matching, plus the grouped catalogue the app shows to everybody) over an open, logged-in session.
  async #loadSymbols(ses, id) {
    const sy = await ses.ask(PT.SYMBOLS_REQ, { ctidTraderAccountId: id });
    if (isError(sy)) throw new Error(`cTrader symbol list: ${errorText(sy)}`);
    const names = new Map(), list = [], raw = sy.payload.symbol || [];
    for (const x of raw) {
      list.push({ id: Number(x.symbolId), name: String(x.symbolName || ''), description: String(x.description || '') });
      const n = Number(x.symbolId);
      if (x.symbolName) names.set(norm(String(x.symbolName)), n);
      if (x.description && !names.has(norm(String(x.description)))) names.set(norm(String(x.description)), n);
    }
    // The groups: cTrader's asset class (Forex, Indices...) is the group, its symbol category (Majors...) the sub-group. Not essential: without them everything is ungrouped.
    const cls = new Map(), cat = new Map();
    try {
      const ac = await ses.ask(PT.ASSET_CLASS_LIST_REQ, { ctidTraderAccountId: id }, 5000);
      if (!isError(ac)) for (const x of ac.payload.assetClass || []) cls.set(String(x.id), String(x.name || ''));
      const sc = await ses.ask(PT.SYMBOL_CATEGORY_REQ, { ctidTraderAccountId: id }, 5000);
      if (!isError(sc)) for (const x of sc.payload.symbolCategory || []) cat.set(String(x.id), { sub: String(x.name || ''), group: cls.get(String(x.assetClassId)) || '' });
    } catch { /* ungrouped */ }
    this.names = names; this.list = list;
    this.catalog = { at: Date.now(), list: raw.filter((x) => x.symbolName && x.enabled !== false).map((x) => {
      const c = cat.get(String(x.symbolCategoryId)) || {};
      return { id: Number(x.symbolId), name: String(x.symbolName), description: String(x.description || ''), group: c.group || '', sub: c.sub || '' };
    }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })) };
  }
  // Every symbol the price account offers, grouped, for the people who have not linked cTrader themselves (same idea as the Deriv symbol list: the server holds the login).
  // Loaded when the feed connects, renewed after an hour, and the last good list is kept if a renewal fails. null when cTrader is not set up or nothing could be read yet.
  async catalogue({ maxAgeMs = 3600000 } = {}) {
    if (!this.configured) return null;
    const fresh = () => this.catalog && Date.now() - this.catalog.at < maxAgeMs;
    if (fresh()) return this.catalog.list;
    if (!this.catRun && Date.now() - (this.catFailAt || 0) > 30000) {
      this.catRun = (async () => {
        const ses = await this.#open();                                          // a new connection reads the list itself
        if (!fresh()) await this.#loadSymbols(ses, this.acct);
      })().catch((e) => { this.catFailAt = Date.now(); this.log.warn?.('cTrader symbol catalogue not loaded:', e.message); }).finally(() => { this.catRun = null; });
    }
    if (this.catRun) await this.catRun;
    return this.catalog ? this.catalog.list : null;
  }

  // ------------------------------------------------------------------ symbols
  // The cTrader symbolId of a symbol, found by its display name ("Volatility 20 (1s) Index") or by the override in CTRADER_NAMES (symbols.js). Null when cTrader has no such symbol.
  async resolve(name, id = '') {
    await this.#open();
    const tries = [this.symbolMap[id], this.symbolMap[String(id).toUpperCase()], name].filter(Boolean).map((x) => norm(String(x)));
    for (const t of tries) if (this.names.has(t)) return this.names.get(t);
    // not spelled the same: accept ONE symbol with the same family (hf / vol), the same number and the same 1s flag, looking at its name and its description
    const w = shape(name), hits = (this.list || []).filter((x) => [x.name, x.description].some((v) => { const k = shape(v); return v && k.num === w.num && k.hf === w.hf && k.s1 === w.s1 && /vol|hf|frequency/i.test(v); }));
    return hits.length === 1 ? hits[0].id : null;
  }
  // The cTrader symbols that carry this symbol's number, for the log when nothing matched (so the right name can go in CTRADER_NAMES).
  suggest(name) {
    const w = shape(name);
    return (this.list || []).filter((x) => [x.name, x.description].some((v) => v && w.num && new RegExp(`(^|[^0-9])${w.num}([^0-9]|$)`).test(v))).slice(0, 8).map((x) => x.description && x.description !== x.name ? `${x.name} (${x.description})` : x.name);
  }

  // ------------------------------------------------------------------ history
  #throttle(fn) {                                              // one request at a time, at least gapMs apart
    const run = this.chain.then(async () => {
      const wait = this.lastAt + this.gapMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try { return await fn(); } finally { this.lastAt = Date.now(); }
    });
    this.chain = run.catch(() => {});
    return run;
  }

  // Candles of one symbol, oldest first. Closed candles only unless `live` (then the forming one stays and carries forming: true), like Deriv#candles.
  async candles(code, granularity, count, live = false) {
    const symbolId = Number(String(code).slice(CT_PREFIX.length)), period = PERIOD[granularity];
    if (!Number.isFinite(symbolId) || !period) throw new Error(`cTrader: unsupported symbol or timeframe (${code}, ${granularity})`);
    const ses = await this.#open();
    const byT = new Map(), span = MAX_RANGE_MS[period], step = granularity * 1000;
    let to = (Math.floor(Date.now() / step) + 1) * step, empty = 0;
    while (byT.size < count && empty < 4) {
      const from = Math.max(0, to - Math.min(span, Math.max(count - byT.size, 3) * step));
      const r = await this.#throttle(() => ses.ask(PT.GET_TRENDBARS_REQ, { ctidTraderAccountId: this.acct, fromTimestamp: from, toTimestamp: to, period, symbolId, count: count - byT.size + 2 }, 20000));
      if (isError(r)) throw new Error(`cTrader trendbars: ${errorText(r)}`);
      const rows = (r.payload.trendbar || []).map(trendbarToCandle).filter(Boolean);
      let added = 0;
      for (const c of rows) if (!byT.has(c.t)) { byT.set(c.t, c); added++; }
      empty = added ? 0 : empty + 1;
      to = from - 1;
      if (from === 0) break;
    }
    const now = Date.now() / 1000;
    return [...byT.values()].sort((a, b) => a.t - b.t).slice(-count)
      .filter((c) => live || c.t + granularity <= now + 1)
      .map((c) => { if (c.t + granularity > now + 1) c.forming = true; return c; });
  }

  // Live candles of one symbol, same contract as Deriv#subscribeCandles: { first: { candles: [{ epoch, open, high, low, close }] }, stop }.
  // Later messages ({ msg_type: 'ohlc', ohlc: { open_time, open, high, low, close } }) go to onMessage, onClose fires when the connection drops.
  async subscribeCandles(code, granularity, count, onMessage, onClose = () => {}) {
    const symbolId = Number(String(code).slice(CT_PREFIX.length)), period = PERIOD[granularity];
    if (!Number.isFinite(symbolId) || !period) throw new Error(`cTrader: unsupported symbol or timeframe (${code}, ${granularity})`);
    const ses = await this.#open();
    const key = `${symbolId}|${period}`, h = { onMessage, onClose, gran: granularity, code };
    let set = this.subs.get(key);
    if (!set) this.subs.set(key, set = new Set());
    set.add(h);                                                // registered before the request, so no early message is missed
    try {
      if (!this.spots.get(symbolId)) {
        const s = await ses.ask(PT.SUBSCRIBE_SPOTS_REQ, { ctidTraderAccountId: this.acct, symbolId: [symbolId], subscribeToSpotTimestamp: false });
        if (isError(s)) throw new Error(`cTrader spot subscription: ${errorText(s)}`);
      }
      this.spots.set(symbolId, (this.spots.get(symbolId) || 0) + 1);
      h.spot = true;
      const lt = await ses.ask(PT.SUBSCRIBE_LIVE_TRENDBAR_REQ, { ctidTraderAccountId: this.acct, symbolId, period });
      if (isError(lt)) throw new Error(`cTrader live candles: ${errorText(lt)}`);
      const rows = await this.candles(code, granularity, count, true);
      const first = { candles: rows.map((c) => ({ epoch: c.t, open: c.o, high: c.h, low: c.l, close: c.c })) };
      return { first, stop: () => this.#stop(key, h, symbolId, period) };
    } catch (e) { this.#stop(key, h, symbolId, period); throw e; }
  }
  // The last tick of a symbol (bid is the price cTrader charts), or null when none arrived in the last `maxAgeMs`.
  tick(code, maxAgeMs = 15000) {
    const t = this.ticks.get(Number(String(code).slice(CT_PREFIX.length)));
    return t && t.bid > 0 && Date.now() - t.at <= maxAgeMs ? { bid: t.bid, ask: t.ask, at: t.at } : null;
  }
  // Make sure ticks flow for a symbol even when no live candle subscription is open on it (a chart page asks for it on every poll; it costs nothing when already on).
  ensureSpot(code) {
    const symbolId = Number(String(code).slice(CT_PREFIX.length)), ses = this.ses;
    if (!Number.isFinite(symbolId) || !ses || ses.closed || this.spots.get(symbolId) || this.spotAsk?.has(symbolId)) return;
    (this.spotAsk ||= new Set()).add(symbolId);
    ses.ask(PT.SUBSCRIBE_SPOTS_REQ, { ctidTraderAccountId: this.acct, symbolId: [symbolId], subscribeToSpotTimestamp: false }, 8000)
      .then((r) => { if (!isError(r)) this.spots.set(symbolId, (this.spots.get(symbolId) || 0) + 1); })   // the count is never given back: this symbol keeps its ticks
      .catch(() => {}).finally(() => this.spotAsk.delete(symbolId));
  }
  #stop(key, h, symbolId, period) {
    const set = this.subs.get(key);
    if (!set || !set.delete(h)) return;
    if (!set.size) this.subs.delete(key);
    const ses = this.ses;
    if (!ses || ses.closed) return;
    const quiet = (pt, payload) => { ses.ask(pt, payload, 5000).catch(() => {}); };
    if (!set.size) quiet(PT.UNSUBSCRIBE_LIVE_TRENDBAR_REQ, { ctidTraderAccountId: this.acct, symbolId, period });
    if (h.spot) {
      const n = (this.spots.get(symbolId) || 1) - 1;
      if (n <= 0) { this.spots.delete(symbolId); quiet(PT.UNSUBSCRIBE_SPOTS_REQ, { ctidTraderAccountId: this.acct, symbolId: [symbolId] }); }
      else this.spots.set(symbolId, n);
    }
  }

  close() { const s = this.ses; this.ses = null; this.subs.clear(); this.spots.clear(); try { s && s.close(); } catch { /* ignore */ } }
}
