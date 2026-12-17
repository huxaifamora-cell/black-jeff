// Optional risk rules for copy trading (cTrader). Pure functions: no network, no clock of their own, no state. Everything here is OFF by default;
// a rule only does something once the person sets it. Three groups, by who sets them:
//   risk   (per follow: one follower, one master)  trade size and exits
//   guard  (per person: all their follows)          account protection
//   rules  (per master)                              what the master promises and limits
// Units: "lots" are what people type (0.05 lot); the engine works in cTrader volume (hundredths of a unit) and converts with the symbol's own lot size.
// "pips" use the symbol's pipPosition (4 for EURUSD = 0.0001, 2 for USDJPY = 0.01, 1 for gold on most brokers).
export const RISK_LIMITS = {
  lotMax: 1000, lotSymbols: 20, riskPctMax: 10, pipsMax: 10000, pctMax: 100, rrMax: 20, hoursMax: 720, partialPctMin: 1, partialPctMax: 99,
  totalLotsMax: 10000, perSymbolMax: 50, equityStopMax: 90, marginLevelMax: 100000, leverageMax: 1000, moneyMax: 1e6, tradesDayMax: 200,
  cooldownLossesMax: 20, symbolsMax: 5000, cooldownMinMax: 1440, prefSymbols: 100, newsMax: 10, newsBufferMax: 240, balanceMax: 1e9, recLeverageMax: 3000, ddMax: 100, masterOpenMax: 200,
};
export const RISK_DEFAULTS = Object.freeze({
  fixedLots: {},                       // { EURUSD: 0.05 }: this lot instead of scaling from the master
  maxLot: 0,                           // lots per trade, 0 = off
  riskPct: 0,                          // % of balance risked per trade (needs a stop loss), 0 = off
  smallShare: 'skip',                  // a share below the smallest size: 'skip' it, or round 'min' (up to the smallest size)
  ownSl: { mode: 'off', value: 0, override: false },   // mode off | pips | pct. override: replace the master's stop loss instead of only filling a missing one
  ownTp: { mode: 'off', value: 0, override: false },   // mode off | pips | pct | rr (rr = a multiple of the stop loss distance)
  trailPips: 0,                        // trailing stop distance in pips (cTrader trails it on the position itself), 0 = off
  beAt: 0,                             // move the stop to entry once this many pips in profit, 0 = off
  beOffset: 0,                         // pips past entry to lock in at break-even
  partialPips: 0, partialPct: 50,      // close partialPct % of the copy once it is partialPips in profit, 0 = off
  closeAfterHours: 0,                  // close a copy after this many hours, 0 = off
  copySlTp: true,                      // follow the master's stop loss / take profit (and their changes)
  mirrorPartial: true,                 // follow the master's partial closes
});
export const GUARD_DEFAULTS = Object.freeze({
  maxLotSymbol: 0,                     // total open lots per symbol across all copies, 0 = off
  maxTotalLots: 0,                     // total open lots across all copies, 0 = off
  maxPerSymbol: 0,                     // most open copies on one symbol, 0 = off
  maxSlipPips: 0,                      // skip when the market is further than this from the master's entry, 0 = off
  maxSpreadPips: 0,                    // skip when the spread is wider than this, 0 = off
  equityStopPct: 0, equityStopAction: 'pause',   // equity down this % from its peak: 'pause' every follow, or 'close' every copy and pause
  minMarginLevel: 0,                   // skip new copies below this margin level % (equity / used margin), 0 = off
  minFreeMarginPct: 0,                 // skip new copies when free margin is below this % of equity, 0 = off
  maxLeverage: 0,                      // skip new copies once effective leverage (position size / equity) is at or above this, 0 = off
  dailyLoss: 0, dailyProfit: 0,        // stop for the rest of the (UTC) day at this net loss / net profit, in account money, 0 = off
  maxTradesDay: 0,                     // most copies opened per (UTC) day, 0 = off
  cooldownLosses: 0, cooldownMin: 60,  // after this many losses in a row, no new copies for cooldownMin minutes, 0 = off
  symbolsOnly: false, symbols: [],     // Symbols settings: with symbolsOnly on, copy only these symbols (an empty list copies nothing); off = every symbol
  symbolPrefs: {},                     // { VOLATILITY75INDEX: { lot, ... } }: my own settings for one symbol, over every follow (see SYMBOL_PREF_DEFAULTS)
  sessions: [],                        // only copy during these sessions (UTC hours); empty = any time
  skipWeekends: false,                 // no new copies while the market is closed for the weekend
  closeBeforeWeekend: false, weekendCloseUtc: '20:30',   // close every copy on Friday at this UTC time
  newsTimes: [], newsBufferMin: 15, newsClose: false,    // 'YYYY-MM-DD HH:MM' (UTC): no new copies within the buffer; with newsClose, open copies close when the buffer starts
});
// One symbol's own settings. 0 (or 'both') means "use my normal rule"; a value here replaces that rule for this symbol only.
export const SYMBOL_PREF_DEFAULTS = Object.freeze({
  side: 'both',                        // which of my copies to take: 'both', 'buy' or 'sell'
  lot: 0,                              // this lot on every copy
  maxLot: 0,                           // lots per trade
  maxOpen: 0,                          // most open copies on this symbol
  slPips: 0, tpPips: 0,                // my stop loss / take profit, replacing the master's
  trailPips: 0, beAt: 0,               // trailing stop / break-even
});
export const MASTER_RULES_DEFAULTS = Object.freeze({
  requireSl: 'flag',                   // 'off' | 'flag' (copied, but followers are told there is no stop loss) | 'block' (not shared)
  minBalance: 0, recLeverage: 0,       // shown on the master's page: smallest follower balance and the leverage they suggest (1:N)
  autoPauseDdPct: 0,                   // stop sharing when the master's balance falls this % from its peak, 0 = off
  maxOpen: 0, maxLot: 0,               // trades beyond these are not shared, 0 = off
  declaredDdPct: 0,                    // the drawdown the master promises to stay within, shown next to what really happened
  passOn: false,                       // trades this master copies from OTHER masters are shared with their own followers too (off: only their own trades are shared)
});
export const SESSIONS = { sydney: [21, 6], tokyo: [0, 9], london: [7, 16], newyork: [12, 21] };   // UTC hours [from, to); from > to wraps past midnight (the clock changes are ignored)
export const SESSION_NAMES = { sydney: 'Sydney', tokyo: 'Tokyo', london: 'London', newyork: 'New York' };

const fail = (reason) => ({ ok: false, reason });
const num = (v) => { const n = Number(v); return v !== null && v !== '' && v !== undefined && typeof v !== 'boolean' && Number.isFinite(n) ? n : null; };
const round = (n, dp) => Math.round(n * 10 ** dp) / 10 ** dp;
const clone = (o) => JSON.parse(JSON.stringify(o));
export const normSymbol = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9_.]/g, '');

// A number in [min, max] or a fail text. 0 means "off" for most rules, so min is usually 0.
function ranged(p, k, label, min, max, dp = 2) {
  if (p[k] === undefined) return undefined;
  const n = num(p[k]); if (n === null || n < min || n > max) return fail(`${label} must be between ${min} and ${max} (0 = off).`);
  return { v: round(n, dp) };
}
const pickEnum = (p, k, list, label) => (p[k] === undefined ? undefined : list.includes(p[k]) ? { v: p[k] } : fail(`${label} must be one of: ${list.join(', ')}.`));
const pickBool = (p, k) => (p[k] === undefined ? undefined : { v: p[k] === true || p[k] === 1 || p[k] === '1' || p[k] === 'true' });
// Runs the field checks, stopping at the first problem. Each check returns undefined (field not given), { v } or { ok: false, reason }.
function assign(target, checks) {
  for (const [k, r] of checks) { if (r === undefined) continue; if (r.ok === false) return r; target[k] = r.v; }
  return null;
}

// "EURUSD=0.05, XAUUSD:0.01" or { EURUSD: 0.05 } -> { EURUSD: 0.05, XAUUSD: 0.01 }
export function parseFixedLots(v) {
  const out = {}; let pairs = [];
  if (v && typeof v === 'object' && !Array.isArray(v)) pairs = Object.entries(v);
  else if (v !== undefined && v !== null && v !== '') pairs = String(v).split(/[\s,;]+/).filter(Boolean).map((s) => s.split(/[=:]/));
  else return { ok: true, v: {} };
  for (const [s, x] of pairs) {
    const sym = normSymbol(s), n = num(x);
    if (sym.length < 2 || sym.length > 40 || n === null || n < 0.001 || n > RISK_LIMITS.lotMax) return fail(`Fixed lot "${String(s)}=${String(x)}" is not valid. Use a symbol and a lot between 0.001 and ${RISK_LIMITS.lotMax}, like EURUSD=0.05.`);
    out[sym] = round(n, 3);
  }
  if (Object.keys(out).length > RISK_LIMITS.lotSymbols) return fail(`At most ${RISK_LIMITS.lotSymbols} symbols can have a fixed lot.`);
  return { ok: true, v: out };
}
function parseExit(v, label, modes) {
  if (v === undefined) return undefined;
  if (!v || typeof v !== 'object') return fail(`${label} is not valid.`);
  const mode = v.mode === undefined ? 'off' : v.mode;
  if (!modes.includes(mode)) return fail(`${label} mode must be one of: ${modes.join(', ')}.`);
  if (mode === 'off') return { v: { mode: 'off', value: 0, override: false } };
  const n = num(v.value), max = mode === 'pips' ? RISK_LIMITS.pipsMax : mode === 'pct' ? RISK_LIMITS.pctMax : RISK_LIMITS.rrMax, min = mode === 'pips' ? 1 : mode === 'pct' ? 0.01 : 0.1;
  if (n === null || n < min || n > max) return fail(`${label}: the ${mode === 'rr' ? 'risk:reward ratio' : mode === 'pct' ? 'percent' : 'pips'} must be between ${min} and ${max}.`);
  return { v: { mode, value: round(n, 2), override: v.override === true || v.override === 1 || v.override === '1' } };
}

// ---- per-follow rules. patch is merged over base, so a screen can send only what changed.
export function normRisk(patch = {}, base = RISK_DEFAULTS) {
  const p = patch && typeof patch === 'object' ? patch : {}, r = clone({ ...RISK_DEFAULTS, ...base }), L = RISK_LIMITS;
  let fl; if (p.fixedLots !== undefined) { fl = parseFixedLots(p.fixedLots); if (!fl.ok) return fl; }
  const bad = assign(r, [
    ['fixedLots', fl], ['maxLot', ranged(p, 'maxLot', 'Max lot per trade', 0, L.lotMax, 3)], ['riskPct', ranged(p, 'riskPct', 'Risk per trade (%)', 0, L.riskPctMax, 2)],
    ['smallShare', pickEnum(p, 'smallShare', ['skip', 'min'], 'Small share rule')],
    ['ownSl', parseExit(p.ownSl, 'Your stop loss', ['off', 'pips', 'pct'])], ['ownTp', parseExit(p.ownTp, 'Your take profit', ['off', 'pips', 'pct', 'rr'])],
    ['trailPips', ranged(p, 'trailPips', 'Trailing stop (pips)', 0, L.pipsMax, 1)], ['beAt', ranged(p, 'beAt', 'Break-even trigger (pips)', 0, L.pipsMax, 1)], ['beOffset', ranged(p, 'beOffset', 'Break-even lock (pips)', 0, 1000, 1)],
    ['partialPips', ranged(p, 'partialPips', 'Partial take profit (pips)', 0, L.pipsMax, 1)], ['partialPct', ranged(p, 'partialPct', 'Partial take profit (%)', L.partialPctMin, L.partialPctMax, 0)],
    ['closeAfterHours', ranged(p, 'closeAfterHours', 'Close after (hours)', 0, L.hoursMax, 1)], ['copySlTp', pickBool(p, 'copySlTp')], ['mirrorPartial', pickBool(p, 'mirrorPartial')],
  ]);
  if (bad) return bad;
  return { ok: true, risk: r };
}

// ---- per-person account protection
function parseSessions(v) {
  if (v === undefined) return undefined;
  const list = Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/).filter(Boolean), out = [...new Set(list.map((s) => String(s).toLowerCase()))];
  if (out.some((s) => !SESSIONS[s])) return fail(`Sessions must be from: ${Object.keys(SESSIONS).join(', ')}.`);
  return { v: Object.keys(SESSIONS).filter((s) => out.includes(s)) };
}
// "EURUSD, XAUUSD" or ['eurusd', ...] -> ['EURUSD', 'XAUUSD']: normalised, de-duplicated, at most RISK_LIMITS.symbolsMax.
function parseSymbolSet(v) {
  if (v === undefined) return undefined;
  const list = Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/), out = [...new Set(list.map(normSymbol).filter((x) => x.length >= 2 && x.length <= 40))];
  if (out.length > RISK_LIMITS.symbolsMax) return fail(`At most ${RISK_LIMITS.symbolsMax} symbols can be listed.`);
  return { v: out };
}
// True when the person's Symbols settings do not allow this symbol.
export const symbolOff = (guard, symbol) => !!(guard && guard.symbolsOnly && !(guard.symbols || []).includes(normSymbol(symbol)));
const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
function parseHHMM(p, k) {
  if (p[k] === undefined) return undefined;
  const m = HHMM.exec(String(p[k]).trim()); if (!m) return fail('The weekend close time must look like 20:30 (UTC).');
  return { v: `${m[1].padStart(2, '0')}:${m[2]}` };
}
export const parseNewsTime = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(String(s).trim()); if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]), d = new Date(ms);
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] && +m[4] < 24 && +m[5] < 60 ? ms : null;
};
function parseNews(v) {
  if (v === undefined) return undefined;
  const list = Array.isArray(v) ? v : String(v ?? '').split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean), out = [];
  for (const s of list) { const ms = parseNewsTime(s); if (ms === null) return fail(`"${String(s).slice(0, 25)}" is not a valid news time. Use UTC like 2026-12-18 13:30.`); out.push(ms); }
  if (out.length > RISK_LIMITS.newsMax) return fail(`At most ${RISK_LIMITS.newsMax} news times.`);
  return { v: [...new Set(out)].sort((a, b) => a - b).map((ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ')) };
}
// patch: { SYMBOL: { ...changed fields } } merged over what is saved; { SYMBOL: null } removes that symbol. A symbol left with nothing set is dropped.
function parseSymbolPrefs(v, base = {}) {
  if (v === undefined) return undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail('Symbol settings are not valid.');
  const out = clone(base), L = RISK_LIMITS;
  for (const [s, p] of Object.entries(v)) {
    const sym = normSymbol(s);
    if (sym.length < 2 || sym.length > 40) return fail(`"${String(s).slice(0, 40)}" is not a valid symbol.`);
    if (p === null) { delete out[sym]; continue; }
    if (typeof p !== 'object') return fail('Symbol settings are not valid.');
    const r = { ...SYMBOL_PREF_DEFAULTS, ...out[sym] };
    const bad = assign(r, [
      ['side', pickEnum(p, 'side', ['both', 'buy', 'sell'], `${sym} direction`)], ['lot', ranged(p, 'lot', `${sym} lot`, 0, L.lotMax, 3)],
      ['maxLot', ranged(p, 'maxLot', `${sym} max lot`, 0, L.lotMax, 3)], ['maxOpen', ranged(p, 'maxOpen', `${sym} max open copies`, 0, L.perSymbolMax, 0)],
      ['slPips', ranged(p, 'slPips', `${sym} stop loss (pips)`, 0, L.pipsMax, 1)], ['tpPips', ranged(p, 'tpPips', `${sym} take profit (pips)`, 0, L.pipsMax, 1)],
      ['trailPips', ranged(p, 'trailPips', `${sym} trailing stop (pips)`, 0, L.pipsMax, 1)], ['beAt', ranged(p, 'beAt', `${sym} break-even (pips)`, 0, L.pipsMax, 1)],
    ]);
    if (bad) return bad;
    if (anyOn(r, SYMBOL_PREF_DEFAULTS)) out[sym] = r; else delete out[sym];
  }
  if (Object.keys(out).length > L.prefSymbols) return fail(`At most ${L.prefSymbols} symbols can have their own settings.`);
  return { v: out };
}
export const symbolPref = (guard, symbol) => (guard && guard.symbolPrefs && guard.symbolPrefs[normSymbol(symbol)]) || null;
// The rules that apply to one symbol: the follow's risk and the person's guard with that symbol's settings laid over them.
export function riskFor(risk = RISK_DEFAULTS, guard = null, symbol = '') {
  const p = symbolPref(guard, symbol); if (!p) return risk;
  const r = { ...risk };
  if (p.lot > 0) r.fixedLots = { ...r.fixedLots, [normSymbol(symbol)]: p.lot };
  if (p.maxLot > 0) r.maxLot = p.maxLot;
  if (p.slPips > 0) r.ownSl = { mode: 'pips', value: p.slPips, override: true };
  if (p.tpPips > 0) r.ownTp = { mode: 'pips', value: p.tpPips, override: true };
  if (p.trailPips > 0) r.trailPips = p.trailPips;
  if (p.beAt > 0) r.beAt = p.beAt;
  return r;
}
export function normGuard(patch = {}, base = GUARD_DEFAULTS) {
  const p = patch && typeof patch === 'object' ? patch : {}, g = clone({ ...GUARD_DEFAULTS, ...base }), L = RISK_LIMITS;
  const bad = assign(g, [
    ['maxLotSymbol', ranged(p, 'maxLotSymbol', 'Max lots per symbol', 0, L.totalLotsMax, 3)], ['maxTotalLots', ranged(p, 'maxTotalLots', 'Max total lots', 0, L.totalLotsMax, 3)],
    ['maxPerSymbol', ranged(p, 'maxPerSymbol', 'Max copies per symbol', 0, L.perSymbolMax, 0)], ['maxSlipPips', ranged(p, 'maxSlipPips', 'Max slippage (pips)', 0, L.pipsMax, 1)], ['maxSpreadPips', ranged(p, 'maxSpreadPips', 'Max spread (pips)', 0, L.pipsMax, 1)],
    ['equityStopPct', ranged(p, 'equityStopPct', 'Equity drawdown stop (%)', 0, L.equityStopMax, 1)], ['equityStopAction', pickEnum(p, 'equityStopAction', ['pause', 'close'], 'Equity stop action')],
    ['minMarginLevel', ranged(p, 'minMarginLevel', 'Minimum margin level (%)', 0, L.marginLevelMax, 0)], ['minFreeMarginPct', ranged(p, 'minFreeMarginPct', 'Minimum free margin (%)', 0, 100, 1)],
    ['maxLeverage', ranged(p, 'maxLeverage', 'Max leverage', 0, L.leverageMax, 1)], ['dailyLoss', ranged(p, 'dailyLoss', 'Daily loss limit', 0, L.moneyMax, 2)], ['dailyProfit', ranged(p, 'dailyProfit', 'Daily profit limit', 0, L.moneyMax, 2)],
    ['maxTradesDay', ranged(p, 'maxTradesDay', 'Max trades per day', 0, L.tradesDayMax, 0)], ['cooldownLosses', ranged(p, 'cooldownLosses', 'Losses in a row before a cooldown', 0, L.cooldownLossesMax, 0)],
    ['cooldownMin', ranged(p, 'cooldownMin', 'Cooldown (minutes)', 1, L.cooldownMinMax, 0)], ['symbolsOnly', pickBool(p, 'symbolsOnly')], ['symbols', parseSymbolSet(p.symbols)], ['symbolPrefs', parseSymbolPrefs(p.symbolPrefs, g.symbolPrefs)], ['sessions', parseSessions(p.sessions)], ['skipWeekends', pickBool(p, 'skipWeekends')],
    ['closeBeforeWeekend', pickBool(p, 'closeBeforeWeekend')], ['weekendCloseUtc', parseHHMM(p, 'weekendCloseUtc')], ['newsTimes', parseNews(p.newsTimes)],
    ['newsBufferMin', ranged(p, 'newsBufferMin', 'News buffer (minutes)', 0, L.newsBufferMax, 0)], ['newsClose', pickBool(p, 'newsClose')],
  ]);
  return bad || { ok: true, guard: g };
}

// ---- per-master promises and limits
export function normRules(patch = {}, base = MASTER_RULES_DEFAULTS) {
  const p = patch && typeof patch === 'object' ? patch : {}, r = clone({ ...MASTER_RULES_DEFAULTS, ...base }), L = RISK_LIMITS;
  const bad = assign(r, [
    ['requireSl', pickEnum(p, 'requireSl', ['off', 'flag', 'block'], 'Stop loss rule')], ['minBalance', ranged(p, 'minBalance', 'Minimum follower balance', 0, L.balanceMax, 0)],
    ['recLeverage', ranged(p, 'recLeverage', 'Recommended leverage', 0, L.recLeverageMax, 0)], ['autoPauseDdPct', ranged(p, 'autoPauseDdPct', 'Auto-pause drawdown (%)', 0, L.ddMax, 1)],
    ['maxOpen', ranged(p, 'maxOpen', 'Max open trades', 0, L.masterOpenMax, 0)], ['maxLot', ranged(p, 'maxLot', 'Max lot', 0, L.lotMax, 3)], ['declaredDdPct', ranged(p, 'declaredDdPct', 'Declared drawdown target (%)', 0, L.ddMax, 1)],
    ['passOn', pickBool(p, 'passOn')],
  ]);
  return bad || { ok: true, rules: r };
}
// Is any rule switched on? Used so the screens and the engine can skip all of this when nothing is set.
export const anyOn = (o, defaults) => JSON.stringify(o || {}) !== JSON.stringify(defaults);

// ---- time rules (all UTC, all from a time in milliseconds the caller passes in)
export function inSessions(sessions, ms) {
  if (!Array.isArray(sessions) || !sessions.length) return true;
  const h = new Date(ms).getUTCHours() + new Date(ms).getUTCMinutes() / 60;
  return sessions.some((s) => { const w = SESSIONS[s]; if (!w) return false; return w[0] < w[1] ? h >= w[0] && h < w[1] : h >= w[0] || h < w[1]; });
}
// The forex week for this purpose: closed from Friday 21:00 UTC until Sunday 22:00 UTC.
export function weekendClosed(ms) {
  const d = new Date(ms), day = d.getUTCDay(), h = d.getUTCHours() + d.getUTCMinutes() / 60;
  return (day === 5 && h >= 21) || day === 6 || (day === 0 && h < 22);
}
// Friday, at or after the person's chosen close time, and before the market reopens.
export function pastWeekendClose(guard, ms) {
  const d = new Date(ms), m = HHMM.exec(guard.weekendCloseUtc || '20:30') || HHMM.exec('20:30'), at = +m[1] + +m[2] / 60, h = d.getUTCHours() + d.getUTCMinutes() / 60, day = d.getUTCDay();
  return (day === 5 && h >= at) || day === 6 || (day === 0 && h < 22);
}
// The moment this week's weekend close happened (Friday at the chosen time), or null when we are not past it. Copies opened before it are the ones to close.
export function weekendCloseAt(guard, ms) {
  if (!pastWeekendClose(guard, ms)) return null;
  const d = new Date(ms), back = { 5: 0, 6: 1, 0: 2 }[d.getUTCDay()], m = HHMM.exec(guard.weekendCloseUtc || '20:30') || HHMM.exec('20:30');
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back, +m[1], +m[2]);
}
// near: inside a news window (no new copies). closeNow: the window has started (open copies close, if the person asked).
export function newsState(guard, ms) {
  const buf = (Number(guard.newsBufferMin) || 0) * 60_000; let near = null, closeNow = false;
  for (const s of guard.newsTimes || []) { const t = parseNewsTime(s); if (t === null) continue; if (ms >= t - buf && ms <= t + buf) { near = s; if (guard.newsClose && ms < t) closeNow = true; } }
  return { near, closeNow };
}

// ---- price maths
export const pipSize = (pipPosition) => { const n = Number(pipPosition); return Number.isFinite(n) && n >= 0 && n <= 8 ? 1 / 10 ** n : null; };
export const toPips = (distance, pip) => (pip > 0 ? distance / pip : null);
const dir = (side) => (side === 1 ? 1 : -1);          // BUY = 1, SELL = -1 (cTrader tradeSide numbers)
// Pips in profit at a price. A BUY closes at the bid, a SELL at the ask, so those are the prices that count.
export function profitPips(side, entry, quote, pip) {
  if (!quote || !(pip > 0)) return null;
  const px = side === 1 ? quote.bid : quote.ask; if (!(px > 0)) return null;
  return (dir(side) * (px - entry)) / pip;
}
export function exitPrice(side, entry, mode, value, pip) {   // a price `value` (pips or percent) against the trade (stop) is built by the caller flipping the sign
  if (mode === 'pips') return value * pip;
  if (mode === 'pct') return (entry * value) / 100;
  return null;
}
const px = (v, digits = 8) => Math.round(v * 10 ** digits) / 10 ** digits;
// The stop loss and take profit a copy should carry. side: the FOLLOWER's side (1 BUY, 2 SELL). entry: the price the copy opened at (or the master's, before the fill).
// master: { stopLoss, takeProfit } as the master has them. reversed copies never take the master's levels (they sit on the other side of the trade).
export function effectiveExits({ side, entry, pip, master = {}, risk = RISK_DEFAULTS, reversed = false }) {
  const d = dir(side), copyM = risk.copySlTp !== false && !reversed;
  let sl = copyM && master.stopLoss ? master.stopLoss : null, tp = copyM && master.takeProfit ? master.takeProfit : null, from = { sl: sl ? 'master' : null, tp: tp ? 'master' : null };
  const o = risk.ownSl || {}, t = risk.ownTp || {};
  if (o.mode && o.mode !== 'off' && (o.override || sl === null) && entry > 0) { const dist = exitPrice(side, entry, o.mode, o.value, pip); if (dist !== null) { sl = px(entry - d * dist); from.sl = 'own'; } }
  if (t.mode && t.mode !== 'off' && (t.override || tp === null) && entry > 0) {
    let dist = null;
    if (t.mode === 'rr') { if (sl !== null) dist = Math.abs(entry - sl) * t.value; } else dist = exitPrice(side, entry, t.mode, t.value, pip);
    if (dist !== null && dist > 0) { tp = px(entry + d * dist); from.tp = 'own'; }
  }
  if (from.sl === 'own' && sl !== null && ((d === 1 && sl >= entry) || (d === -1 && sl <= entry))) { sl = null; from.sl = null; }     // a level we worked out on the wrong side of the entry would be refused: leave it out
  if (from.tp === 'own' && tp !== null && ((d === 1 && tp <= entry) || (d === -1 && tp >= entry))) { tp = null; from.tp = null; }
  return { stopLoss: sl, takeProfit: tp, from };
}
// Trailing: the stop starts `trailPips` behind the entry, and cTrader moves it with the price.
export const trailStart = (side, entry, pip, trailPips) => px(entry - dir(side) * trailPips * pip);
// Break-even stop: entry, plus the pips the person wants locked in.
export const breakEvenStop = (side, entry, pip, offsetPips = 0) => px(entry + dir(side) * offsetPips * pip);
// Is `candidate` a better (closer to profit) stop than the one set now?
export const improvesStop = (side, current, candidate) => current === null || current === undefined || current === 0 || (side === 1 ? candidate > current : candidate < current);

// ---- size maths
// Volume (hundredths of a unit) that risks riskPct % of the balance if the stop loss is hit. The loss per unit has to be in the account's own currency:
//   quote currency = account currency (EURUSD on a USD account): the price distance itself;
//   base currency  = account currency (USDJPY on a USD account): the distance divided by the price;
//   anything else needs a conversion rate this app does not read, so it says so instead of guessing.
export function riskVolume({ riskPct, balance, entry, stopLoss, baseAssetId, quoteAssetId, depositAssetId }) {
  if (!(riskPct > 0)) return { reason: 'Risk per trade is off.' };
  if (!(balance > 0)) return { reason: 'Could not read your balance to size the trade by risk.' };
  if (!(stopLoss > 0) || !(entry > 0)) return { reason: 'Risk per trade needs a stop loss (the master\'s, or one of your own), and this trade has none.' };
  const dist = Math.abs(entry - stopLoss); if (!(dist > 0)) return { reason: 'The stop loss is at the entry price, so the risk cannot be worked out.' };
  let perUnit = null;
  if (depositAssetId !== undefined && depositAssetId !== null) {
    if (String(quoteAssetId) === String(depositAssetId)) perUnit = dist;
    else if (String(baseAssetId) === String(depositAssetId)) perUnit = dist / entry;
  }
  if (perUnit === null) return { reason: 'Risk per trade cannot be worked out for this symbol: its quote and base currencies are both different from your account currency. Use a fixed lot for it.' };
  const units = (balance * riskPct / 100) / perUnit;
  return { volume: round(units * 100, 4), units, riskAmount: round(balance * riskPct / 100, 2) };
}
// Apply every size rule, in this order: fixed lot or risk %, max lot per trade, max lots on the symbol, max total lots, then round DOWN to the step,
// then the smallest size (skip, or round up when the person chose so) and the symbol's largest size. Returns { volume } or { reason }.
// sym: { stepVolume, minVolume, maxVolume, lotSize }. open: { symbolLots, totalLots } already open on this person's account.
export function capVolume(v, { risk = RISK_DEFAULTS, guard = GUARD_DEFAULTS, sym, symbol = '', open = {} }) {
  const step = Number(sym.stepVolume) || 1, min = Number(sym.minVolume) || step, max = Number(sym.maxVolume) || Infinity, lot = Number(sym.lotSize) || 0;
  const lots = (vol) => (lot > 0 ? vol / lot : null);
  if (lot > 0) {
    if (risk.maxLot > 0) v = Math.min(v, risk.maxLot * lot);
    if (guard.maxLotSymbol > 0) { const left = guard.maxLotSymbol * lot - (open.symbolLots || 0) * lot; if (left < min) return { reason: `You already hold ${round(open.symbolLots || 0, 3)} lot on ${symbol}, which reaches your limit of ${guard.maxLotSymbol} lot per symbol.` }; v = Math.min(v, left); }
    if (guard.maxTotalLots > 0) { const left = guard.maxTotalLots * lot - (open.totalLots || 0) * lot; if (left < min) return { reason: `Your open copies already total ${round(open.totalLots || 0, 3)} lot, which reaches your limit of ${guard.maxTotalLots} lot in total.` }; v = Math.min(v, left); }
  } else if (risk.maxLot > 0 || guard.maxLotSymbol > 0 || guard.maxTotalLots > 0) return { reason: `The lot size of ${symbol} is not known, so your lot limits cannot be applied. Nothing was copied.` };
  v = Math.floor(v / step + 1e-9) * step;
  if (v < min) {
    if (risk.smallShare !== 'min') return { reason: `Your share of this trade (${v}) is below the smallest size for ${symbol} (${min}), so it was skipped. Increase the scale or use a larger account.` };
    v = min;
    if (lot > 0 && ((risk.maxLot > 0 && v > risk.maxLot * lot + 1e-9) || (guard.maxLotSymbol > 0 && v > (guard.maxLotSymbol - (open.symbolLots || 0)) * lot + 1e-9) || (guard.maxTotalLots > 0 && v > (guard.maxTotalLots - (open.totalLots || 0)) * lot + 1e-9)))
      return { reason: `The smallest size for ${symbol} (${round(lots(v), 3)} lot) is above one of your lot limits, so it was skipped.` };
  }
  return { volume: Math.min(v, Math.floor(max / step) * step) };
}
