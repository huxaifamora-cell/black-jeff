// cTrader copy trading engine (CFDs). Watches each master's cTrader account over the Open API; when the master opens a position it opens a proportional
// one on each automatic follower's account (or makes a 60 second offer for manual followers), mirrors stop loss / take profit changes, and mirrors closes,
// partial ones in proportion. Built from what the real tests showed:
//  - a master's trade arrives as ORDER_ACCEPTED then ORDER_FILLED (position OPEN, with a deal);
//  - a stop loss / take profit change is an ORDER_ACCEPTED with orderType 4 (it is flagged "closing" but is NOT a close);
//  - a real close is an ORDER_FILLED whose deal carries closePositionDetail (closedVolume, grossProfit...), and the position's remaining volume is in tradeData.volume;
//  - volume is in hundredths of a unit; a market order cannot carry SL/TP, so they are set on the position after the fill.
// Safety, as for Options: COPY_ENGINE (off / demo / live) is the owner's switch; live copies need mode "live" AND a live master feed; followers need the trading
// permission; only hedged accounts; a share below the symbol's minimum size is skipped, never rounded up; per-follow open-trade limit;
// positions already open when watching starts are never copied.
import { randomBytes } from 'node:crypto';
import { CtSession, PT, isError, errorText } from './ctraderws.js';
import { EXEC, POSITION, nameOf } from './ctraderlink.js';
import { symbolAllowed } from './copysocial.js';
import { CopyLedger } from './copyledger.js';

const OFFER_MS = 60_000, TICK_MS = 15_000, MAX_CLOSE_TRIES = 10;
const num = (v) => { const n = Number(v); return v !== null && v !== '' && v !== undefined && Number.isFinite(n) ? n : null; };
const r2 = (n) => Math.round(n * 100) / 100;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const sideNum = (v) => (v === 'SELL' || v === 2 || v === '2' ? 2 : 1);
const isSlTp = (o) => o && (o.orderType === 4 || o.orderType === 'STOP_LOSS_TAKE_PROFIT');
const OPENISH = ['open', 'opening', 'close_failed'];
export const COPY_LABEL = 'bjeff-copy';   // every order this engine places carries it, and cTrader echoes it back in the position's tradeData: that is how a copy is told apart from the person's own trade

export class CTraderCopyEngine {
  constructor({ social, ctrader, mode = 'off', notify = async () => {}, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console, settleMs = 6000, ledger = null } = {}) {
    Object.assign(this, { social, ctrader, mode: ['demo', 'live'].includes(mode) ? mode : 'off', notify, now, sleep, log, settleMs });
    this.ledger = ledger || social.ledger || new CopyLedger({ now });
    this.errors = [];            // the last problems (failed copies, closes that would not go through), for the admin page
    this.fbal = new Map();       // follower id -> the balance seen when their last copy was placed (for the size preview)
    this.watchers = new Map();   // master id -> { ses, env, feed, account, balance, symbols, open: Map(positionId -> info), queue, ready, connecting, retryAt }
    this.copies = new Map();     // "master:position:follower" -> copy
    this.offers = new Map();
    this.loss = new Map();       // follower id -> { day, spent }
    this.recent = new Map();     // follower id -> last 20 results
    this.onChange = null; this.timer = null; this.syncing = false;
  }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break trading */ } }
  // kind: opened | closed | skipped | errors | notes | master. A person can mute any kind (Copy, Me, Notifications).
  #say(id, text, kind = 'opened') { if (this.social.wants && !this.social.wants(id, kind)) return; Promise.resolve().then(() => this.notify(id, text)).catch(() => {}); }
  #record(follower, e) {
    const a = this.recent.get(follower) || []; a.unshift({ at: this.now(), platform: 'ctrader', ...e }); this.recent.set(follower, a.slice(0, 20));
    if (e.state === 'failed') { this.errors.unshift({ at: this.now(), follower, master: e.master, symbol: e.symbol, reason: e.reason }); this.errors.length = Math.min(this.errors.length, 30); }
    if (e.state === 'skipped') this.#say(follower, `Skipped ${this.social.nameOf(e.master)}'s ${e.symbol || 'trade'}: ${e.reason}`, 'skipped');
    this.#changed();
  }

  start() { if (this.timer || this.mode === 'off') return; this.timer = setInterval(() => this.sync().catch(() => {}), TICK_MS); this.timer.unref?.(); this.sync().catch(() => {}); }
  stop() { clearInterval(this.timer); this.timer = null; for (const m of [...this.watchers.keys()]) this.#unwatch(m); }

  // ---- watching masters
  async sync() {
    if (this.syncing) return; this.syncing = true;
    try {
      if (this.mode === 'off') { for (const m of [...this.watchers.keys()]) this.#unwatch(m); return; }
      const want = new Set(this.social.activeMasters('ctrader').filter((m) => this.ctrader.status(m).linked));
      for (const c of this.copies.values()) {
        if (c.state !== 'open' && c.state !== 'close_failed') continue;
        if (this.ctrader.status(c.master).linked) want.add(c.master);
        else if (!c.orphaned) { c.orphaned = true; this.#say(c.follower, 'You are copying a trade whose master can no longer be watched. Your copy stays open. Close it in the Copy tab (Activity) or in cTrader when you want.', 'errors'); }
      }
      for (const m of [...this.watchers.keys()]) if (!want.has(m)) this.#unwatch(m);
      for (const m of want) {
        let w = this.watchers.get(m);
        if (w && w.feed && w.feed !== this.social.feedOf(m)) { this.#unwatch(m); w = null; }      // the master switched between demo and live
        if (!w) { w = { ses: null, env: null, feed: null, account: null, balance: null, symbols: new Map(), open: new Map(), queue: [], ready: false, connecting: false, retryAt: 0 }; this.watchers.set(m, w); }
        if ((!w.ses || w.ses.closed) && !w.connecting && this.now() >= w.retryAt) await this.#connect(m);
      }
      for (const c of [...this.copies.values()]) if (c.state === 'close_failed' && c.failures < MAX_CLOSE_TRIES) this.#closeCopy(c, 1);
      const t = this.now();
      for (const [id, o] of this.offers) if (o.expiresAt + 600_000 < t) this.offers.delete(id);
    } finally { this.syncing = false; }
  }
  #unwatch(m) { const w = this.watchers.get(m); if (!w) return; try { w.ses && w.ses.close(); } catch { /* closed */ } this.watchers.delete(m); }

  async #connect(m) {
    const w = this.watchers.get(m); w.connecting = true; w.ready = false; w.queue = [];
    let ses = null;
    try {
      const token = await this.ctrader.accessToken(m);
      if (!token) { w.retryAt = this.now() + 60_000; return; }
      const feed = this.social.feedOf(m), env = feed === 'live' ? 'live' : 'demo';
      ses = new CtSession(this.ctrader.wsImpl, this.ctrader.urlFor(env), { onEvent: (d) => (w.ready ? this.#handle(m, d) : w.queue.push(d)) });
      await ses.connect();
      const app = await ses.ask(PT.APP_AUTH_REQ, { clientId: this.ctrader.clientId, clientSecret: this.ctrader.clientSecret });
      if (isError(app)) throw new Error(errorText(app));
      const l = await ses.ask(PT.ACCOUNTS_BY_TOKEN_REQ, { accessToken: token });
      if (isError(l)) throw new Error(errorText(l));
      const acct = (l.payload.ctidTraderAccount || []).find((x) => !!x.isLive === (env === 'live'));
      if (!acct) throw new Error(`no ${env} account on the master's login`);
      const id = acct.ctidTraderAccountId;
      const au = await ses.ask(PT.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: id, accessToken: token });
      if (isError(au)) throw new Error(errorText(au));
      const sy = await ses.ask(PT.SYMBOLS_REQ, { ctidTraderAccountId: id });
      w.symbols = new Map(((sy.payload && sy.payload.symbol) || []).map((x) => [String(x.symbolId), String(x.symbolName)]));
      w.balance = await this.#balanceOf(ses, id);
      const rc = await ses.ask(PT.RECONCILE_REQ, { ctidTraderAccountId: id });
      w.open = new Map();                                                       // the baseline: open when we started watching, never copied
      for (const p of (!isError(rc) && rc.payload.position) || []) { const td = p.tradeData || {}; w.open.set(p.positionId, { symbolId: td.symbolId, symbol: w.symbols.get(String(td.symbolId)) || String(td.symbolId), side: sideNum(td.tradeSide), volume: num(td.volume), price: num(p.price), stopLoss: num(p.stopLoss), takeProfit: num(p.takeProfit) }); }
      Object.assign(w, { ses, env, feed, account: id, ready: true });
      const queued = w.queue; w.queue = []; for (const d of queued) this.#handle(m, d);
      // a copy whose master position is no longer open was closed while we were not watching
      for (const c of [...this.copies.values()]) if (c.master === m && c.state === 'open' && !w.open.has(c.masterPosition)) this.#closeCopy(c, 1);
    } catch (e) { w.retryAt = this.now() + 30_000; try { ses && ses.close(); } catch { /* closed */ } this.log.warn?.('ctrader copy: watch failed for master', m, e.message); }
    finally { w.connecting = false; }
  }
  async #balanceOf(ses, id) {
    const tr = await ses.ask(PT.TRADER_REQ, { ctidTraderAccountId: id }, 5000).catch(() => null);
    return tr && !isError(tr) && tr.payload.trader ? Number(tr.payload.trader.balance) / 10 ** (Number(tr.payload.trader.moneyDigits) || 2) : null;
  }

  // ---- reading the master's events (see the notes at the top)
  #handle(m, d) {
    const w = this.watchers.get(m); if (!w || !d) return;
    if ([2147, 2148, 2164].includes(d.payloadType)) { try { w.ses.close(); } catch { /* closed */ } return; }     // login ended / disconnected: reconnect on the next tick
    if (d.payloadType !== PT.EXECUTION_EVENT) return;
    const p = d.payload || {}, et = nameOf(EXEC, p.executionType), pos = p.position || {}, td = pos.tradeData || {}, ord = p.order || {}, deal = p.deal || {};
    const id = pos.positionId; if (id === undefined || id === null) return;
    const cpd = deal.closePositionDetail;
    if (et === 'ORDER_FILLED' && cpd) {                                          // a close, full or partial
      const remaining = num(td.volume) || 0, closed = num(cpd.closedVolume), dg = Number(cpd.moneyDigits ?? deal.moneyDigits) || 2;
      const profit = (Number(cpd.grossProfit || 0) + Number(cpd.swap || 0) + Number(cpd.commission || 0)) / 10 ** dg;
      return this.#masterClosed(m, id, closed, remaining, profit);
    }
    if (et === 'ORDER_FILLED' && !ord.closingOrder && nameOf(POSITION, pos.positionStatus) === 'OPEN' && deal.dealId !== undefined) {
      if (w.open.has(id)) return;                                                // already known (also protects against a repeated event)
      const info = { symbolId: td.symbolId, symbol: w.symbols.get(String(td.symbolId)) || String(td.symbolId), side: sideNum(td.tradeSide), volume: num(td.volume), price: num(pos.price), stopLoss: num(pos.stopLoss), takeProfit: num(pos.takeProfit), seenAt: this.now() };
      w.open.set(id, info);
      if (td.label === COPY_LABEL) return;                                       // a copy this engine placed on a person who is also a master: never copied on to their followers
      this.ledger.masterOpened(m, { id, symbol: info.symbol, side: info.side === 1 ? 'BUY' : 'SELL', size: (info.volume || 0) / 100, base: w.balance, platform: 'ctrader', at: this.now() });
      return void this.#fanOut(m, id, info).catch((e) => this.log.warn?.('ctrader copy: fan-out failed:', e.message));
    }
    if ((et === 'ORDER_ACCEPTED' || et === 'ORDER_REPLACED') && isSlTp(ord) && nameOf(POSITION, pos.positionStatus) === 'OPEN') return this.#masterSlTp(m, id, num(pos.stopLoss), num(pos.takeProfit));
  }

  #masterSlTp(m, id, sl, tp) {
    const info = this.watchers.get(m).open.get(id); if (!info) return;
    if (sl !== null) info.stopLoss = sl; if (tp !== null) info.takeProfit = tp;      // a removed stop loss is not mirrored: the follower keeps their protection
    for (const c of this.copies.values()) if (c.master === m && c.masterPosition === id && c.state === 'open') this.#amend(c, info).catch(() => {});
  }
  #masterClosed(m, id, closedVolume, remaining, profit = null) {
    const w = this.watchers.get(m), info = w.open.get(id);
    this.ledger.masterClosed(m, id, { profit, final: remaining <= 0 });
    const before = (closedVolume || 0) + remaining;
    const fraction = remaining <= 0 || !(before > 0) ? 1 : Math.min(1, (closedVolume || 0) / before);
    if (remaining <= 0) { w.open.delete(id); for (const o of this.offers.values()) if (o.master === m && o.masterPosition === id && o.state === 'pending') o.state = 'expired'; }
    else if (info) info.volume = remaining;
    for (const c of [...this.copies.values()]) if (c.master === m && c.masterPosition === id && OPENISH.includes(c.state)) this.#closeCopy(c, fraction);
  }

  // ---- a master opened a position
  async #fanOut(m, id, info) {
    const w = this.watchers.get(m), feed = this.social.feedOf(m);
    const mBal = (await this.#balanceOf(w.ses, w.account)) ?? w.balance; if (mBal !== null) w.balance = mBal;
    const tr = this.ledger.tradeOf(m, id); if (tr && w.balance > 0 && !tr.base) tr.base = w.balance;
    for (const t of this.social.copyTargets(m)) {
      const why = this.#blocked(t, feed) || this.#filtered(t, info);
      if (why) { this.#record(t.follower, { state: 'skipped', reason: why, symbol: info.symbol, master: m }); continue; }
      if (t.mode === 'auto') this.#place(m, id, info, t, w.balance, 'auto').catch(() => {}); else this.#offer(m, id, info, t, w.balance);
    }
  }
  // The follower's own filters: which symbols, and how big a master trade (in units) is too big.
  #filtered(t, info) {
    if (!symbolAllowed(t, info.symbol)) return t.symbolMode === 'only' ? `${info.symbol} is not in your list of symbols to copy.` : `${info.symbol} is in your list of symbols to skip.`;
    if (t.skipAbove > 0 && (info.volume || 0) / 100 > t.skipAbove) return `This trade (${Math.round((info.volume || 0) / 100)} units) is bigger than your limit of ${t.skipAbove} units.`;
    return null;
  }
  #blocked(t, feed) {
    if (this.mode === 'off') return 'Copying is switched off on this server.';
    if (!this.ctrader.status(t.follower).linked) return 'Your cTrader account is not linked.';
    if (!this.ctrader.canTrade(t.follower)) return 'Your cTrader link is read-only. Link cTrader again with the trading permission (Copy, Me).';
    if (t.account === 'live' && this.mode !== 'live') return 'Live copying is not switched on yet. Use your demo account.';
    if (t.account === 'live' && feed !== 'live') return 'This master is sharing demo trades, which are not copied to a live account.';
    return null;
  }
  #risk(t) {
    if ([...this.copies.values()].filter((c) => c.follower === t.follower && OPENISH.includes(c.state)).length >= t.maxOpen) return `You already have ${t.maxOpen} copied trade(s) open (your limit).`;
    return null;
  }
  #offer(m, id, info, t, mBal) {
    const why = this.#risk(t);
    if (why) return this.#record(t.follower, { state: 'skipped', reason: why, symbol: info.symbol, master: m });
    const oid = 'ct-' + randomBytes(6).toString('hex');
    this.offers.set(oid, { id: oid, platform: 'ctrader', follower: t.follower, master: m, masterPosition: id, state: 'pending', createdAt: this.now(), expiresAt: this.now() + OFFER_MS, info: { ...info }, mBal });
    this.#say(t.follower, `${this.social.nameOf(m)} opened ${info.side === 1 ? 'BUY' : 'SELL'} ${info.symbol}. Open the Copy tab to copy it or skip. The offer ends in 60 seconds.`);
  }
  async acceptOffer(follower, id) {
    const o = this.offers.get(id);
    if (!o || o.follower !== follower) return { ok: false, reason: 'That offer is not available.' };
    if (o.state !== 'pending') return { ok: false, reason: o.state === 'expired' ? 'That offer has ended.' : 'That offer was already handled.' };
    if (this.now() > o.expiresAt) { o.state = 'expired'; return { ok: false, reason: 'That offer has ended.' }; }
    const w = this.watchers.get(o.master), live = w && w.open.get(o.masterPosition);
    if (!live) { o.state = 'expired'; return { ok: false, reason: 'The master already closed this trade.' }; }
    const t = this.social.copyTargets(o.master).find((x) => x.follower === follower);
    if (!t) { o.state = 'expired'; return { ok: false, reason: 'You no longer follow this master.' }; }
    const why = this.#blocked(t, this.social.feedOf(o.master)); if (why) return { ok: false, reason: why };
    o.state = 'accepted';
    return this.#place(o.master, o.masterPosition, live, t, w.balance ?? o.mBal, 'manual');
  }
  skipOffer(follower, id) { const o = this.offers.get(id); if (!o || o.follower !== follower || o.state !== 'pending') return false; o.state = 'skipped'; return true; }

  // ---- placing a copy
  async #open(follower, env) {
    const token = await this.ctrader.accessToken(follower);
    if (!token) throw new Error('Your cTrader login ended. Link cTrader again.');
    const events = [], ses = new CtSession(this.ctrader.wsImpl, this.ctrader.urlFor(env), { onEvent: (d) => events.push(d) });
    try {
      await ses.connect();
      const app = await ses.ask(PT.APP_AUTH_REQ, { clientId: this.ctrader.clientId, clientSecret: this.ctrader.clientSecret });
      if (isError(app)) throw new Error(errorText(app));
      const l = await ses.ask(PT.ACCOUNTS_BY_TOKEN_REQ, { accessToken: token });
      if (isError(l)) throw new Error(errorText(l));
      const sc = String(l.payload.permissionScope);
      if (sc !== '1' && sc !== 'SCOPE_TRADE') throw new Error('Your cTrader link is read-only. Link cTrader again with the trading permission.');
      const acct = (l.payload.ctidTraderAccount || []).find((x) => !!x.isLive === (env === 'live'));
      if (!acct) throw new Error(`You have no ${env} cTrader account.`);
      const id = acct.ctidTraderAccountId;
      const au = await ses.ask(PT.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: id, accessToken: token });
      if (isError(au)) throw new Error(errorText(au));
      const tr = await ses.ask(PT.TRADER_REQ, { ctidTraderAccountId: id });
      const t = tr.payload && tr.payload.trader;
      if (!t) throw new Error('Could not read your account.');
      if (!(t.accountType === 0 || t.accountType === 'HEDGED')) throw new Error('Only hedging cTrader accounts are supported for copying right now.');
      return { ses, events, id, balance: Number(t.balance) / 10 ** (Number(t.moneyDigits) || 2) };
    } catch (e) { ses.close(); throw e; }
  }
  async #waitFor(events, pred, ms) { const end = Date.now() + ms; while (Date.now() < end) { const hit = events.find(pred); if (hit) return hit; await this.sleep(15); } return null; }
  #size(info, t, mBal, fBal, sym) {
    const step = Number(sym.stepVolume) || 1, min = Number(sym.minVolume) || step, max = Number(sym.maxVolume) || Infinity;
    let v;
    if (t.sizing === 'multiple') v = info.volume * t.scale;
    else { if (!(mBal > 0) || !(fBal > 0)) return { reason: 'Could not work out the account sizes for proportional copying.' }; v = info.volume * (fBal / mBal) * t.scale; }
    v = Math.floor(v / step + 1e-9) * step;
    if (v < min) return { reason: `Your share of this trade (${v}) is below the smallest size for ${info.symbol} (${min}), so it was skipped. Increase the scale or use a larger account.` };
    return { volume: Math.min(v, Math.floor(max / step) * step) };
  }

  async #place(m, masterPos, info, t, mBal, via) {
    const key = `${m}:${masterPos}:${t.follower}`;
    if (this.copies.has(key)) return { ok: false, reason: 'Already copied.' };
    const why = this.#risk(t);
    if (why) { this.#record(t.follower, { state: 'skipped', reason: why, symbol: info.symbol, master: m }); return { ok: false, reason: why }; }
    const env = t.account === 'live' ? 'live' : 'demo';
    const side = t.reverse ? (info.side === 1 ? 2 : 1) : info.side, lagMs = via === 'auto' && info.seenAt ? Math.max(0, this.now() - info.seenAt) : null;
    const copy = { key, platform: 'ctrader', follower: t.follower, master: m, masterPosition: masterPos, account: env, symbol: info.symbol, side, reversed: !!t.reverse, lagMs, volume: 0, state: 'opening', openedAt: this.now(), via, failures: 0 };
    this.copies.set(key, copy);                                                  // reserved at once so a repeat cannot double copy
    let f = null;
    try {
      f = await this.#open(t.follower, env);
      const sy = await f.ses.ask(PT.SYMBOLS_REQ, { ctidTraderAccountId: f.id });
      const hit = ((sy.payload && sy.payload.symbol) || []).find((x) => String(x.symbolName) === info.symbol);
      if (!hit) throw new Error(`${info.symbol} is not available on your account.`);
      const det = await f.ses.ask(PT.SYMBOL_BY_ID_REQ, { ctidTraderAccountId: f.id, symbolId: [Number(hit.symbolId)] });
      const sym = det.payload && det.payload.symbol && det.payload.symbol[0];
      if (!sym) throw new Error('Could not read the symbol rules.');
      const size = this.#size(info, t, mBal, f.balance, { ...sym, symbol: info.symbol });
      if (size.reason) throw new Error(size.reason);
      const ord = await f.ses.ask(PT.NEW_ORDER_REQ, { ctidTraderAccountId: f.id, symbolId: Number(hit.symbolId), orderType: 1, tradeSide: side, volume: size.volume, label: COPY_LABEL, comment: `copy ${m}:${masterPos}`.slice(0, 40) });
      if (isError(ord) || (ord.payload && ord.payload.errorCode)) throw new Error(errorText(ord));
      f.events.push(ord);
      const fill = await this.#waitFor(f.events, (e) => e.payloadType === PT.EXECUTION_EVENT && nameOf(EXEC, e.payload.executionType) === 'ORDER_FILLED' && e.payload.position && !(e.payload.order && e.payload.order.closingOrder), this.settleMs);
      if (!fill) throw new Error('The order was not filled in time. Check your cTrader positions.');
      const pos = fill.payload.position;
      Object.assign(copy, { state: 'open', followerPosition: pos.positionId, volume: num(pos.tradeData.volume) ?? size.volume, price: num(pos.price), symbolId: Number(hit.symbolId) });
      this.#changed(); if (f.balance > 0) this.fbal.set(t.follower, f.balance);
      this.ledger.copyPlaced(m, masterPos, t.follower, { volume: copy.volume / 100, lagMs });
      this.#say(t.follower, `Copied ${this.social.nameOf(m)}: ${side === 1 ? 'BUY' : 'SELL'}${t.reverse ? ' (reversed)' : ''} ${info.symbol}, volume ${copy.volume / 100} (${env}).${lagMs !== null ? ` Copied ${(lagMs / 1000).toFixed(1)}s after them.` : ''}`);
    } catch (e) {
      if (copy.followerPosition === undefined) this.copies.delete(key);
      this.#record(t.follower, { state: 'failed', reason: e.message, symbol: info.symbol, master: m });
      this.#say(t.follower, `Could not copy ${this.social.nameOf(m)}'s trade on ${info.symbol}: ${e.message}`, 'errors');
      return { ok: false, reason: e.message };
    } finally { f && f.ses.close(); }
    const w = this.watchers.get(m), cur = w && w.open.get(masterPos);
    if (cur && !copy.reversed && (cur.stopLoss !== null || cur.takeProfit !== null)) await this.#amend(copy, cur).catch(() => {});       // the master's protection, set after the fill
    if (w && !w.open.has(masterPos)) this.#closeCopy(copy, 1);                    // the master closed while we were placing it
    return { ok: true, copy: this.#pub(copy) };
  }
  async #amend(copy, info) {
    if (copy.reversed) return;                                              // the master's stop loss and take profit sit on the other side of a reversed trade
    let f = null;
    try {
      f = await this.#open(copy.follower, copy.account);
      const body = { ctidTraderAccountId: f.id, positionId: copy.followerPosition };
      if (info.stopLoss !== null && info.stopLoss !== undefined) body.stopLoss = info.stopLoss;
      if (info.takeProfit !== null && info.takeProfit !== undefined) body.takeProfit = info.takeProfit;
      if (body.stopLoss === undefined && body.takeProfit === undefined) return;
      const r = await f.ses.ask(PT.AMEND_POSITION_SLTP_REQ, body);
      if (isError(r) || (r.payload && r.payload.errorCode)) this.log.warn?.('ctrader copy: stop loss / take profit not set:', errorText(r));
    } finally { f && f.ses.close(); }
  }

  // ---- closing a copy: all of it, or a share when the master closed part of theirs
  async #closeCopy(copy, fraction) {
    if (copy.closing || copy.state === 'closed') return; copy.closing = true;
    let f = null;
    try {
      f = await this.#open(copy.follower, copy.account);
      const sy = await f.ses.ask(PT.SYMBOL_BY_ID_REQ, { ctidTraderAccountId: f.id, symbolId: [copy.symbolId] }).catch(() => null);
      const step = Number(sy && sy.payload && sy.payload.symbol && sy.payload.symbol[0] && sy.payload.symbol[0].stepVolume) || 1;
      const volume = fraction >= 1 ? copy.volume : Math.floor((copy.volume * fraction) / step + 1e-9) * step;
      if (!(volume > 0)) return;                                                 // a share smaller than one step: leave it, the last close takes the rest
      let done = null;
      for (let i = 0; i < 3 && !done; i++) {
        f.events.length = 0;
        const r = await f.ses.ask(PT.CLOSE_POSITION_REQ, { ctidTraderAccountId: f.id, positionId: copy.followerPosition, volume });
        if (!isError(r) && !(r.payload && r.payload.errorCode)) {
          const fill = await this.#waitFor(f.events, (e) => e.payloadType === PT.EXECUTION_EVENT && nameOf(EXEC, e.payload.executionType) === 'ORDER_FILLED' && e.payload.deal && e.payload.deal.closePositionDetail, this.settleMs);
          if (fill) { const c = fill.payload.deal.closePositionDetail, dg = Number(c.moneyDigits) || 2; done = { remaining: num(fill.payload.position.tradeData && fill.payload.position.tradeData.volume) || 0, profit: (Number(c.grossProfit || 0) + Number(c.swap || 0) + Number(c.commission || 0)) / 10 ** dg, closed: volume }; break; }
        }
        const rc = await f.ses.ask(PT.RECONCILE_REQ, { ctidTraderAccountId: f.id });   // maybe its own stop loss closed it, or the follower did
        if (!isError(rc) && !((rc.payload.position || []).some((p) => p.positionId === copy.followerPosition))) { done = { remaining: 0, profit: null, closed: copy.volume }; break; }
        await this.sleep(1500);
      }
      if (!done) throw new Error('cTrader would not close it yet');
      copy.volume = done.remaining;
      if (done.remaining <= 0) this.#finish(copy, done.profit);
      else this.#changed();
    } catch (e) {
      copy.state = 'close_failed'; copy.failures++;
      if (copy.failures === MAX_CLOSE_TRIES) this.#say(copy.follower, `Could not close your copied ${copy.symbol} trade automatically. Please close it in cTrader.`, 'errors');
      this.#changed();
    } finally { copy.closing = false; f && f.ses.close(); }
  }
  #finish(copy, profit) {
    const p = Number.isFinite(profit) ? r2(profit) : null;
    copy.state = 'closed'; copy.profit = p; copy.closedAt = this.now();
    this.copies.delete(copy.key);
    if (p !== null && p < 0) { const day = dayOf(this.now()), l = this.loss.get(copy.follower); this.loss.set(copy.follower, l && l.day === day ? { day, spent: r2(l.spent - p) } : { day, spent: r2(-p) }); }
    this.#record(copy.follower, { state: 'closed', symbol: copy.symbol, master: copy.master, profit: p, account: copy.account, lagMs: copy.lagMs ?? null });
    this.#say(copy.follower, `Closed your copy on ${copy.symbol}: ${p === null ? 'result unknown' : (p >= 0 ? '+' : '') + p + ' USD'}.`, 'closed');
    this.ledger.copyClosed(copy.follower, copy.master, { profit: p, account: copy.account });
    this.#totalStop(copy.follower, copy.master);
    this.#changed();
  }
  // The optional total-loss stop: when the net result with one master (since the follow was started or last resumed) reaches the follower's own limit, that follow is paused.
  #totalStop(follower, m) {
    const fo = this.social.followOf ? this.social.followOf(follower, m) : null;
    if (!fo || !(fo.stopTotal > 0) || fo.paused) return;
    const net = this.ledger.net(follower, m);
    if (net > -fo.stopTotal) return;
    this.social.pause(follower, m, true);
    this.#say(follower, `Paused copying ${this.social.nameOf(m)}: your net result with them is ${net} USD, which reached your stop of ${fo.stopTotal} USD. Open the Copy tab (Following) and resume when you are ready.`, 'errors');
  }
  // The panic button: close every copy this person has open, withdraw pending offers, and optionally pause every follow so nothing new is copied.
  async closeAll(follower, { pause = false } = {}) {
    for (const o of this.offers.values()) if (o.follower === follower && o.state === 'pending') o.state = 'skipped';
    const open = [...this.copies.values()].filter((c) => c.follower === follower && OPENISH.includes(c.state));
    await Promise.all(open.map((c) => this.#closeCopy(c, 1)));
    if (pause) this.social.pause(follower, null, true);
    const left = open.filter((c) => c.state !== 'closed').length;
    return { ok: true, closed: open.length - left, failed: left };
  }
  // Who has a copy of this master trade open right now (to tell them about a note the master wrote).
  copiersOf(m, id) { return [...this.copies.values()].filter((c) => c.master === m && String(c.masterPosition) === String(id) && OPENISH.includes(c.state)).map((c) => c.follower); }
  // What a follower's copy of this master's typical trade would look like, from the sizes seen so far.
  preview(follower, m) {
    const t = this.social.followOf ? this.social.followOf(follower, m) : null, avg = this.ledger.avgSize(m), w = this.watchers.get(m), mBal = w && w.balance, fBal = this.fbal.get(follower);
    if (!t) return { known: false, text: 'Follow this master first.' };
    if (!avg) return { known: false, text: 'Their usual trade size is not known yet. It shows up after they have traded while this app is watching.' };
    let yours = null;
    if (t.sizing === 'multiple') yours = avg * t.scale; else if (mBal > 0 && fBal > 0) yours = avg * (fBal / mBal) * t.scale;
    const a = Math.round(avg);
    if (yours === null) return { known: true, masterUnits: a, yourUnits: null, text: `Their usual trade is about ${a} units. Yours = their size x (your balance / their balance) x ${t.scale}. Your balance is read when your first copy is placed.` };
    return { known: true, masterUnits: a, yourUnits: Math.round(yours), text: `Their usual trade is about ${a} units, so a copy for you would be about ${Math.round(yours)} units.` };
  }
  // For the admin page.
  adminView() {
    const t = this.now();
    return { mode: this.mode, watchers: [...this.watchers].map(([id, w]) => ({ master: id, name: this.social.nameOf(id), connected: !!(w.ses && !w.ses.closed), open: w.open.size, feed: w.feed })),
      open: [...this.copies.values()].filter((c) => OPENISH.includes(c.state)).map((c) => ({ follower: c.follower, followerName: this.social.nameOf(c.follower), master: c.master, masterName: this.social.nameOf(c.master), symbol: c.symbol, account: c.account, state: c.state, ageSec: Math.round((t - c.openedAt) / 1000), lagMs: c.lagMs ?? null })),
      pendingOffers: [...this.offers.values()].filter((o) => o.state === 'pending' && o.expiresAt > t).length, errors: this.errors.slice(0, 10) };
  }
  async closeNow(follower, key) {
    const c = this.copies.get(key);
    if (!c || c.follower !== follower) return { ok: false, reason: 'That trade is not available.' };
    if (c.state !== 'open' && c.state !== 'close_failed') return { ok: false, reason: 'That trade is not open.' };
    await this.#closeCopy(c, 1);
    return c.state === 'closed' ? { ok: true } : { ok: false, reason: 'cTrader would not close it yet. Try again in a moment.' };
  }

  // ---- what the app shows
  #pub(c) { return { key: c.key, platform: 'ctrader', master: c.master, masterName: this.social.nameOf(c.master), symbol: c.symbol, type: c.side === 1 ? 'BUY' : 'SELL', reversed: !!c.reversed, lagMs: c.lagMs ?? null, note: (this.ledger.tradeOf(c.master, c.masterPosition) || {}).note || '', volume: c.volume, account: c.account, state: c.state, openedAt: c.openedAt }; }
  view(follower) {
    const t = this.now(), l = this.loss.get(follower);
    return {
      mode: this.mode,
      offers: [...this.offers.values()].filter((o) => o.follower === follower && o.state === 'pending' && o.expiresAt > t).map((o) => ({ id: o.id, platform: 'ctrader', master: o.master, masterName: this.social.nameOf(o.master),
        symbol: o.info.symbol, type: o.info.side === 1 ? 'BUY' : 'SELL', volume: o.info.volume, secondsLeft: Math.max(0, Math.ceil((o.expiresAt - t) / 1000)) })),
      open: [...this.copies.values()].filter((c) => c.follower === follower && c.state !== 'closed').map((c) => this.#pub(c)),
      recent: (this.recent.get(follower) || []).slice(0, 10).map((e) => ({ ...e, masterName: this.social.nameOf(e.master) })),
      lostToday: l && l.day === dayOf(t) ? l.spent : 0,
    };
  }

  // ---- saving (Telegram backup)
  exportState() {
    const loss = {}; for (const [id, l] of this.loss) if (l.day === dayOf(this.now())) loss[id] = l;
    const recent = {}; for (const [id, a] of this.recent) recent[id] = a.slice(0, 20);
    return { copies: [...this.copies.values()].filter((c) => c.state === 'open' || c.state === 'close_failed').map(({ closing, ...c }) => c), loss, recent };
  }
  importState(s) {
    if (!s || typeof s !== 'object') return 0;
    let n = 0;
    for (const c of Array.isArray(s.copies) ? s.copies : []) {
      if (!c || !Number.isInteger(c.follower) || !Number.isInteger(c.master) || typeof c.key !== 'string' || c.followerPosition === undefined || c.masterPosition === undefined) continue;
      if (!['live', 'demo'].includes(c.account) || !(num(c.volume) > 0) || !(num(c.symbolId) > 0)) continue;
      this.copies.set(c.key, { ...c, platform: 'ctrader', state: 'open', failures: 0, closing: false }); n++;
    }
    for (const [k, l] of Object.entries(s.loss || {})) if (l && l.day === dayOf(this.now()) && num(l.spent) !== null && num(l.spent) >= 0) this.loss.set(Number(k), { day: l.day, spent: num(l.spent) });
    for (const [k, a] of Object.entries(s.recent || {})) if (Array.isArray(a)) this.recent.set(Number(k), a.slice(0, 20).filter((e) => e && typeof e === 'object'));
    return n;
  }
}
