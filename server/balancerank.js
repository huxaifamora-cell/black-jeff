// Rank promotion by live Deriv balance. Once a person's LIVE account balance reaches a target, their XP is raised to the XP of that rank (never lowered).
// [balance in USD, XP it lifts them to]. Keep the XP column equal to RANK_XP in web/rank.js from 550 upwards.
export const BALANCE_XP = [
  [50, 550], [100, 680], [500, 840], [1000, 1050], [5000, 1250], [8000, 1550], [10000, 1900], [20000, 2350], [50000, 2900],
  [75000, 3550], [100000, 4350], [500000, 5400], [800000, 6600], [1000000, 8100], [10000000, 10000],
];

// The XP floor a balance earns: the highest target reached (0 below the first target).
export function balanceXp(usd) {
  let xp = 0;
  if (Number.isFinite(usd)) for (const [b, x] of BALANCE_XP) if (usd >= b) xp = x;
  return xp;
}

// What one LIVE account is worth in dollars. A USD account counts as it is. An account in another currency counts through `usd`, its balance already converted
// to dollars by the platform (Deriv's wallet answer carries it; for cTrader the link converts it with the broker's own rates). No usable `usd` = it does not count,
// so a missing rate can never invent a rank. Demo accounts never count.
function accountUsd(balance, currency, usd) {
  if (String(currency || '').toUpperCase() === 'USD') return Number.isFinite(balance) ? balance : 0;
  return Number.isFinite(usd) && usd > 0 ? usd : 0;
}

// The same for cTrader: the row has `live` (true/false), `currency` (read from the account's deposit asset) and, for a non-USD account, `usd`.
export function ctLiveUsd(accounts) {
  let t = 0;
  for (const a of Array.isArray(accounts) ? accounts : []) if (a && a.live === true) t += accountUsd(a.balance, a.currency, a.usd);
  return t;
}

// Total of the person's LIVE Deriv accounts in dollars (demo accounts never count; a wallet in another currency counts by its USD-converted figure).
export function liveUsd(accounts) {
  let t = 0;
  for (const a of Array.isArray(accounts) ? accounts : []) if (a && a.type === 'live') t += accountUsd(a.balance, a.currency, a.usd);
  return t;
}
