// Copy trading, social layer. Anyone can be a follower, a master, or both, once the role is activated. Following works like a social
// network: follow, unfollow, counts, a list of masters to discover. Each follow has its own copy settings (manual or automatic).
// This module places NO trades. The trade engine (later) only asks copyTargets(master) who should copy a master's trade.
// State is small and lives in memory; exportState/importState save it in the Telegram backup file (no database).
import { RISK_DEFAULTS, GUARD_DEFAULTS, MASTER_RULES_DEFAULTS, normRisk, normGuard, normRules } from './copyrisk.js';
export const LIMITS = { follows: 100, page: 25, headline: 80, name: 30, stakeMin: 1, stakeMax: 1000, openMin: 1, openMax: 20, scaleMin: 0.01, scaleMax: 10, bio: 200, symbols: 2000, followersMax: 10000, dests: 5, symbolList: 30, skipMax: 1e9, totalLossMax: 1e6, review: 200 };
export const DEFAULTS = { stake: 1, maxOpen: 3, sizing: 'proportional', scale: 1, paused: false, symbolMode: 'all', skipAbove: 0, reverse: false, stopTotal: 0 };   // safe starting points for every new follow
const ROLES = ['follower', 'master'], MODES = ['manual', 'auto'], ACCOUNTS = ['demo', 'live'], FEEDS = ['demo', 'live'], PLATFORMS = ['ctrader', 'deriv'], SIZINGS = ['proportional', 'multiple'], STYLES = ['scalping', 'day', 'swing', 'position'], SYMMODES = ['all', 'only', 'skip'];
export const NOTIFY_KINDS = ['opened', 'closed', 'skipped', 'errors', 'notes', 'master'];   // what a person can mute (all on to start)
export const normSym = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9_.]/g, '');
// Does this follow's symbol filter let the symbol through? Used by both engines.
export const symbolAllowed = (t, symbol) => { const l = t && Array.isArray(t.symbols) ? t.symbols : []; if (!t || t.symbolMode === 'all' || !t.symbolMode || !l.length) return true; const has = l.includes(normSym(symbol)); return t.symbolMode === 'only' ? has : !has; };
const parseSymbols = (v) => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/)).map(normSym).filter((x) => x.length >= 2 && x.length <= 15))].slice(0, LIMITS.symbolList);

const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const fail = (reason) => ({ ok: false, reason });
const key = (f, m) => `${f}>${m}`;

export class CopySocial {
  // entitlement(id, role) -> { ok: true } | { ok: false, reason }: the place where a paid subscription is checked once payments exist.
  constructor({ now = () => Date.now(), entitlement = () => ({ ok: true }), ledger = null } = {}) {
    Object.assign(this, { now, entitlement, ledger });
    this.profiles = new Map();     // id -> { name, master: null | { headline, since }, follower: null | { since } }
    this.follows = new Map();      // "follower>master" -> { follower, master, mode, stake, account, since }
    this.byMaster = new Map();     // master id -> Set of follower ids
    this.byFollower = new Map();   // follower id -> Set of master ids
    this.requests = new Map();     // "follower>master" -> { follower, master, at }: follow requests waiting for a master that approves each follower
    this.favs = new Map();         // person id -> Set of master ids they starred
    this.reviews = new Map();      // "reviewer>master" -> { reviewer, master, stars, text, at }
    this.onChange = null;          // called after every saved change (the app schedules a backup)
    this.notify = null;            // (id, text) -> sends a Telegram message; the app sets it
    this.liveGate = null;          // (follower) -> { ok } | { ok: false, reason }: the demo-first rule, set by the app
    this.onResume = null;          // (follower, master): a paused follow was switched back on
  }
  #tell(id, kind, text) { try { if (this.notify && this.hears(id, kind)) this.notify(id, text, kind); } catch { /* a message must never break a request */ } }
  wants(id, kind) { const p = this.profiles.get(id); return !(p && p.notify && p.notify[kind] === false); }
  // Extra Telegram chats (groups, channels) where a person also wants their messages. Each has its own switches, same kinds as the direct chat.
  hears(id, kind) { return this.wants(id, kind) || this.targets(id, kind).length > 0; }
  // Where a message of this kind goes: { chat, dm } for the person's own chat (if not muted) and for every extra chat that wants it. No kind means the direct chat only.
  targets(id, kind) {
    const out = []; if (this.wants(id, kind)) out.push({ chat: id, dm: true });
    const p = this.profiles.get(id);
    if (kind && p && p.dests) for (const d of p.dests) if (d.notify[kind] !== false) out.push({ chat: d.chat, dm: false });
    return out;
  }
  destsOf(id) { const p = this.profiles.get(id); return ((p && p.dests) || []).map((d) => { const n = {}; for (const k of NOTIFY_KINDS) n[k] = d.notify[k] !== false; return { chat: d.chat, title: d.title, type: d.type, notify: n, error: d.error || '' }; }); }
  addDest(id, { chat, title, type } = {}) {
    const c = String(chat ?? '').trim(); if (!/^-?\d{5,20}$/.test(c)) return fail('That does not look like a Telegram chat.');
    const p = this.#profile(id); p.dests ||= [];
    const have = p.dests.find((d) => d.chat === c);
    if (have) { have.title = clean(title, 60) || have.title; have.error = ''; this.#changed(); return { ok: true, dests: this.destsOf(id) }; }
    if (p.dests.length >= LIMITS.dests) return fail(`You can add up to ${LIMITS.dests} groups or channels. Remove one first.`);
    p.dests.push({ chat: c, title: clean(title, 60) || 'Telegram chat', type: ['group', 'supergroup', 'channel'].includes(type) ? type : 'group', notify: {} });
    this.#changed(); return { ok: true, dests: this.destsOf(id) };
  }
  setDestNotify(id, chat, prefs = {}) {
    const p = this.profiles.get(id), d = p && p.dests && p.dests.find((x) => x.chat === String(chat)); if (!d) return fail('That chat is not in your list.');
    for (const k of NOTIFY_KINDS) if (typeof prefs[k] === 'boolean') { if (prefs[k]) delete d.notify[k]; else d.notify[k] = false; }
    this.#changed(); return { ok: true, dests: this.destsOf(id) };
  }
  removeDest(id, chat) {
    const p = this.profiles.get(id); if (!p || !p.dests) return fail('That chat is not in your list.');
    const n = p.dests.length; p.dests = p.dests.filter((d) => d.chat !== String(chat)); if (p.dests.length === n) return fail('That chat is not in your list.');
    this.#changed(); return { ok: true, dests: this.destsOf(id) };
  }
  // The app reports whether the last message to an extra chat arrived, so the person can see a chat the bot was removed from.
  destResult(id, chat, error = '') { const p = this.profiles.get(id), d = p && p.dests && p.dests.find((x) => x.chat === String(chat)); if (d) d.error = String(error || '').slice(0, 120); }
  setNotify(id, prefs = {}) {
    const p = this.#profile(id); p.notify = { ...(p.notify || {}) };
    for (const k of NOTIFY_KINDS) if (typeof prefs[k] === 'boolean') p.notify[k] = prefs[k];
    this.#changed(); return this.notifyOf(id);
  }
  notifyOf(id) { const p = this.profiles.get(id), o = {}; for (const k of NOTIFY_KINDS) o[k] = !(p && p.notify && p.notify[k] === false); return o; }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break a request */ } }
  #profile(id) { let p = this.profiles.get(id); if (!p) { p = { name: 'Trader', master: null, follower: null }; this.profiles.set(id, p); } return p; }

  // Called on every visit with Telegram's first name. Keeps the display name current; never counts as a change worth saving.
  touch(id, firstName) {
    const p = this.#profile(id), n = clean(firstName, LIMITS.name);
    if (n && !p.nameSet) p.name = n;
    return p;
  }

  // ---- roles
  activate(id, role, { headline, name, feed, platform, bio, style, symbols, open, maxFollowers, approval } = {}) {
    if (!ROLES.includes(role)) return fail('Unknown role.');
    const ent = this.entitlement(id, role);
    if (!ent || ent.ok !== true) return fail((ent && ent.reason) || 'This role needs an active subscription.');
    const p = this.#profile(id);
    if (name != null && clean(name, LIMITS.name)) { p.name = clean(name, LIMITS.name); p.nameSet = true; }
    if (feed !== undefined && !FEEDS.includes(feed)) return fail('Feed must be demo or live.');
    if (platform !== undefined && !PLATFORMS.includes(platform)) return fail('Platform must be ctrader or deriv.');
    if (style !== undefined && style !== '' && !STYLES.includes(style)) return fail('Style must be scalping, day, swing or position.');
    let mf;
    if (maxFollowers !== undefined) { mf = Math.floor(Number(maxFollowers)); if (!Number.isFinite(mf) || mf < 0 || mf > LIMITS.followersMax) return fail(`Follower limit must be between 0 (no limit) and ${LIMITS.followersMax}.`); }
    const old = (p.master || {});
    if (role === 'master') p.master = { headline: headline != null ? clean(headline, LIMITS.headline) : (p.master && p.master.headline) || '', since: (p.master && p.master.since) || this.now(),
      feed: feed || (p.master && p.master.feed) || 'demo', platform: platform || (p.master && p.master.platform) || 'ctrader',
      bio: bio !== undefined ? clean(bio, LIMITS.bio) : old.bio || '', style: style !== undefined ? style : old.style || '', symbols: symbols !== undefined ? clean(symbols, LIMITS.symbols) : old.symbols || '',
      open: open !== undefined ? !!open : old.open !== false, maxFollowers: mf !== undefined ? mf : old.maxFollowers || 0, approval: approval !== undefined ? !!approval : !!old.approval,
      rules: old.rules || normRules().rules, share: old.share || { paused: false, why: '', peak: null } };   // new masters trade CFDs on cTrader unless they pick Deriv Options   // which of the master's accounts is watched for copying: demo until the master chooses live
    else p.follower = { since: (p.follower && p.follower.since) || this.now() };
    this.#changed();
    return { ok: true };
  }
  // Follows are kept while a role is off (like a paused account) and work again when it is switched back on.
  deactivate(id, role) {
    if (!ROLES.includes(role)) return fail('Unknown role.');
    const p = this.profiles.get(id);
    if (!p || !p[role]) return { ok: true };
    p[role] = null; this.#changed();
    return { ok: true };
  }

  // ---- following
  follow(f, m, { fromRequest = false } = {}) {
    if (f === m) return fail('You cannot follow yourself.');
    const fp = this.profiles.get(f), mp = this.profiles.get(m);
    if (!fp || !fp.follower) return fail('Activate the follower role first.');
    if (!mp || !mp.master) return fail('That master is not available.');
    const k = key(f, m);
    if (this.follows.has(k)) return { ok: true, follow: this.follows.get(k), already: true };
    if ((this.byFollower.get(f) || new Set()).size >= LIMITS.follows) return fail(`You can follow at most ${LIMITS.follows} masters.`);
    const mm = mp.master;
    if (mm.open === false && !fromRequest) return fail('This master is not taking new followers right now.');
    if (mm.maxFollowers > 0 && this.#followerCount(m) >= mm.maxFollowers) return fail('This master has reached their follower limit.');
    if (mm.approval && !fromRequest) {
      if (!this.requests.has(k)) { this.requests.set(k, { follower: f, master: m, at: this.now() }); this.#changed(); this.#tell(m, 'master', `${fp.name} asked to copy you. Open the Copy tab (Profile) to approve or decline.`); }
      return { ok: true, pending: true };
    }
    const fo = { follower: f, master: m, mode: 'auto', stake: DEFAULTS.stake, account: 'demo', maxOpen: DEFAULTS.maxOpen, sizing: DEFAULTS.sizing, scale: DEFAULTS.scale, paused: false, symbolMode: 'all', symbols: [], skipAbove: 0, reverse: false, stopTotal: 0, risk: normRisk().risk, since: this.now() };   // defaults: automatic copying, but on the demo account with every optional risk rule off (app.js drops to manual when the follower cannot trade yet)
    this.follows.set(k, fo);
    if (!this.byMaster.has(m)) this.byMaster.set(m, new Set());
    if (!this.byFollower.has(f)) this.byFollower.set(f, new Set());
    this.byMaster.get(m).add(f); this.byFollower.get(f).add(m);
    this.requests.delete(k);
    this.#changed();
    this.#tell(m, 'master', `${fp.name} started following you (${this.#followerCount(m)} follower${this.#followerCount(m) === 1 ? '' : 's'}).`);
    return { ok: true, follow: fo };
  }
  unfollow(f, m) {
    const asked = this.requests.delete(key(f, m));
    if (!this.follows.delete(key(f, m))) { if (asked) this.#changed(); return asked; }
    this.byMaster.get(m)?.delete(f); this.byFollower.get(f)?.delete(m);
    if (this.ledger) this.ledger.forgetFollow(f, m);
    this.#changed();
    const fp = this.profiles.get(f); this.#tell(m, 'master', `${fp ? fp.name : 'A follower'} stopped following you.`);
    return true;
  }
  // A master who approves each follower: requests wait here until they approve or decline.
  requestsFor(m) { return [...this.requests.values()].filter((r) => r.master === m).map((r) => ({ follower: r.follower, name: this.nameOf(r.follower), at: r.at })).sort((a, b) => a.at - b.at); }
  requestedBy(f) { return [...this.requests.values()].filter((r) => r.follower === f).map((r) => r.master); }
  approve(m, f) {
    if (!this.requests.has(key(f, m))) return fail('There is no request from that person.');
    const r = this.follow(f, m, { fromRequest: true });
    if (!r.ok) return r;
    this.#tell(f, 'master', `${this.nameOf(m)} approved your request. Open the Copy tab (Following) to choose your copy settings.`);
    return { ok: true };
  }
  decline(m, f) {
    if (!this.requests.delete(key(f, m))) return fail('There is no request from that person.');
    this.#changed(); this.#tell(f, 'master', `${this.nameOf(m)} did not accept your request to copy them.`);
    return { ok: true };
  }
  // Pause or resume copying: one master, or every master the person follows.
  pause(f, m, paused) {
    const list = m == null ? [...(this.byFollower.get(f) || [])] : [m];
    let n = 0;
    for (const x of list) { const fo = this.follows.get(key(f, x)); if (!fo || fo.paused === !!paused) continue; fo.paused = !!paused; n++; if (!paused) { this.#resetPeak(f); if (this.onResume) this.onResume(f, x); } }
    if (n) this.#changed();
    return { ok: true, changed: n };
  }
  setSettings(f, m, { mode, stake, account, maxOpen, sizing, scale, paused, symbolMode, symbols, skipAbove, reverse, stopTotal, risk } = {}) {
    const fo = this.follows.get(key(f, m));
    if (!fo) return fail('You are not following this master.');
    if (mode !== undefined && !MODES.includes(mode)) return fail('Mode must be manual or auto.');
    if (account !== undefined && !ACCOUNTS.includes(account)) return fail('Account must be demo or live.');
    let s;
    if (stake !== undefined) {
      s = Math.round(Number(stake) * 100) / 100;
      if (!Number.isFinite(s) || s < LIMITS.stakeMin || s > LIMITS.stakeMax) return fail(`Stake must be between ${LIMITS.stakeMin} and ${LIMITS.stakeMax}.`);
    }
    if (sizing !== undefined && !SIZINGS.includes(sizing)) return fail('Sizing must be proportional or multiple.');
    let sc;
    if (scale !== undefined) { sc = Math.round(Number(scale) * 100) / 100; if (!Number.isFinite(sc) || sc < LIMITS.scaleMin || sc > LIMITS.scaleMax) return fail(`Scale must be between ${LIMITS.scaleMin} and ${LIMITS.scaleMax}.`); }
    let mo;
    if (maxOpen !== undefined) { mo = Math.floor(Number(maxOpen)); if (!Number.isFinite(mo) || mo < LIMITS.openMin || mo > LIMITS.openMax) return fail(`Max open copies must be between ${LIMITS.openMin} and ${LIMITS.openMax}.`); }
    if (symbolMode !== undefined && !SYMMODES.includes(symbolMode)) return fail('Symbol filter must be all, only or skip.');
    let sl, sa, st;
    if (symbols !== undefined) sl = parseSymbols(symbols);
    if (skipAbove !== undefined) { sa = Math.round(Number(skipAbove)); if (!Number.isFinite(sa) || sa < 0 || sa > LIMITS.skipMax) return fail('The size limit must be 0 (off) or a positive number of units.'); }
    if (stopTotal !== undefined) { st = Math.round(Number(stopTotal) * 100) / 100; if (!Number.isFinite(st) || st < 0 || st > LIMITS.totalLossMax) return fail('The total loss stop must be 0 (off) or a positive amount.'); }
    let rk; if (risk !== undefined) { const r = normRisk(risk, fo.risk); if (!r.ok) return fail(r.reason); rk = r.risk; }
    if (account === 'live' && fo.account !== 'live' && this.liveGate) { const g = this.liveGate(f); if (g && g.ok === false) return fail(g.reason || 'Copy on your demo account first.'); }
    const wasPaused = !!fo.paused;
    if (mode !== undefined) fo.mode = mode;
    if (account !== undefined) fo.account = account;
    if (paused !== undefined) fo.paused = !!paused;
    if (symbolMode !== undefined) fo.symbolMode = symbolMode;
    if (sl !== undefined) fo.symbols = sl;
    if (sa !== undefined) fo.skipAbove = sa;
    if (reverse !== undefined) fo.reverse = !!reverse;
    if (st !== undefined) fo.stopTotal = st;
    if (s !== undefined) fo.stake = s;
    if (mo !== undefined) fo.maxOpen = mo;
    if (sizing !== undefined) fo.sizing = sizing;
    if (sc !== undefined) fo.scale = sc;
    if (rk !== undefined) fo.risk = rk;
    this.#changed();
    if (wasPaused && !fo.paused) { this.#resetPeak(f); if (this.onResume) this.onResume(f, m); }
    return { ok: true, follow: fo };
  }

  // ---- optional risk rules (all off until a person sets them; see copyrisk.js)
  // Account protection belongs to the person, not to one follow: it covers every master they copy.
  guardOf(id) { const p = this.profiles.get(id); return normGuard(p && p.guard ? p.guard : {}).guard; }
  setGuard(id, patch) {
    const p = this.profiles.get(id); if (!p || !p.follower) return fail('Activate the follower role first.');
    const r = normGuard(patch, this.guardOf(id)); if (!r.ok) return fail(r.reason);
    if (r.guard.equityStopPct !== this.guardOf(id).equityStopPct) p.peak = null;          // a new limit starts a fresh count from the equity at the next check
    p.guard = r.guard; this.#changed(); return { ok: true, guard: this.guardOf(id) };
  }
  peakOf(id) { const p = this.profiles.get(id); return p && Number.isFinite(p.peak) ? p.peak : null; }
  setPeak(id, v) { const p = this.profiles.get(id); if (!p) return; p.peak = Number.isFinite(v) ? Math.round(v * 100) / 100 : null; this.#changed(); }
  #resetPeak(id) { const p = this.profiles.get(id); if (p && p.peak !== null && p.peak !== undefined) { p.peak = null; } }
  // What the master promises and limits. Shown on their page; the engine enforces the limits.
  rulesOf(m) { const p = this.profiles.get(m); return normRules(p && p.master && p.master.rules ? p.master.rules : {}).rules; }
  setRules(m, patch) {
    const p = this.profiles.get(m); if (!p || !p.master) return fail('Switch the master role on first.');
    const r = normRules(patch, this.rulesOf(m)); if (!r.ok) return fail(r.reason);
    if (r.rules.autoPauseDdPct !== this.rulesOf(m).autoPauseDdPct) p.master.share = { ...(p.master.share || {}), peak: null };
    p.master.rules = r.rules; this.#changed(); return { ok: true, rules: r.rules };
  }
  shareOf(m) { const p = this.profiles.get(m), s = p && p.master && p.master.share ? p.master.share : {}; return { paused: !!s.paused, why: String(s.why || ''), peak: Number.isFinite(s.peak) ? s.peak : null }; }
  // The master's balance, for the auto-pause rule: keeps the peak and says how far below it the balance is (percent). Returns null when there is nothing to judge.
  noteMasterBalance(m, balance) {
    const p = this.profiles.get(m); if (!p || !p.master || !(Number(balance) > 0)) return null;
    const s = p.master.share = { paused: false, why: '', peak: null, ...(p.master.share || {}) };
    if (!(s.peak >= balance)) { s.peak = Math.round(balance * 100) / 100; this.#changed(); }
    return { peak: s.peak, ddPct: Math.round(((s.peak - balance) / s.peak) * 1000) / 10 };
  }
  setSharing(m, paused, why = '') {
    const p = this.profiles.get(m); if (!p || !p.master) return fail('Switch the master role on first.');
    const s = p.master.share = { paused: false, why: '', peak: null, ...(p.master.share || {}) };
    s.paused = !!paused; s.why = paused ? clean(why, 120) : ''; if (!paused) s.peak = null;          // resuming starts a fresh peak, like the other stops
    this.#changed(); return { ok: true };
  }
  followerIds(m) { return [...(this.byMaster.get(m) || [])].filter((f) => { const p = this.profiles.get(f); return p && p.follower; }); }
  // What anyone may see of a master's rules (no running state).
  #publicRules(m) { const r = this.rulesOf(m), s = this.shareOf(m); return { ...r, sharingPaused: s.paused, sharingWhy: s.why }; }

  // ---- reading
  #followerCount(m) { let n = 0; for (const f of this.byMaster.get(m) || []) { const p = this.profiles.get(f); if (p && p.follower) n++; } return n; }
  #card(id, viewer, days = 30) {
    const p = this.profiles.get(id), mm = p.master, rt = this.ratingOf(id);
    return { id, name: p.name, headline: mm.headline, feed: mm.feed, platform: mm.platform, followers: this.#followerCount(id), since: mm.since, you: id === viewer,
      following: this.follows.has(key(viewer, id)), requested: this.requests.has(key(viewer, id)), fav: (this.favs.get(viewer) || new Set()).has(id),
      style: mm.style || '', symbols: mm.symbols || '', open: mm.open !== false, approval: !!mm.approval, full: mm.maxFollowers > 0 && this.#followerCount(id) >= mm.maxFollowers,
      rating: rt.avg, reviews: rt.count, rules: this.#publicRules(id), stats: this.ledger ? { days, ...this.ledger.card(id, days) } : null };
  }
  // Masters to discover. sort: followers (default), profit, winrate, risk (calmest first), rating, new. days: the window the figures cover (7, 30, 90). Filters: q (name, headline, symbols),
  // risk (low | medium | high), style, symbol, fav (only the viewer's starred masters), verified. Pages of 25.
  masters({ q = '', offset = 0, viewer, platform, sort = 'followers', days = 30, risk = '', style = '', symbol = '', fav = false, verified = false } = {}) {
    const needle = clean(q, 40).toLowerCase(), sym = normSym(symbol), d = [7, 30, 90].includes(Number(days)) ? Number(days) : 30, favs = this.favs.get(viewer) || new Set();
    const has = (id, p) => !sym || normSym(p.master.symbols).includes(sym) || (this.ledger && this.ledger.recent(id, 50).some((t) => normSym(t.symbol).includes(sym)));
    let all = [...this.profiles].filter(([id, p]) => p.master && (!platform || p.master.platform === platform) && (!needle || p.name.toLowerCase().includes(needle) || p.master.headline.toLowerCase().includes(needle) || (p.master.symbols || '').toLowerCase().includes(needle))
      && (!style || p.master.style === style) && (!fav || favs.has(id)) && has(id, p)).map(([id]) => this.#card(id, viewer, d));
    if (risk) all = all.filter((c) => c.stats && c.stats.riskLevel === risk);
    if (verified) all = all.filter((c) => c.stats && c.stats.verified);
    const last = (v, dir = 1) => (v === null || v === undefined ? -Infinity * dir : v);          // masters without the figure go to the end
    const by = { followers: (a, b) => b.followers - a.followers, profit: (a, b) => last(b.stats && b.stats.trades ? b.stats.profit : null) - last(a.stats && a.stats.trades ? a.stats.profit : null),
      winrate: (a, b) => last(b.stats && b.stats.winRate) - last(a.stats && a.stats.winRate), risk: (a, b) => (a.stats && a.stats.riskScore ? a.stats.riskScore : 99) - (b.stats && b.stats.riskScore ? b.stats.riskScore : 99),
      rating: (a, b) => last(b.rating) - last(a.rating) || b.reviews - a.reviews, new: (a, b) => b.since - a.since };
    all.sort((a, b) => ((by[sort] || by.followers)(a, b) || 0) || b.followers - a.followers || a.since - b.since || a.id - b.id);
    const o = Math.max(0, Math.floor(Number(offset)) || 0);
    return { masters: all.slice(o, o + LIMITS.page), total: all.length, next: o + LIMITS.page < all.length ? o + LIMITS.page : null, days: d, sort: by[sort] ? sort : 'followers' };
  }
  // Everything for one master's page.
  profileOf(m, viewer) {
    const p = this.profiles.get(m); if (!p || !p.master) return null;
    const l = this.ledger, card = this.#card(m, viewer, 30), win = { d7: 7, d30: 30, d90: 90, all: 0 }, stats = {}, curves = {};
    if (l) for (const [k, d] of Object.entries(win)) { stats[k] = l.stats(m, d); curves[k] = l.curve(m, d, 40); }
    return { ...card, bio: p.master.bio || '', maxFollowers: p.master.maxFollowers || 0, stats: l ? stats : null, curves, risk: l ? l.risk(m) : null, info: l ? l.info(m) : null, recent: l ? l.recent(m, 10) : [],
      reviewList: this.reviewsOf(m, 5), canReview: this.canReview(viewer, m), myReview: (() => { const r = this.reviews.get(key(viewer, m)); return r ? { stars: r.stars, text: r.text } : null; })(),
      share: `copy_${m}`, paused: !!(this.follows.get(key(viewer, m)) || {}).paused };
  }
  // ---- reviews and favourites. Only someone whose copies of this master have closed can review them, so a review is never from a stranger.
  canReview(viewer, m) { return !!(this.ledger && viewer !== m && this.ledger.copiedCount(viewer, m) >= 1); }
  addReview(reviewer, m, stars, text) {
    const mp = this.profiles.get(m); if (!mp || !mp.master) return fail('That master is not available.');
    if (reviewer === m) return fail('You cannot review yourself.');
    if (!this.canReview(reviewer, m)) return fail('Copy at least one of their trades (and let it close) before you review them.');
    const n = Math.round(Number(stars)); if (!Number.isInteger(n) || n < 1 || n > 5) return fail('Pick 1 to 5 stars.');
    this.reviews.set(key(reviewer, m), { reviewer, master: m, stars: n, text: clean(text, LIMITS.review), at: this.now() });
    this.#changed(); return { ok: true };
  }
  ratingOf(m) { let n = 0, t = 0; for (const r of this.reviews.values()) if (r.master === m) { n++; t += r.stars; } return { avg: n ? Math.round((t / n) * 10) / 10 : null, count: n }; }
  reviewsOf(m, n = 5) { return [...this.reviews.values()].filter((r) => r.master === m).sort((a, b) => b.at - a.at).slice(0, n).map((r) => ({ name: this.nameOf(r.reviewer), stars: r.stars, text: r.text, at: r.at })); }
  setFav(id, m, on) {
    const set = this.favs.get(id) || new Set();
    if (on) { const mp = this.profiles.get(m); if (!mp || !mp.master) return fail('That master is not available.'); if (set.size >= 200) return fail('You can star at most 200 masters.'); set.add(m); } else set.delete(m);
    this.favs.set(id, set); this.#changed(); return { ok: true };
  }
  following(id) {
    return [...(this.byFollower.get(id) || [])].map((m) => {
      const fo = this.follows.get(key(id, m)), mp = this.profiles.get(m);
      return { master: m, name: mp ? mp.name : 'Trader', headline: mp && mp.master ? mp.master.headline : '', masterActive: !!(mp && mp.master), followers: this.#followerCount(m), mode: fo.mode, stake: fo.stake, account: fo.account, maxOpen: fo.maxOpen, sizing: fo.sizing, scale: fo.scale, paused: !!fo.paused, symbolMode: fo.symbolMode || 'all', symbols: fo.symbols || [], skipAbove: fo.skipAbove || 0, reverse: !!fo.reverse, stopTotal: fo.stopTotal || 0, risk: normRisk(fo.risk || {}).risk,
        net: this.ledger ? this.ledger.net(id, m) : 0, copied: this.ledger ? this.ledger.copiedCount(id, m) : 0, feed: mp && mp.master ? mp.master.feed : 'demo', platform: mp && mp.master ? mp.master.platform : 'deriv', since: fo.since };
    }).sort((a, b) => a.since - b.since);
  }
  me(id) {
    const p = this.profiles.get(id);
    return { name: p ? p.name : 'Trader', follower: !!(p && p.follower), master: p && p.master ? { headline: p.master.headline, since: p.master.since, feed: p.master.feed, platform: p.master.platform, followers: this.#followerCount(id), bio: p.master.bio || '', style: p.master.style || '', symbols: p.master.symbols || '', open: p.master.open !== false, maxFollowers: p.master.maxFollowers || 0, approval: !!p.master.approval, requests: this.requestsFor(id), rules: this.rulesOf(id), sharingPaused: this.shareOf(id).paused, sharingWhy: this.shareOf(id).why } : null,
      following: this.following(id), followingCount: (this.byFollower.get(id) || new Set()).size, requested: this.requestedBy(id), favs: [...(this.favs.get(id) || [])], notify: this.notifyOf(id), dests: this.destsOf(id), guard: this.guardOf(id) };
  }
  // For the trade engine: who should copy a trade the master just made. Only followers whose role is on, following an active master.
  copyTargets(m) {
    const mp = this.profiles.get(m);
    if (!mp || !mp.master) return [];
    return [...(this.byMaster.get(m) || [])].filter((f) => { const p = this.profiles.get(f); return p && p.follower; })
      .filter((f) => { const fo = this.follows.get(key(f, m)); return fo && !fo.paused; })
      .map((f) => { const fo = this.follows.get(key(f, m)); return { follower: f, master: m, paused: false, symbolMode: fo.symbolMode || 'all', symbols: fo.symbols || [], skipAbove: fo.skipAbove || 0, reverse: !!fo.reverse, stopTotal: fo.stopTotal || 0, mode: fo.mode, stake: fo.stake, account: fo.account, maxOpen: fo.maxOpen, sizing: fo.sizing, scale: fo.scale,
        risk: normRisk(fo.risk || {}).risk, guard: this.guardOf(f) }; });
  }
  followOf(f, m) { const fo = this.follows.get(key(f, m)); return fo ? { ...fo, symbols: [...(fo.symbols || [])], risk: normRisk(fo.risk || {}).risk } : null; }
  platformOf(m) { const p = this.profiles.get(m); return p && p.master ? p.master.platform : 'deriv'; }
  feedOf(m) { const p = this.profiles.get(m); return p && p.master ? p.master.feed : 'demo'; }
  // Masters the trade engine should watch: role on and at least one follower who can copy.
  activeMasters(platform) { return [...this.profiles].filter(([, p]) => p.master && (!platform || p.master.platform === platform)).map(([id]) => id).filter((id) => this.copyTargets(id).length > 0); }
  nameOf(id) { const p = this.profiles.get(id); return p ? p.name : 'Trader'; }

  // ---- saving (Telegram backup file). Only people with a role or a follow are written.
  exportState() {
    const profiles = {};
    for (const [id, p] of this.profiles) if (p.master || p.follower || (p.dests && p.dests.length) || this.byFollower.get(id)?.size || this.byMaster.get(id)?.size)
      profiles[id] = { name: p.name, nameSet: p.nameSet ? 1 : undefined, master: p.master, follower: p.follower, notify: p.notify, dests: p.dests && p.dests.length ? p.dests.map((d) => ({ chat: d.chat, title: d.title, type: d.type, notify: d.notify })) : undefined, guard: p.guard, peak: Number.isFinite(p.peak) ? p.peak : undefined };
    const favs = {}; for (const [id, set] of this.favs) if (set.size) favs[id] = [...set];
    return { profiles, follows: [...this.follows.values()], requests: [...this.requests.values()], favs, reviews: [...this.reviews.values()] };
  }
  importState(s) {
    if (!s || typeof s !== 'object') return 0;
    let n = 0;
    for (const [k, v] of Object.entries(s.profiles || {})) {
      const id = Number(k);
      if (!Number.isInteger(id) || !v || typeof v !== 'object') continue;
      const p = this.#profile(id);
      p.name = clean(v.name, LIMITS.name) || 'Trader'; if (v.nameSet) p.nameSet = true;
      if (v.master && typeof v.master === 'object') p.master = { headline: clean(v.master.headline, LIMITS.headline), since: Number(v.master.since) || this.now(), feed: FEEDS.includes(v.master.feed) ? v.master.feed : 'demo', platform: PLATFORMS.includes(v.master.platform) ? v.master.platform : 'deriv',   // saved before platforms existed = Deriv Options
        bio: clean(v.master.bio, LIMITS.bio), style: STYLES.includes(v.master.style) ? v.master.style : '', symbols: clean(v.master.symbols, LIMITS.symbols), open: v.master.open !== false,
        maxFollowers: Number.isInteger(v.master.maxFollowers) && v.master.maxFollowers >= 0 && v.master.maxFollowers <= LIMITS.followersMax ? v.master.maxFollowers : 0, approval: !!v.master.approval,
        rules: (() => { const r = normRules(v.master.rules || {}); return r.ok ? r.rules : normRules().rules; })(),
        share: { paused: !!(v.master.share && v.master.share.paused), why: clean(v.master.share && v.master.share.why, 120), peak: v.master.share && Number(v.master.share.peak) > 0 ? Number(v.master.share.peak) : null } };
      if (v.follower && typeof v.follower === 'object') p.follower = { since: Number(v.follower.since) || this.now() };
      if (v.guard && typeof v.guard === 'object') { const g = normGuard(v.guard); if (g.ok) p.guard = g.guard; }
      if (Number(v.peak) > 0) p.peak = Number(v.peak);
      if (v.notify && typeof v.notify === 'object') { p.notify = {}; for (const k of NOTIFY_KINDS) if (v.notify[k] === false) p.notify[k] = false; }
      if (Array.isArray(v.dests)) p.dests = v.dests.filter((d) => d && /^-?\d{5,20}$/.test(String(d.chat))).slice(0, LIMITS.dests).map((d) => { const nt = {}; for (const k of NOTIFY_KINDS) if (d.notify && d.notify[k] === false) nt[k] = false; return { chat: String(d.chat), title: clean(d.title, 60) || 'Telegram chat', type: ['group', 'supergroup', 'channel'].includes(d.type) ? d.type : 'group', notify: nt }; });
      n++;
    }
    for (const v of Array.isArray(s.follows) ? s.follows : []) {
      const f = Number(v && v.follower), m = Number(v && v.master);
      if (!Number.isInteger(f) || !Number.isInteger(m) || f === m || !this.profiles.has(f) || !this.profiles.has(m)) continue;
      const stake = Math.round(Number(v.stake) * 100) / 100;
      this.follows.set(key(f, m), { follower: f, master: m, mode: MODES.includes(v.mode) ? v.mode : 'manual', account: ACCOUNTS.includes(v.account) ? v.account : 'demo',
        stake: Number.isFinite(stake) && stake >= LIMITS.stakeMin && stake <= LIMITS.stakeMax ? stake : DEFAULTS.stake,
        maxOpen: Number.isInteger(v.maxOpen) && v.maxOpen >= LIMITS.openMin && v.maxOpen <= LIMITS.openMax ? v.maxOpen : DEFAULTS.maxOpen,
        sizing: SIZINGS.includes(v.sizing) ? v.sizing : DEFAULTS.sizing,
        scale: Number(v.scale) >= LIMITS.scaleMin && Number(v.scale) <= LIMITS.scaleMax ? Math.round(Number(v.scale) * 100) / 100 : DEFAULTS.scale,
        paused: !!v.paused, symbolMode: SYMMODES.includes(v.symbolMode) ? v.symbolMode : 'all', symbols: parseSymbols(v.symbols), reverse: !!v.reverse,
        skipAbove: Number(v.skipAbove) >= 0 && Number(v.skipAbove) <= LIMITS.skipMax ? Math.round(Number(v.skipAbove)) : 0, stopTotal: Number(v.stopTotal) >= 0 && Number(v.stopTotal) <= LIMITS.totalLossMax ? Math.round(Number(v.stopTotal) * 100) / 100 : 0,
        risk: (() => { const r = normRisk(v.risk || {}); return r.ok ? r.risk : normRisk().risk; })(), since: Number(v.since) || this.now() });
      if (!this.byMaster.has(m)) this.byMaster.set(m, new Set());
      if (!this.byFollower.has(f)) this.byFollower.set(f, new Set());
      this.byMaster.get(m).add(f); this.byFollower.get(f).add(m);
    }
    for (const r of Array.isArray(s.requests) ? s.requests : []) { const f = Number(r && r.follower), m = Number(r && r.master); if (Number.isInteger(f) && Number.isInteger(m) && this.profiles.has(f) && this.profiles.has(m)) this.requests.set(key(f, m), { follower: f, master: m, at: Number(r.at) || this.now() }); }
    for (const [k, list] of Object.entries(s.favs || {})) if (Number.isInteger(Number(k)) && Array.isArray(list)) this.favs.set(Number(k), new Set(list.map(Number).filter(Number.isInteger)));
    for (const r of Array.isArray(s.reviews) ? s.reviews : []) { const a = Number(r && r.reviewer), m = Number(r && r.master), st = Math.round(Number(r && r.stars)); if (Number.isInteger(a) && Number.isInteger(m) && st >= 1 && st <= 5) this.reviews.set(key(a, m), { reviewer: a, master: m, stars: st, text: clean(r.text, LIMITS.review), at: Number(r.at) || this.now() }); }
    return n;
  }
}
