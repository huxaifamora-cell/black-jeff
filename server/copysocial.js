// Copy trading, social layer. Anyone can be a follower, a master, or both, once the role is activated. Following works like a social
// network: follow, unfollow, counts, a list of masters to discover. Each follow has its own copy settings (manual or automatic).
// This module places NO trades. The trade engine (later) only asks copyTargets(master) who should copy a master's trade.
// State is small and lives in memory; exportState/importState save it in the Telegram backup file (no database).
export const LIMITS = { follows: 100, page: 25, headline: 80, name: 30, stakeMin: 1, stakeMax: 1000, openMin: 1, openMax: 20, lossMin: 1, lossMax: 10000, scaleMin: 0.01, scaleMax: 10 };
export const DEFAULTS = { stake: 1, maxOpen: 3, dailyLoss: 20, sizing: 'proportional', scale: 1 };   // safe starting points for every new follow
const ROLES = ['follower', 'master'], MODES = ['manual', 'auto'], ACCOUNTS = ['demo', 'live'], FEEDS = ['demo', 'live'], PLATFORMS = ['ctrader', 'deriv'], SIZINGS = ['proportional', 'multiple'];

const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const fail = (reason) => ({ ok: false, reason });
const key = (f, m) => `${f}>${m}`;

export class CopySocial {
  // entitlement(id, role) -> { ok: true } | { ok: false, reason }: the place where a paid subscription is checked once payments exist.
  constructor({ now = () => Date.now(), entitlement = () => ({ ok: true }) } = {}) {
    Object.assign(this, { now, entitlement });
    this.profiles = new Map();     // id -> { name, master: null | { headline, since }, follower: null | { since } }
    this.follows = new Map();      // "follower>master" -> { follower, master, mode, stake, account, since }
    this.byMaster = new Map();     // master id -> Set of follower ids
    this.byFollower = new Map();   // follower id -> Set of master ids
    this.onChange = null;          // called after every saved change (the app schedules a backup)
  }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break a request */ } }
  #profile(id) { let p = this.profiles.get(id); if (!p) { p = { name: 'Trader', master: null, follower: null }; this.profiles.set(id, p); } return p; }

  // Called on every visit with Telegram's first name. Keeps the display name current; never counts as a change worth saving.
  touch(id, firstName) {
    const p = this.#profile(id), n = clean(firstName, LIMITS.name);
    if (n && !p.nameSet) p.name = n;
    return p;
  }

  // ---- roles
  activate(id, role, { headline, name, feed, platform } = {}) {
    if (!ROLES.includes(role)) return fail('Unknown role.');
    const ent = this.entitlement(id, role);
    if (!ent || ent.ok !== true) return fail((ent && ent.reason) || 'This role needs an active subscription.');
    const p = this.#profile(id);
    if (name != null && clean(name, LIMITS.name)) { p.name = clean(name, LIMITS.name); p.nameSet = true; }
    if (feed !== undefined && !FEEDS.includes(feed)) return fail('Feed must be demo or live.');
    if (platform !== undefined && !PLATFORMS.includes(platform)) return fail('Platform must be ctrader or deriv.');
    if (role === 'master') p.master = { headline: headline != null ? clean(headline, LIMITS.headline) : (p.master && p.master.headline) || '', since: (p.master && p.master.since) || this.now(),
      feed: feed || (p.master && p.master.feed) || 'demo', platform: platform || (p.master && p.master.platform) || 'ctrader' };   // new masters trade CFDs on cTrader unless they pick Deriv Options   // which of the master's accounts is watched for copying: demo until the master chooses live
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
  follow(f, m) {
    if (f === m) return fail('You cannot follow yourself.');
    const fp = this.profiles.get(f), mp = this.profiles.get(m);
    if (!fp || !fp.follower) return fail('Activate the follower role first.');
    if (!mp || !mp.master) return fail('That master is not available.');
    const k = key(f, m);
    if (this.follows.has(k)) return { ok: true, follow: this.follows.get(k), already: true };
    if ((this.byFollower.get(f) || new Set()).size >= LIMITS.follows) return fail(`You can follow at most ${LIMITS.follows} masters.`);
    const fo = { follower: f, master: m, mode: 'manual', stake: DEFAULTS.stake, account: 'demo', maxOpen: DEFAULTS.maxOpen, dailyLoss: DEFAULTS.dailyLoss, sizing: DEFAULTS.sizing, scale: DEFAULTS.scale, since: this.now() };   // safest defaults: ask each time, demo account
    this.follows.set(k, fo);
    if (!this.byMaster.has(m)) this.byMaster.set(m, new Set());
    if (!this.byFollower.has(f)) this.byFollower.set(f, new Set());
    this.byMaster.get(m).add(f); this.byFollower.get(f).add(m);
    this.#changed();
    return { ok: true, follow: fo };
  }
  unfollow(f, m) {
    if (!this.follows.delete(key(f, m))) return false;
    this.byMaster.get(m)?.delete(f); this.byFollower.get(f)?.delete(m);
    this.#changed();
    return true;
  }
  setSettings(f, m, { mode, stake, account, maxOpen, dailyLoss, sizing, scale } = {}) {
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
    let mo, dl;
    if (maxOpen !== undefined) { mo = Math.floor(Number(maxOpen)); if (!Number.isFinite(mo) || mo < LIMITS.openMin || mo > LIMITS.openMax) return fail(`Max open copies must be between ${LIMITS.openMin} and ${LIMITS.openMax}.`); }
    if (dailyLoss !== undefined) { dl = Math.round(Number(dailyLoss) * 100) / 100; if (!Number.isFinite(dl) || dl < LIMITS.lossMin || dl > LIMITS.lossMax) return fail(`Daily loss limit must be between ${LIMITS.lossMin} and ${LIMITS.lossMax}.`); }
    if (mode !== undefined) fo.mode = mode;
    if (account !== undefined) fo.account = account;
    if (s !== undefined) fo.stake = s;
    if (mo !== undefined) fo.maxOpen = mo;
    if (dl !== undefined) fo.dailyLoss = dl;
    if (sizing !== undefined) fo.sizing = sizing;
    if (sc !== undefined) fo.scale = sc;
    this.#changed();
    return { ok: true, follow: fo };
  }

  // ---- reading
  #followerCount(m) { let n = 0; for (const f of this.byMaster.get(m) || []) { const p = this.profiles.get(f); if (p && p.follower) n++; } return n; }
  #card(id, viewer) {
    const p = this.profiles.get(id);
    return { id, name: p.name, headline: p.master.headline, feed: p.master.feed, platform: p.master.platform, followers: this.#followerCount(id), since: p.master.since, you: id === viewer, following: this.follows.has(key(viewer, id)) };
  }
  // Masters to discover: most followed first. q matches the name or headline. Pages of 25.
  masters({ q = '', offset = 0, viewer, platform } = {}) {
    const needle = clean(q, 40).toLowerCase();
    const all = [...this.profiles].filter(([, p]) => p.master && (!platform || p.master.platform === platform) && (!needle || p.name.toLowerCase().includes(needle) || p.master.headline.toLowerCase().includes(needle)))
      .map(([id]) => this.#card(id, viewer)).sort((a, b) => b.followers - a.followers || a.since - b.since || a.id - b.id);
    const o = Math.max(0, Math.floor(Number(offset)) || 0);
    return { masters: all.slice(o, o + LIMITS.page), total: all.length, next: o + LIMITS.page < all.length ? o + LIMITS.page : null };
  }
  following(id) {
    return [...(this.byFollower.get(id) || [])].map((m) => {
      const fo = this.follows.get(key(id, m)), mp = this.profiles.get(m);
      return { master: m, name: mp ? mp.name : 'Trader', headline: mp && mp.master ? mp.master.headline : '', masterActive: !!(mp && mp.master), followers: this.#followerCount(m), mode: fo.mode, stake: fo.stake, account: fo.account, maxOpen: fo.maxOpen, dailyLoss: fo.dailyLoss, sizing: fo.sizing, scale: fo.scale, feed: mp && mp.master ? mp.master.feed : 'demo', platform: mp && mp.master ? mp.master.platform : 'deriv', since: fo.since };
    }).sort((a, b) => a.since - b.since);
  }
  me(id) {
    const p = this.profiles.get(id);
    return { name: p ? p.name : 'Trader', follower: !!(p && p.follower), master: p && p.master ? { headline: p.master.headline, since: p.master.since, feed: p.master.feed, platform: p.master.platform, followers: this.#followerCount(id) } : null,
      following: this.following(id), followingCount: (this.byFollower.get(id) || new Set()).size };
  }
  // For the trade engine: who should copy a trade the master just made. Only followers whose role is on, following an active master.
  copyTargets(m) {
    const mp = this.profiles.get(m);
    if (!mp || !mp.master) return [];
    return [...(this.byMaster.get(m) || [])].filter((f) => { const p = this.profiles.get(f); return p && p.follower; })
      .map((f) => { const fo = this.follows.get(key(f, m)); return { follower: f, mode: fo.mode, stake: fo.stake, account: fo.account, maxOpen: fo.maxOpen, dailyLoss: fo.dailyLoss, sizing: fo.sizing, scale: fo.scale }; });
  }
  platformOf(m) { const p = this.profiles.get(m); return p && p.master ? p.master.platform : 'deriv'; }
  feedOf(m) { const p = this.profiles.get(m); return p && p.master ? p.master.feed : 'demo'; }
  // Masters the trade engine should watch: role on and at least one follower who can copy.
  activeMasters(platform) { return [...this.profiles].filter(([, p]) => p.master && (!platform || p.master.platform === platform)).map(([id]) => id).filter((id) => this.copyTargets(id).length > 0); }
  nameOf(id) { const p = this.profiles.get(id); return p ? p.name : 'Trader'; }

  // ---- saving (Telegram backup file). Only people with a role or a follow are written.
  exportState() {
    const profiles = {};
    for (const [id, p] of this.profiles) if (p.master || p.follower || this.byFollower.get(id)?.size || this.byMaster.get(id)?.size)
      profiles[id] = { name: p.name, nameSet: p.nameSet ? 1 : undefined, master: p.master, follower: p.follower };
    return { profiles, follows: [...this.follows.values()] };
  }
  importState(s) {
    if (!s || typeof s !== 'object') return 0;
    let n = 0;
    for (const [k, v] of Object.entries(s.profiles || {})) {
      const id = Number(k);
      if (!Number.isInteger(id) || !v || typeof v !== 'object') continue;
      const p = this.#profile(id);
      p.name = clean(v.name, LIMITS.name) || 'Trader'; if (v.nameSet) p.nameSet = true;
      if (v.master && typeof v.master === 'object') p.master = { headline: clean(v.master.headline, LIMITS.headline), since: Number(v.master.since) || this.now(), feed: FEEDS.includes(v.master.feed) ? v.master.feed : 'demo', platform: PLATFORMS.includes(v.master.platform) ? v.master.platform : 'deriv' };   // saved before platforms existed = Deriv Options
      if (v.follower && typeof v.follower === 'object') p.follower = { since: Number(v.follower.since) || this.now() };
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
        dailyLoss: Number(v.dailyLoss) >= LIMITS.lossMin && Number(v.dailyLoss) <= LIMITS.lossMax ? Math.round(Number(v.dailyLoss) * 100) / 100 : DEFAULTS.dailyLoss, since: Number(v.since) || this.now() });
      if (!this.byMaster.has(m)) this.byMaster.set(m, new Set());
      if (!this.byFollower.has(f)) this.byFollower.set(f, new Set());
      this.byMaster.get(m).add(f); this.byFollower.get(f).add(m);
    }
    return n;
  }
}
