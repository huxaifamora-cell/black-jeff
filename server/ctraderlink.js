// "Log in with cTrader" (TEST BUILD, read-only by default). The person signs in on cTrader's own page; we never see their password.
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
const PT_NAMES = { [PT.EXECUTION_EVENT]: 'execution event', 2132: 'order error event', 2131: 'trailing stop change', 2141: 'margin change', 2136: 'trader update' };   // the ones seen while watching an account

export class CTraderLink {
  constructor({ clientId = '', clientSecret = '', redirect = '', key = '', scope = 'accounts', now = () => Date.now(), fetchImpl = (...a) => fetch(...a), wsImpl = globalThis.WebSocket,
    urlFor = hostFor, ttlMs = 10 * 60 * 1000 } = {}) {
    Object.assign(this, { clientId, clientSecret, redirect, key, scope, now, fetchImpl, wsImpl, urlFor, ttlMs });
    this.pending = new Map();   // nonce -> { tgId, exp }   one-time, 10 minutes
    this.links = new Map();     // Telegram id -> { enc, expiresAt, linkedAt }   enc = encrypted JSON { a: access token, r: refresh token }
    this.cache = new Map();
    this.onChange = null;
  }
  get enabled() { return !!(this.clientId && this.clientSecret && this.redirect && String(this.key).length >= 32); }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break a login */ } }
  #sweep() { const t = this.now(); for (const [n, p] of this.pending) if (p.exp <= t) this.pending.delete(n); }

  // Step 1: a one-time nonce and the address of cTrader's login page. The server sets the nonce as a cookie, then sends the browser there.
  start(tgId) {
    this.#sweep();
    for (const [n, p] of this.pending) if (p.tgId === tgId) this.pending.delete(n);
    if (this.pending.size >= 5000) throw new Error('too many pending logins');
    const nonce = randomBytes(16).toString('hex');
    this.pending.set(nonce, { tgId, exp: this.now() + this.ttlMs });
    const q = new URLSearchParams({ client_id: this.clientId, redirect_uri: this.redirect, scope: this.scope, product: 'web', state: nonce });
    return { nonce, authUrl: `${AUTH_URL}?${q}` };
  }
  authUrlFor(nonce) {
    const p = typeof nonce === 'string' && /^[0-9a-f]{32}$/.test(nonce) ? this.pending.get(nonce) : null;
    if (!p || p.exp <= this.now()) return null;
    return `${AUTH_URL}?${new URLSearchParams({ client_id: this.clientId, redirect_uri: this.redirect, scope: this.scope, product: 'web', state: nonce })}`;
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
  #store(tgId, d) {
    const secs = Number(d.expiresIn) > 0 ? Number(d.expiresIn) : 3600;
    const prev = this.links.get(tgId);
    this.links.set(tgId, { enc: encryptToken(JSON.stringify({ a: d.accessToken, r: typeof d.refreshToken === 'string' ? d.refreshToken : '' }), this.key),
      expiresAt: this.now() + secs * 1000, linkedAt: prev ? prev.linkedAt : this.now() });
    this.cache.delete(tgId); this.#changed();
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
    this.#store(p.tgId, t.data);
    return { ok: true, tgId: p.tgId };
  }

  status(tgId) {
    const l = this.links.get(tgId);
    return l ? { linked: true, linkedAt: l.linkedAt, expiresAt: l.expiresAt } : { linked: false };
  }
  unlink(tgId) { this.cache.delete(tgId); const had = this.links.delete(tgId); if (had) this.#changed(); return had; }

  // The access token, renewed with the refresh token when it is about to end. Null when the person has to link again.
  async accessToken(tgId) {
    const l = this.links.get(tgId); if (!l) return null;
    let tok;
    try { tok = JSON.parse(decryptToken(l.enc, this.key)); } catch { this.unlink(tgId); return null; }
    if (l.expiresAt - this.now() > 60_000) return tok.a;
    if (!tok.r) { this.unlink(tgId); return null; }
    try {
      const t = await this.#tokenCall({ grant_type: 'refresh_token', refresh_token: tok.r });
      if (!t.ok) { this.unlink(tgId); return null; }
      this.#store(tgId, { ...t.data, refreshToken: t.data.refreshToken || tok.r });
      return t.data.accessToken;
    } catch { return null; }                                   // a network problem: keep the link, try again later
  }

  exportLinks() { return Object.fromEntries([...this.links].map(([id, v]) => [String(id), { enc: v.enc, expiresAt: v.expiresAt, linkedAt: v.linkedAt }])); }
  importLinks(obj) {
    if (!this.enabled || !obj || typeof obj !== 'object') return 0;
    let n = 0;
    for (const [k, v] of Object.entries(obj)) {
      const id = Number(k);
      if (!Number.isInteger(id) || !v || typeof v.enc !== 'string') continue;
      try { const t = JSON.parse(decryptToken(v.enc, this.key)); if (typeof t.a !== 'string') continue; } catch { continue; }   // wrong key or damaged: skipped
      this.links.set(id, { enc: v.enc, expiresAt: Number(v.expiresAt) || 0, linkedAt: Number(v.linkedAt) || this.now() }); n++;
    }
    return n;
  }

  // ---- the watch test: connect to one account, then record every event cTrader pushes while the person trades in cTrader's own platform.
  // Read-only: after the login calls it only listens (plus one list of open positions at the start and the end). Shows whether a master's trades can be seen live.
  async watch(tgId, { env = 'demo', ms = 60000 } = {}) {
    const e = env === 'live' ? 'live' : 'demo';
    const rep = { readOnly: this.scope === 'accounts', env: e, seconds: Math.round(ms / 1000), steps: [], timeline: [], executions: [], events: {}, positions: {} };
    const step = (name, ok, detail) => { rep.steps.push({ name, ok, ...(detail ? { detail } : {}) }); return ok; };
    const token = await this.accessToken(tgId);
    if (!step('cTrader login', !!token, token ? undefined : 'Not linked, or the login ended. Link cTrader again.')) return rep;
    const events = [], t0 = Date.now();
    let names = new Map();
    const ses = new CtSession(this.wsImpl, this.urlFor(e), { onEvent: (d) => {
      events.push(d);
      const at = Math.round((Date.now() - t0) / 1000), p = d.payload || {};
      if (rep.timeline.length < 40) rep.timeline.push({ atSecond: at, type: PT_NAMES[d.payloadType] || `type ${d.payloadType}`, executionType: p.executionType });
      if (d.payloadType === PT.EXECUTION_EVENT && rep.executions.length < 20) {
        const pos = p.position || {}, td = pos.tradeData || {};
        rep.executions.push({ atSecond: at, executionType: p.executionType, positionId: pos.positionId, symbol: names.get(String(td.symbolId)) || td.symbolId, side: td.tradeSide, volume: td.volume,
          price: pos.price, stopLoss: pos.stopLoss, takeProfit: pos.takeProfit, positionStatus: pos.positionStatus, hasDeal: !!p.deal, hasOrder: !!p.order });
      }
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
