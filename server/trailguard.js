// TRAIL GUARDS: a trailing stop loss and a trailing take profit on an open cTrader position, watched by the server every few seconds.
// They keep working with the app closed (the guard lives in the store, the cTrader session is kept alive by the watching).
//
// Each one has two numbers: a PROFIT TRIGGER in money and a PERCENT.
//   trigger  (tslAt / ttpAt)  the trade must be that much in profit (account money, from cTrader's own profit figure) before the trailing starts. Once reached it stays on, even if the profit falls back.
//                              A trailing stop loss may have trigger 0 = it trails from the start. A trailing take profit always needs a trigger.
//   percent  (tsl / ttp)      once on, how closely it trails the best price: x% behind it. The best price starts as the price at the moment the trigger is reached (the "current price"), then follows the trade.
//  TSL      once on, the stop is kept x% behind the best price: stop = best * (1 -/+ x%). It only ever tightens and never replaces a tighter stop you already have.
//           The stop is a normal cTrader stop loss, so it also protects the trade if this server is down for a while. (Passes can miss a spike between two checks: the best price is sampled, not every tick.)
//  TTP      once on, when the price falls x% back from the best price, the trade is closed at market (a take profit that follows the price up). The normal TP is independent: whichever is reached first ends the trade.
//           Note: if x% is larger than the profit already made, the close can land below the entry; choose a trigger big enough for the percentage you use.
//
// decide() is pure (tested without a network); TrailGuard runs it for every guard: one watch per person + environment + account per pass, one amend or close per guard that needs it.
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

// g: guard row { tsl, tsl_at, tsl_on, tsl_peak, ttp, ttp_at, ttp_on, ttp_peak }; p: { side, entry, sl, price, digits, pnl }.
// Returns { state: { tsl_on, tsl_peak, ttp_on, ttp_peak }, action: null | 'sl' | 'close', sl?, why? }
export function decide(g, p) {
  const dir = p.side === 'BUY' ? 1 : p.side === 'SELL' ? -1 : 0, price = num(p.price), pnl = num(p.pnl);
  const state = { tsl_on: g.tsl_on ? 1 : 0, tsl_peak: num(g.tsl_peak) || 0, ttp_on: g.ttp_on ? 1 : 0, ttp_peak: num(g.ttp_peak) || 0 };
  if (!dir || !(price > 0)) return { state, action: null };
  const follow = (on, peak) => (on ? (peak > 0 ? (dir > 0 ? Math.max(peak, price) : Math.min(peak, price)) : price) : 0);
  const reached = (pct, at, on) => on || (pct > 0 && (at > 0 ? pnl !== null && pnl >= at : true));          // the trigger (no trigger = on from the start)
  if (g.ttp > 0) { state.ttp_on = reached(g.ttp, g.ttp_at > 0 ? g.ttp_at : Infinity, state.ttp_on) ? 1 : 0; state.ttp_peak = follow(state.ttp_on, state.ttp_peak); }
  if (g.tsl > 0) { state.tsl_on = reached(g.tsl, g.tsl_at, state.tsl_on) ? 1 : 0; state.tsl_peak = follow(state.tsl_on, state.tsl_peak); }
  if (state.ttp_on) {
    const best = state.ttp_peak, back = dir * (best - price) / best * 100;
    if (back >= g.ttp) return { state, action: 'close', why: `trailing take profit: price fell ${back.toFixed(2)}% from its best (${best}), trailing ${g.ttp}% once the profit reached ${g.ttp_at}` };
  }
  if (state.tsl_on) {
    const d = Number.isInteger(p.digits) ? p.digits : 5, tick = 10 ** -d, want = Number((state.tsl_peak * (1 - dir * g.tsl / 100)).toFixed(d));
    const tighter = !(p.sl > 0) || dir * (want - p.sl) >= tick - 1e-12;                 // only ever tighten
    const valid = dir * (price - want) > 0;                                          // on the losing side of the price that closes the trade, or cTrader refuses it
    if (tighter && valid) return { state, action: 'sl', sl: want, why: `trailing stop loss ${g.tsl}% behind the best price (${state.tsl_peak})` };
  }
  return { state, action: null };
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
      if (d.state.tsl_on !== (g.tsl_on ? 1 : 0) || d.state.tsl_peak !== g.tsl_peak || d.state.ttp_on !== (g.ttp_on ? 1 : 0) || d.state.ttp_peak !== g.ttp_peak) { this.store.guardState(g.id, d.state); Object.assign(g, d.state); }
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
