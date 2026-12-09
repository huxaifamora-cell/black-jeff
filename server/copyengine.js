// Copy trading engine. Watches each master's Deriv account (the all-contracts and transaction streams), and when the master opens a multiplier it
// either places the same contract on each automatic follower's account or makes a 60 second offer for each manual follower. When the master closes,
// the copies are closed. Safety, in order: COPY_ENGINE (off / demo / live) is the owner's switch; live copies need mode "live" AND a live master feed;
// each follow has a max number of open copies; trades already open when we start watching are never copied.
// Learned from the demo tests: a new contract cannot be sold for about a second (retry), valid multipliers differ per symbol (copy the master's),
// stop loss comes back as a negative amount, and a contract is sold when a `sell` transaction or an update with is_sold arrives.
import { randomBytes } from 'node:crypto';
import { WsSession } from './derivws.js';
import { symbolAllowed } from './copysocial.js';
import { CopyLedger } from './copyledger.js';

const OFFER_MS = 60_000, TICK_MS = 15_000, PING_MS = 25_000, REPLAY_MS = 2500, MAX_CLOSE_TRIES = 10;
const num = (v) => { const n = Number(v); return v !== null && v !== '' && v !== undefined && Number.isFinite(n) ? n : null; };
const r2 = (n) => Math.round(n * 100) / 100;
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const errText = (r) => (r && r.error ? `${r.error.code || ''} ${r.error.message || ''}`.trim().slice(0, 160) : '');
const SUPPORTED = ['MULTUP', 'MULTDOWN'];

export class CopyEngine {
  constructor({ social, link, mode = 'off', WS = globalThis.WebSocket, notify = async () => {}, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console, ledger = null } = {}) {
    Object.assign(this, { social, link, mode: ['demo', 'live'].includes(mode) ? mode : 'off', WS, notify, now, sleep, log });
    this.ledger = ledger || social.ledger || new CopyLedger({ now });
    this.errors = [];            // the last problems, for the admin page
    this.watchers = new Map();   // master id -> { ses, connectedAt, replayUntil, open:Set, seen:Set, closed:Set, retryAt, pingT }
    this.copies = new Map();     // "master:contract:follower" -> copy (open and close_failed ones are saved)
    this.offers = new Map();     // offer id -> offer (in memory only: they last 60 seconds)
    this.loss = new Map();       // follower id -> { day, spent }
    this.recent = new Map();     // follower id -> last 20 results
    this.placing = new Map();    // follower id -> promises of copies being placed right now (see #fanOut)
    this.onChange = null; this.timer = null; this.syncing = false;
  }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break trading */ } }
  // kind: opened | closed | skipped | errors | notes | master. A person can mute any kind (Copy, Me, Notifications).
  #say(id, text, kind = 'opened') { const h = this.social.hears || this.social.wants; if (h && !h.call(this.social, id, kind)) return; Promise.resolve().then(() => this.notify(id, text, kind)).catch(() => {}); }

  start() { if (this.timer || this.mode === 'off') return; this.timer = setInterval(() => this.sync().catch(() => {}), TICK_MS); this.timer.unref?.(); this.sync().catch(() => {}); }
  stop() { clearInterval(this.timer); this.timer = null; for (const m of [...this.watchers.keys()]) this.#unwatch(m); }

  // ---- watching masters
  async sync() {
    if (this.syncing) return; this.syncing = true;
    try {
      if (this.mode === 'off') { for (const m of [...this.watchers.keys()]) this.#unwatch(m); return; }
      const want = new Set(this.social.activeMasters('deriv').filter((m) => this.link.status(m).linked));   // Options masters only: cTrader masters have their own engine
      for (const c of this.copies.values()) {                                  // a master with open copies is watched until they are closed
        if (c.state !== 'open' && c.state !== 'close_failed') continue;
        if (this.link.status(c.master).linked) want.add(c.master);
        else if (!c.orphaned) { c.orphaned = true; this.#say(c.follower, `You are copying a trade whose master can no longer be watched. Your copy stays open with its limits. Close it in the Copy tab (Activity) or in Deriv when you want.`, 'errors'); }
      }
      for (const m of [...this.watchers.keys()]) if (!want.has(m)) this.#unwatch(m);
      for (const m of want) {
        let w = this.watchers.get(m);
        if (w && w.feed && w.feed !== this.social.feedOf(m)) { this.#unwatch(m); w = null; }      // the master switched between demo and live: watch the other account
        if (!w) { w = { ses: null, feed: null, connectedAt: 0, replayUntil: 0, open: new Set(), seen: new Set(), closed: new Set(), retryAt: 0, pingT: null, connecting: false }; this.watchers.set(m, w); }
        if ((!w.ses || w.ses.closed) && !w.connecting && this.now() >= w.retryAt) await this.#connect(m);
      }
      for (const c of [...this.copies.values()]) if (c.state === 'close_failed' && c.failures < MAX_CLOSE_TRIES) this.#closeCopy(c);   // keep trying to close
      const t = this.now();
      for (const [id, o] of this.offers) if (o.expiresAt + 600_000 < t) this.offers.delete(id);
    } finally { this.syncing = false; }
  }
  #unwatch(m) { const w = this.watchers.get(m); if (!w) return; clearInterval(w.pingT); try { w.ses && w.ses.close(); } catch { /* closed */ } this.watchers.delete(m); }

  async #connect(m) {
    const w = this.watchers.get(m); w.connecting = true;
    try {
      const feed = this.social.feedOf(m);
      const o = await this.link.otpUrl(m, feed === 'live' ? 'live' : 'demo');
      if (!o.ok) { w.retryAt = this.now() + 60_000; this.log.warn?.('copy watch: no connection for master', m, o.error); return; }
      const ses = new WsSession(this.WS, o.url, { onEvent: (d) => this.#onEvent(m, d) });
      await ses.connect();
      w.ses = ses; w.feed = feed; w.connectedAt = this.now(); w.replayUntil = w.connectedAt + REPLAY_MS; w.open = new Set(); w.seen = new Set();
      for (const payload of [{ transaction: 1, subscribe: 1 }, { proposal_open_contract: 1, subscribe: 1 }]) {
        try { this.#onEvent(m, await ses.ask(payload, 4000)); } catch (e) { if (e.message !== 'no answer in time') throw e; }     // silent while nothing is open: normal
      }
      clearInterval(w.pingT); w.pingT = setInterval(() => ses.ask({ ping: 1 }, 5000).catch(() => {}), PING_MS); w.pingT.unref?.();
      const t = setTimeout(() => this.reconcile(m), REPLAY_MS + 500); t.unref?.();
    } catch (e) { w.retryAt = this.now() + 30_000; this.log.warn?.('copy watch: connect failed for master', m, e.message); }
    finally { w.connecting = false; }
  }

  // After a (re)connect the open contracts have been replayed. A copy whose master contract is no longer open was closed while we were not looking.
  reconcile(m) {
    const w = this.watchers.get(m); if (!w || !w.ses || w.ses.closed) return;
    for (const c of this.copies.values()) if (c.master === m && c.state === 'open' && !w.open.has(c.masterContract)) this.#masterClosed(m, c.masterContract);
  }

  #onEvent(m, d) {
    if (!d) return;
    if (d.msg_type === 'proposal_open_contract' && d.proposal_open_contract && d.proposal_open_contract.contract_id) return this.#onContract(m, d.proposal_open_contract);
    if (d.msg_type === 'transaction' && d.transaction && d.transaction.action === 'sell' && d.transaction.contract_id) {
      const tr = this.ledger.tradeOf(m, d.transaction.contract_id), got = num(d.transaction.amount);
      return this.#masterClosed(m, d.transaction.contract_id, tr && tr.base !== null && got !== null ? r2(got - tr.base) : null);
    }
  }
  #onContract(m, c) {
    const w = this.watchers.get(m); if (!w) return;
    const id = c.contract_id;
    if (c.is_sold === 1 || (c.status && c.status !== 'open')) { w.open.delete(id); return this.#masterClosed(m, id, num(c.profit)); }
    w.open.add(id);
    if (w.seen.has(id)) return;
    w.seen.add(id); if (w.seen.size > 500) w.seen.delete(w.seen.values().next().value);
    if (this.now() < w.replayUntil) return;                                    // already open when we started watching: never copied
    if (!SUPPORTED.includes(c.contract_type)) return;
    c._seenAt = this.now();
    this.#fanOut(m, c).catch((e) => this.log.warn?.('copy fan-out failed:', e.message));
  }
  #masterClosed(m, id, profit = null) {
    const w = this.watchers.get(m);
    this.ledger.masterClosed(m, id, { profit, final: true });
    if (w) { w.closed.add(id); w.open.delete(id); if (w.closed.size > 500) w.closed.delete(w.closed.values().next().value); }
    for (const o of this.offers.values()) if (o.master === m && o.masterContract === id && o.state === 'pending') o.state = 'expired';
    for (const c of [...this.copies.values()]) if (c.master === m && c.masterContract === id && (c.state === 'open' || c.state === 'close_failed')) this.#closeCopy(c);
  }

  // ---- a master opened a trade
  // A person can be a master and a follower at once. The copies this engine places on their account show up in their own contract stream, and must never be copied
  // on to their followers (or two people following each other would bounce one trade back and forth). A copy's contract can be seen before its purchase is recorded,
  // so first wait for any copy still being placed on this person's account, then skip the contract if it is one of ours.
  #isCopyContract(person, contractId) { for (const c of this.copies.values()) if (c.follower === person && c.contractId === contractId) return true; return false; }
  async #fanOut(m, c) {
    await Promise.all(this.placing.get(m) || []);
    if (this.#isCopyContract(m, c.contract_id)) return;
    const feed = this.social.feedOf(m);
    this.ledger.masterOpened(m, { id: c.contract_id, symbol: c.underlying_symbol, side: c.contract_type === 'MULTUP' ? 'UP' : 'DOWN', size: num(c.buy_price), base: num(c.buy_price), platform: 'deriv', at: this.now() });
    for (const t of this.social.copyTargets(m)) {
      const why = this.#blocked(t, feed) || this.#filtered(t, c);
      if (why) { this.#record(t.follower, { state: 'skipped', reason: why, symbol: c.underlying_symbol, type: c.contract_type, master: m }); continue; }
      if (t.mode === 'auto') this.#place(m, c, t, 'auto').catch(() => {}); else this.#offer(m, c, t);
    }
  }
  #filtered(t, c) {
    if (!symbolAllowed(t, c.underlying_symbol)) return t.symbolMode === 'only' ? `${c.underlying_symbol} is not in your list of symbols to copy.` : `${c.underlying_symbol} is in your list of symbols to skip.`;
    if (t.skipAbove > 0 && num(c.buy_price) > t.skipAbove) return `This trade (stake ${c.buy_price} USD) is bigger than your limit of ${t.skipAbove} USD.`;
    return null;
  }
  #blocked(t, feed) {
    if (this.mode === 'off') return 'Copying is switched off on this server.';
    if (!this.link.status(t.follower).linked) return 'Your Deriv account is not linked.';
    if (t.account === 'live' && this.mode !== 'live') return 'Live copying is not switched on yet. Use your demo account.';
    if (t.account === 'live' && feed !== 'live') return 'This master is sharing demo trades, which are not copied to a live account.';
    return null;
  }
  #risk(t) {
    if ([...this.copies.values()].filter((c) => c.follower === t.follower && (c.state === 'open' || c.state === 'opening' || c.state === 'close_failed')).length >= t.maxOpen) return `You already have ${t.maxOpen} copied trade(s) open (your limit).`;
    return null;
  }
  #record(follower, e) {
    const a = this.recent.get(follower) || []; a.unshift({ at: this.now(), ...e }); this.recent.set(follower, a.slice(0, 20));
    if (e.state === 'failed') { this.errors.unshift({ at: this.now(), follower, master: e.master, symbol: e.symbol, reason: e.reason }); this.errors.length = Math.min(this.errors.length, 30); }
    if (e.state === 'skipped') this.#say(follower, `Skipped ${this.social.nameOf(e.master)}'s ${e.symbol || 'trade'}: ${e.reason}`, 'skipped');
    this.#changed();
  }

  #offer(m, c, t) {
    const why = this.#risk(t);
    if (why) return this.#record(t.follower, { state: 'skipped', reason: why, symbol: c.underlying_symbol, type: c.contract_type, master: m });
    const id = randomBytes(6).toString('hex');
    this.offers.set(id, { id, follower: t.follower, master: m, masterContract: c.contract_id, state: 'pending', createdAt: this.now(), expiresAt: this.now() + OFFER_MS,
      contract: { contract_id: c.contract_id, contract_type: c.contract_type, multiplier: c.multiplier, underlying_symbol: c.underlying_symbol, buy_price: c.buy_price, currency: c.currency, limit_order: c.limit_order } });
    this.#say(t.follower, `${this.social.nameOf(m)} opened ${c.contract_type === 'MULTUP' ? 'UP' : 'DOWN'} on ${c.underlying_symbol} (x${c.multiplier}). Open the Copy tab to copy it or skip. The offer ends in 60 seconds.`);
  }
  async acceptOffer(follower, id) {
    const o = this.offers.get(id);
    if (!o || o.follower !== follower) return { ok: false, reason: 'That offer is not available.' };
    if (o.state !== 'pending') return { ok: false, reason: o.state === 'expired' ? 'That offer has ended.' : 'That offer was already handled.' };
    if (this.now() > o.expiresAt) { o.state = 'expired'; return { ok: false, reason: 'That offer has ended.' }; }
    const w = this.watchers.get(o.master);
    if (!w || !w.open.has(o.masterContract)) { o.state = 'expired'; return { ok: false, reason: 'The master already closed this trade.' }; }
    const t = this.social.copyTargets(o.master).find((x) => x.follower === follower);
    if (!t) { o.state = 'expired'; return { ok: false, reason: 'You no longer follow this master.' }; }
    const why = this.#blocked(t, this.social.feedOf(o.master)); if (why) return { ok: false, reason: why };
    o.state = 'accepted';
    return this.#place(o.master, o.contract, t, 'manual');
  }
  skipOffer(follower, id) {
    const o = this.offers.get(id);
    if (!o || o.follower !== follower || o.state !== 'pending') return false;
    o.state = 'skipped'; return true;
  }

  // ---- placing a copy on the follower's account
  async #place(m, c, t, via) {
    const key = `${m}:${c.contract_id}:${t.follower}`;
    if (this.copies.has(key)) return { ok: false, reason: 'Already copied.' };
    const why = this.#risk(t);
    if (why) { this.#record(t.follower, { state: 'skipped', reason: why, symbol: c.underlying_symbol, type: c.contract_type, master: m }); return { ok: false, reason: why }; }
    const type = t.reverse ? (c.contract_type === 'MULTUP' ? 'MULTDOWN' : 'MULTUP') : c.contract_type, lagMs = via === 'auto' && c._seenAt ? Math.max(0, this.now() - c._seenAt) : null;
    const copy = { key, follower: t.follower, master: m, masterContract: c.contract_id, account: t.account, symbol: c.underlying_symbol, type, reversed: !!t.reverse, lagMs, multiplier: c.multiplier,
      stake: t.stake, state: 'opening', openedAt: this.now(), via, failures: 0 };
    this.copies.set(key, copy);                                                // reserved at once so a repeat cannot double copy
    let release; const gate = new Promise((r) => { release = r; });             // anything this person does as a master waits for this copy to be recorded
    this.placing.set(t.follower, [...(this.placing.get(t.follower) || []), gate]);
    const open = () => { release(); const left = (this.placing.get(t.follower) || []).filter((x) => x !== gate); left.length ? this.placing.set(t.follower, left) : this.placing.delete(t.follower); };   // only AFTER the contract id is recorded
    let r;
    try { r = await this.#buy(t, c); } catch (e) { r = { ok: false, reason: e.message }; }
    if (!r.ok) {
      this.copies.delete(key); open();
      this.#record(t.follower, { state: 'failed', reason: r.reason, symbol: c.underlying_symbol, type: c.contract_type, master: m });
      this.#say(t.follower, `Could not copy ${this.social.nameOf(m)}'s trade on ${c.underlying_symbol}: ${r.reason}`, 'errors');
      return { ok: false, reason: r.reason };
    }
    Object.assign(copy, { state: 'open', contractId: r.contractId, buyPrice: r.buyPrice, noLimits: r.noLimits });
    open();
    this.#changed();
    this.ledger.copyPlaced(m, c.contract_id, t.follower, { stake: t.stake, lagMs });
    this.#say(t.follower, `Copied ${this.social.nameOf(m)}: ${c.contract_type === 'MULTUP' ? 'UP' : 'DOWN'} ${c.underlying_symbol} x${c.multiplier}, stake ${t.stake} (${t.account}).${r.noLimits ? ' Deriv did not accept take profit and stop loss for this stake, so it only has the automatic stop-out.' : ''}`);
    const w = this.watchers.get(m);
    if (w && w.closed.has(c.contract_id)) this.#closeCopy(copy);                // the master closed while we were buying
    return { ok: true, copy: this.#pub(copy) };
  }
  async #buy(t, c) {
    const o = await this.link.otpUrl(t.follower, t.account === 'live' ? 'live' : 'demo');
    if (!o.ok) return { ok: false, reason: o.error };
    const ses = new WsSession(this.WS, o.url);
    try {
      await ses.connect();
      const stake = t.stake, mstake = num(c.buy_price) || stake, f = stake / mstake, lo = c.limit_order || {};
      const tp = num(lo.take_profit && lo.take_profit.order_amount), sl = num(lo.stop_loss && lo.stop_loss.order_amount);
      const limits = {}, type = t.reverse ? (c.contract_type === 'MULTUP' ? 'MULTDOWN' : 'MULTUP') : c.contract_type;
      if (!t.reverse && tp && tp > 0) limits.take_profit = Math.max(0.1, r2(tp * f));          // scaled to the follower's stake
      if (!t.reverse && sl) limits.stop_loss = Math.min(stake, Math.max(0.1, r2(Math.abs(sl) * f)));   // Deriv reports it negative, asks for it positive
      const base = { proposal: 1, amount: stake, basis: 'stake', contract_type: type, currency: c.currency || 'USD', multiplier: c.multiplier, underlying_symbol: c.underlying_symbol };
      let r = await ses.ask(Object.keys(limits).length ? { ...base, limit_order: limits } : base), noLimits = false;
      if (!r.proposal && Object.keys(limits).length) { r = await ses.ask(base); noLimits = true; }
      if (!r.proposal) return { ok: false, reason: errText(r) || 'Deriv gave no price.' };
      const ask = num(r.proposal.ask_price);
      if (!(ask > 0 && ask <= stake * 1.1 + 0.05)) return { ok: false, reason: `The price (${r.proposal.ask_price}) is not close to your stake, so nothing was bought.` };
      const b = await ses.ask({ buy: r.proposal.id, price: r.proposal.ask_price });
      if (!(b.buy && b.buy.contract_id)) return { ok: false, reason: errText(b) || 'Deriv refused the buy.' };
      return { ok: true, contractId: b.buy.contract_id, buyPrice: num(b.buy.buy_price) ?? ask, noLimits };
    } catch (e) { return { ok: false, reason: e.message }; }
    finally { ses.close(); }
  }

  // ---- closing a copy (the master closed, or the follower asked)
  async #closeCopy(copy) {
    if (copy.closing || copy.state === 'closed') return; copy.closing = true;
    let ses = null;
    try {
      const o = await this.link.otpUrl(copy.follower, copy.account === 'live' ? 'live' : 'demo');
      if (!o.ok) throw new Error(o.error);
      ses = new WsSession(this.WS, o.url); await ses.connect();
      for (let i = 0; i < 6; i++) {
        const r = await ses.ask({ sell: copy.contractId, price: 0 });
        if (r.sell) return this.#finish(copy, num(r.sell.sold_for) - copy.buyPrice);
        const p = await ses.ask({ proposal_open_contract: 1, contract_id: copy.contractId });   // maybe its own stop loss or take profit closed it already
        const pc = p.proposal_open_contract;
        if (pc && pc.is_sold === 1) return this.#finish(copy, num(pc.profit) ?? (num(pc.sell_price) - copy.buyPrice));
        await this.sleep(1500);                                                // a new contract cannot be sold for about a second
      }
      throw new Error('Deriv would not close it yet');
    } catch (e) {
      copy.state = 'close_failed'; copy.failures++;
      if (copy.failures === MAX_CLOSE_TRIES) this.#say(copy.follower, `Could not close your copied ${copy.symbol} trade automatically. Please close it in Deriv.`, 'errors');
      this.#changed();
    } finally { copy.closing = false; try { ses && ses.close(); } catch { /* closed */ } }
  }
  #finish(copy, profit) {
    const p = Number.isFinite(profit) ? r2(profit) : null;
    copy.state = 'closed'; copy.profit = p; copy.closedAt = this.now();
    this.copies.delete(copy.key);
    if (p !== null && p < 0) {
      const day = dayOf(this.now()), l = this.loss.get(copy.follower);
      this.loss.set(copy.follower, l && l.day === day ? { day, spent: r2(l.spent - p) } : { day, spent: r2(-p) });
    }
    this.#record(copy.follower, { state: 'closed', symbol: copy.symbol, type: copy.type, master: copy.master, profit: p, stake: copy.stake, account: copy.account, lagMs: copy.lagMs ?? null });
    this.#say(copy.follower, `Closed your copy on ${copy.symbol}: ${p === null ? 'result unknown' : (p >= 0 ? '+' : '') + p + ' USD'}.`, 'closed');
    this.ledger.copyClosed(copy.follower, copy.master, { profit: p, account: copy.account });
    this.#totalStop(copy.follower, copy.master);
    this.#changed();
  }
  #totalStop(follower, m) {
    const fo = this.social.followOf ? this.social.followOf(follower, m) : null;
    if (!fo || !(fo.stopTotal > 0) || fo.paused) return;
    const net = this.ledger.net(follower, m);
    if (net > -fo.stopTotal) return;
    this.social.pause(follower, m, true);
    this.#say(follower, `Paused copying ${this.social.nameOf(m)}: your net result with them is ${net} USD, which reached your stop of ${fo.stopTotal} USD. Open the Copy tab (Following) and resume when you are ready.`, 'errors');
  }
  async closeAll(follower, { pause = false } = {}) {
    for (const o of this.offers.values()) if (o.follower === follower && o.state === 'pending') o.state = 'skipped';
    const open = [...this.copies.values()].filter((c) => c.follower === follower && (c.state === 'open' || c.state === 'close_failed'));
    await Promise.all(open.map((c) => this.#closeCopy(c)));
    if (pause) this.social.pause(follower, null, true);
    const left = open.filter((c) => c.state !== 'closed').length;
    return { ok: true, closed: open.length - left, failed: left };
  }
  copiersOf(m, id) { return [...this.copies.values()].filter((c) => c.master === m && String(c.masterContract) === String(id) && (c.state === 'open' || c.state === 'close_failed')).map((c) => c.follower); }
  preview() { return { known: false, text: 'Options copies use the stake you set, whatever size the master traded.' }; }
  adminView() {
    const t = this.now();
    return { mode: this.mode, watchers: [...this.watchers].map(([id, w]) => ({ master: id, name: this.social.nameOf(id), connected: !!(w.ses && !w.ses.closed), open: w.open.size, feed: w.feed })),
      open: [...this.copies.values()].filter((c) => c.state === 'open' || c.state === 'close_failed').map((c) => ({ follower: c.follower, followerName: this.social.nameOf(c.follower), master: c.master, masterName: this.social.nameOf(c.master), symbol: c.symbol, account: c.account, state: c.state, ageSec: Math.round((t - c.openedAt) / 1000), lagMs: c.lagMs ?? null })),
      pendingOffers: [...this.offers.values()].filter((o) => o.state === 'pending' && o.expiresAt > t).length, errors: this.errors.slice(0, 10) };
  }
  async closeNow(follower, key) {
    const c = this.copies.get(key);
    if (!c || c.follower !== follower) return { ok: false, reason: 'That trade is not available.' };
    if (c.state !== 'open' && c.state !== 'close_failed') return { ok: false, reason: 'That trade is not open.' };
    await this.#closeCopy(c);
    return c.state === 'closed' ? { ok: true } : { ok: false, reason: 'Deriv would not close it yet. Try again in a moment.' };
  }

  // ---- what the app shows
  #pub(c) { return { reversed: !!c.reversed, lagMs: c.lagMs ?? null, note: (this.ledger.tradeOf(c.master, c.masterContract) || {}).note || '', key: c.key, master: c.master, masterName: this.social.nameOf(c.master), symbol: c.symbol, type: c.type, multiplier: c.multiplier, stake: c.stake, account: c.account, state: c.state, openedAt: c.openedAt }; }
  view(follower) {
    const t = this.now(), l = this.loss.get(follower);
    return {
      mode: this.mode,
      offers: [...this.offers.values()].filter((o) => o.follower === follower && o.state === 'pending' && o.expiresAt > t).map((o) => ({ id: o.id, master: o.master, masterName: this.social.nameOf(o.master),
        symbol: o.contract.underlying_symbol, type: o.contract.contract_type, multiplier: o.contract.multiplier, secondsLeft: Math.max(0, Math.ceil((o.expiresAt - t) / 1000)) })),
      open: [...this.copies.values()].filter((c) => c.follower === follower && c.state !== 'closed').map((c) => this.#pub(c)),
      recent: (this.recent.get(follower) || []).slice(0, 10).map((e) => ({ ...e, masterName: this.social.nameOf(e.master) })),
      lostToday: l && l.day === dayOf(t) ? l.spent : 0,
    };
  }

  // ---- saving (Telegram backup): open copies, today's losses, recent results
  exportState() {
    const loss = {}; for (const [id, l] of this.loss) if (l.day === dayOf(this.now())) loss[id] = l;
    const recent = {}; for (const [id, a] of this.recent) recent[id] = a.slice(0, 20);
    return { copies: [...this.copies.values()].filter((c) => c.state === 'open' || c.state === 'close_failed').map(({ closing, ...c }) => c), loss, recent };
  }
  importState(s) {
    if (!s || typeof s !== 'object') return 0;
    let n = 0;
    for (const c of Array.isArray(s.copies) ? s.copies : []) {
      if (!c || !Number.isInteger(c.follower) || !Number.isInteger(c.master) || !c.contractId || !c.masterContract || typeof c.key !== 'string') continue;
      if (!['live', 'demo'].includes(c.account) || num(c.buyPrice) === null || num(c.buyPrice) < 0) continue;
      this.copies.set(c.key, { ...c, state: 'open', failures: 0, closing: false }); n++;
    }
    for (const [k, l] of Object.entries(s.loss || {})) if (l && l.day === dayOf(this.now()) && num(l.spent) !== null && num(l.spent) >= 0) this.loss.set(Number(k), { day: l.day, spent: num(l.spent) });
    for (const [k, a] of Object.entries(s.recent || {})) if (Array.isArray(a)) this.recent.set(Number(k), a.slice(0, 20).filter((e) => e && typeof e === 'object'));
    return n;
  }
}
