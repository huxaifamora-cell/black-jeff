// Private alerts: what a person can switch on for Telegram private messages (ALERTS > Private). All of them are OFF until the person turns them on.
// General alerts (the Telegram channel and group) are separate and not affected by these switches.
//
// Each type has an id, a label and a group. An alert matches one or more types (see privateTypesOf); the person gets a private message when ANY of the
// types it matches is switched on.

const CONF = [['harami_bull', 'Bullish harami'], ['harami_bear', 'Bearish harami'], ['engulf_bull', 'Bullish engulfing'], ['engulf_bear', 'Bearish engulfing'],
  ['evening_star', 'Evening star'], ['morning_star', 'Morning star']];

export const PRIVATE_TYPES = [
  { id: 'trend_valid', label: 'New trend', group: 'S' },
  { id: 'trend_invalid', label: 'Invalidated trend', group: 'S' },
  { id: 'inducement_valid', label: 'New inducement', group: 'O' },
  { id: 'inducement_invalid', label: 'Invalidated inducement', group: 'O' },
  { id: 'disruption_valid', label: 'New disruption', group: 'O' },
  { id: 'disruption_invalid', label: 'Invalidated disruption', group: 'O' },
  { id: 'bos_valid', label: 'New break of structure', group: 'O' },
  { id: 'reclamation_valid', label: 'Valid H1 reclamation', group: 'R1' },      // H1 reclamation: its own submenu and switch (confirmation only)
  { id: 'rcl_entry_unmitigated', label: 'M5 reclamation entry: unmitigated', group: 'R5' },
  { id: 'rcl_entry_mitigated', label: 'M5 reclamation entry: mitigated', group: 'R5' },
  { id: 'rcl_entry_candle', label: 'M5 reclamation entry: candle confirmation', group: 'R5' },
  { id: 'kl_forming', label: 'Key level forming', group: 'K' },
  { id: 'kl_invalid', label: 'Invalidated key level', group: 'K' },
  { id: 'kl_entry_unmitigated', label: 'Key level entry: unmitigated', group: 'K' },
  { id: 'kl_entry_mitigated', label: 'Key level entry: mitigated', group: 'K' },
  ...CONF.map(([k, l]) => ({ id: `kl_entry_${k}`, label: `Key level entry: ${l.toLowerCase()}`, group: 'K' })),
  { id: 'kl_bjeff', label: 'Key level B-Jeff zone', group: 'K' },
  { id: 'kl_poi50', label: '50% key level POI', group: 'K' },
  { id: 'qml_forming', label: 'QML forming', group: 'K' },
  { id: 'qml_valid', label: 'Valid QML', group: 'K' },
  { id: 'qml_invalid', label: 'Invalidated QML', group: 'K' },
  { id: 'qml_mitigated', label: 'Mitigated QML', group: 'K' },
  { id: 'qml_unmitigated', label: 'Unmitigated QML', group: 'K' },
  ...CONF.map(([k, l]) => ({ id: `qml_entry_${k}`, label: `QML entry: ${l.toLowerCase()}`, group: 'K' })),
];
export const PRIVATE_IDS = new Set(PRIVATE_TYPES.map((t) => t.id));
// Switches that were merged into another one: a person who saved the old id keeps getting the alert through the new one.
export const LEGACY_PRIVATE_IDS = { qml_entry_mitigated: 'qml_mitigated', qml_entry_unmitigated: 'qml_unmitigated' };
export const normPrivate = (ids) => [...new Set((ids || []).map((x) => LEGACY_PRIVATE_IDS[x] || x))];

// The candle confirmation named in an entry alert (payload.conf, e.g. "bullish harami", "engulf", "morning star") -> a type suffix. The direction of the
// alert says bullish (buy) or bearish (sell). A breakout has no private type.
function confId(conf, dir) {
  const c = String(conf || '').toLowerCase(), side = dir === -1 ? 'bear' : 'bull';
  if (c.includes('harami')) return `harami_${side}`;
  if (c.includes('engulf')) return `engulf_${side}`;
  if (c.includes('morning')) return 'morning_star';
  if (c.includes('evening')) return 'evening_star';
  return null;
}

// Which private types does this alert match? [] = it is never sent privately.
export function privateTypesOf(a) {
  const p = a.payload || {};
  switch (a.kind) {
    case 'trend_valid': return ['trend_valid'];
    case 'inducement': return ['inducement_valid'];
    case 'inducement_invalid': return ['inducement_invalid'];
    case 'disruption': return ['disruption_valid'];
    case 'bos': return ['bos_valid'];
    case 'invalidated': return p.by === 'key_level' ? ['trend_invalid'] : ['trend_invalid', 'disruption_invalid'];   // the disruption breaking is what flips (invalidates) the trend
    case 'reclamation': return ['reclamation_valid'];
    case 'rcl_entry': return [p.entry_type === 'unmitigated' ? 'rcl_entry_unmitigated' : p.entry_type === 'mitigated' ? 'rcl_entry_mitigated' : 'rcl_entry_candle'];
    case 'kl_forming': return ['kl_forming'];
    case 'kl_invalid': return ['kl_invalid'];
    case 'kl_unmitigated': return ['kl_entry_unmitigated'];
    case 'kl_mitigated': return ['kl_entry_mitigated'];
    case 'kl_entry': { const c = confId(p.conf, a.dir); return c ? [`kl_entry_${c}`] : []; }
    case 'bjeff_valid': return ['kl_bjeff'];
    case 'adv_entry': return ['kl_poi50'];
    case 'qml_forming': return ['qml_forming'];
    case 'qml_valid': return ['qml_valid'];
    case 'qml_invalid': return ['qml_invalid'];
    case 'qml_mitigated': return ['qml_mitigated'];
    case 'qml_unmitigated': return ['qml_unmitigated'];
    case 'qml_entry': { const c = confId(p.conf, a.dir); return c ? [`qml_entry_${c}`] : []; }
    default: return [];
  }
}

// Alerts that exist only for private messages: never posted to the Telegram channel or group, and kept out of the Alerts lists.
export const PRIVATE_ONLY_KINDS = ['bos', 'inducement_invalid', 'qml_forming', 'qml_invalid', 'qml_mitigated', 'qml_unmitigated'];

// Alerts that stay in the app and in private messages, but are never posted to the Telegram channel or group (key level forming: only people who switched it on under ALERTS > Private get it).
export const NOT_GENERAL_KINDS = ['kl_forming'];

// What the Telegram channel and group receive (ALERTS > General). Shown in the app as a fixed list: nobody can switch these off. Keep it in step with the
// chat filter in server/app.js (concepts R, K, QML, ADV; never an invalidation and never a PRIVATE_ONLY_KIND). QML forming and key level forming are private only (see NOT_GENERAL_KINDS).
const CANDLES = 'harami, engulfing, morning / evening star';
export const GENERAL_TYPES = [
  { label: 'Valid H1 reclamation', group: 'R1' },
  { label: 'M5 reclamation entry: unmitigated', group: 'R5' },
  { label: 'M5 reclamation entry: mitigated', group: 'R5' },
  { label: `M5 reclamation entry: candle confirmation (${CANDLES})`, group: 'R5' },
  { label: 'Key level entry: unmitigated (also low probability)', group: 'K' },
  { label: 'Key level entry: mitigated (also low probability)', group: 'K' },
  { label: `Key level entry: candle confirmation (${CANDLES}) (also low probability)`, group: 'K' },
  { label: 'Key level B-Jeff zone', group: 'K' },
  { label: '50% key level POI', group: 'K' },
  { label: 'Valid QML', group: 'K' },
  { label: `QML entry: candle confirmation (${CANDLES})`, group: 'K' },
];
