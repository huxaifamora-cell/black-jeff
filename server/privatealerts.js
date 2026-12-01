// Private alerts: what a person can switch on for Telegram private messages (ALERTS > Private). All of them are OFF until the person turns them on.
// General alerts (the Telegram channel and group) are separate and not affected by these switches.
//
// Each type has an id, a label and a group. An alert matches one or more types (see privateTypesOf); the person gets a private message when ANY of the
// types it matches is switched on.

const CONF = [['harami_bull', 'Bullish harami'], ['harami_bear', 'Bearish harami'], ['engulf_bull', 'Bullish engulfing'], ['engulf_bear', 'Bearish engulfing'],
  ['evening_star', 'Evening star'], ['morning_star', 'Morning star']];

export const PRIVATE_TYPES = [
  { id: 'trend_valid', label: 'New trend', group: 'Structure and order flow' },
  { id: 'trend_invalid', label: 'Invalidated trend', group: 'Structure and order flow' },
  { id: 'inducement_valid', label: 'New inducement', group: 'Structure and order flow' },
  { id: 'inducement_invalid', label: 'Invalidated inducement', group: 'Structure and order flow' },
  { id: 'disruption_valid', label: 'New disruption', group: 'Structure and order flow' },
  { id: 'disruption_invalid', label: 'Invalidated disruption', group: 'Structure and order flow' },
  { id: 'bos_valid', label: 'New break of structure', group: 'Structure and order flow' },
  { id: 'reclamation_valid', label: 'Valid reclamation', group: 'Reclamation' },
  { id: 'kl_forming', label: 'Key level forming', group: 'Key level' },
  { id: 'kl_valid', label: 'Valid key level', group: 'Key level' },
  { id: 'kl_invalid', label: 'Invalidated key level', group: 'Key level' },
  { id: 'kl_entry_unmitigated', label: 'Entry: unmitigated', group: 'Key level' },
  { id: 'kl_entry_mitigated', label: 'Entry: mitigated', group: 'Key level' },
  ...CONF.map(([k, l]) => ({ id: `kl_entry_${k}`, label: `Entry: ${l.toLowerCase()}`, group: 'Key level' })),
  { id: 'kl_bjeff', label: 'Key level B-Jeff zone', group: 'Key level' },
  { id: 'kl_poi50', label: '50% key level POI', group: 'Key level' },
  { id: 'qml_forming', label: 'QML forming', group: 'QML' },
  { id: 'qml_valid', label: 'Valid QML', group: 'QML' },
  { id: 'qml_invalid', label: 'Invalidated QML', group: 'QML' },
  { id: 'qml_mitigated', label: 'Mitigated QML', group: 'QML' },
  { id: 'qml_unmitigated', label: 'Unmitigated QML', group: 'QML' },
  { id: 'qml_entry_unmitigated', label: 'Entry: unmitigated', group: 'QML' },
  { id: 'qml_entry_mitigated', label: 'Entry: mitigated', group: 'QML' },
  ...CONF.map(([k, l]) => ({ id: `qml_entry_${k}`, label: `Entry: ${l.toLowerCase()}`, group: 'QML' })),
];
export const PRIVATE_IDS = new Set(PRIVATE_TYPES.map((t) => t.id));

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
    case 'disruption': return ['disruption_valid'];
    case 'bos': return ['bos_valid'];
    case 'invalidated': return p.by === 'key_level' ? ['trend_invalid'] : ['trend_invalid', 'disruption_invalid', 'inducement_invalid'];   // the disruption breaking is what flips (invalidates) the trend; an invalidated inducement follows the same rule as an invalidated disruption
    case 'reclamation': return ['reclamation_valid'];
    case 'kl_forming': return ['kl_forming'];
    case 'kl_valid': return ['kl_valid'];
    case 'kl_invalid': return ['kl_invalid'];
    case 'kl_unmitigated': return ['kl_entry_unmitigated'];
    case 'kl_mitigated': return ['kl_entry_mitigated'];
    case 'kl_entry': { const c = confId(p.conf, a.dir); return c ? [`kl_entry_${c}`] : []; }
    case 'bjeff_valid': return ['kl_bjeff'];
    case 'adv_entry': return ['kl_poi50'];
    case 'qml_forming': return ['qml_forming'];
    case 'qml_valid': return ['qml_valid'];
    case 'qml_invalid': return ['qml_invalid'];
    case 'qml_mitigated': return ['qml_mitigated', 'qml_entry_mitigated'];
    case 'qml_unmitigated': return ['qml_unmitigated', 'qml_entry_unmitigated'];
    case 'qml_entry': { const c = confId(p.conf, a.dir); return c ? [`qml_entry_${c}`] : []; }
    default: return [];
  }
}

// Alerts that exist only for private messages: never posted to the Telegram channel or group, and kept out of the Alerts lists.
export const PRIVATE_ONLY_KINDS = ['bos', 'kl_forming', 'kl_mitigated', 'qml_forming', 'qml_invalid', 'qml_mitigated', 'qml_unmitigated'];
