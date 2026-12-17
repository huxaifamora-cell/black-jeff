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
// Optional risk rules (all off until a person sets them; see copyrisk.js): fixed lots, lot caps, risk % per trade, own SL/TP, trailing stop, break-even, partial take profit,
// time exits, price and spread guards, equity / margin / leverage guards, daily limits, cooldown, trading hours; and for masters a stop loss rule, limits and an auto-pause.
// The rules that need live prices (break-even, partial take profit) watch the follower's account over a second connection that only exists while such a copy is open.
import { randomBytes } from 'node:crypto';
import { CtSession, PT, isError, errorText } from './ctraderws.js';
import { EXEC, POSITION, nameOf } from './ctraderlink.js';
import { symbolAllowed } from './copysocial.js';
import { CopyLedger } from './copyledger.js';
import { effectiveExits, riskVolume, capVolume, pipSize, profitPips, trailStart, breakEvenStop, improvesStop, inSessions, weekendClosed, weekendCloseAt, newsState, symbolOff, symbolPref, riskFor, normSymbol, SESSION_NAMES } from './copyrisk.js';

const OFFER_MS = 60_000, TICK_MS = 15_000, MAX_CLOSE_TRIES = 10;
const num = (v) => { const n = Number(v); return v !== null && v !== '' && v !== undefined && Number.isFinite(n) ? n : null; };
const r2 = (n) => Math.round(n * 100) / 100;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const sideNum = (v) => (v === 'SELL' || v === 2 || v === '2' ? 2 : 1);
const isSlTp = (o) => o && (o.orderType === 4 || o.orderType === 'STOP_LOSS_TAKE_PROFIT');
const OPENISH = ['open', 'opening', 'close_failed'];
const skipErr = (m) => Object.assign(new Error(m), { skip: true });   // a rule said no (a skip), as opposed to something going wrong
const quoteOf = (events, id) => { let bid = 0, ask = 0; for (const e of events) if (e.payloadType === PT.SPOT_EVENT && Number(e.payload.symbolId) === id) { if (e.payload.bid > 0) bid = e.payload.bid / 1e5; if (e.payload.ask > 0) ask = e.payload.ask / 1e5; } return bid > 0 && ask > 0 ? { bid, ask } : null; };
export const COPY_LABEL = 'bjeff-copy';   // every order this engine places carries it, and cTrader echoes it back in the position's tradeData: that is how a copy is told apart from the person's own trade

export class CTraderCopyEngine {
  constructor({ social, ctrader, mode = 'off', notify = async () => {}, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console, settleMs = 6000, ledger = null, slGraceMs = 3000, equityEveryMs = 30_000, originWaitMs = 3000 } = {}) {
    Object.assign(this, { social, ctrader, mode: ['demo', 'live'].includes(mode) ? mode : 'off', notify, now, sleep, log, settleMs, slGraceMs, equityEveryMs, originWaitMs });
    this.ledger = ledger || social.ledger || new CopyLedger({ now });
    this.errors = [];            // the last problems (failed copies, closes that would not go through), for the admin page
    this.fbal = new Map();       // follower id -> the balance seen when their last copy was placed (for the size preview)
    this.watchers = new Map();   // master id -> { ses, env, feed, account, balance, symbols, open: Map(positionId -> info), queue, ready, connecting, retryAt }
    this.copies = new Map();     // "master:position:follower" -> copy
    this.done = new Map();       // follower id -> [{ pos, master, symbol, at }]: the last closed copies, so History can still say whose trade a copy was
    this.offers = new Map();
    this.loss = new Map();       // follower id -> { day, spent }
    this.recent = new Map();     // follower id -> last 20 results
    this.streak = new Map();     // follower id -> { losses, until }: losses in a row and the end of a cooldown
    this.mon = new Map();        // "follower:env" -> price watcher for break-even / partial take profit
    this.eqAt = new Map();       // follower id -> when equity was last read for the equity stop
    this.onChange = null; this.timer = null; this.syncing = false;
  }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break trading */ } }
  // kind: opened | closed | skipped | errors | notes | master. A person can mute any kind (Copy, Me, Notifications).
  #say(id, text, kind = 'opened') { const h = this.social.hears || this.social.wants; if (h && !h.call(this.social, id, kind)) return; Promise.resolve().then(() => this.notify(id, text, kind)).catch(() => {}); }
  #record(follower, e) {
    const a = this.recent.get(follower) || []; a.unshift({ at: this.now(), platform: 'ctrader', ...e }); this.recent.set(follower, a.slice(0, 20));
    if (e.state === 'failed') { this.errors.unshift({ at: this.now(), follower, master: e.master, symbol: e.symbol, reason: e.reason }); this.errors.length = Math.min(this.errors.length, 30); }
    if (e.state === 'skipped') this.#say(follower, `Skipped ${this.social.nameOf(e.master)}'s ${e.symbol || 'trade'}: ${e.reason}`, 'skipped');
    this.#changed();
  }

  start() { if (this.timer || this.mode === 'off') return; this.timer = setInterval(() => this.sync().catch(() => {}), TICK_MS); this.timer.unref?.(); this.sync().catch(() => {}); }
  stop() { clearInterval(this.timer); this.timer = null; for (const m of [...this.watchers.keys()]) this.#unwatch(m); this.stopAllMonitors(); }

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
        if (!w) { w = { ses: null, env: null, feed: null, account: null, balance: null, symbols: new Map(), lots: new Map(), open: new Map(), queue: [], ready: false, connecting: false, retryAt: 0 }; this.watchers.set(m, w); }
        if ((!w.ses || w.ses.closed) && !w.connecting && this.now() >= w.retryAt) await this.#connect(m);
      }
      for (const c of [...this.copies.values()]) if (c.state === 'close_failed' && c.failures < MAX_CLOSE_TRIES) this.#closeCopy(c, 1);
      const t = this.now();
      for (const [id, o] of this.offers) if (o.expiresAt + 600_000 < t) this.offers.delete(id);
      for (const job of [() => this.#timeExits(), () => this.#priceSync(), () => this.#equityChecks()]) { try { await job(); } catch (e) { this.log.warn?.('ctrader copy: risk check failed:', e.message); } }
    } finally { this.syncing = false; }
  }
  #unwatch(m) { const w = this.watchers.get(m); if (!w) return; try { w.ses && w.ses.close(); } catch { /* closed */ } this.watchers.delete(m); }
  stopAllMonitors() { for (const [k, mo] of this.mon) { try { mo.ses && mo.ses.close(); } catch { /* closed */ } this.mon.delete(k); } }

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
      w.balance = await this.#balanceOf(ses, id); if (w.balance > 0) this.social.noteMasterBalance(m, w.balance);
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
      if (td.label === COPY_LABEL) {                                             // a copy this engine placed on a person who is also a master: shared with their followers only if they switched that on
        if (this.social.rulesOf(m).passOn) this.#passOn(m, id, info).catch((e) => this.log.warn?.('ctrader copy: pass-on failed:', e.message));
        return;
      }
      this.ledger.masterOpened(m, { id, symbol: info.symbol, side: info.side === 1 ? 'BUY' : 'SELL', size: (info.volume || 0) / 100, base: w.balance, platform: 'ctrader', at: this.now() });
      return void this.#fanOut(m, id, info).catch((e) => this.log.warn?.('ctrader copy: fan-out failed:', e.message));
    }
    if ((et === 'ORDER_ACCEPTED' || et === 'ORDER_REPLACED') && isSlTp(ord) && nameOf(POSITION, pos.positionStatus) === 'OPEN') return this.#masterSlTp(m, id, num(pos.stopLoss), num(pos.takeProfit));
  }

  #masterSlTp(m, id, sl, tp) {
    const info = this.watchers.get(m).open.get(id); if (!info) return;
    if (sl !== null) info.stopLoss = sl; if (tp !== null) info.takeProfit = tp;      // a removed stop loss is not mirrored: the follower keeps their protection
    for (const c of this.copies.values()) if (c.master === m && c.masterPosition === id && c.state === 'open') this.#remirror(c, info).catch(() => {});
  }
  #masterClosed(m, id, closedVolume, remaining, profit = null) {
    const w = this.watchers.get(m), info = w.open.get(id);
    this.ledger.masterClosed(m, id, { profit, final: remaining <= 0 });
    const before = (closedVolume || 0) + remaining;
    const fraction = remaining <= 0 || !(before > 0) ? 1 : Math.min(1, (closedVolume || 0) / before);
    if (remaining <= 0) { w.open.delete(id); for (const o of this.offers.values()) if (o.master === m && o.masterPosition === id && o.state === 'pending') o.state = 'expired'; }
    else if (info) info.volume = remaining;
    for (const c of [...this.copies.values()]) {
      if (c.master !== m || c.masterPosition !== id || !OPENISH.includes(c.state)) continue;
      if (fraction < 1) { const fo = this.social.followOf(c.follower, m); if (fo && fo.risk.mirrorPartial === false) continue; }   // this follower does not follow partial closes: the last close still closes their copy
      this.#closeCopy(c, fraction);
    }
    if (remaining <= 0 || profit !== null) this.#checkMasterDd(m).catch(() => {});
  }
  // The master's own stop: when their balance falls this far from its peak, nothing more of theirs is shared until they resume.
  async #checkMasterDd(m) {
    const rules = this.social.rulesOf(m), w = this.watchers.get(m);
    if (!(rules.autoPauseDdPct > 0) || !w || !w.ses || w.ses.closed || this.social.shareOf(m).paused) return;
    const bal = await this.#balanceOf(w.ses, w.account); if (!(bal > 0)) return; w.balance = bal;
    const r = this.social.noteMasterBalance(m, bal);
    if (!r || r.ddPct < rules.autoPauseDdPct) return;
    const why = `their balance is ${r.ddPct}% below its peak, which reached their limit of ${rules.autoPauseDdPct}%`;
    this.social.setSharing(m, true, why);
    this.#say(m, `Your trades are no longer shared: ${why}. Open the Copy tab (Profile) and resume sharing when you are ready.`, 'master');
    for (const f of this.social.followerIds(m)) this.#say(f, `${this.social.nameOf(m)} paused sharing trades: ${why}. Copies already open stay open.`, 'master');
  }

  // ---- a master's own copy of someone else's trade, passed on to the master's followers (the master turned "pass on" on)
  // chain = every master this trade has already passed through. A follower who is already in the chain is skipped, so two masters who copy each other can never loop.
  async #passOn(m, id, info) {
    let origin = null;
    for (let i = 0, n = Math.ceil(this.originWaitMs / 50); i <= n; i++) {                     // the copy records its position id a moment after the fill: wait for it
      origin = [...this.copies.values()].find((c) => c.follower === m && c.followerPosition === id);
      if (origin || i === n) break; await this.sleep(50);
    }
    if (!origin) return void this.log.warn?.('ctrader copy: could not tell which master the copy on', m, 'came from, so it was not passed on');
    const chain = [...(origin.chain || []), origin.master];
    const w = this.watchers.get(m); if (!w || !w.open.has(id)) return;                      // closed again already
    this.ledger.masterOpened(m, { id, symbol: info.symbol, side: info.side === 1 ? 'BUY' : 'SELL', size: (info.volume || 0) / 100, base: w.balance, platform: 'ctrader', at: this.now() });
    this.ledger.setNote(m, id, `Copied from ${this.social.nameOf(origin.master)}`);
    return this.#fanOut(m, id, info, chain);
  }

  // ---- a master opened a position
  async #fanOut(m, id, info, chain = []) {
    const w = this.watchers.get(m), feed = this.social.feedOf(m), rules = this.social.rulesOf(m);
    const targets = this.social.copyTargets(m).filter((t) => !chain.includes(t.follower)).map((t) => ({ ...t, risk: riskFor(t.risk, t.guard, info.symbol), ...(chain.length ? { chain } : {}) }));
    const mBal = (await this.#balanceOf(w.ses, w.account)) ?? w.balance; if (mBal !== null) { w.balance = mBal; if (mBal > 0) this.social.noteMasterBalance(m, mBal); }
    const tr = this.ledger.tradeOf(m, id); if (tr && w.balance > 0 && !tr.base) tr.base = w.balance;
    // A stop loss is usually added a moment after the fill, so only wait for it when a rule needs it.
    if (info.stopLoss === null && (rules.requireSl !== 'off' || targets.some((t) => t.risk.riskPct > 0))) for (let i = 0, n = Math.ceil(this.slGraceMs / 50); i < n && info.stopLoss === null; i++) await this.sleep(50);
    const gate = await this.#masterGate(m, info, rules);
    if (gate.flag) this.ledger.flagNoSl(m, id);
    if (gate.block) this.#say(m, `Your ${info.symbol} trade was not shared: ${gate.block}`, 'master');
    for (const t of targets) {
      const why = gate.block || this.#blocked(t, feed) || this.#filtered(t, info) || this.#guardReason(t, info);
      if (why) { this.#record(t.follower, { state: 'skipped', reason: why, symbol: info.symbol, master: m }); continue; }
      if (gate.flag && t.risk.ownSl.mode === 'off') this.#say(t.follower, `Heads up: ${this.social.nameOf(m)} opened ${info.symbol} without a stop loss.`, 'notes');
      if (t.mode === 'auto') this.#place(m, id, info, t, w.balance, 'auto').catch(() => {}); else this.#offer(m, id, info, t, w.balance);
    }
  }
  // What the master set for themselves: paused sharing, most open trades, biggest lot, stop loss required.
  async #masterGate(m, info, rules) {
    const w = this.watchers.get(m), name = this.social.nameOf(m), sh = this.social.shareOf(m);
    if (sh.paused) return { block: `${name} has paused sharing trades${sh.why ? ` (${sh.why})` : ''}.` };
    if (rules.maxOpen > 0 && w.open.size > rules.maxOpen) return { block: `this is more than the ${rules.maxOpen} open trades ${name} limits themselves to.` };
    if (rules.maxLot > 0) { const lot = await this.#lotSize(m, info.symbolId); if (lot > 0 && (info.volume || 0) / lot > rules.maxLot + 1e-9) return { block: `this is bigger than the ${rules.maxLot} lot ${name} limits themselves to.` }; }
    if (rules.requireSl !== 'off' && info.stopLoss === null) return rules.requireSl === 'block' ? { block: `${name} only shares trades that have a stop loss, and this one has none.` } : { flag: true };
    return {};
  }
  async #lotSize(m, symbolId) {
    const w = this.watchers.get(m); if (!w || !w.ses || w.ses.closed) return 0;
    if (w.lots.has(symbolId)) return w.lots.get(symbolId);
    const r = await w.ses.ask(PT.SYMBOL_BY_ID_REQ, { ctidTraderAccountId: w.account, symbolId: [Number(symbolId)] }).catch(() => null);
    const lot = Number(r && !isError(r) && r.payload.symbol && r.payload.symbol[0] && r.payload.symbol[0].lotSize) || 0;
    w.lots.set(symbolId, lot); return lot;
  }
  // The follower's own filters: which symbols, and how big a master trade (in units) is too big.
  #filtered(t, info) {
    if (!symbolAllowed(t, info.symbol)) return t.symbolMode === 'only' ? `${info.symbol} is not in your list of symbols to copy.` : `${info.symbol} is in your list of symbols to skip.`;
    if (t.skipAbove > 0 && (info.volume || 0) / 100 > t.skipAbove) return `This trade (${Math.round((info.volume || 0) / 100)} units) is bigger than your limit of ${t.skipAbove} units.`;
    return null;
  }
  // Account protection that needs nothing from the broker: hours, news, daily limits, cooldown, most trades, most copies on a symbol.
  #today(f) { const day = dayOf(this.now()); let l = this.loss.get(f); if (!l || l.day !== day) { l = { day, spent: 0, net: 0, placed: 0 }; this.loss.set(f, l); } return l; }
  #guardReason(t, info) {
    const g = t.guard; if (!g) return null;
    const now = this.now(), d = this.#today(t.follower), st = this.streak.get(t.follower), hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
    if (symbolOff(g, info.symbol)) return `${info.symbol} is not switched on in your Symbols settings.`;
    const sp = symbolPref(g, info.symbol), buy = (info.side === 1) !== !!t.reverse;        // the direction of MY copy
    if (sp && sp.side !== 'both' && (sp.side === 'buy') !== buy) return `You only copy ${sp.side.toUpperCase()} trades on ${info.symbol}.`;
    if (g.skipWeekends && weekendClosed(now)) return 'The market is closed for the weekend, and you chose not to copy then.';
    if (g.sessions.length && !inSessions(g.sessions, now)) return `This is outside your trading hours (${g.sessions.map((x) => SESSION_NAMES[x]).join(', ')}, UTC).`;
    const ns = newsState(g, now); if (ns.near) return `A news time you set (${ns.near} UTC) is close, so new copies wait.`;
    if (g.dailyLoss > 0 && d.net <= -g.dailyLoss) return `You reached your daily loss limit of ${g.dailyLoss} (today ${d.net}). No new copies until tomorrow (UTC).`;
    if (g.dailyProfit > 0 && d.net >= g.dailyProfit) return `You reached your daily profit limit of ${g.dailyProfit} (today +${d.net}). No new copies until tomorrow (UTC).`;
    if (g.maxTradesDay > 0 && d.placed >= g.maxTradesDay) return `You already opened ${d.placed} copies today, and your limit is ${g.maxTradesDay}.`;
    if (st && st.until > now) return `Cooling down after ${g.cooldownLosses} losses in a row. New copies resume at ${hhmm(st.until)} UTC.`;
    const most = (sp && sp.maxOpen) || g.maxPerSymbol;
    if (most > 0 && [...this.copies.values()].filter((c) => c.follower === t.follower && OPENISH.includes(c.state) && c.symbol === info.symbol).length >= most) return `You already have ${most} open cop${most === 1 ? 'y' : 'ies'} on ${info.symbol} (your limit).`;
    return null;
  }
  #blocked(t, feed) {
    if (this.mode === 'off') return 'Copying is switched off on this server.';
    if (!this.ctrader.status(t.follower).linked) return 'Your cTrader account is not linked.';
    if (!this.ctrader.canTrade(t.follower)) return 'Your cTrader link is read-only. Link cTrader again with the trading permission (Copy, Profile).';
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
    this.offers.set(oid, { id: oid, platform: 'ctrader', follower: t.follower, master: m, masterPosition: id, state: 'pending', createdAt: this.now(), expiresAt: this.now() + OFFER_MS, info: { ...info }, mBal, chain: t.chain || [] });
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
    const why = this.#blocked(t, this.social.feedOf(o.master)) || this.#guardReason(t, live); if (why) return { ok: false, reason: why };
    o.state = 'accepted';
    return this.#place(o.master, o.masterPosition, live, o.chain && o.chain.length ? { ...t, chain: o.chain } : t, w.balance ?? o.mBal, 'manual');
  }
  skipOffer(follower, id) { const o = this.offers.get(id); if (!o || o.follower !== follower || o.state !== 'pending') return false; o.state = 'skipped'; return true; }

  // ---- placing a copy
  async #open(follower, env, onEvent = null) {
    const token = await this.ctrader.accessToken(follower);
    if (!token) throw new Error('Your cTrader login ended. Link cTrader again.');
    const events = [], ses = new CtSession(this.ctrader.wsImpl, this.ctrader.urlFor(env), { onEvent: onEvent || ((d) => events.push(d)) });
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
      return { ses, events, id, balance: Number(t.balance) / 10 ** (Number(t.moneyDigits) || 2), deposit: t.depositAssetId, leverage: Number(t.leverageInCents) > 0 ? Number(t.leverageInCents) / 100 : null, digits: Number(t.moneyDigits) || 2 };
    } catch (e) { ses.close(); throw e; }
  }
  async #waitFor(events, pred, ms) { const end = Date.now() + ms; while (Date.now() < end) { const hit = events.find(pred); if (hit) return hit; await this.sleep(15); } return null; }
  // Fixed lot, or risk % from the stop loss, or the master's size scaled; then every cap and the smallest size (see capVolume in copyrisk.js).
  #size(info, t, mBal, fBal, sym, ctx = {}) {
    const risk = t.risk || RISK_DEFAULTS, lot = Number(sym.lotSize) || 0, fixed = risk.fixedLots && risk.fixedLots[normSymbol(info.symbol)];
    let v;
    if (fixed) { if (!(lot > 0)) return { reason: `The lot size of ${info.symbol} is not known, so your fixed lot could not be used.` }; v = fixed * lot; }
    else if (risk.riskPct > 0) { const r = riskVolume({ riskPct: risk.riskPct, balance: fBal, entry: ctx.entry, stopLoss: ctx.stopLoss, baseAssetId: ctx.light && ctx.light.baseAssetId, quoteAssetId: ctx.light && ctx.light.quoteAssetId, depositAssetId: ctx.deposit }); if (r.reason) return r; v = r.volume; }
    else if (t.sizing === 'multiple') v = info.volume * t.scale;
    else { if (!(mBal > 0) || !(fBal > 0)) return { reason: 'Could not work out the account sizes for proportional copying.' }; v = info.volume * (fBal / mBal) * t.scale; }
    return capVolume(v, { risk, guard: t.guard, sym, symbol: info.symbol, open: ctx.open || {} });
  }
  #openLots(f, symbol) { let symbolLots = 0, totalLots = 0; for (const c of this.copies.values()) if (c.follower === f && OPENISH.includes(c.state)) { const l = Number(c.lots) || 0; totalLots += l; if (c.symbol === symbol) symbolLots += l; } return { symbolLots, totalLots }; }
  // Margin, equity and leverage as the broker reports them. equity = balance + floating result; if the floating result cannot be read, equity falls back to the balance and approx says so.
  async #equityOf(f) {
    const rc = await f.ses.ask(PT.RECONCILE_REQ, { ctidTraderAccountId: f.id }), list = isError(rc) ? null : (rc.payload.position || []);
    let used = null;
    if (list) used = list.every((p) => p.usedMargin !== undefined) ? list.reduce((a, p) => a + Number(p.usedMargin) / 10 ** (Number(p.moneyDigits) || f.digits), 0) : null;
    let pnl = list && !list.length ? 0 : null;
    if (list && list.length) { const r = await f.ses.ask(PT.GET_POSITION_UNREALIZED_PNL_REQ, { ctidTraderAccountId: f.id }).catch(() => null); if (r && !isError(r) && Array.isArray(r.payload.positionUnrealizedPnL)) pnl = r.payload.positionUnrealizedPnL.reduce((a, x) => a + Number(x.netUnrealizedPnL || 0), 0) / 10 ** (Number(r.payload.moneyDigits) || f.digits); }
    return { balance: f.balance, equity: f.balance + (pnl ?? 0), approx: pnl === null, used, leverage: f.leverage };
  }
  // One quick price for a symbol (subscribe, wait for both sides, unsubscribe). null when none arrives.
  async #quote(f, symbolId) {
    const r = await f.ses.ask(PT.SUBSCRIBE_SPOTS_REQ, { ctidTraderAccountId: f.id, symbolId: [symbolId] }).catch(() => null);
    if (!r || isError(r)) return null;
    await this.#waitFor(f.events, (e) => e.payloadType === PT.SPOT_EVENT && quoteOf(f.events, symbolId) !== null, Math.min(2500, this.settleMs));
    f.ses.ask(PT.UNSUBSCRIBE_SPOTS_REQ, { ctidTraderAccountId: f.id, symbolId: [symbolId] }).catch(() => {});
    return quoteOf(f.events, symbolId);
  }

  async #place(m, masterPos, info, t, mBal, via) {
    const key = `${m}:${masterPos}:${t.follower}`;
    if (this.copies.has(key)) return { ok: false, reason: 'Already copied.' };
    const why = this.#risk(t) || this.#guardReason(t, info);
    if (why) { this.#record(t.follower, { state: 'skipped', reason: why, symbol: info.symbol, master: m }); return { ok: false, reason: why }; }
    const env = t.account === 'live' ? 'live' : 'demo', g = t.guard || {}, risk = riskFor(t.risk, g, info.symbol);
    t = { ...t, risk };
    const side = t.reverse ? (info.side === 1 ? 2 : 1) : info.side, lagMs = via === 'auto' && info.seenAt ? Math.max(0, this.now() - info.seenAt) : null;
    const copy = { key, platform: 'ctrader', follower: t.follower, master: m, masterPosition: masterPos, account: env, symbol: info.symbol, side, reversed: !!t.reverse, lagMs, volume: 0, state: 'opening', openedAt: this.now(), via, failures: 0, ...(t.chain && t.chain.length ? { chain: [...t.chain] } : {}) };
    this.copies.set(key, copy);                                                  // reserved at once so a repeat cannot double copy
    const day = this.#today(t.follower); day.placed++;
    let f = null;
    try {
      f = await this.#open(t.follower, env);
      const sy = await f.ses.ask(PT.SYMBOLS_REQ, { ctidTraderAccountId: f.id });
      const hit = ((sy.payload && sy.payload.symbol) || []).find((x) => String(x.symbolName) === info.symbol);
      if (!hit) throw new Error(`${info.symbol} is not available on your account.`);
      const det = await f.ses.ask(PT.SYMBOL_BY_ID_REQ, { ctidTraderAccountId: f.id, symbolId: [Number(hit.symbolId)] });
      const sym = det.payload && det.payload.symbol && det.payload.symbol[0];
      if (!sym) throw new Error('Could not read the symbol rules.');
      const pip = pipSize(sym.pipPosition);
      if (!pip && (g.maxSlipPips > 0 || g.maxSpreadPips > 0 || risk.trailPips > 0 || risk.beAt > 0 || risk.partialPips > 0 || risk.ownSl.mode === 'pips' || risk.ownTp.mode === 'pips')) throw skipErr(`The pip size of ${info.symbol} is not known, so your rules in pips cannot be applied.`);
      if (g.minMarginLevel > 0 || g.minFreeMarginPct > 0 || g.maxLeverage > 0) {
        const a = await this.#equityOf(f);
        if (a.used === null) throw skipErr('Your margin could not be read from the broker, so your margin rules could not be checked.');
        if (a.used > 0 && a.equity > 0) {
          const level = (a.equity / a.used) * 100, freePct = ((a.equity - a.used) / a.equity) * 100;
          if (g.minMarginLevel > 0 && level < g.minMarginLevel) throw skipErr(`Your margin level is ${Math.round(level)}%, below your minimum of ${g.minMarginLevel}%.`);
          if (g.minFreeMarginPct > 0 && freePct < g.minFreeMarginPct) throw skipErr(`Your free margin is ${Math.round(freePct)}% of your equity, below your minimum of ${g.minFreeMarginPct}%.`);
          if (g.maxLeverage > 0) { if (!(a.leverage > 0)) throw skipErr('Your account leverage could not be read, so your leverage limit could not be checked.'); const eff = (a.used * a.leverage) / a.equity; if (eff >= g.maxLeverage) throw skipErr(`Your effective leverage is already ${Math.round(eff * 10) / 10}x, at your limit of ${g.maxLeverage}x.`); }
        }
      }
      if (g.maxSlipPips > 0 || g.maxSpreadPips > 0) {
        const q = await this.#quote(f, Number(hit.symbolId));
        if (!q) throw skipErr('The current price could not be read, so your price and spread rules could not be checked.');
        if (g.maxSpreadPips > 0) { const sp = (q.ask - q.bid) / pip; if (sp > g.maxSpreadPips) throw skipErr(`The spread on ${info.symbol} is ${Math.round(sp * 10) / 10} pips, wider than your limit of ${g.maxSpreadPips}.`); }
        if (g.maxSlipPips > 0 && info.price > 0) { const slip = Math.abs((side === 1 ? q.ask : q.bid) - info.price) / pip; if (slip > g.maxSlipPips) throw skipErr(`The price on ${info.symbol} is ${Math.round(slip * 10) / 10} pips from the master's entry, further than your limit of ${g.maxSlipPips}.`); }
      }
      const w0 = this.watchers.get(m), cur0 = (w0 && w0.open.get(masterPos)) || info;
      const pre = effectiveExits({ side, entry: info.price, pip, master: cur0, risk, reversed: !!t.reverse });
      const preSl = risk.trailPips > 0 && pip && info.price > 0 ? trailStart(side, info.price, pip, risk.trailPips) : pre.stopLoss;
      const size = this.#size(info, t, mBal, f.balance, { ...sym, symbol: info.symbol }, { light: hit, deposit: f.deposit, entry: info.price, stopLoss: preSl, open: this.#openLots(t.follower, info.symbol) });
      if (size.reason) throw (risk.riskPct > 0 || g.maxLotSymbol > 0 || g.maxTotalLots > 0 ? skipErr(size.reason) : new Error(size.reason));
      const ord = await f.ses.ask(PT.NEW_ORDER_REQ, { ctidTraderAccountId: f.id, symbolId: Number(hit.symbolId), orderType: 1, tradeSide: side, volume: size.volume, label: COPY_LABEL, comment: `copy ${m}:${masterPos}`.slice(0, 40) });
      if (isError(ord) || (ord.payload && ord.payload.errorCode)) throw new Error(errorText(ord));
      f.events.push(ord);
      const fill = await this.#waitFor(f.events, (e) => e.payloadType === PT.EXECUTION_EVENT && nameOf(EXEC, e.payload.executionType) === 'ORDER_FILLED' && e.payload.position && !(e.payload.order && e.payload.order.closingOrder), this.settleMs);
      if (!fill) throw new Error('The order was not filled in time. Check your cTrader positions.');
      const pos = fill.payload.position, lotSize = Number(sym.lotSize) || 0;
      Object.assign(copy, { state: 'open', followerPosition: pos.positionId, volume: num(pos.tradeData.volume) ?? size.volume, price: num(pos.price), entry: num(pos.price) ?? info.price, symbolId: Number(hit.symbolId), pip: pip || 0, lots: lotSize > 0 ? (num(pos.tradeData.volume) ?? size.volume) / lotSize : 0 });
      this.#changed(); if (f.balance > 0) this.fbal.set(t.follower, f.balance);
      this.ledger.copyPlaced(m, masterPos, t.follower, { volume: copy.volume / 100, lagMs });
      this.#say(t.follower, `Copied ${this.social.nameOf(m)}: ${side === 1 ? 'BUY' : 'SELL'}${t.reverse ? ' (reversed)' : ''} ${info.symbol}, volume ${copy.volume / 100} (${env}).${lagMs !== null ? ` Copied ${(lagMs / 1000).toFixed(1)}s after them.` : ''}`);
    } catch (e) {
      if (copy.followerPosition === undefined) { this.copies.delete(key); day.placed = Math.max(0, day.placed - 1); }
      this.#record(t.follower, { state: e.skip ? 'skipped' : 'failed', reason: e.message, symbol: info.symbol, master: m });
      if (!e.skip) this.#say(t.follower, `Could not copy ${this.social.nameOf(m)}'s trade on ${info.symbol}: ${e.message}`, 'errors');
      return { ok: false, reason: e.message };
    } finally { f && f.ses.close(); }
    // Stop loss, take profit and trailing stop go on after the fill (a market order cannot carry them): the master's, your own, or the trailing stop.
    const w = this.watchers.get(m), cur = (w && w.open.get(masterPos)) || info;
    const ex = effectiveExits({ side, entry: copy.entry, pip: copy.pip, master: cur, risk, reversed: copy.reversed });
    let sl = ex.stopLoss; if (risk.trailPips > 0 && copy.pip > 0) { sl = trailStart(side, copy.entry, copy.pip, risk.trailPips); copy.trailing = true; }
    if (sl !== null || ex.takeProfit !== null) { const ok = await this.#amendPos(copy, { sl: sl ?? undefined, tp: ex.takeProfit ?? undefined, trailing: copy.trailing ? true : undefined }).catch(() => false); if (ok) { copy.sl = sl; copy.tp = ex.takeProfit; } else copy.trailing = false; this.#changed(); }
    if (w && !w.open.has(masterPos)) this.#closeCopy(copy, 1);                    // the master closed while we were placing it
    return { ok: true, copy: this.#pub(copy) };
  }
  // Change the stop loss / take profit / trailing flag of a copy. Whatever is not being changed is taken from the position as the broker has it, so nothing is lost.
  async #amendPos(copy, { sl, tp, trailing } = {}) {
    let f = null;
    try {
      f = await this.#open(copy.follower, copy.account);
      const rc = await f.ses.ask(PT.RECONCILE_REQ, { ctidTraderAccountId: f.id });
      const cur = isError(rc) ? null : (rc.payload.position || []).find((p) => p.positionId === copy.followerPosition); if (!cur) return false;
      const nsl = sl !== undefined ? sl : num(cur.stopLoss), ntp = tp !== undefined ? tp : num(cur.takeProfit), trail = trailing !== undefined ? trailing : !!cur.trailingStopLoss;
      if (nsl === (num(cur.stopLoss) ?? null) && ntp === (num(cur.takeProfit) ?? null) && trail === !!cur.trailingStopLoss) return true;
      const body = { ctidTraderAccountId: f.id, positionId: copy.followerPosition };
      if (nsl !== null) body.stopLoss = nsl; if (ntp !== null) body.takeProfit = ntp; if (trail && nsl !== null) body.trailingStopLoss = true;
      if (body.stopLoss === undefined && body.takeProfit === undefined) return false;
      const r = await f.ses.ask(PT.AMEND_POSITION_SLTP_REQ, body);
      if (isError(r) || (r.payload && r.payload.errorCode)) { this.log.warn?.('ctrader copy: stop loss / take profit not set:', errorText(r)); return false; }
      return true;
    } finally { f && f.ses.close(); }
  }
  // The follow behind a copy, with this symbol's own settings laid over its rules.
  #followFor(c) { const fo = this.social.followOf(c.follower, c.master); return fo && { ...fo, risk: riskFor(fo.risk, this.social.guardOf(c.follower), c.symbol) }; }
  // The master moved their stop loss or take profit: follow it, unless the person turned that off, or their own trailing stop / break-even has taken over the stop.
  async #remirror(copy, info) {
    const fo = this.#followFor(copy); if (!fo || fo.risk.copySlTp === false || copy.reversed || copy.trailing) return;
    const ex = effectiveExits({ side: copy.side, entry: copy.entry || copy.price, pip: copy.pip || 0, master: info, risk: fo.risk, reversed: false }), change = {};
    if (!copy.be && ex.stopLoss !== null) change.sl = ex.stopLoss; if (ex.takeProfit !== null) change.tp = ex.takeProfit;
    if (change.sl === undefined && change.tp === undefined) return;
    if (await this.#amendPos(copy, change)) { if (change.sl !== undefined) copy.sl = change.sl; if (change.tp !== undefined) copy.tp = change.tp; this.#changed(); }
  }

  // ---- closing a copy: all of it, or a share (the master closed part of theirs, or the person's partial take profit). why: shown to the person.
  async #closeCopy(copy, fraction, why = '') {
    if (copy.closing || copy.state === 'closed') return; copy.closing = true;
    let f = null;
    try {
      f = await this.#open(copy.follower, copy.account);
      const sy = await f.ses.ask(PT.SYMBOL_BY_ID_REQ, { ctidTraderAccountId: f.id, symbolId: [copy.symbolId] }).catch(() => null), sd = (sy && sy.payload && sy.payload.symbol && sy.payload.symbol[0]) || {};
      const step = Number(sd.stepVolume) || 1, min = Number(sd.minVolume) || step;
      const volume = fraction >= 1 ? copy.volume : Math.floor((copy.volume * fraction) / step + 1e-9) * step;
      if (!(volume > 0)) return;                                                 // a share smaller than one step: leave it, the last close takes the rest
      if (fraction < 1 && Number(sd.minVolume) > 0 && copy.volume - volume < min) return;   // it would leave less than the smallest size: leave it, the last close takes the rest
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
      if (done.remaining <= 0) this.#finish(copy, done.profit, why);
      else {
        if (Number.isFinite(done.profit)) copy.partialProfit = r2((copy.partialProfit || 0) + done.profit);
        if (why) this.#say(copy.follower, `Closed ${Math.round((done.closed / (done.closed + done.remaining)) * 100)}% of your ${copy.symbol} copy (${why}).`, 'notes');
        this.#changed();
      }
    } catch (e) {
      copy.state = 'close_failed'; copy.failures++;
      if (copy.failures === MAX_CLOSE_TRIES) this.#say(copy.follower, `Could not close your copied ${copy.symbol} trade automatically. Please close it in cTrader.`, 'errors');
      this.#changed();
    } finally { copy.closing = false; f && f.ses.close(); }
  }
  #finish(copy, profit, why = '') {
    const p = Number.isFinite(profit) ? r2(profit + (copy.partialProfit || 0)) : null;      // partial closes earlier count toward the result
    copy.state = 'closed'; copy.profit = p; copy.closedAt = this.now();
    this.copies.delete(copy.key);
    { const a = this.done.get(copy.follower) || []; a.push({ pos: String(copy.followerPosition), master: copy.master, symbol: copy.symbol, at: this.now() }); this.done.set(copy.follower, a.slice(-200)); }
    if (p !== null) this.#dayResult(copy.follower, p);
    this.#record(copy.follower, { state: 'closed', symbol: copy.symbol, type: copy.side === 1 ? 'BUY' : 'SELL', volume: copy.volume, master: copy.master, profit: p, account: copy.account, lagMs: copy.lagMs ?? null });
    this.#say(copy.follower, `Closed your copy on ${copy.symbol}${why ? ` (${why})` : ''}: ${p === null ? 'result unknown' : (p >= 0 ? '+' : '') + p + ' USD'}.`, 'closed');
    this.ledger.copyClosed(copy.follower, copy.master, { profit: p, account: copy.account });
    this.#totalStop(copy.follower, copy.master);
    this.#changed();
  }
  // Today's result, and the rules that follow from it: daily loss / profit limits and the cooldown after losses in a row.
  #dayResult(f, p) {
    const d = this.#today(f), g = this.social.guardOf ? this.social.guardOf(f) : null;
    d.net = r2(d.net + p); if (p < 0) d.spent = r2(d.spent - p);
    if (!g) return;
    if (g.dailyLoss > 0 && d.net <= -g.dailyLoss && !d.lossNote) { d.lossNote = true; this.#say(f, `You reached your daily loss limit of ${g.dailyLoss} (today ${d.net}). No new copies until tomorrow (UTC). Copies already open stay open.`, 'errors'); }
    if (g.dailyProfit > 0 && d.net >= g.dailyProfit && !d.profitNote) { d.profitNote = true; this.#say(f, `You reached your daily profit limit of ${g.dailyProfit} (today +${d.net}). No new copies until tomorrow (UTC).`, 'notes'); }
    if (g.cooldownLosses > 0) {
      const st = this.streak.get(f) || { losses: 0, until: 0 };
      if (p < 0) { st.losses++; if (st.losses >= g.cooldownLosses) { st.until = this.now() + g.cooldownMin * 60_000; st.losses = 0; this.#say(f, `${g.cooldownLosses} losses in a row: no new copies for ${g.cooldownMin} minutes.`, 'notes'); } } else st.losses = 0;
      this.streak.set(f, st);
    }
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
  // ---- rules that run on the clock or on prices (called from sync, every few seconds)
  // Time exit after N hours, before the weekend, before a news time.
  async #timeExits() {
    const now = this.now();
    for (const c of [...this.copies.values()]) {
      if (c.state !== 'open' || c.closing || c.timeExit) continue;
      const fo = this.social.followOf(c.follower, c.master), g = this.social.guardOf(c.follower); let why = '';
      if (fo && fo.risk.closeAfterHours > 0 && now - c.openedAt >= fo.risk.closeAfterHours * 3_600_000) why = `time exit after ${fo.risk.closeAfterHours} h`;
      else if (g.closeBeforeWeekend) { const at = weekendCloseAt(g, now); if (at !== null && c.openedAt < at) why = 'closed before the weekend'; }
      if (!why && g.newsClose) { const ns = newsState(g, now); if (ns.closeNow) why = `closed before the news at ${ns.near} UTC`; }
      if (why) { c.timeExit = why; await this.#closeCopy(c, 1, why); }
    }
  }
  // Break-even and partial take profit need live prices: one extra connection per follower and account, only while such a copy is open.
  async #priceSync() {
    const need = new Map();
    for (const c of this.copies.values()) {
      if (c.state !== 'open' || !(c.symbolId > 0) || !(c.pip > 0) || !(c.entry > 0)) continue;
      const fo = this.#followFor(c), r = fo && fo.risk; if (!r) continue;
      if ((r.beAt > 0 && !c.be && !c.trailing) || (r.partialPips > 0 && !c.partialDone)) { const k = `${c.follower}:${c.account}`; if (!need.has(k)) need.set(k, { follower: c.follower, env: c.account, syms: new Set() }); need.get(k).syms.add(c.symbolId); }
    }
    for (const [k, mo] of [...this.mon]) if (!need.has(k)) { try { mo.ses && mo.ses.close(); } catch { /* closed */ } this.mon.delete(k); }
    for (const [k, n] of need) await this.#ensureMon(k, n);
  }
  async #ensureMon(k, n) {
    let mo = this.mon.get(k);
    if (mo && mo.ses && mo.ses.closed) { this.mon.delete(k); mo = null; }
    if (!mo) { mo = { follower: n.follower, env: n.env, ses: null, id: null, subs: new Set(), px: new Map(), retryAt: 0 }; this.mon.set(k, mo); }
    if (!mo.ses) {
      if (mo.retryAt > this.now()) return;
      try { const f = await this.#open(n.follower, n.env, (d) => this.#onMonEvent(k, d)); mo.ses = f.ses; mo.id = f.id; mo.subs = new Set(); } catch (e) { mo.retryAt = this.now() + 30_000; return; }
    }
    const add = [...n.syms].filter((x) => !mo.subs.has(x)), drop = [...mo.subs].filter((x) => !n.syms.has(x));
    if (add.length) { const r = await mo.ses.ask(PT.SUBSCRIBE_SPOTS_REQ, { ctidTraderAccountId: mo.id, symbolId: add }).catch(() => null); if (r && !isError(r)) add.forEach((x) => mo.subs.add(x)); }
    if (drop.length) { await mo.ses.ask(PT.UNSUBSCRIBE_SPOTS_REQ, { ctidTraderAccountId: mo.id, symbolId: drop }).catch(() => null); drop.forEach((x) => { mo.subs.delete(x); mo.px.delete(x); }); }
  }
  #onMonEvent(k, d) {
    const mo = this.mon.get(k); if (!mo || !d || d.payloadType !== PT.SPOT_EVENT) return;
    const p = d.payload || {}, id = Number(p.symbolId), cur = mo.px.get(id) || {};
    if (p.bid > 0) cur.bid = p.bid / 1e5; if (p.ask > 0) cur.ask = p.ask / 1e5; mo.px.set(id, cur);
    if (cur.bid > 0 && cur.ask > 0) this.#onPrice(mo, id, cur);
  }
  #onPrice(mo, symbolId, quote) {
    const now = this.now();
    for (const c of [...this.copies.values()]) {
      if (c.follower !== mo.follower || c.account !== mo.env || c.symbolId !== symbolId || c.state !== 'open' || c.busy || c.closing) continue;
      const fo = this.#followFor(c), r = fo && fo.risk; if (!r) continue;
      const pp = profitPips(c.side, c.entry, quote, c.pip); if (pp === null) continue;
      if (r.partialPips > 0 && !c.partialDone && pp >= r.partialPips) { c.partialDone = true; c.busy = true; this.#closeCopy(c, r.partialPct / 100, `partial take profit at ${r.partialPips} pips`).catch(() => {}).finally(() => { c.busy = false; }); }
      else if (r.beAt > 0 && !c.be && !c.trailing && pp >= r.beAt && !(c.beRetryAt > now)) { c.busy = true; this.#breakEven(c, r).catch(() => {}).finally(() => { c.busy = false; }); }
    }
  }
  async #breakEven(c, r) {
    const sl = breakEvenStop(c.side, c.entry, c.pip, r.beOffset);
    if (!improvesStop(c.side, c.sl, sl)) { c.be = true; return; }
    if (await this.#amendPos(c, { sl }).catch(() => false)) { c.sl = sl; c.be = true; this.#changed(); this.#say(c.follower, `Moved the stop on your ${c.symbol} copy to break-even.`, 'notes'); }
    else c.beRetryAt = this.now() + 10_000;
  }
  // Equity drawdown stop: while a person has copies open, their equity is read now and then and compared with its peak.
  async #equityChecks() {
    const now = this.now(), seen = new Map();
    for (const c of this.copies.values()) if (c.state === 'open' && !seen.has(c.follower)) seen.set(c.follower, c.account);
    for (const [f, env] of seen) {
      const g = this.social.guardOf(f); if (!(g.equityStopPct > 0)) continue;
      if (now - (this.eqAt.get(f) || 0) < this.equityEveryMs) continue; this.eqAt.set(f, now);
      let s = null;
      try {
        s = await this.#open(f, env); const a = await this.#equityOf(s), peak = this.social.peakOf(f);
        if (peak === null || a.equity > peak) { this.social.setPeak(f, a.equity); continue; }
        const dd = ((peak - a.equity) / peak) * 100; if (dd < g.equityStopPct) continue;
        this.social.pause(f, null, true);
        this.#say(f, `Paused all copying: your equity is ${Math.round(dd * 10) / 10}% below its peak (${r2(peak)} to ${r2(a.equity)}), which reached your stop of ${g.equityStopPct}%.${g.equityStopAction === 'close' ? ' Closing your copies now.' : ' Copies already open stay open. Resume in Copy, Following.'}${a.approx ? ' (Floating results could not be read, so this uses your balance.)' : ''}`, 'errors');
        if (g.equityStopAction === 'close') this.closeAll(f).catch(() => {});
      } catch (e) { this.log.warn?.('ctrader copy: equity check failed:', e.message); } finally { s && s.ses.close(); }
    }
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

  // Whose trade is this position? Used by the Cockpit (Operations) to tell copied trades from the person's own.
  // Looks at the open copies, then at the recently closed ones, and last at the order comment ("copy <master>:<position>") that cTrader echoes back.
  copyFor(follower, positionId, comment = '') {
    const pos = String(positionId);
    for (const c of this.copies.values()) if (c.follower === follower && String(c.followerPosition) === pos) return { master: c.master, masterName: this.social.nameOf(c.master) };
    const d = (this.done.get(follower) || []).find((x) => x.pos === pos);
    if (d) return { master: d.master, masterName: this.social.nameOf(d.master) };
    const m = /^copy (\d+):/.exec(String(comment || ''));
    return m ? { master: Number(m[1]), masterName: this.social.nameOf(Number(m[1])) } : null;
  }

  // ---- what the app shows
  #pub(c) { return { key: c.key, platform: 'ctrader', master: c.master, masterName: this.social.nameOf(c.master), symbol: c.symbol, type: c.side === 1 ? 'BUY' : 'SELL', reversed: !!c.reversed, lagMs: c.lagMs ?? null, note: (this.ledger.tradeOf(c.master, c.masterPosition) || {}).note || '', volume: c.volume, account: c.account, state: c.state, openedAt: c.openedAt, position: c.followerPosition === undefined ? null : String(c.followerPosition) }; }
  view(follower) {
    const t = this.now(), l = this.loss.get(follower);
    return {
      mode: this.mode,
      offers: [...this.offers.values()].filter((o) => o.follower === follower && o.state === 'pending' && o.expiresAt > t).map((o) => ({ id: o.id, platform: 'ctrader', master: o.master, masterName: this.social.nameOf(o.master),
        symbol: o.info.symbol, type: o.info.side === 1 ? 'BUY' : 'SELL', volume: o.info.volume, secondsLeft: Math.max(0, Math.ceil((o.expiresAt - t) / 1000)) })),
      open: [...this.copies.values()].filter((c) => c.follower === follower && c.state !== 'closed').map((c) => this.#pub(c)),
      recent: (this.recent.get(follower) || []).slice(0, 10).map((e) => ({ ...e, masterName: this.social.nameOf(e.master) })),
      lostToday: l && l.day === dayOf(t) ? l.spent : 0,
      today: { net: l && l.day === dayOf(t) ? l.net || 0 : 0, placed: l && l.day === dayOf(t) ? l.placed || 0 : 0 }, cooldownUntil: ((this.streak.get(follower) || {}).until || 0) > t ? this.streak.get(follower).until : 0,
    };
  }

  // ---- saving (Telegram backup)
  exportState() {
    const loss = {}; for (const [id, l] of this.loss) if (l.day === dayOf(this.now())) loss[id] = l;
    const recent = {}; for (const [id, a] of this.recent) recent[id] = a.slice(0, 20);
    const streak = {}; for (const [id, st] of this.streak) if (st.losses > 0 || st.until > this.now()) streak[id] = st;
    const done = {}; for (const [id, a] of this.done) done[id] = a.slice(-200);
    return { copies: [...this.copies.values()].filter((c) => c.state === 'open' || c.state === 'close_failed').map(({ closing, busy, ...c }) => c), loss, streak, recent, done };
  }
  importState(s) {
    if (!s || typeof s !== 'object') return 0;
    let n = 0;
    for (const c of Array.isArray(s.copies) ? s.copies : []) {
      if (!c || !Number.isInteger(c.follower) || !Number.isInteger(c.master) || typeof c.key !== 'string' || c.followerPosition === undefined || c.masterPosition === undefined) continue;
      if (!['live', 'demo'].includes(c.account) || !(num(c.volume) > 0) || !(num(c.symbolId) > 0)) continue;
      this.copies.set(c.key, { ...c, platform: 'ctrader', state: 'open', failures: 0, closing: false, busy: false }); n++;
    }
    for (const [k, l] of Object.entries(s.loss || {})) if (l && l.day === dayOf(this.now()) && num(l.spent) !== null && num(l.spent) >= 0) this.loss.set(Number(k), { day: l.day, spent: num(l.spent), net: num(l.net) ?? 0, placed: Math.max(0, Math.floor(num(l.placed) || 0)) });
    for (const [k, st] of Object.entries(s.streak || {})) if (st && num(st.losses) >= 0 && num(st.until) >= 0) this.streak.set(Number(k), { losses: Math.floor(num(st.losses)), until: num(st.until) });
    for (const [k, a] of Object.entries(s.recent || {})) if (Array.isArray(a)) this.recent.set(Number(k), a.slice(0, 20).filter((e) => e && typeof e === 'object'));
    for (const [k, a] of Object.entries(s.done || {})) if (Array.isArray(a)) this.done.set(Number(k), a.slice(-200).filter((x) => x && typeof x.pos === 'string' && Number.isInteger(x.master)).map((x) => ({ pos: x.pos, master: x.master, symbol: String(x.symbol || ''), at: num(x.at) || 0 })));
    return n;
  }
}
