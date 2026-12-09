import test from 'node:test';
import assert from 'node:assert/strict';
import { liveUsd, ctLiveUsd, balanceXp } from '../server/balancerank.js';

test('rank by live balance: Deriv and cTrader live USD accounts count, demo, other currencies and unknown currencies do not', () => {
  assert.equal(ctLiveUsd([{ live: true, currency: 'USD', balance: 60 }, { live: true, currency: 'usd', balance: 40 }, { live: false, currency: 'USD', balance: 9999 },
    { live: true, currency: 'EUR', balance: 5000 }, { live: true, balance: 5000 }, { live: true, currency: 'USD', balance: undefined }, null]), 100);
  assert.equal(ctLiveUsd(undefined), 0);
  assert.equal(liveUsd([{ type: 'live', currency: 'USD', balance: 30 }, { type: 'demo', currency: 'USD', balance: 9000 }]), 30);
  assert.equal(balanceXp(liveUsd([{ type: 'live', currency: 'USD', balance: 30 }]) + ctLiveUsd([{ live: true, currency: 'USD', balance: 25 }])), 550);   // $55 across both reaches the $50 rank
});

import { createHmac } from 'node:crypto';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';
import { DerivLink } from '../server/derivlink.js';

test('route /api/rank/floor: a linked cTrader live USD account promotes without Deriv, and both platforms add up', async () => {
  const TOKEN = '123456:TEST';
  const login = (id) => { const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: 'A' }) });
    const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
    p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex')); return p.toString(); };
  const cfg = { botToken: TOKEN, port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1', adminIds: [] };
  const link = new DerivLink({ clientId: 'a', redirect: 'https://x/link/callback', key: 'k'.repeat(40) });
  let ctAccounts = [{ live: true, currency: 'USD', balance: 120 }, { live: false, currency: 'USD', balance: 9e6 }];
  const ctrader = { enabled: true, status: () => ({ linked: true }), accounts: async () => ({ linked: true, accounts: ctAccounts }), onChange: null };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, link, ctrader, bot: null, log: { info() {}, warn() {}, error() {} }, background: false });
  const port = await app.start(0);
  try {
    const get = async () => (await fetch(`http://127.0.0.1:${port}/api/rank/floor`, { headers: { 'x-telegram-init-data': login(1) } })).json();
    assert.deepEqual(await get(), { xp: 680, usd: 120 });                         // $120 reaches the $100 rank (680 XP); the demo account is ignored
    ctAccounts = [{ live: true, currency: 'EUR', balance: 5000 }];
    assert.deepEqual(await get(), { xp: 680, usd: 0 });                           // a EUR account does not count, and the rank earned stays
  } finally { await app.stop(); }
});
