// TRAIL GUARDS: a trailing stop loss and a trailing take profit on an open cTrader position, both in PERCENT, watched by the server every few seconds.
// They keep working with the app closed (the guard lives in the store, the cTrader session is kept alive by the watching).
//
//  peak     the best price the trade has seen since the guard was set (a buy: the highest bid, a sell: the lowest ask), checked on every pass.
//  TSL x%   trailing stop loss. The stop is kept x% behind the peak: stop = peak * (1 -/+ x%). It only ever moves the trade's way, never loosens, and never replaces a tighter stop you already have.
//           The stop is a normal cTrader stop loss, so it also protects the trade if this server is down for a while. (Passes can miss a spike between two checks: the peak is sampled, not every tick.)
//  TTP x%   trailing take profit. Armed once the trade is x% in profit from its entry (measured at the peak). From then on, when the price falls x% back from the peak, the trade is closed at market.
//           x is the only number: it does not depend on the TP line, and the normal TP and a TTP work independently of each other (whichever is reached first ends the trade).
//           Because it only arms after x% of profit and closes after x% of give-back, it always closes at or above the entry (before spread / commission).
//
// decide() is pure (tested without a network); TrailGuard runs it for every guard: one watch per person + environment + account per pass, one amend or close per guard that needs it.
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

// g: { tsl, ttp, peak } (percent, percent, price); p: { side, entry, sl, price, digits }.  Returns { peak, action: null | 'sl' | 'close', sl?, why? }
export function decide(g, p) {
  const dir = p.side === 'BUY' ? 1 : p.side === 'SELL' ? -1 : 0, price = num(p.price), entry = num(p.entry);
  if (!dir || !(price > 0) || !(entry > 0)) return { peak: num(g.peak) || 0, action: null };
  const had = num(g.peak) > 0 ? Number(g.peak) : price;
  const peak = dir > 0 ? Math.max(had, price) : Math.min(had, price);
  if (g.ttp > 0) {
    const armed = dir * (peak - entry) / entry * 100 >= g.ttp, back = dir * (peak - price) / peak * 100;
    if (armed && back >= g.ttp) return { peak, action: 'close', why: `trailing take profit ${g.ttp}%: price gave back ${back.toFixed(2)}% from its best (${peak})` };
  }
  if (g.tsl > 0) {
    const d = Number.isInteger(p.digits) ? p.digits : 5, tick = 10 ** -d, want = Number((peak * (1 - dir * g.tsl / 100)).toFixed(d));
    const tighter = !(p.sl > 0) || dir * (want - p.sl) >= tick - 1e-12;                 // only ever tighten
    const valid = dir * (price - want) > 0;                                          // on the losing side of the price that closes the trade, or cTrader refuses it
    if (tighter && valid) return { peak, action: 'sl', sl: want, why: `trailing stop loss ${g.tsl}% behind the best price (${peak})` };
  }
  return { peak, action: null };
}

export class TrailGuard {
  // store: Store (trail_guards), desk: CTraderDesk (watch / amend / close), notify(tgId, text): optional direct message to the person
  constructor({ store, desk, log = console, intervalMs = 3000, notify = null } = {}) {
    Object.assign(this, { store, desk, log, intervalMs, notify });
    this.timer = null; this.busy = false; this.warned = new Map();
  }
  start() { if (this.timer) return; this.timer = setInterval(() => { this.tick().catch((e) => this.log.warn('trail guards:', e.message)); }, this.intervalMs); this.timer.unref?.(); }
  stop() { clearInterval(this.timer); this.timer = null; }
  #warn(key, msg) { const t = Date.now(); if (t - (this.warned.get(key) || 0) > 60000) { this.warned.set(key, t); this.log.warn('trail guards:', msg); } }
  async tick() {
    if (this.busy || !this.desk || !this.desk.enabled) return; this.busy = true;
    try {
      const groups = new Map();
      for (const g of this.store.guardsAll()) { const k = `${g.tg_id}|${g.env}|${g.acct}`; (groups.get(k) || groups.set(k, []).get(k)).push(g); }
      for (const [k, guards] of groups) await this.#run(k, guards);
    } finally { this.busy = false; }
  }
  async #run(k, guards) {
    const { tg_id: tg, env, acct } = guards[0];
    let pos; try { pos = await this.desk.watch(tg, env, acct); } catch (e) { return this.#warn('w' + k, `cannot watch ${env} account of ${tg}: ${e.message}`); }
    const byId = new Map(pos.map((p) => [p.id, p]));
    for (const g of guards) {
      const p = byId.get(String(g.position_id));
      if (!p) { this.store.guardDelete(g.id); continue; }                           // the trade is closed (stop, target, by hand): its guard is done
      if (!(p.price > 0)) continue;                                                // no live price right now (market closed)
      const d = decide(g, p);
      if (d.peak !== g.peak) { this.store.guardPeak(g.id, d.peak); g.peak = d.peak; }
      if (d.action === 'sl') {
        try { await this.desk.amend(tg, env, acct, { positionId: p.id, sl: d.sl }, { quiet: true }); }
        catch (e) { this.#warn('a' + g.id, `could not move the stop of ${p.symbol} ${p.side} to ${d.sl}: ${e.message}`); }
      } else if (d.action === 'close') {
        try {
          const r = await this.desk.close(tg, env, acct, { positionId: p.id }, { quiet: true });
          this.store.guardDelete(g.id);
          this.log.info(`trail guards: closed ${p.symbol} ${p.side} for ${tg} (${d.why})`);
          if (this.notify) { try { await this.notify(tg, `Trailing take profit: ${p.symbol} ${p.side} closed. ${r && r.message ? r.message : ''}\n${d.why}`); } catch { /* the message is a courtesy */ } }
        } catch (e) { this.#warn('c' + g.id, `could not close ${p.symbol} ${p.side}: ${e.message}`); }
      }
    }
  }
}
