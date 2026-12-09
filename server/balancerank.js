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

// The same for cTrader: the row has `live` (true/false) and `currency` (read from the account's deposit asset). An account whose currency is unknown does not count.
export function ctLiveUsd(accounts) {
  let t = 0;
  for (const a of Array.isArray(accounts) ? accounts : []) if (a && a.live === true && String(a.currency || '').toUpperCase() === 'USD' && Number.isFinite(a.balance)) t += a.balance;
  return t;
}

// Total of the person's LIVE accounts held in USD (demo accounts and other currencies do not count: the targets are in dollars).
export function liveUsd(accounts) {
  let t = 0;
  for (const a of Array.isArray(accounts) ? accounts : []) if (a && a.type === 'live' && a.currency === 'USD' && Number.isFinite(a.balance)) t += a.balance;
  return t;
}
