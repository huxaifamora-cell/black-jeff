// Copy trading ledger: the record the engines keep of what actually happened. Nothing here is typed in by a person, so the numbers on a master's page are
// "verified": a trade only counts if the engine SAW it open on the master's account and then saw it close with a result.
// It holds, per master: their trades (open and closed, newest last), notes the master wrote on a trade, how many copies were placed from them and how fast.
// Per follower: how many copies they closed on demo and live (the demo-first rule), and the net result of each follow since it was last (re)started
// (the optional total-loss stop). The page figures (win rate, profit, drawdown, risk score, equity curve) are worked out from the trades.
// Small and in memory; exportState/importState save it in the Telegram backup like everything else.
const num = (v) => { const n = Number(v); return v !== null && v !== '' && v !== undefined && Number.isFinite(n) ? n : null; };
const r2 = (n) => Math.round(n * 100) / 100;
const DAY = 86_400_000, KEEP_CLOSED = 150, KEEP_OPEN = 60, NOTE_MAX = 140, VERIFIED_AFTER = 10, RISK_AFTER = 5;
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const key = (f, m) => `${f}>${m}`;

export class CopyLedger {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.masters = new Map();    // master id -> { open: Map(tradeId -> trade), closed: trade[], copiedTrades, copiedVolume, copiedStake, lagSum, lagN, since }
    this.followers = new Map();  // follower id -> { demo, live }  (closed copies)
    this.follows = new Map();    // "follower>master" -> { copies, net, since }
    this.onChange = null;
  }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break trading */ } }
  #m(id) { let m = this.masters.get(id); if (!m) { m = { open: new Map(), closed: [], copiedTrades: 0, copiedVolume: 0, copiedStake: 0, lagSum: 0, lagN: 0, since: this.now() }; this.masters.set(id, m); } return m; }
  #f(f, m) { let x = this.follows.get(key(f, m)); if (!x) { x = { copies: 0, net: 0, since: this.now() }; this.follows.set(key(f, m), x); } return x; }

  // ---- what the master did
  // size: the master's size (cTrader units, or Options stake in USD); base: what the result is measured against (their balance, or the stake) so results can be shown as a percent.
  masterOpened(m, { id, symbol, side, size, base, platform = 'ctrader', at } = {}) {
    if (id === undefined || id === null) return null;
    const rec = this.#m(m), tid = String(id);
    if (rec.open.has(tid)) return rec.open.get(tid);
    const t = { id: tid, platform, symbol: clean(symbol, 24), side: clean(side, 8), size: num(size), base: num(base) > 0 ? num(base) : null, at: at || this.now(), profit: null, closedAt: null, note: '', copies: 0 };
    rec.open.set(tid, t);
    if (rec.open.size > KEEP_OPEN) rec.open.delete(rec.open.keys().next().value);
    this.#changed();
    return t;
  }
  // profit may be a share of the result (a partial close); final=true when nothing of the trade is left.
  masterClosed(m, id, { profit = null, final = true } = {}) {
    const rec = this.masters.get(m), tid = String(id), t = rec && rec.open.get(tid);
    if (!t) return null;                                         // opened before we were watching: never recorded, so it can never inflate the figures
    const p = num(profit);
    if (p !== null) t.profit = r2((t.profit || 0) + p);
    if (!final) { this.#changed(); return t; }
    rec.open.delete(tid); t.closedAt = this.now(); rec.closed.push(t);
    if (rec.closed.length > KEEP_CLOSED) rec.closed.splice(0, rec.closed.length - KEEP_CLOSED);
    this.#changed();
    return t;
  }
  setNote(m, id, text) {
    const rec = this.masters.get(m), tid = String(id), t = rec && (rec.open.get(tid) || rec.closed.find((x) => x.id === tid));
    if (!t) return null;
    t.note = clean(text, NOTE_MAX); t.noteAt = this.now();
    this.#changed();
    return t;
  }
  flagNoSl(m, id) { const t = this.tradeOf(m, id); if (t) { t.noSl = true; this.#changed(); } return t; }
  tradeOf(m, id) { const rec = this.masters.get(m), tid = String(id); return rec ? (rec.open.get(tid) || rec.closed.find((x) => x.id === tid) || null) : null; }

  // ---- what followers got
  copyPlaced(m, id, f, { volume, stake, lagMs } = {}) {
    const rec = this.#m(m), t = this.tradeOf(m, id);
    rec.copiedTrades++; if (num(volume) > 0) rec.copiedVolume += num(volume); if (num(stake) > 0) rec.copiedStake += num(stake);
    if (num(lagMs) !== null && lagMs >= 0) { rec.lagSum += lagMs; rec.lagN++; }
    if (t) t.copies++;
    this.#changed();
  }
  copyClosed(f, m, { profit = null, account = 'demo' } = {}) {
    const c = this.followers.get(f) || { demo: 0, live: 0 }; c[account === 'live' ? 'live' : 'demo']++; this.followers.set(f, c);
    const x = this.#f(f, m); x.copies++;
    const p = num(profit); if (p !== null) x.net = r2(x.net + p);
    this.#changed();
    return x;
  }
  closedCopies(f, account) { const c = this.followers.get(f); return c ? (account === 'live' ? c.live : c.demo) : 0; }
  copiedCount(f, m) { const x = this.follows.get(key(f, m)); return x ? x.copies : 0; }
  net(f, m) { const x = this.follows.get(key(f, m)); return x ? x.net : 0; }
  resetNet(f, m) { const x = this.#f(f, m); x.net = 0; x.since = this.now(); this.#changed(); }
  forgetFollow(f, m) { this.follows.delete(key(f, m)); }

  // ---- figures for a master's page
  #closedIn(m, days) {
    const rec = this.masters.get(m); if (!rec) return [];
    const from = days ? this.now() - days * DAY : 0;
    return rec.closed.filter((t) => t.profit !== null && t.closedAt >= from);
  }
  pct(t) { return t.base ? (t.profit / t.base) * 100 : null; }
  stats(m, days = 0) {
    const ts = this.#closedIn(m, days), wins = ts.filter((t) => t.profit > 0), losses = ts.filter((t) => t.profit < 0);
    const sum = (a) => r2(a.reduce((s, t) => s + t.profit, 0));
    let peak = 0, cum = 0, dd = 0, streak = 0, worst = 0, run = 0;
    for (const t of ts) { cum += t.profit; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); if (t.profit < 0) { run++; streak = Math.max(streak, run); worst = Math.min(worst, t.profit); } else run = 0; }
    return { days, trades: ts.length, wins: wins.length, losses: losses.length, winRate: ts.length ? Math.round((wins.length / ts.length) * 100) : null, profit: sum(ts),
      avgWin: wins.length ? r2(sum(wins) / wins.length) : null, avgLoss: losses.length ? r2(sum(losses) / losses.length) : null, best: ts.length ? r2(Math.max(...ts.map((t) => t.profit))) : null, worst: ts.length ? r2(Math.min(...ts.map((t) => t.profit))) : null,
      maxDrawdown: r2(dd), losingStreak: streak };
  }
  // Equity curve: running total of closed results, at most n points (the first point is zero so a curve always has a start).
  curve(m, days = 0, n = 60) {
    const ts = this.#closedIn(m, days); if (!ts.length) return [];
    let c = 0; const pts = [{ at: ts[0].closedAt - 1, v: 0 }, ...ts.map((t) => ({ at: t.closedAt, v: (c = r2(c + t.profit)) }))];
    if (pts.length <= n) return pts;
    const out = []; for (let i = 0; i < n; i++) out.push(pts[Math.round((i * (pts.length - 1)) / (n - 1))]);
    return out;
  }
  // Risk 1 (calm) to 10 (wild), from the percent results: the deepest dip of the running total, the worst single loss and the longest losing run.
  risk(m) {
    const ts = this.#closedIn(m, 0).filter((t) => t.base);
    if (ts.length < RISK_AFTER) return { score: null, level: null, needs: RISK_AFTER - ts.length };
    let cum = 0, peak = 0, dd = 0, worst = 0, run = 0, streak = 0;
    for (const t of ts) { const p = this.pct(t); cum += p; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); if (p < 0) { worst = Math.max(worst, -p); run++; streak = Math.max(streak, run); } else run = 0; }
    const score = Math.min(10, Math.max(1, Math.round(1 + Math.min(4, dd / 5) + Math.min(3, worst / 2) + Math.min(2, Math.max(0, streak - 1) / 2))));
    return { score, level: score <= 3 ? 'low' : score <= 6 ? 'medium' : 'high', drawdownPct: r2(dd), worstLossPct: r2(worst), losingStreak: streak };
  }
  info(m) {
    const rec = this.masters.get(m), closed = rec ? rec.closed.filter((t) => t.profit !== null).length : 0;
    return { tradesRecorded: closed, openNow: rec ? rec.open.size : 0, verified: closed >= VERIFIED_AFTER, verifiedAfter: VERIFIED_AFTER, since: rec ? rec.since : null,
      copiedTrades: rec ? rec.copiedTrades : 0, copiedVolume: rec ? Math.round(rec.copiedVolume) : 0, copiedStake: rec ? r2(rec.copiedStake) : 0, avgLagMs: rec && rec.lagN ? Math.round(rec.lagSum / rec.lagN) : null };
  }
  recent(m, n = 10) {
    const rec = this.masters.get(m); if (!rec) return [];
    return [...rec.open.values(), ...rec.closed].sort((a, b) => b.at - a.at).slice(0, n)
      .map((t) => ({ id: t.id, symbol: t.symbol, side: t.side, size: t.size, at: t.at, closedAt: t.closedAt, open: t.closedAt === null, profit: t.profit, copies: t.copies, note: t.note || '', noSl: !!t.noSl }));
  }
  avgSize(m) { const rec = this.masters.get(m); if (!rec) return null; const a = [...rec.closed, ...rec.open.values()].map((t) => t.size).filter((x) => x > 0).slice(-20); return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; }
  // One card's worth for lists: cheap to compute for every master.
  card(m, days = 30) { const s = this.stats(m, days), r = this.risk(m), i = this.info(m); return { profit: s.profit, trades: s.trades, winRate: s.winRate, riskScore: r.score, riskLevel: r.level, verified: i.verified, avgLagMs: i.avgLagMs, copiedTrades: i.copiedTrades }; }

  // ---- saving (Telegram backup)
  exportState() {
    const masters = {}; for (const [id, r] of this.masters) masters[id] = { since: r.since, copiedTrades: r.copiedTrades, copiedVolume: r.copiedVolume, copiedStake: r.copiedStake, lagSum: r.lagSum, lagN: r.lagN, open: [...r.open.values()], closed: r.closed };
    const followers = {}; for (const [id, c] of this.followers) followers[id] = c;
    const follows = {}; for (const [k, x] of this.follows) follows[k] = x;
    return { masters, followers, follows };
  }
  importState(s) {
    if (!s || typeof s !== 'object') return 0;
    const good = (t) => t && typeof t === 'object' && typeof t.id === 'string' && Number.isFinite(Number(t.at));
    const fix = (t) => ({ id: t.id, platform: t.platform === 'deriv' ? 'deriv' : 'ctrader', symbol: clean(t.symbol, 24), side: clean(t.side, 8), size: num(t.size), base: num(t.base) > 0 ? num(t.base) : null, at: Number(t.at), profit: num(t.profit),
      closedAt: num(t.closedAt), note: clean(t.note, NOTE_MAX), noteAt: num(t.noteAt) || undefined, copies: Math.max(0, Math.floor(num(t.copies) || 0)), noSl: t.noSl ? true : undefined });
    let n = 0;
    for (const [k, r] of Object.entries(s.masters || {})) {
      const id = Number(k); if (!Number.isInteger(id) || !r || typeof r !== 'object') continue;
      const rec = this.#m(id);
      rec.since = num(r.since) || rec.since; rec.copiedTrades = Math.max(0, Math.floor(num(r.copiedTrades) || 0)); rec.copiedVolume = Math.max(0, num(r.copiedVolume) || 0); rec.copiedStake = Math.max(0, num(r.copiedStake) || 0);
      rec.lagSum = Math.max(0, num(r.lagSum) || 0); rec.lagN = Math.max(0, Math.floor(num(r.lagN) || 0));
      for (const t of (Array.isArray(r.open) ? r.open : []).filter(good).map(fix)) if (t.closedAt === null) { rec.open.set(t.id, t); n++; }
      rec.closed = (Array.isArray(r.closed) ? r.closed : []).filter(good).map(fix).filter((t) => t.closedAt !== null).slice(-KEEP_CLOSED); n += rec.closed.length;
    }
    for (const [k, c] of Object.entries(s.followers || {})) if (Number.isInteger(Number(k)) && c) this.followers.set(Number(k), { demo: Math.max(0, Math.floor(num(c.demo) || 0)), live: Math.max(0, Math.floor(num(c.live) || 0)) });
    for (const [k, x] of Object.entries(s.follows || {})) if (/^\d+>\d+$/.test(k) && x) this.follows.set(k, { copies: Math.max(0, Math.floor(num(x.copies) || 0)), net: r2(num(x.net) || 0), since: num(x.since) || this.now() });
    return n;
  }
}
