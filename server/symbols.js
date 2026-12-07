// The symbols SORK monitors (Deriv synthetic indices). Codes are resolved from Deriv by display name.
export const WANTED = [
  'Volatility 10 Index', 'Volatility 15 Index', 'Volatility 25 Index', 'Volatility 30 Index',
  'Volatility 50 Index', 'Volatility 75 Index', 'Volatility 90 Index', 'Volatility 100 Index',
  'Volatility 150 Index', 'Volatility 250 Index',
  'Volatility 5 (1s) Index', 'Volatility 10 (1s) Index', 'Volatility 15 (1s) Index',
  'Volatility 25 (1s) Index', 'Volatility 30 (1s) Index', 'Volatility 50 (1s) Index',
  'Volatility 75 (1s) Index', 'Volatility 90 (1s) Index', 'Volatility 100 (1s) Index',
  'Volatility 150 (1s) Index', 'Volatility 200 (1s) Index', 'Volatility 250 (1s) Index',
  'Volatility 300 (1s) Index',
  // Added 7 Dec 2026 from the Deriv cTrader symbol list: the ones the watchlist did not have yet
  'Volatility 5 Index',
  'Volatility 20 (1s) Index', 'Volatility 40 (1s) Index', 'Volatility 60 (1s) Index', 'Volatility 80 (1s) Index', 'Volatility 120 (1s) Index',
  'High Frequency Vol 10 Index', 'High Frequency Vol 25 Index', 'High Frequency Vol 50 Index', 'High Frequency Vol 75 Index', 'High Frequency Vol 100 Index',
];

// Symbols whose prices come from the cTrader price source instead of Deriv (ids as built by slug()). The SMC / SORK rules are the same for every source.
// This list lives in the code on purpose: edit it here, there is no environment variable for it.
export const CTRADER_DEFAULT = [
  'V5', 'V5s', 'V20s', 'V30', 'V40s', 'V60s', 'V80s', 'V90', 'V120s', 'V150s', 'V250s',
  'HF10', 'HF25', 'HF50', 'HF75', 'HF100',
];

// Only when cTrader spells a symbol differently from the watchlist name: id -> the exact name in cTrader (the log lists the near names when a symbol is not found).
// Example: V20s: 'Volatility 20 (1s) Index'.
export const CTRADER_NAMES = {};

export function slug(name) {
  const hf = /^High Frequency Vol (\d+) Index$/.exec(name);
  if (hf) return `HF${hf[1]}`;                      // High Frequency Vol 25 Index -> HF25
  const m = /^Volatility (\d+)( \(1s\))? Index$/.exec(name);
  return `V${m[1]}${m[2] ? 's' : ''}`;
}

export const norm = (s) => s.replace(/\s+/g, ' ').trim().toLowerCase();

export const SYMBOLS = WANTED.map((n) => ({
  id: slug(n), name: n, short: n.replace('High Frequency Vol ', 'HF').replace('Volatility ', 'V').replace(' Index', ''),
}));
