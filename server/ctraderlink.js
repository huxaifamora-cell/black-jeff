// "Log in with cTrader". One kind of link only: everyone links with the trading permission (masters and followers alike). The person signs in on cTrader's own page; we never see their password.
// OAuth 2.0 (help.ctrader.com/open-api/account-authentication): scope "accounts" can read account information and statistics but cannot trade,
// scope "trading" is full access. Register the app at openapi.ctrader.com/apps; its redirect address must match CTRADER_REDIRECT exactly.
// cTrader's page is not documented to pass a "state" back, so the login is tied to the person's browser with a short-lived cookie instead.
// Tokens are stored encrypted (AES-256-GCM), in memory, and saved in the Telegram backup file like the Deriv links.
import { randomBytes } from 'node:crypto';
import { encryptToken, decryptToken, redact } from './derivlink.js';
import { CtSession, PT, isError, errorText } from './ctraderws.js';

export const AUTH_URL = 'https://id.ctrader.com/my/settings/openapi/grantingaccess/';
export const TOKEN_URL = 'https://openapi.ctrader.com/apps/token';
const hostFor = (env) => `wss://${env}.ctraderapi.com:5036`;
// Names of the events seen while watching an account (numbers from cTrader's own message list), and the readable names of the enums used in them.
const PT_NAMES = { [PT.EXECUTION_EVENT]: 'execution event', 2132: 'order error event', 2107: 'trailing stop change', 2141: 'margin change', 2147: 'login ended (token invalidated)',
  2148: 'client disconnected', 2164: 'account disconnected', 2131: 'price tick' };
export const EXEC = { 2: 'ORDER_ACCEPTED', 3: 'ORDER_FILLED', 4: 'ORDER_REPLACED', 5: 'ORDER_CANCELLED', 6: 'ORDER_EXPIRED', 7: 'ORDER_REJECTED', 8: 'ORDER_CANCEL_REJECTED', 9: 'SWAP', 10: 'DEPOSIT_WITHDRAW', 11: 'ORDER_PARTIAL_FILL', 12: 'BONUS_DEPOSIT_WITHDRAW' };
export const SIDE = { 1: 'BUY', 2: 'SELL' }, POSITION = { 1: 'OPEN', 2: 'CLOSED', 3: 'CREATED', 4: 'ERROR' };
export const nameOf = (map, v) => (typeof v === 'string' ? v : (map[v] || v));
// One execution event, boiled down: what happened, to which position, and (on a closing fill) the money result (grossProfit + swap + commission, scaled by moneyDigits).
export function execInfo(p, names, atSecond) {
  const pos = p.position || {}, td = pos.tradeData || {}, ord = p.order || {}, cpd = (p.deal && p.deal.closePositionDetail) || {};
  const digits = Number(cpd.moneyDigits) || 2;
  return { atSecond, executionType: p.executionType, executionName: nameOf(EXEC, p.executionType), positionId: pos.positionId, symbol: names.get(String(td.symbolId)) || td.symbolId,
    side: td.tradeSide, sideName: nameOf(SIDE, td.tradeSide), volume: td.volume, price: pos.price, stopLoss: pos.stopLoss, takeProfit: pos.takeProfit, positionStatus: pos.positionStatus,
    statusName: nameOf(POSITION, pos.positionStatus), closingOrder: ord.closingOrder, orderType: ord.orderType, isServerEvent: p.isServerEvent, hasDeal: !!p.deal, hasOrder: !!p.order, errorCode: p.errorCode,
    netProfit: cpd.grossProfit !== undefined ? (Number(cpd.grossProfit) + Number(cpd.swap || 0) + Number(cpd.commission || 0)) / 10 ** digits : undefined };
}

// Pick a symbol from the account's list by what the person typed: exact name, then names that start with it, then names that contain it, then descriptions.
// Blank means the default forex pairs. Returns the best match and up to 8 alternatives so the report can show what else matched.
export function matchSymbols(list, text) {
  const q = String(text || '').trim().toLowerCase();
  if (!q) {
    for (const n of ['EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD']) { const hit = list.find((x) => x.name === n); if (hit) return { pick: hit, others: [] }; }
    return { pick: null, others: [] };
  }
  const tiers = [(x) => x.name.toLowerCase() === q, (x) => x.name.toLowerCase().startsWith(q), (x) => x.name.toLowerCase().includes(q), (x) => (x.description || '').toLowerCase().includes(q)];
  const seen = new Set(), found = [];
  for (const t of tiers) for (const x of list) if (!seen.has(x.id) && t(x)) { seen.add(x.id); found.push(x); }
  return { pick: found[0] || null, others: found.slice(1, 9) };
}
const symbolList = (res) => ((res && res.payload && res.payload.symbol) || []).map((x) => ({ id: Number(x.symbolId), name: String(x.symbolName || ''), description: String(x.description || ''), ...(x.symbolCategoryId ? { categoryId: Number(x.symbolCategoryId) } : {}) }));

// Dollar value of one unit of an asset, from the broker's own prices: the broker names the chain of symbols that leads from the asset to USD
// (SYMBOLS_FOR_CONVERSION), and each symbol's latest hourly close gives the price. A symbol is multiplied when the asset is its base, divided when it is its quote.
// null when the broker has no chain or no recent price (the account then simply does not count for the rank).
const FX_SCALE = 100000, FX_TTL_MS = 10 * 60_000;
export async function rateToUsd(ses, acct, fromId, usdId, nowMs) {
  if (String(fromId) === String(usdId)) return 1;
  const r = await ses.ask(PT.SYMBOLS_FOR_CONVERSION_REQ, { ctidTraderAccountId: acct, firstAssetId: fromId, lastAssetId: usdId }, 8000);
  const chain = isError(r) ? [] : (r.payload.symbol || []);
  if (!chain.length || chain.length > 4) return null;
  let cur = String(fromId), rate = 1;
  for (const s of chain) {
    const tb = await ses.ask(PT.GET_TRENDBARS_REQ, { ctidTraderAccountId: acct, fromTimestamp: nowMs - 5 * 86400000, toTimestamp: nowMs, period: 9, symbolId: s.symbolId, count: 3 }, 10000);
    if (isError(tb)) return null;
    const bars = (tb.payload.trendbar || []).filter((b) => Number.isFinite(Number(b.low)));
    if (!bars.length) return null;
    const last = bars.reduce((m, b) => (Number(b.utcTimestampInMinutes) > Number(m.utcTimestampInMinutes) ? b : m));
    const price = (Number(last.low) + Number(last.deltaClose || 0)) / FX_SCALE;
    if (!(price > 0)) return null;
    if (String(s.baseAssetId) === cur) { rate *= price; cur = String(s.quoteAssetId); }
    else if (String(s.quoteAssetId) === cur) { rate /= price; cur = String(s.baseAssetId); }
    else return null;
  }
  return cur === String(usdId) && rate > 0 ? rate : null;
}

export class CTraderLink {
  constructor({ clientId = '', clientSecret = '', redirect = '', key = '', scope = 'trading', now = () => Date.now(), fetchImpl = (...a) => fetch(...a), wsImpl = globalThis.WebSocket,
    urlFor = hostFor, ttlMs = 10 * 60 * 1000 } = {}) {
    Object.assign(this, { clientId, clientSecret, redirect, key, scope, now, fetchImpl, wsImpl, urlFor, ttlMs });
    this.fxcache = new Map();      // "broker:asset id" -> { at, rate }   (dollar value of one unit of an account currency)
    this.pending = new Map();   // nonce -> { tgId, exp }   one-time, 10 minutes
    this.links = new Map();     // Telegram id -> { enc, expiresAt, linkedAt }   enc = encrypted JSON { a: access token, r: refresh token }
    this.cache = new Map();
    this.onChange = null;
  }
  get enabled() { return !!(this.clientId && this.clientSecret && this.redirect && String(this.key).length >= 32); }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break a login */ } }
  #sweep() { const t = this.now(); for (const [n, p] of this.pending) if (p.exp <= t) this.pending.delete(n); }

  // Step 1: a one-time nonce and the address of cTrader's login page. The server sets the nonce as a cookie, then sends the browser there.
  // Always the trading permission: there is only one kind of link. (Links saved earlier as read-only keep working for reading and are upgraded by linking again.)
  start(tgId) {
    this.#sweep();
    for (const [n, p] of this.pending) if (p.tgId === tgId) this.pending.delete(n);
    if (this.pending.size >= 5000) throw new Error('too many pending logins');
    const nonce = randomBytes(16).toString('hex'), sc = 'trading';
    this.pending.set(nonce, { tgId, exp: this.now() + this.ttlMs, scope: sc });
    return { nonce, scope: sc, authUrl: this.#authUrl(nonce, sc) };
  }
  #authUrl(nonce, sc) { return `${AUTH_URL}?${new URLSearchParams({ client_id: this.clientId, redirect_uri: this.redirect, scope: sc, product: 'web', state: nonce })}`; }
  authUrlFor(nonce) {
    const p = typeof nonce === 'string' && /^[0-9a-f]{32}$/.test(nonce) ? this.pending.get(nonce) : null;
    if (!p || p.exp <= this.now()) return null;
    return this.#authUrl(nonce, p.scope);
  }
  #take(nonce) {
    if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)) return null;
    const p = this.pending.get(nonce); this.pending.delete(nonce);
    return p && p.exp > this.now() ? p : null;
  }

  async #tokenCall(params) {
    // cTrader's token endpoint is a GET with the app secret in the address (as documented). The address is never logged or returned.
    const r = await this.fetchImpl(`${TOKEN_URL}?${new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, ...params })}`,
      { method: 'GET', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    const data = await r.json();
    return { ok: r.ok && data && typeof data.accessToken === 'string' && !!data.accessToken && !data.errorCode, status: r.status, data: data || {} };
  }
  #store(tgId, d, scope) {
    const secs = Number(d.expiresIn) > 0 ? Number(d.expiresIn) : 3600;
    const prev = this.links.get(tgId);
    this.links.set(tgId, { enc: encryptToken(JSON.stringify({ a: d.accessToken, r: typeof d.refreshToken === 'string' ? d.refreshToken : '' }), this.key),
      expiresAt: this.now() + secs * 1000, linkedAt: prev ? prev.linkedAt : this.now(), scope: scope || (prev && prev.scope) || this.scope });
    this.cache.delete(tgId); this.acache && this.acache.delete(tgId); this.#changed();
  }

  // Step 2: the callback. { nonce } comes from the browser's cookie. Returns { ok, tgId } or { ok: false, reason }. Never returns or logs the code or tokens.
  async finish({ nonce, state, code, error } = {}) {
    const p = this.#take(nonce);
    if (!p) return { ok: false, reason: 'This login link is invalid, already used, or expired. Start again from the app, in the same browser.' };
    if (state && state !== nonce) return { ok: false, reason: 'This login does not match the one you started. Start again from the app.' };
    if (error) return { ok: false, reason: 'The login was cancelled or refused.' };
    if (typeof code !== 'string' || !code || code.length > 2000) return { ok: false, reason: 'cTrader did not send a login code.' };
    let t;
    try { t = await this.#tokenCall({ grant_type: 'authorization_code', code, redirect_uri: this.redirect }); }
    catch { return { ok: false, reason: 'Could not reach cTrader to finish the login. Try again.' }; }
    if (!t.ok) return { ok: false, reason: `cTrader refused the login (${t.status}${typeof t.data.errorCode === 'string' ? ' ' + t.data.errorCode.slice(0, 40) : ''}).` };
    this.#store(p.tgId, t.data, p.scope);
    return { ok: true, tgId: p.tgId };
  }

  status(tgId) {
    const l = this.links.get(tgId);
    return l ? { linked: true, linkedAt: l.linkedAt, expiresAt: l.expiresAt, scope: l.scope || 'accounts' } : { linked: false };
  }
  canTrade(tgId) { return this.status(tgId).scope === 'trading'; }
  unlink(tgId) { this.cache.delete(tgId); this.acache && this.acache.delete(tgId); const had = this.links.delete(tgId); if (had) this.#changed(); return had; }

  // The access token (it lasts about 30 days, cTrader's own figure), renewed with the refresh token when it is about to end. The refresh token itself never expires,
  // so a link lasts until the person unlinks it. Nothing here ever deletes a link: a failed renewal only returns null (and is not retried for 10 minutes if cTrader refused it).
  // A refresh token works once, so callers at the same moment share one renewal.
  async accessToken(tgId) {
    const l = this.links.get(tgId); if (!l) return null;
    let tok;
    try { tok = JSON.parse(decryptToken(l.enc, this.key)); } catch { return null; }
    if (l.expiresAt - this.now() > 60_000) return tok.a;
    if (!tok.r) return null;
    if (l.refreshFailedAt && this.now() - l.refreshFailedAt < 10 * 60_000) return null;
    this.refreshing = this.refreshing || new Map();
    if (this.refreshing.has(tgId)) return this.refreshing.get(tgId);
    const run = (async () => {
      try {
        const t = await this.#tokenCall({ grant_type: 'refresh_token', refresh_token: tok.r });
        if (!t.ok) { const cur = this.links.get(tgId); if (cur) cur.refreshFailedAt = this.now(); return null; }
        this.#store(tgId, { ...t.data, refreshToken: t.data.refreshToken || tok.r }, l.scope);
        return t.data.accessToken;
      } catch { return null; }                                 // a network problem: keep the link, try again on the next call
    })().finally(() => this.refreshing.delete(tgId));
    this.refreshing.set(tgId, run);
    return run;
  }

  exportLinks() { return Object.fromEntries([...this.links].map(([id, v]) => [String(id), { enc: v.enc, expiresAt: v.expiresAt, linkedAt: v.linkedAt, scope: v.scope || 'accounts' }])); }
  importLinks(obj) {
    if (!this.enabled || !obj || typeof obj !== 'object') return 0;
    let n = 0;
    for (const [k, v] of Object.entries(obj)) {
      const id = Number(k);
      if (!Number.isInteger(id) || !v || typeof v.enc !== 'string') continue;
      try { const t = JSON.parse(decryptToken(v.enc, this.key)); if (typeof t.a !== 'string') continue; } catch { continue; }   // wrong key or damaged: skipped
      this.links.set(id, { enc: v.enc, expiresAt: Number(v.expiresAt) || 0, linkedAt: Number(v.linkedAt) || this.now(), scope: v.scope === 'trading' ? 'trading' : 'accounts' }); n++;
    }
    return n;
  }

  // Read-only: the symbols of the demo account whose name or description contains the text. Works with the read-only login. Nothing is traded.
  async symbols(tgId, query = '') {
    const rep = { steps: [], matches: [], total: 0 };
    const step = (name, ok, detail) => { rep.steps.push({ name, ok, ...(detail ? { detail } : {}) }); return ok; };
    const token = await this.accessToken(tgId);
    if (!step('cTrader login', !!token, token ? undefined : 'Not linked, or the login ended. Link cTrader again.')) return rep;
    const ses = new CtSession(this.wsImpl, this.urlFor('demo'));
    try {
      await ses.connect();
      const app = await ses.ask(PT.APP_AUTH_REQ, { clientId: this.clientId, clientSecret: this.clientSecret });
      if (!step('app login', !isError(app), isError(app) ? errorText(app) : undefined)) return rep;
      const l = await ses.ask(PT.ACCOUNTS_BY_TOKEN_REQ, { accessToken: token });
      if (!step('list accounts', !isError(l), isError(l) ? errorText(l) : undefined)) return rep;
      const acct = (l.payload.ctidTraderAccount || []).find((x) => !x.isLive);
      if (!step('find a demo account', !!acct, acct ? undefined : 'This login has no demo account.')) return rep;
      const au = await ses.ask(PT.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: acct.ctidTraderAccountId, accessToken: token });
      if (!step('account login', !isError(au), isError(au) ? errorText(au) : undefined)) return rep;
      const list = symbolList(await ses.ask(PT.SYMBOLS_REQ, { ctidTraderAccountId: acct.ctidTraderAccountId }));
      const q = String(query || '').trim().toLowerCase();
      const hits = q ? list.filter((x) => x.name.toLowerCase().includes(q) || x.description.toLowerCase().includes(q)) : list;
      rep.total = list.length; rep.matches = hits.slice(0, 60).map((x) => ({ name: x.name, description: x.description }));
      step(`search "${q}"`, true, `${hits.length} of ${list.length} symbols match${hits.length > 60 ? ' (first 60 shown)' : ''}`);
    } catch (e) { step('search stopped', false, e.message); }
    finally { ses.close(); }
    return rep;
  }

  // Read-only: every symbol of the person's demo account (name + description), for the Symbols settings page. Kept for an hour per person, and
  // asked for once at a time. Returns { ok, symbols: [{ name, description }], reason }. Nothing is traded.
  async allSymbols(tgId) {
    const hit = (this.symCache = this.symCache || new Map()).get(tgId), now = this.now();
    if (hit && now - hit.at < 60 * 60 * 1000) return { ok: true, symbols: hit.list };
    this.symBusy = this.symBusy || new Map();
    if (this.symBusy.has(tgId)) return this.symBusy.get(tgId);
    const run = (async () => {
      const token = await this.accessToken(tgId); if (!token) return { ok: false, reason: 'Not linked, or the login ended. Link cTrader again.' };
      const ses = new CtSession(this.wsImpl, this.urlFor('demo'));
      try {
        await ses.connect();
        const app = await ses.ask(PT.APP_AUTH_REQ, { clientId: this.clientId, clientSecret: this.clientSecret }); if (isError(app)) return { ok: false, reason: errorText(app) };
        const l = await ses.ask(PT.ACCOUNTS_BY_TOKEN_REQ, { accessToken: token }); if (isError(l)) return { ok: false, reason: errorText(l) };
        const acct = (l.payload.ctidTraderAccount || []).find((x) => !x.isLive); if (!acct) return { ok: false, reason: 'This login has no demo account to read the symbols from.' };
        const au = await ses.ask(PT.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: acct.ctidTraderAccountId, accessToken: token }); if (isError(au)) return { ok: false, reason: errorText(au) };
        const res = await ses.ask(PT.SYMBOLS_REQ, { ctidTraderAccountId: acct.ctidTraderAccountId }); if (isError(res)) return { ok: false, reason: errorText(res) };
        // The groups: cTrader's asset class (Forex, Indices, ...) is the index, its symbol category (Majors, US indices, ...) the sub-index. Not essential: without them everything is listed ungrouped.
        const cls = new Map(), cat = new Map();
        try {
          const ac = await ses.ask(PT.ASSET_CLASS_LIST_REQ, { ctidTraderAccountId: acct.ctidTraderAccountId }, 5000); if (!isError(ac)) for (const x of ac.payload.assetClass || []) cls.set(String(x.id), String(x.name || ''));
          const sc = await ses.ask(PT.SYMBOL_CATEGORY_REQ, { ctidTraderAccountId: acct.ctidTraderAccountId }, 5000); if (!isError(sc)) for (const x of sc.payload.symbolCategory || []) cat.set(String(x.id), { sub: String(x.name || ''), group: cls.get(String(x.assetClassId)) || '' });
        } catch { /* ungrouped */ }
        const list = symbolList(res).filter((x) => x.name).map((x) => { const c = cat.get(String(x.categoryId)) || {}; return { name: x.name, description: x.description, group: c.group || '', sub: c.sub || '' }; }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
        this.symCache.set(tgId, { at: this.now(), list }); return { ok: true, symbols: list };
      } catch (e) { return { ok: false, reason: e.message }; } finally { ses.close(); }
    })().finally(() => this.symBusy.delete(tgId));
    this.symBusy.set(tgId, run); return run;
  }

  // ---- the watch test: connect to one account, then record every event cTrader pushes while the person trades in cTrader's own platform.
  // Read-only: after the login calls it only listens (plus one list of open positions at the start and the end). Shows whether a master's trades can be seen live.
  async watch(tgId, { env = 'demo', ms = 60000 } = {}) {
    const e = env === 'live' ? 'live' : 'demo';
    const rep = { readOnly: !this.canTrade(tgId), env: e, seconds: Math.round(ms / 1000), steps: [], timeline: [], executions: [], events: {}, positions: {} };
    const step = (name, ok, detail) => { rep.steps.push({ name, ok, ...(detail ? { detail } : {}) }); return ok; };
    const token = await this.accessToken(tgId);
    if (!step('cTrader login', !!token, token ? undefined : 'Not linked, or the login ended. Link cTrader again.')) return rep;
    const events = [], t0 = Date.now();
    let names = new Map();
    const ses = new CtSession(this.wsImpl, this.urlFor(e), { onEvent: (d) => {
      events.push(d);
      const at = Math.round((Date.now() - t0) / 1000), p = d.payload || {};
      if (rep.timeline.length < 40) rep.timeline.push({ atSecond: at, type: PT_NAMES[d.payloadType] || `type ${d.payloadType}`, executionType: p.executionType });
      if (d.payloadType === PT.EXECUTION_EVENT && rep.executions.length < 20) rep.executions.push(execInfo(p, names, at));
    } });
    try {
      await ses.connect(); step(`connected (${e})`, true);
      const app = await ses.ask(PT.APP_AUTH_REQ, { clientId: this.clientId, clientSecret: this.clientSecret });
      if (!step('app login', !isError(app), isError(app) ? errorText(app) : undefined)) return rep;
      const l = await ses.ask(PT.ACCOUNTS_BY_TOKEN_REQ, { accessToken: token });
      if (!step('list accounts', !isError(l), isError(l) ? errorText(l) : undefined)) return rep;
      const acct = (l.payload.ctidTraderAccount || []).find((x) => !!x.isLive === (e === 'live'));
      if (!step(`find a ${e} account`, !!acct, acct ? `account ${acct.ctidTraderAccountId}` : `This login has no ${e} account.`)) return rep;
      const id = acct.ctidTraderAccountId;
      const au = await ses.ask(PT.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: id, accessToken: token });
      if (!step('account login', !isError(au), isError(au) ? errorText(au) : undefined)) return rep;
      const sy = await ses.ask(PT.SYMBOLS_REQ, { ctidTraderAccountId: id }).catch(() => null);
      names = new Map(((sy && sy.payload && sy.payload.symbol) || []).map((x) => [String(x.symbolId), x.symbolName]));
      const count = async () => { const r = await ses.ask(PT.RECONCILE_REQ, { ctidTraderAccountId: id }).catch(() => null); return r && !isError(r) ? (r.payload.position || []).length : null; };
      rep.positions.before = await count();
      step(`listening for ${rep.seconds} seconds`, true, `${rep.positions.before === null ? 'positions unknown' : rep.positions.before + ' open position(s)'} at the start`);
      await new Promise((r) => setTimeout(r, ms));
      rep.positions.after = await count();
    } catch (err) { step('watch stopped', false, err.message); }
    finally { ses.close(); }
    for (const d of events) {
      const t = PT_NAMES[d.payloadType] || `type ${d.payloadType}`, o = rep.events[t] || (rep.events[t] = { count: 0, samples: [] });
      o.count++; if (o.samples.length < 2) o.samples.push({ fields: Object.keys(d.payload || {}).slice(0, 40), body: redact(d.payload || {}) });
    }
    return rep;
  }

  // The person's cTrader accounts with balances (cached 10 seconds). Read-only calls: the card in the app uses it.
  async accounts(tgId) {
    const hit = this.acache && this.acache.get(tgId);
    if (hit && this.now() - hit.at < 10000) return hit.out;
    const token = await this.accessToken(tgId);
    if (!token) { const l = this.links.get(tgId); return { linked: false, expired: l ? false : undefined, ...(l && l.refreshFailedAt ? { needsRelink: true } : {}) }; }   // needsRelink: cTrader refused to renew (for example the app was removed in the cTrader ID settings)
    const st = this.status(tgId), out = { linked: true, scope: st.scope, expiresAt: st.expiresAt, accounts: [] };
    let list = null;
    for (const env of ['live', 'demo']) {
      const ses = new CtSession(this.wsImpl, this.urlFor(env));
      try {
        await ses.connect();
        const app = await ses.ask(PT.APP_AUTH_REQ, { clientId: this.clientId, clientSecret: this.clientSecret });
        if (isError(app)) { out.error = 'cTrader refused the app login.'; continue; }
        if (!list) { const l = await ses.ask(PT.ACCOUNTS_BY_TOKEN_REQ, { accessToken: token }); if (isError(l)) { out.error = 'Could not list your accounts.'; continue; } list = l.payload; out.permission = list.permissionScope; }
        for (const a of (list.ctidTraderAccount || []).filter((x) => !!x.isLive === (env === 'live'))) {
          const row = { id: a.ctidTraderAccountId, live: !!a.isLive, login: a.traderLogin, broker: a.brokerTitleShort };
          out.accounts.push(row);
          const au = await ses.ask(PT.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: a.ctidTraderAccountId, accessToken: token });
          if (isError(au)) { row.error = 'Could not open this account.'; continue; }
          const tr = await ses.ask(PT.TRADER_REQ, { ctidTraderAccountId: a.ctidTraderAccountId });
          if (!isError(tr) && tr.payload.trader) {
            const t = tr.payload.trader; row.balance = Number(t.balance) / 10 ** (Number(t.moneyDigits) || 2); row.hedged = t.accountType === 0 || t.accountType === 'HEDGED';
            try {      // the account's currency = the name of its deposit asset (needed by the rank by live balance, whose targets are in USD)
              if (t.depositAssetId !== undefined && t.depositAssetId !== null) {
                const al = await ses.ask(PT.ASSET_LIST_REQ, { ctidTraderAccountId: a.ctidTraderAccountId }, 5000);
                if (!isError(al)) {
                  const assets = al.payload.asset || [], as = assets.find((x) => String(x.assetId) === String(t.depositAssetId));
                  if (as && as.name) row.currency = String(as.name).toUpperCase();
                  // A live account held in another currency counts for the rank by its dollar value (the broker's own prices, kept 10 minutes).
                  const usdAsset = assets.find((x) => String(x.name || '').toUpperCase() === 'USD');
                  if (row.live && row.currency && row.currency !== 'USD' && usdAsset) {
                    const fk = `${a.brokerTitleShort || ''}:${t.depositAssetId}`, fh = this.fxcache.get(fk);
                    let rate = fh && this.now() - fh.at < FX_TTL_MS ? fh.rate : undefined;
                    if (rate === undefined) { try { rate = await rateToUsd(ses, a.ctidTraderAccountId, t.depositAssetId, usdAsset.assetId, this.now()); } catch { rate = null; } if (rate !== null) this.fxcache.set(fk, { at: this.now(), rate }); }
                    if (rate && Number.isFinite(row.balance)) row.usd = Math.round(row.balance * rate * 100) / 100;
                  }
                }
              }
            } catch { /* no currency: shown without one */ }
          }
        }
      } catch { out.error = 'Could not reach cTrader right now.'; }
      finally { ses.close(); }
    }
    if (!this.acache) this.acache = new Map();
    if (!out.error) this.acache.set(tgId, { at: this.now(), out });
    return out;
  }

  // ---- the follower-side test (DEMO ONLY): the smallest market order on a major pair, then stop loss and take profit on the new position, then close it.
  // Needs a login with the "trading" scope. Safety: only the demo connection and an account with isLive false are ever used; a read-only login is refused before
  // anything is sent; the order volume is always the symbol's own smallest allowed size (no extra cap).
  async orderTest(tgId, { settleMs = 6000, symbol = '' } = {}) {
    const rep = { demoOnly: true, steps: [], executions: [], events: {}, balance: {} };
    const step = (name, ok, detail) => { rep.steps.push({ name, ok, ...(detail ? { detail } : {}) }); return ok; };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const token = await this.accessToken(tgId);
    if (!step('cTrader login', !!token, token ? undefined : 'Not linked, or the login ended. Link cTrader again.')) return rep;
    const events = [], t0 = Date.now(); let names = new Map();
    const ses = new CtSession(this.wsImpl, this.urlFor('demo'), { onEvent: (d) => events.push(d) });
    const waitFor = async (pred, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const hit = events.find(pred); if (hit) return hit; await sleep(20); } return null; };
    const isExec = (e, types) => e.payloadType === PT.EXECUTION_EVENT && e.payload && types.includes(nameOf(EXEC, e.payload.executionType));
    let id = null, positionId = null, volume = 0, closed = false;
    try {
      await ses.connect(); step('connected (demo)', true);
      const app = await ses.ask(PT.APP_AUTH_REQ, { clientId: this.clientId, clientSecret: this.clientSecret });
      if (!step('app login', !isError(app), isError(app) ? errorText(app) : undefined)) return rep;
      const l = await ses.ask(PT.ACCOUNTS_BY_TOKEN_REQ, { accessToken: token });
      if (!step('list accounts', !isError(l), isError(l) ? errorText(l) : undefined)) return rep;
      const scope = String(l.payload.permissionScope);
      if (!step('this login can trade', scope === '1' || scope === 'SCOPE_TRADE', scope === '1' || scope === 'SCOPE_TRADE' ? undefined : `It is read-only (permission ${scope}). Unlink and Link cTrader again (it now always asks for the trading permission). Nothing was sent.`)) return rep;
      const acct = (l.payload.ctidTraderAccount || []).find((x) => !x.isLive);
      if (!step('find a DEMO account', !!acct, acct ? `account ${acct.ctidTraderAccountId}` : 'This login has no demo account. Nothing was sent.')) return rep;
      id = acct.ctidTraderAccountId;
      const au = await ses.ask(PT.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: id, accessToken: token });
      if (!step('account login', !isError(au), isError(au) ? errorText(au) : undefined)) return rep;
      const tr0 = await ses.ask(PT.TRADER_REQ, { ctidTraderAccountId: id });
      const digits = Number(tr0.payload && tr0.payload.trader && tr0.payload.trader.moneyDigits) || 2;
      const bal = (r) => (r && r.payload && r.payload.trader ? Number(r.payload.trader.balance) / 10 ** digits : null);
      rep.balance.before = bal(tr0);
      const sy = await ses.ask(PT.SYMBOLS_REQ, { ctidTraderAccountId: id });
      const list = symbolList(sy);
      names = new Map(list.map((x) => [String(x.id), x.name]));
      const m = matchSymbols(list, symbol);
      const alt = m.others.length ? ` (also matched: ${m.others.map((x) => x.name).join(', ')})` : '';
      if (!step(symbol ? `find the symbol "${String(symbol).slice(0, 40)}"` : 'find a major pair', !!m.pick,
        m.pick ? `${m.pick.name}${m.pick.description && m.pick.description !== m.pick.name ? ' - ' + m.pick.description : ''}${alt}` : (symbol ? 'No symbol matched. Use Search symbols to see the exact names. Nothing was sent.' : 'None of EURUSD, GBPUSD, USDJPY, AUDUSD is available. Nothing was sent.'))) return rep;
      const wanted = [String(m.pick.id), m.pick.name];
      const symbolId = Number(wanted[0]);
      const det = await ses.ask(PT.SYMBOL_BY_ID_REQ, { ctidTraderAccountId: id, symbolId: [symbolId] });
      const sym = det.payload && det.payload.symbol && det.payload.symbol[0];
      volume = Number(sym && sym.minVolume);
      rep.symbol = { name: wanted[1], symbolId, minVolume: sym && sym.minVolume, stepVolume: sym && sym.stepVolume, maxVolume: sym && sym.maxVolume, digits: sym && sym.digits, lotSize: sym && sym.lotSize };
      if (!step('smallest allowed size', Number.isFinite(volume) && volume > 0, Number.isFinite(volume) && volume > 0 ? `volume ${volume} (in hundredths of a unit, so ${volume / 100} units)` : `cTrader gave no usable minimum size (${sym && sym.minVolume}). Nothing was sent.`)) return rep;

      const ord = await ses.ask(PT.NEW_ORDER_REQ, { ctidTraderAccountId: id, symbolId, orderType: 1, tradeSide: 1, volume, comment: 'bjeff demo test', label: 'bjeff-test' });
      events.push(ord);
      if (!step('send the market order (DEMO)', !isError(ord) && !(ord.payload && ord.payload.errorCode), isError(ord) || (ord.payload && ord.payload.errorCode) ? errorText(ord) : undefined)) return rep;
      positionId = ord.payload.position && ord.payload.position.positionId;
      const fill = await waitFor((e) => isExec(e, ['ORDER_FILLED']) && e.payload.position && !(e.payload.order && e.payload.order.closingOrder), settleMs);
      const err = events.find((e) => e.payloadType === 2132);
      if (!step('order filled', !!fill, fill ? undefined : (err ? errorText(err) : `No fill within ${settleMs / 1000} seconds.`))) return rep;
      positionId = fill.payload.position.positionId; volume = Number(fill.payload.position.tradeData.volume) || volume;
      const price = Number(fill.payload.position.price);
      step('position opened', true, `position ${positionId}, price ${price}`);

      // A market order cannot carry stop loss / take profit: they are set on the new position with a separate request.
      const dec = Number(sym.digits) || 5, dist = price * 0.005, round = (n) => Math.round(n * 10 ** dec) / 10 ** dec;
      const am = await ses.ask(PT.AMEND_POSITION_SLTP_REQ, { ctidTraderAccountId: id, positionId, stopLoss: round(price - dist), takeProfit: round(price + dist) });
      events.push(am);
      step('set stop loss and take profit on the position', !isError(am) && !(am.payload && am.payload.errorCode), isError(am) || (am.payload && am.payload.errorCode) ? errorText(am) : `SL ${round(price - dist)}, TP ${round(price + dist)}`);
      await sleep(Math.min(800, settleMs));

      const cl = await ses.ask(PT.CLOSE_POSITION_REQ, { ctidTraderAccountId: id, positionId, volume });
      events.push(cl);
      const shut = await waitFor((e) => isExec(e, ['ORDER_FILLED']) && e.payload.position && String(e.payload.position.positionId) === String(positionId) && (nameOf(POSITION, e.payload.position.positionStatus) === 'CLOSED' || (e.payload.order && e.payload.order.closingOrder)), settleMs);
      closed = !!shut;
      step('close the position', closed, closed ? undefined : (isError(cl) ? errorText(cl) : 'No closing fill seen. A last try follows.'));
      await sleep(300);
      rep.balance.after = bal(await ses.ask(PT.TRADER_REQ, { ctidTraderAccountId: id }));
      if (rep.balance.before !== null && rep.balance.after !== null) rep.balance.change = Math.round((rep.balance.after - rep.balance.before) * 100) / 100;
    } catch (e) { step('test stopped', false, e.message); }
    finally {
      if (positionId && !closed && id) {                                  // never leave the demo position open if we can help it
        try { const r = await ses.ask(PT.CLOSE_POSITION_REQ, { ctidTraderAccountId: id, positionId, volume }, 5000); step('close (last try)', !isError(r) && !(r.payload && r.payload.errorCode), isError(r) ? errorText(r) : undefined); }
        catch (e) { step('close (last try)', false, e.message); }
      }
      ses.close();
    }
    rep.executions = events.filter((e) => e.payloadType === PT.EXECUTION_EVENT).slice(0, 20).map((e) => execInfo(e.payload, names, null));
    for (const d of events) {
      const t = PT_NAMES[d.payloadType] || `type ${d.payloadType}`, o = rep.events[t] || (rep.events[t] = { count: 0, samples: [] });
      o.count++; if (o.samples.length < 2) o.samples.push({ fields: Object.keys(d.payload || {}).slice(0, 40), body: redact(d.payload || {}) });
    }
    return rep;
  }

  // ---- the test: what does cTrader give us for this login? Read-only calls only (list accounts, trader, open positions, symbols).
  async report(tgId) {
    if (!this.links.has(tgId)) return { linked: false };
    const hit = this.cache.get(tgId);
    if (hit && this.now() - hit.at < 10000) return hit.report;
    const token = await this.accessToken(tgId);
    if (!token) return { linked: false, expired: true };
    const st = this.status(tgId);
    const rep = { linked: true, scopeRequested: this.scope, expiresAt: st.expiresAt, steps: [], accounts: [] };
    const step = (name, ok, detail) => rep.steps.push({ name, ok, ...(detail ? { detail } : {}) });
    let list = null;
    for (const env of ['live', 'demo']) {                                   // the two environments are separate connections
      const ses = new CtSession(this.wsImpl, this.urlFor(env));
      try {
        await ses.connect(); step(`connected (${env})`, true);
        const app = await ses.ask(PT.APP_AUTH_REQ, { clientId: this.clientId, clientSecret: this.clientSecret });
        if (isError(app)) { step(`app login (${env})`, false, errorText(app)); continue; }
        step(`app login (${env})`, true);
        if (!list) {
          const l = await ses.ask(PT.ACCOUNTS_BY_TOKEN_REQ, { accessToken: token });
          if (isError(l)) { step('list accounts', false, errorText(l)); continue; }
          list = l.payload; rep.permissionScope = list.permissionScope;
          step('list accounts', true, `${(list.ctidTraderAccount || []).length} account(s)`);
        }
        for (const a of (list.ctidTraderAccount || []).filter((x) => !!x.isLive === (env === 'live'))) {
          const id = a.ctidTraderAccountId, out = { id, live: !!a.isLive, login: a.traderLogin, broker: a.brokerTitleShort, fields: Object.keys(a) };
          rep.accounts.push(out);
          const au = await ses.ask(PT.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: id, accessToken: token });
          if (isError(au)) { out.error = errorText(au); step(`account login (${id})`, false, out.error); continue; }
          const tr = await ses.ask(PT.TRADER_REQ, { ctidTraderAccountId: id });
          if (!isError(tr) && tr.payload.trader) {
            const t = tr.payload.trader, digits = Number(t.moneyDigits) || 2;
            Object.assign(out, { balance: Number(t.balance) / 10 ** digits, moneyDigits: digits, accountType: t.accountType, leverageInCents: t.leverageInCents, brokerName: t.brokerName, traderFields: Object.keys(t) });
          } else out.error = errorText(tr);
          const sy = await ses.ask(PT.SYMBOLS_REQ, { ctidTraderAccountId: id }).catch(() => null);
          const names = new Map(((sy && sy.payload && sy.payload.symbol) || []).map((s) => [String(s.symbolId), s.symbolName]));
          const rc = await ses.ask(PT.RECONCILE_REQ, { ctidTraderAccountId: id });
          if (!isError(rc)) {
            const pos = rc.payload.position || [];
            out.positions = pos.map((p) => ({ positionId: p.positionId, symbol: names.get(String(p.tradeData && p.tradeData.symbolId)) || (p.tradeData && p.tradeData.symbolId), side: p.tradeData && p.tradeData.tradeSide,
              volume: p.tradeData && p.tradeData.volume, price: p.price, stopLoss: p.stopLoss, takeProfit: p.takeProfit, openTimestamp: p.tradeData && p.tradeData.openTimestamp }));
            out.positionFields = pos[0] ? Object.keys(pos[0]) : [];
            out.symbolsKnown = names.size;
          } else out.positionsError = errorText(rc);
          step(`read account ${id} (${env})`, !out.error && !out.positionsError, out.error || out.positionsError);
        }
      } catch (e) { step(`${env} connection`, false, e.message); }
      finally { ses.close(); }
    }
    rep.accounts = redact(rep.accounts);
    this.cache.set(tgId, { at: this.now(), report: rep });
    return rep;
  }
}
