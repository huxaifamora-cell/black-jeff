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
