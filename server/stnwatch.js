// STATION WATCH: the price alerts and drawing tools (Sniper Mode) of Combat Station instruments that have NO Deriv match are checked against the cTrader price.
//
// On the Combat Station chart an instrument whose name matches a symbol the bot analyses (a Deriv Volatility index) uses that symbol's key, and Deriv / the cTrader price
// source of that symbol does the checking (feedLoop in app.js). Every other instrument has no symbol in the bot, so its alerts and flows are stored under a key of their own:
//     stn:<env>:<account id>:<cTrader symbolId>      e.g.  stn:demo:1001:1     (an empty account id = the first account of that environment)
// The key carries what is needed to find the price again: the person's own cTrader login (the Combat Station session, ctraderdesk.js), the demo / live environment and the account.
//
// What is checked, every `intervalMs` (the sessions are kept alive by the watching, like the trail guards):
//   PRICE ALERTS   the live cTrader bid (the price the chart draws). The M5 candles after the alert was set (the forming one included) catch a spike between two checks,
//                  the same rule as Deriv (hitLevels in service.js). One message, then the alert is gone.
//   DRAWING TOOLS  the person's order flow (inducement + disruption). The SORK engine runs on the cTrader candles (H4, H1, M5, closed candles only) whenever a new M5 candle
//                  has closed, and each new event is sent once (Service#sniperEventsOn, the same code the Deriv symbols use).
// Sending is done by the callbacks in `send` (app.js owns the Telegram wording and the chart picture).
import { H1, H4, M5 } from './engine.js';
import { hitLevels, countsFor } from './service.js';

export const STN_PREFIX = 'stn:';
export const isStn = (key) => typeof key === 'string' && key.startsWith(STN_PREFIX);
export const stnKey = (env, acct, id) => `${STN_PREFIX}${env === 'live' ? 'live' : 'demo'}:${String(acct || '').replace(/\D/g, '')}:${Number(id)}`;
// key -> { env, acct, id } | null. The older key "stn:<id>" (no environment) means the first demo account.
export function parseStn(key) {
  const m = /^stn:(demo|live):(\d{0,20}):(\d{1,12})$/.exec(String(key));
  if (m) return { env: m[1], acct: m[2], id: Number(m[3]) };
  const o = /^stn:(\d{1,12})$/.exec(String(key));
  return o ? { env: 'demo', acct: '', id: Number(o[1]) } : null;
}

const TF_NAME = { [M5]: 'M5', [H1]: 'H1', [H4]: 'H4' }, TF_CODE = { [M5]: 'm5', [H1]: 'h1', [H4]: 'h4' };

// What the picture sent with a price alert needs (see chartimg.js); the same shape as Service#priceSnap.
export function priceSnapOf(name, digits, candles, tf, price, now = Date.now() / 1000) {
  if (!candles || !candles.length) return null;
  return { candles: candles.slice(-300).map((c) => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, forming: !!c.forming })), tf, tfName: TF_NAME[tf] || 'M5', t: Math.floor(now),
    dir: 0, symbol: String(name).toUpperCase(), label: 'PRICE ALERT', digits, box: null, lines: [{ y: price, label: 'ALERT', tone: 'entry' }] };
}

export class StationWatch {
  // store: Store, desk: CTraderDesk (spots / bars), svc: Service (sniperEventsOn / sniperDeadOn / params)
  // send.priceAlert(alert, { name, digits, snap }) and send.sniper(flow, freshAlerts, name): the callbacks that message the person.
  constructor({ store, desk, svc, send = {}, log = console, intervalMs = 3000, barsMs = 30000, now = () => Date.now() } = {}) {
    Object.assign(this, { store, desk, svc, send, log, intervalMs, barsMs, now });
    this.timer = null; this.busy = false; this.warned = new Map();
    this.m5 = new Map();           // `${person|env|acct|id}` -> { at, count, cs }: recent M5 candles (forming one included) for the spike check of price alerts
    this.series = new Map();       // same key -> { used, [H4|H1|M5]: { bucket, cs } }: closed candles for the drawing tools
    this.evaluated = new Map();    // flow id -> the M5 bucket it was last evaluated on
  }
  start() { if (this.timer) return; this.timer = setInterval(() => { this.tick().catch((e) => this.log.warn('station watch:', e.message)); }, this.intervalMs); this.timer.unref?.(); }
  stop() { clearInterval(this.timer); this.timer = null; }
  #warn(key, msg) { const t = this.now(); if (t - (this.warned.get(key) || 0) > 60000) { this.warned.set(key, t); this.log.warn('station watch:', msg); } }

  // ---------------------------------------------------------------- for the API (a price alert or a flow is being set)
  // The live price of an instrument key for this person: { price (bid, or null when there is none right now), name, digits }. Throws DeskError (not linked, unknown instrument...).
  async spot(tgId, key) {
    const k = parseStn(key); if (!k) return null;
    const sp = (await this.desk.spots(tgId, k.env, k.acct, [k.id])).get(k.id);
    return sp ? { price: sp.bid, name: sp.name, digits: sp.digits } : null;
  }
  // Closed candles { h4, h1, m5 } of an instrument key (cached, so a flow that is being set does not cost a fresh download each time). null = none.
  async candles(tgId, key) {
    const k = parseStn(key); if (!k) return null;
    return this.#series({ tg: tgId, ...k }, k.id);
  }

  // ---------------------------------------------------------------- the watching
  async tick() {
    if (this.busy || !this.desk || !this.desk.enabled) return;
    this.busy = true;
    try {
      const groups = new Map(), grp = (tg, key) => {
        const k = parseStn(key); if (!k) return null;
        const gk = `${tg}|${k.env}|${k.acct}`;
        return groups.get(gk) || groups.set(gk, { tg, env: k.env, acct: k.acct, alerts: [], flows: [] }).get(gk);
      };
      for (const a of this.store.paStn()) { const g = grp(a.tg_id, a.symbol); if (g) g.alerts.push({ ...a, id_: parseStn(a.symbol).id }); }
      for (const f of this.store.sniperActiveStn()) { const g = grp(f.tg_id, f.symbol); if (g) g.flows.push({ ...f, id_: parseStn(f.symbol).id }); }
      for (const g of groups.values()) await this.#run(g);
      const t = this.now(); for (const [k, e] of this.series) if (t - e.used > 3600000) this.series.delete(k);          // instruments nobody has watched for an hour
      for (const [k, e] of this.m5) if (t - e.at > 3600000) this.m5.delete(k);
    } finally { this.busy = false; }
  }

  async #run(g) {
    const label = `${g.env} account of ${g.tg}`;
    const ids = [...new Set([...g.alerts, ...g.flows].map((x) => x.id_))];
    let spots; try { spots = await this.desk.spots(g.tg, g.env, g.acct, ids); } catch (e) { return this.#warn('s' + g.tg + g.env + g.acct, `cannot read prices of the ${label}: ${e.message}`); }
    for (const a of g.alerts) { try { await this.#alert(g, a, spots.get(a.id_)); } catch (e) { this.#warn('a' + a.id, `price alert ${a.id} of ${g.tg}: ${e.message}`); } }
    for (const f of g.flows) { try { await this.#flow(g, f, spots.get(f.id_)); } catch (e) { this.#warn('f' + f.id, `drawing tools ${f.id} of ${g.tg}: ${e.message}`); } }
  }

  // ---------------------------------------------------------------- price alerts
  async #recentM5(g, id, from) {                                    // M5 candles since `from` (seconds), refreshed at most every barsMs
    const key = `${g.tg}|${g.env}|${g.acct}|${id}`, count = Math.max(12, Math.min(500, Math.ceil((this.now() / 1000 - from) / M5) + 2)), e = this.m5.get(key);
    if (e && e.count >= count && this.now() - e.at < this.barsMs) return e.cs;
    const cs = await this.desk.bars(g.tg, g.env, g.acct, id, 'm5', count, true);
    this.m5.set(key, { at: this.now(), count, cs });
    return cs;
  }
  async #alert(g, a, sp) {
    if (!sp) return this.#warn('u' + a.symbol, `${a.symbol}: the ${g.env} account of ${g.tg} has no such instrument, its price alert is not checked`);
    const price = sp.bid === null || sp.bid === undefined ? NaN : sp.bid;
    let m5 = [];
    try { m5 = await this.#recentM5(g, a.id_, a.created); } catch (e) { this.#warn('b' + a.id, `no candles for ${sp.name}: ${e.message}`); }   // the live price still counts
    if (!hitLevels([a], price, m5).length) return;
    if (!this.store.paDelete(null, a.id)) return;                   // already handled (two checks at once)
    let snap = null;
    try { snap = priceSnapOf(sp.name, sp.digits, await this.desk.bars(g.tg, g.env, g.acct, a.id_, TF_CODE[a.tf] || 'm5', 300, true), TF_NAME[a.tf] ? a.tf : M5, a.price, this.now() / 1000); }
    catch (e) { this.log.warn('station watch: price alert chart failed:', e.message); }
    await this.send.priceAlert(a, { name: sp.name, digits: sp.digits, snap });
  }

  // ---------------------------------------------------------------- drawing tools (Sniper Mode)
  async #series(g, id) {                                            // closed candles of H4, H1 and M5: each is fetched again only when a new candle of its size has closed
    const key = `${g.tg}|${g.env}|${g.acct}|${id}`, now = this.now() / 1000, n = countsFor(this.svc.p);
    let s = this.series.get(key); if (!s) this.series.set(key, s = { used: 0 });
    s.used = this.now();
    for (const gran of [H4, H1, M5]) {
      const bucket = Math.floor(now / gran), ent = s[gran];
      if (!ent || (ent.bucket !== bucket && now - bucket * gran >= 3)) s[gran] = { bucket, cs: await this.desk.bars(g.tg, g.env, g.acct, id, TF_CODE[gran], n[gran], false) };
    }
    return { h4: s[H4].cs, h1: s[H1].cs, m5: s[M5].cs, bucket: s[M5].bucket };
  }
  async #flow(g, f, sp) {
    if (!sp) return this.#warn('u' + f.symbol, `${f.symbol}: the ${g.env} account of ${g.tg} has no such instrument, its drawing tools are not checked`);
    const c = await this.#series(g, f.id_);
    if (this.evaluated.get(f.id) === c.bucket) return;              // no new M5 candle since the last evaluation: nothing can have changed (closed candles only)
    const r = this.svc.sniperEventsOn(f.symbol, sp.name, f, c, this.now() / 1000);
    if (!r) return;
    this.evaluated.set(f.id, c.bucket);
    const fresh = r.alerts.filter((a) => !f.seen.includes(a.key)).sort((a, b) => a.ts - b.ts);
    if (fresh.length) { this.store.sniperMark(f.id, fresh.map((a) => a.key)); await this.send.sniper(f, fresh, sp.name); }   // saved BEFORE sending, so a failed send is never repeated
    if (r.ended) { this.store.sniperEnd(f.id); this.evaluated.delete(f.id); }
  }
}
