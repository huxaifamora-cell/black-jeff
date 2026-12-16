// Chooses the price source of each symbol: Deriv for most, cTrader for the ids in CTRADER_DEFAULT (symbols.js).
// It has the same face as the Deriv client (candles / subscribeCandles / symbolCodes / close), so Service and SmcFeed use it in place of `deriv`
// and every SORK / SMC rule stays exactly as it was. A symbol code says where its prices come from: "ct:<symbolId>" = cTrader, anything else = Deriv.
import { SYMBOLS, norm } from './symbols.js';
import { isCtCode } from './ctraderdata.js';

export class PriceSource {
  // ct: a CTraderData (or null when cTrader is not set up), ids: symbol ids that take their prices from cTrader.
  constructor({ deriv, ct = null, ids = [], log = console, retryMs = 60000 } = {}) {
    Object.assign(this, { deriv, ct, ids: new Set(ids), log, retryMs });
    this.base = null;          // last { normalised name: Deriv code }
    this.pending = new Set();  // cTrader symbol ids that could not be resolved yet (retried every retryMs)
    this.lastTry = 0;
  }
  sourceOf(id) { return this.ids.has(id) ? 'cTrader' : 'Deriv'; }
  get usesCtrader() { return !!(this.ct && this.ct.configured && this.ids.size); }
  needsRetry() { return this.pending.size > 0 && Date.now() - this.lastTry >= this.retryMs; }

  // name (normalised) -> symbol code, for the whole watchlist: Deriv codes, with the cTrader symbols pointing at their cTrader code.
  async symbolCodes() {
    if (!this.base || !this.base.__ok) {
      try { this.base = { ...(await this.deriv.symbolCodes()), __ok: true }; }
      catch (e) { if (!this.ids.size) throw e; this.log.warn('Deriv symbol list failed:', e.message); this.base = { __ok: false }; }
    }
    const out = { ...this.base }; delete out.__ok;
    this.log.info?.(`price sources: cTrader = ${[...this.ids].join(', ') || 'none'}; every other symbol = Deriv`);
    if (!this.ids.size) return out;
    this.lastTry = Date.now(); this.pending.clear();
    if (!this.usesCtrader) {
      this.log.warn('cTrader price source is not set up (CTRADER_CLIENT_ID / CTRADER_CLIENT_SECRET and a token): these symbols stay on Deriv:', [...this.ids].join(', '));
      return out;
    }
    for (const s of SYMBOLS) {
      if (!this.ids.has(s.id)) continue;
      try {
        const sid = await this.ct.resolve(s.name, s.id);
        if (sid) { out[norm(s.name)] = `ct:${sid}`; continue; }
        const near = this.ct.suggest ? this.ct.suggest(s.name) : [];
        this.log.warn(`symbol ${s.id} (${s.name}) not found on cTrader. Add it to CTRADER_NAMES in server/symbols.js (${s.id}: '<name in cTrader>').${near.length ? ' cTrader has with that number: ' + near.join(' | ') : ' cTrader has nothing with that number.'}`);
      } catch (e) { this.pending.add(s.id); this.log.warn(`cTrader price source not ready for ${s.id}:`, e.message); }
    }
    return out;
  }

  // Last live price tick of a cTrader symbol ({ bid, ask, at }), null for Deriv symbols or when there is none yet.
  tick(code) { return isCtCode(code) && this.ct ? this.ct.tick(code) : null; }
  ensureSpot(code) { if (isCtCode(code) && this.ct) this.ct.ensureSpot(code); }

  #pick(code) { return isCtCode(code) ? this.ct : this.deriv; }
  candles(code, granularity, count, live = false) { return this.#pick(code).candles(code, granularity, count, live); }
  subscribeCandles(code, granularity, count, onMessage, onClose) { return this.#pick(code).subscribeCandles(code, granularity, count, onMessage, onClose); }
  close() { this.deriv.close?.(); this.ct && this.ct.close(); }
}
