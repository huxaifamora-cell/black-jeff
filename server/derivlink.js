// "Log in with Deriv" link (TEST BUILD). Deriv's new OAuth 2.0 login with PKCE: the person signs in on Deriv's own page and is sent
// back to /link/callback. We never see their password. The login token is kept encrypted (AES-256-GCM), in memory only for now.
// The probe() call answers the open questions: what Deriv returns for the accounts, the live balance, and the MT5 account list.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const AUTH_URL = 'https://auth.deriv.com/oauth2/auth';
export const TOKEN_URL = 'https://auth.deriv.com/oauth2/token';
export const API_BASE = 'https://api.derivws.com';

export const challengeOf = (verifier) => createHash('sha256').update(verifier).digest('base64url');
const keyBytes = (key) => createHash('sha256').update(String(key)).digest();

// blob = base64(iv 12 | auth tag 16 | ciphertext). A wrong key or a changed byte makes decryptToken throw.
export function encryptToken(plain, key) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', keyBytes(key), iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
export function decryptToken(blob, key) {
  const b = Buffer.from(String(blob), 'base64');
  if (b.length < 29) throw new Error('bad token blob');
  const d = createDecipheriv('aes-256-gcm', keyBytes(key), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

// ---- wallet balances (what the Deriv home page shows). Deriv's answer shape has not been confirmed from here, so this reads it defensively and gives up
// (returns no accounts) when it finds nothing usable; balances() then falls back to the Options accounts list.
const num = (v) => {
  if (v && typeof v === 'object') v = v.amount ?? v.value ?? v.balance;
  if (v === '' || v == null) return null;
  const n = Number(v); return Number.isFinite(n) ? n : null;
};
// Deriv's wallet entries carry their money under "balances" (not "balance"). The exact inside has not been confirmed, so this accepts a list, an object
// with an amount, or an object keyed by currency (preferring a "native" part over a converted one), and gives up with null when nothing numeric is found.
export function pickBalance(x, key = '', depth = 0) {
  if (x == null || depth > 3) return null;
  if (typeof x !== 'object') { const n = num(x); return n === null ? null : { balance: n, currency: /^[A-Za-z]{3,10}$/.test(key) ? key : '' }; }
  if (Array.isArray(x)) { for (const el of x) { const r = pickBalance(el, '', depth + 1); if (r) return r; } return null; }
  const direct = num(x.balance) ?? num(x.available) ?? num(x.available_balance) ?? num(x.amount) ?? num(x.total);
  const cur = String(x.currency || x.currency_code || x.native_currency || '').slice(0, 10);
  if (direct !== null) return { balance: direct, currency: cur || (/^[A-Za-z]{3,10}$/.test(key) ? key : '') };
  const entries = Object.entries(x).sort(([a], [b]) => (/native|own|wallet/i.test(b) ? 1 : 0) - (/native|own|wallet/i.test(a) ? 1 : 0));
  for (const [k, v] of entries) { const r = pickBalance(v, k, depth + 1); if (r) return { balance: r.balance, currency: r.currency || cur }; }
  return null;
}
// The USD-converted balance of one wallet entry (the wallet call asks for conversion_currency=USD). Where Deriv puts it is not confirmed from here, so this
// looks in the likely places: a flat field, a "converted" object, or inside "balances" (a USD element, a USD key, or a key that says converted). null when none.
const asUsd = (x) => { const r = pickBalance(x); return r && (!r.currency || /^USD/i.test(r.currency)) && r.balance >= 0 ? r.balance : null; };
export function pickUsd(a) {
  if (!a || typeof a !== 'object') return null;
  for (const k of ['converted_balance', 'balance_converted', 'balance_in_usd', 'usd_balance', 'balance_usd', 'conversion_balance', 'converted_amount']) { const n = num(a[k]); if (n !== null && n >= 0) return n; }
  for (const k of ['converted', 'conversion', 'converted_balances', 'converted_balance_in_usd']) if (a[k] != null) { const n = asUsd(a[k]); if (n !== null) return n; }
  const b = a.balances;
  if (Array.isArray(b)) { for (const el of b) if (el && typeof el === 'object' && /^USD$/i.test(String(el.currency || el.currency_code || ''))) { const n = asUsd(el); if (n !== null) return n; } }
  else if (b && typeof b === 'object') for (const [k, v] of Object.entries(b)) if (/convert|conversion/i.test(k) || /^usd$/i.test(k)) { const n = asUsd(v); if (n !== null) return n; }
  return null;
}
export function walletAccounts(body) {
  const arr = Array.isArray(body) ? body : (body && (body.data && body.data.wallets) || body && body.wallets || body && body.data || body && body.accounts) || [];
  const out = [];
  for (const a of Array.isArray(arr) ? arr : []) {
    if (!a || typeof a !== 'object') continue;
    const id = String(a.account_id || a.wallet_id || a.accountId || a.loginid || a.id || '').slice(0, 30);
    const kind = String(a.account_type || a.type || '').toLowerCase();
    const demo = kind === 'demo' || kind === 'virtual' || a.is_virtual === true || a.is_virtual === 1 || a.is_demo === true || /^(VRW|VRT|DEMO)/i.test(id);
    let balance = num(a.balance), currency = String(a.currency || '').slice(0, 10);
    if (balance === null && a.balances != null) { const b = pickBalance(a.balances); if (b) { balance = b.balance; currency = currency || b.currency; } }
    if (!id || balance === null) continue;
    const row = { id, type: demo ? 'demo' : 'live', currency, balance };
    if (!demo && currency.toUpperCase() !== 'USD') { const usd = pickUsd(a); if (usd !== null) row.usd = usd; }   // a non-USD wallet carries its dollar value so the rank can count it
    out.push(row);
  }
  return out;
}
// Field names only (never values) of a wallet answer, so a note on screen can say what shape Deriv sent.
export function shapeHint(body) {
  const kind = (v, d = 0) => {
    if (Array.isArray(v)) return `list[${v.length}]${v.length && d < 3 ? ' of ' + kind(v[0], d + 1) : ''}`;
    if (v && typeof v === 'object') return d < 3 ? '{' + Object.entries(v).slice(0, 10).map(([k, x]) => `${k}: ${kind(x, d + 1)}`).join(', ') + '}' : 'object';
    return v === null ? 'null' : typeof v;
  };
  return `shape ${kind(body)}`.slice(0, 400);
}
// The total Deriv shows (converted to USD) when the answer carries one; null otherwise.
export function walletTotal(body) {
  const b = body && typeof body === 'object' ? (body.data && !Array.isArray(body.data) ? { ...body, ...body.data } : body) : null;
  if (!b) return null;
  const t = num(b.total) ?? num(b.total_balance) ?? num(b.total_assets) ?? num(b.total_in_conversion_currency);
  return t;
}

const SECRET_KEY = /token|otp|secret|password|authorization/i;
// Copy of a Deriv answer that is safe to show the person: secret-looking fields and wss:// addresses (they carry the one-time password) are hidden.
export function redact(v, depth = 0) {
  if (depth > 6) return '[deep]';
  if (typeof v === 'string') return /^wss?:\/\//i.test(v) ? '[hidden address]' : v.slice(0, 300);
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redact(x, depth + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEY.test(k) ? '[hidden]' : redact(x, depth + 1)]));
  return v;
}
// IB / affiliate probe: Deriv's docs list no field that names the affiliate a client signed up under, so this looks at everything the test already reads
// (account list, wallets, account settings, account status) for any key that looks like an affiliate, referral, IB or partner detail. Only the matching keys are kept
// (their values go through redact), never the rest of the settings answer (it holds personal details).
const AFFILIATE_KEY = /affiliate|referr|referal|introduc|partner|utm_|campaign|(^|_)ib(_|$)|^t$/i;
export function findAffiliate(v, path = '', depth = 0, out = []) {
  if (v == null || depth > 6 || out.length >= 30) return out;
  if (Array.isArray(v)) { v.slice(0, 50).forEach((x, i) => findAffiliate(x, `${path}[${i}]`, depth + 1, out)); return out; }
  if (typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      const here = path ? `${path}.${k}` : k;
      if (AFFILIATE_KEY.test(k)) out.push({ path: here, value: typeof x === 'string' && !/^wss?:\/\//i.test(x) ? x.slice(0, 300) : redact(x) });   // an affiliate token is a public referral code, so it is shown (nested secrets still hidden)
      else findAffiliate(x, here, depth + 1, out);
    }
  }
  return out;
}
const findWss = (v, depth = 0) => {
  if (typeof v === 'string') return /^wss:\/\//i.test(v) ? v : null;
  if (depth > 5 || !v || typeof v !== 'object') return null;
  for (const x of Object.values(v)) { const r = findWss(x, depth + 1); if (r) return r; }
  return null;
};

// One WebSocket conversation: send every payload, collect the answers by req_id, close. Never throws.
export function wsAsk(WS, url, payloads, ms = 15000) {
  return new Promise((resolve) => {
    const out = []; let ws = null, settled = false, t = null;
    const done = (err) => { if (settled) return; settled = true; clearTimeout(t); try { ws && ws.close(); } catch { /* closed */ } resolve({ replies: out, error: err || null }); };
    t = setTimeout(() => done('timeout'), ms);
    try { ws = new WS(url); } catch (e) { return done(e.message); }
    ws.onopen = () => payloads.forEach((p, i) => ws.send(JSON.stringify({ ...p, req_id: i + 1 })));
    ws.onmessage = (ev) => {
      let d; try { d = JSON.parse(String(ev.data)); } catch { return; }
      if (d && d.req_id >= 1 && d.req_id <= payloads.length) { out[d.req_id - 1] = d; if (payloads.every((_, i) => out[i])) done(); }
    };
    ws.onerror = () => done('connection error');
    ws.onclose = () => done(out.length ? null : 'closed');
  });
}

export class DerivLink {
  constructor({ clientId = '', redirect = '', key = '', scope = 'trade', now = () => Date.now(), fetchImpl = (...a) => fetch(...a), wsImpl = globalThis.WebSocket, stateTtlMs = 10 * 60 * 1000 } = {}) {
    Object.assign(this, { clientId, redirect, key, scope, now, fetchImpl, wsImpl, stateTtlMs });
    this.pending = new Map();      // state -> { tgId, verifier, exp }   one-time, 10 minutes
    this.links = new Map();        // Telegram id -> { enc, expiresAt, linkedAt }   token encrypted, memory only
    this.cache = new Map();        // Telegram id -> { at, report }   (the test page)
    this.bcache = new Map();       // Telegram id -> { at, out }      (balances shown in the app)
    this.onChange = null;          // called whenever the set of links changes (used to save them in the Telegram backup)
  }

  get enabled() { return !!(this.clientId && this.redirect && String(this.key).length >= 32); }

  #sweep() { const t = this.now(); for (const [s, p] of this.pending) if (p.exp <= t) this.pending.delete(s); }

  // Step 1: the address to send the person to. A new start replaces an older unused one of the same person.
  start(tgId) {
    this.#sweep();
    for (const [s, p] of this.pending) if (p.tgId === tgId) this.pending.delete(s);
    if (this.pending.size >= 5000) throw new Error('too many pending logins');
    const state = randomBytes(16).toString('hex'), verifier = randomBytes(48).toString('base64url');
    this.pending.set(state, { tgId, verifier, exp: this.now() + this.stateTtlMs });
    const q = new URLSearchParams({ response_type: 'code', client_id: this.clientId, redirect_uri: this.redirect, scope: this.scope,
      state, code_challenge: challengeOf(verifier), code_challenge_method: 'S256' });
    return { url: `${AUTH_URL}?${q}`, state };
  }

  // The state is single use: looked up once and removed, whether or not the rest of the callback turns out fine.
  #take(state) {
    if (typeof state !== 'string' || !/^[0-9a-f]{32}$/.test(state)) return null;
    const p = this.pending.get(state); this.pending.delete(state);
    return p && p.exp > this.now() ? p : null;
  }

  // Step 2: the callback. Returns { ok: true, tgId } or { ok: false, reason }. Never logs or returns the code or the token.
  async finish({ state, code, error } = {}) {
    const p = this.#take(state);
    if (!p) return { ok: false, reason: 'This login link is invalid, already used, or expired. Start again from the app.' };
    if (error) return { ok: false, reason: 'The login was cancelled or refused.' };
    if (typeof code !== 'string' || !code || code.length > 2000) return { ok: false, reason: 'Deriv did not send a login code.' };
    let r, data;
    try {
      r = await this.fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: this.clientId, code, code_verifier: p.verifier, redirect_uri: this.redirect }) });
      data = await r.json();
    } catch (e) { return { ok: false, reason: 'Could not reach Deriv to finish the login. Try again.' }; }
    if (!r.ok || !data || typeof data.access_token !== 'string' || !data.access_token) {
      return { ok: false, reason: `Deriv refused the login (${r.status}${data && typeof data.error === 'string' ? ' ' + data.error.slice(0, 40) : ''}).` };
    }
    const secs = Number(data.expires_in) > 0 ? Number(data.expires_in) : 3600;
    this.links.set(p.tgId, { enc: encryptToken(data.access_token, this.key), expiresAt: this.now() + secs * 1000, linkedAt: this.now() });
    this.cache.delete(p.tgId); this.bcache.delete(p.tgId);
    this.#changed();
    return { ok: true, tgId: p.tgId };
  }

  status(tgId) {
    const l = this.links.get(tgId);
    if (l && l.expiresAt <= this.now()) { this.links.delete(tgId); this.#changed(); return { linked: false, expired: true }; }
    return l ? { linked: true, linkedAt: l.linkedAt, expiresAt: l.expiresAt } : { linked: false };
  }
  // A link that cannot be decrypted (the key was changed) is dropped: the person simply links again.
  token(tgId) {
    if (!this.status(tgId).linked) return null;
    try { return decryptToken(this.links.get(tgId).enc, this.key); }
    catch { this.links.delete(tgId); this.cache.delete(tgId); this.bcache.delete(tgId); this.#changed(); return null; }
  }
  unlink(tgId) { this.cache.delete(tgId); this.bcache.delete(tgId); const had = this.links.delete(tgId); if (had) this.#changed(); return had; }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break a login */ } }

  // Saved links (for the Telegram backup file): only the ENCRYPTED token is written, never the plain one. The key stays in the server settings.
  exportLinks() {
    const t = this.now();
    return Object.fromEntries([...this.links].filter(([, v]) => v.expiresAt > t).map(([id, v]) => [String(id), { enc: v.enc, expiresAt: v.expiresAt, linkedAt: v.linkedAt }]));
  }
  importLinks(obj) {
    if (!this.enabled || !obj || typeof obj !== 'object') return 0;
    const t = this.now(); let n = 0;
    for (const [k, v] of Object.entries(obj)) {
      const id = Number(k);
      if (!Number.isInteger(id) || !v || typeof v.enc !== 'string' || !(Number(v.expiresAt) > t)) continue;
      try { decryptToken(v.enc, this.key); } catch { continue; }                 // wrong key or damaged: skipped
      this.links.set(id, { enc: v.enc, expiresAt: Number(v.expiresAt), linkedAt: Number(v.linkedAt) || t }); n++;
    }
    return n;
  }

  // What the app shows: the person's Live and Demo balances. One REST call, cached for 10 seconds. Errors are kept short and never carry Deriv's text.
  async balances(tgId) {
    const st = this.status(tgId);
    if (!st.linked) return { linked: false, expired: !!st.expired };
    const hit = this.bcache.get(tgId);
    if (hit && this.now() - hit.at < 10000) return hit.out;
    const tok = this.token(tgId);
    if (!tok) return { linked: false };
    let out, walletNote = null;
    // The Deriv home page balance: the wallets (needs the payment permission, which the link asks for). Falls back to the Options accounts below.
    if (/\bpayment\b/.test(this.scope)) {
      try {
        const w = await this.#call('/wallet/v1/wallets?conversion_currency=USD', tok);
        if (w.status === 200) {
          const accounts = walletAccounts(w.body);
          if (accounts.length) {
            out = { linked: true, expiresAt: st.expiresAt, accounts, source: 'wallet', total: walletTotal(w.body), totalCurrency: 'USD' };
            this.bcache.set(tgId, { at: this.now(), out });
            return out;
          }
          walletNote = `Deriv answered the wallet request but the answer could not be read (${shapeHint(w.body)}), so the Options balance is shown.`;
        } else if (w.status === 401 || w.status === 403) walletNote = 'To show the same balance as the Deriv home page, tap Link Deriv again and allow the payment permission (read only: this app never moves money).';
        else walletNote = `Deriv's wallet request failed (status ${w.status}), so the Options balance is shown.`;
      } catch { walletNote = 'Could not reach Deriv\'s wallet service just now, so the Options balance is shown.'; }
    }
    try {
      const r = await this.#call('/trading/v1/options/accounts', tok);
      if (r.status === 401) { this.unlink(tgId); return { linked: false, expired: true }; }
      if (r.status !== 200) throw new Error(`status ${r.status}`);
      const arr = Array.isArray(r.body) ? r.body : (r.body && (r.body.data || r.body.accounts)) || [];
      const accounts = (Array.isArray(arr) ? arr : []).map((a) => ({
        id: String((a && (a.account_id || a.accountId || a.id || a.loginid)) || '').slice(0, 30),
        type: a && a.account_type === 'real' ? 'live' : a && a.account_type === 'demo' ? 'demo' : String((a && a.account_type) || '').toLowerCase().slice(0, 20),
        currency: String((a && a.currency) || '').slice(0, 10),
        balance: a && a.balance !== '' && a.balance != null && Number.isFinite(Number(a.balance)) ? Number(a.balance) : null,
      })).filter((a) => a.id);
      out = { linked: true, expiresAt: st.expiresAt, accounts, source: 'options', ...(walletNote ? { walletNote } : {}) };
    } catch { return { linked: true, expiresAt: st.expiresAt, accounts: [], error: 'Could not read your balances right now. Tap Refresh in a moment.' }; }
    this.bcache.set(tgId, { at: this.now(), out });
    return out;
  }

  async #call(path, tok, method = 'GET') {
    const r = await this.fetchImpl(API_BASE + path, { method, headers: { Authorization: `Bearer ${tok}`, 'Deriv-App-ID': this.clientId, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000) });
    let body; const text = await r.text(); try { body = JSON.parse(text); } catch { body = text.slice(0, 300); }
    return { status: r.status, body };
  }

  // A one-time connection address for one of the person's accounts. For kind "demo" it takes the demo account only and REFUSES any address that is not
  // Deriv's demo endpoint, so a bug can never send a test trade to a live account. The address is a secret: it is never returned to the browser.
  async otpUrl(tgId, kind = 'demo') {
    const tok = this.token(tgId);
    if (!tok) return { ok: false, error: 'Not linked.' };
    try {
      const r = await this.#call('/trading/v1/options/accounts', tok);
      if (r.status !== 200) return { ok: false, error: `Deriv did not list your accounts (${r.status}).` };
      const arr = Array.isArray(r.body) ? r.body : (r.body && (r.body.data || r.body.accounts)) || [];
      const want = kind === 'demo' ? 'demo' : 'real';
      const a = (Array.isArray(arr) ? arr : []).find((x) => x && x.account_type === want);
      const id = a && (a.account_id || a.accountId || a.id || a.loginid);
      if (!id) return { ok: false, error: `No ${kind} account on this login.` };
      const o = await this.#call(`/trading/v1/options/accounts/${encodeURIComponent(String(id))}/otp`, tok, 'POST');
      const url = findWss(o.body);
      if (!url) return { ok: false, error: `Deriv gave no connection (${o.status}).` };
      if (kind === 'demo' && !/\/ws\/demo(\?|$)/.test(url)) return { ok: false, error: 'Refused: that is not a demo connection.' };
      if (kind !== 'demo' && !/\/ws\/real(\?|$)/.test(url)) return { ok: false, error: 'Refused: that is not a live connection.' };
      return { ok: true, url, account: String(id) };
    } catch { return { ok: false, error: 'Could not reach Deriv.' }; }
  }

  // The test: what does Deriv return? Cached for 10 seconds so a page refresh does not hammer Deriv.
  async report(tgId) {
    const st = this.status(tgId);
    if (!st.linked) return { linked: false, expired: !!st.expired };
    const hit = this.cache.get(tgId);
    if (hit && this.now() - hit.at < 10000) return hit.report;
    const report = { ...st, scope: this.scope, steps: [], accounts: [], balances: [], mt5: [], wallets: null, affiliate: { found: [], fields: {}, errors: [] } };
    const tok = this.token(tgId), step = (name, ok, extra = {}) => report.steps.push({ name, ok, ...extra });
    if (!tok) return { linked: false };
    let list;
    try {
      const r = await this.#call('/trading/v1/options/accounts', tok);
      if (r.status === 401) { this.unlink(tgId); return { linked: false, expired: true }; }
      step('list accounts (REST)', r.status === 200, { status: r.status, body: r.status === 200 ? undefined : redact(r.body) });
      const arr = Array.isArray(r.body) ? r.body : (r.body && (r.body.data || r.body.accounts)) || [];
      list = Array.isArray(arr) ? arr : [];
      report.accounts = redact(list);
    } catch (e) { step('list accounts (REST)', false, { error: e.message }); list = []; }
    for (const a of list.slice(0, 4)) {
      const id = a && (a.account_id || a.accountId || a.id || a.loginid);
      if (!id) continue;
      const label = String(id);
      try {
        const o = await this.#call(`/trading/v1/options/accounts/${encodeURIComponent(label)}/otp`, tok, 'POST');
        const url = findWss(o.body);
        step(`one-time connection (${label})`, !!url, { status: o.status, body: url ? undefined : redact(o.body) });
        if (!url) continue;
        const w = await wsAsk(this.wsImpl, url, [{ balance: 1 }, { mt5_login_list: 1 }, { get_settings: 1 }, { get_account_status: 1 }]);
        const [bal, mt5, set, acs] = w.replies;
        for (const [name, r] of [['get_settings', set], ['get_account_status', acs]]) {          // affiliate probe: field names only, plus any affiliate-looking key
          const body = r && r[name];
          if (body && typeof body === 'object') { report.affiliate.fields[`${label} ${name}`] = Object.keys(body).slice(0, 80); report.affiliate.found.push(...findAffiliate(body, `${label} ${name}`)); }
          else report.affiliate.errors.push(`${label} ${name}: ${(r && r.error && `${r.error.code || ''} ${r.error.message || ''}`.trim()) || w.error || 'no answer'}`);
        }
        report.balances.push(bal && bal.balance ? { account: label, ok: true, ...redact(bal.balance) } : { account: label, ok: false, error: (bal && bal.error && bal.error.message) || w.error || 'no answer' });
        if (mt5 && Array.isArray(mt5.mt5_login_list)) {
          report.mt5.push({ account: label, ok: true, list: mt5.mt5_login_list.map((m) => ({ ...redact(m), fields: Object.keys(m || {}) })) });
        } else report.mt5.push({ account: label, ok: false, error: (mt5 && mt5.error && `${mt5.error.code || ''} ${mt5.error.message || ''}`.trim()) || w.error || 'no answer' });
      } catch (e) { step(`one-time connection (${label})`, false, { error: e.message }); }
    }
    // Wallets: needs the payment scope. READ ONLY (one GET). The transfer, withdrawal and payment-agent calls of that scope are never made here.
    if (/\bpayment\b/.test(this.scope)) {
      try {
        const w = await this.#call('/wallet/v1/wallets?conversion_currency=USD', tok);
        step('list wallets (REST, payment scope)', w.status === 200, { status: w.status, body: w.status === 200 ? undefined : redact(w.body) });
        if (w.status === 200) report.wallets = redact(w.body);
      } catch (e) { step('list wallets (REST, payment scope)', false, { error: e.message }); }
    }
    report.affiliate.found.push(...findAffiliate(report.accounts, 'accounts'), ...(report.wallets ? findAffiliate(report.wallets, 'wallets') : []));
    this.cache.set(tgId, { at: this.now(), report });
    return report;
  }
}
