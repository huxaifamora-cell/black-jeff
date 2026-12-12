import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store.js';
import { TrailGuard, decide } from '../server/trailguard.js';

const buy = (o = {}) => ({ side: 'BUY', entry: 100, sl: null, price: 100, digits: 2, pnl: 0, ...o });
const sell = (o = {}) => ({ side: 'SELL', entry: 100, sl: null, price: 100, digits: 2, pnl: 0, ...o });
const G = (o = {}) => ({ tsl: null, tsl_at: 0, tsl_on: 0, tsl_peak: 0, ttp: null, ttp_at: 0, ttp_on: 0, ttp_peak: 0, ...o });

test('trailing stop loss with a trigger: does nothing until the profit reaches it, then trails x% behind the price and never loosens', () => {
  const g = G({ tsl: 1, tsl_at: 10 });
  let d = decide(g, buy({ price: 105, pnl: 5 })); assert.equal(d.action, null); assert.equal(d.state.tsl_on, 0);            // not yet $10 in profit
  d = decide(g, buy({ price: 110, pnl: 10 })); assert.deepEqual([d.action, d.sl, d.state.tsl_on, d.state.tsl_peak], ['sl', 108.9, 1, 110]);   // on: trails 1% behind the price right now
  let on = G({ tsl: 1, tsl_at: 10, tsl_on: 1, tsl_peak: 110 });
  d = decide(on, buy({ price: 120, pnl: 20, sl: 108.9 })); assert.deepEqual([d.action, d.sl, d.state.tsl_peak], ['sl', 118.8, 120]);
  d = decide({ ...on, tsl_peak: 120 }, buy({ price: 112, pnl: 12, sl: 118.8 })); assert.equal(d.action, null); assert.equal(d.state.tsl_peak, 120);   // pullback: stays on, stop stays
  d = decide({ ...on, tsl_peak: 120 }, buy({ price: 100.5, pnl: 0.5, sl: 118.8 })); assert.equal(d.state.tsl_on, 1);          // the profit fell back under the trigger: still on
  d = decide(G({ tsl: 1, tsl_at: 10 }), sell({ price: 90, pnl: 10 })); assert.deepEqual([d.action, d.sl], ['sl', 90.9]);       // a sell: the stop sits above and follows the price down
});
test('trailing stop loss without a trigger trails from the start, and never replaces a tighter stop', () => {
  let d = decide(G({ tsl: 1 }), buy({ price: 100 })); assert.deepEqual([d.action, d.sl], ['sl', 99]);
  d = decide(G({ tsl: 1 }), buy({ price: 100, sl: 99.5 })); assert.equal(d.action, null);
});
test('trailing take profit: waits for the money trigger, then closes when the price falls x% from its best', () => {
  const g = G({ ttp: 1, ttp_at: 10 });
  let d = decide(g, buy({ price: 105, pnl: 5 })); assert.equal(d.action, null); assert.equal(d.state.ttp_on, 0);
  d = decide(g, buy({ price: 112, pnl: 12 })); assert.deepEqual([d.action, d.state.ttp_on, d.state.ttp_peak], [null, 1, 112]);            // activates, starts trailing from the current price
  const on = G({ ttp: 1, ttp_at: 10, ttp_on: 1, ttp_peak: 120 });
  d = decide(on, buy({ price: 119, pnl: 19 })); assert.equal(d.action, null);                                                              // gave back 0.83%
  d = decide(on, buy({ price: 118.7, pnl: 18.7 })); assert.equal(d.action, 'close');                                                       // gave back 1.08%
  d = decide(G({ ttp: 1, ttp_at: 10, ttp_on: 1, ttp_peak: 90 }), sell({ price: 91, pnl: 9 })); assert.equal(d.action, 'close');           // a sell: best 90, back to 91 = 1.11%
  d = decide(g, buy({ price: 101, pnl: 1 })); assert.equal(d.action, null);                                                                // a trade that never reached the trigger is never closed by it
  d = decide(g, buy({ price: 105, pnl: null })); assert.equal(d.state.ttp_on, 0);                                                          // no profit figure: cannot trigger
});
test('TSL and TTP work side by side, each with its own trigger and best price', () => {
  const g = G({ tsl: 1, tsl_at: 5, ttp: 2, ttp_at: 20 });
  let d = decide(g, buy({ price: 107, pnl: 7 })); assert.deepEqual([d.action, d.state.tsl_on, d.state.ttp_on], ['sl', 1, 0]);               // the stop is on, the take profit not yet
  d = decide({ ...g, tsl_on: 1, tsl_peak: 107 }, buy({ price: 125, pnl: 25, sl: 105.93 })); assert.deepEqual([d.action, d.state.ttp_on, d.state.ttp_peak], ['sl', 1, 125]);
});

function rig(positions) {
  const store = new Store(':memory:'), calls = [], notes = [];
  const desk = { enabled: true, watch: async () => positions, amend: async (...a) => { calls.push(['amend', a[3], a[4]]); positions[0].sl = a[3].sl; return { ok: true }; }, close: async (...a) => { calls.push(['close', a[3], a[4]]); positions.length = 0; return { message: 'Closed 1 lot.' }; } };
  const tg = new TrailGuard({ store, desk, log: { info() {}, warn() {}, error() {} }, notify: async (u, t) => { notes.push([u, t]); } });
  return { store, desk, tg, calls, notes };
}
test('engine: stops follow the price pass after pass, a closed trade drops its guard', async () => {
  const pos = [{ id: '7', symbolId: 1, symbol: 'V75', side: 'BUY', entry: 100, sl: null, tp: null, digits: 2, price: 100, pnl: 0 }];
  const { store, tg, calls } = rig(pos);
  store.guardSet(5, 'demo', '', '7', 1, { tsl: 1, tslAt: 10 });
  await tg.tick(); assert.equal(calls.length, 0);                                                              // below the $10 trigger: nothing moves
  pos[0].price = 105; pos[0].pnl = 10; await tg.tick(); assert.equal(pos[0].sl, 103.95);
  pos[0].price = 110; pos[0].pnl = 20; await tg.tick(); assert.equal(pos[0].sl, 108.9);
  pos[0].price = 109; pos[0].pnl = 18; await tg.tick(); assert.equal(calls.length, 2);                                           // pullback: nothing to do
  assert.equal(calls[0][2].quiet, true);                                                                        // guards skip the one-order-per-second rule
  pos.length = 0; await tg.tick(); assert.equal(store.guardsAll().length, 0);
});
test('engine: trailing take profit closes at market, tells the person and drops the guard; a still-open TP is untouched', async () => {
  const pos = [{ id: '8', symbolId: 1, symbol: 'V75', side: 'BUY', entry: 100, sl: null, tp: 150, digits: 2, price: 100, pnl: 0 }];
  const { store, tg, calls, notes } = rig(pos);
  store.guardSet(5, 'demo', '', '8', 1, { ttp: 2, ttpAt: 10 });
  await tg.tick(); pos[0].price = 110; pos[0].pnl = 10; await tg.tick(); pos[0].price = 107; pos[0].pnl = 7; await tg.tick();
  assert.equal(calls.length, 1); assert.equal(calls[0][0], 'close'); assert.equal(store.guardsAll().length, 0); assert.match(notes[0][1], /Trailing take profit/);
});
test('guards: set, change, remove one side at a time; a new trigger starts it again; export / import survive a restart', () => {
  const s = new Store(':memory:');
  assert.ok(s.guardSet(1, 'demo', '', 'p1', 9, { tsl: 0.5, tslAt: 5 })); assert.ok(s.guardSet(1, 'demo', '', 'p1', 9, { ttp: 1, ttpAt: 10 }));
  let g = s.guardsFor(1, 'demo')[0]; assert.deepEqual([g.tsl, g.tsl_at, g.ttp, g.ttp_at], [0.5, 5, 1, 10]);
  s.guardState(g.id, { tsl_on: 1, tsl_peak: 123, ttp_on: 0, ttp_peak: 0 });
  s.guardSet(1, 'demo', '', 'p1', 9, { tsl: 0.7 }); g = s.guardsFor(1, 'demo')[0]; assert.deepEqual([g.tsl, g.tsl_on, g.tsl_peak], [0.7, 1, 123]);   // only the percent changed: it stays on
  s.guardSet(1, 'demo', '', 'p1', 9, { tslAt: 8 }); g = s.guardsFor(1, 'demo')[0]; assert.deepEqual([g.tsl_at, g.tsl_on, g.tsl_peak], [8, 0, 0]);     // a new trigger: off again
  s.guardSet(1, 'demo', '', 'p1', 9, { tsl: null }); g = s.guardsFor(1, 'demo')[0]; assert.deepEqual([g.tsl, g.tsl_at, g.ttp], [null, 0, 1]);
  const rows = s.exportGuards(), s2 = new Store(':memory:'); assert.equal(s2.importGuards(rows), 1); assert.equal(s2.guardsFor(1, 'demo')[0].ttp_at, 10);
  assert.equal(s.guardSet(1, 'demo', '', 'p1', 9, { ttp: null }), null); assert.equal(s.guardsAll().length, 0);
});
import { createHmac } from 'node:crypto';
import { createApp } from '../server/app.js';
import { DerivLink } from '../server/derivlink.js';
test('routes: place with a trail saves the guard, /guard sets and removes one side at a time, /guards lists them', async () => {
  const TOKEN = '123456:TEST';
  const login = (id) => { const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: 'A' }) });
    const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
    p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex')); return p.toString(); };
  const cfg = { botToken: TOKEN, port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1', adminIds: [], trailGuardMs: 600000 };
  const link = new DerivLink({ clientId: 'a', redirect: 'https://x/link/callback', key: 'k'.repeat(40) });
  const ctrader = { enabled: true, status: () => ({ linked: true }), accounts: async () => ({ linked: true, accounts: [] }), onChange: null };
  const desk = { enabled: true, shutdown() {}, info: () => ({}), place: async () => ({ ok: true, positionId: '42', message: 'filled' }), watch: async () => [{ id: '42', symbolId: 3, symbol: 'V75', side: 'BUY', entry: 100, price: 100, digits: 2, pnl: 0 }], check: async () => true };
  const store = new Store(':memory:');
  const app = createApp({ cfg, store, desk, deriv: { close() {} }, link, ctrader, bot: null, log: { info() {}, warn() {}, error() {} }, background: false });
  const port = await app.start(0), H = { 'x-telegram-init-data': login(9), 'content-type': 'application/json' };
  const post = async (path, body) => { const r = await fetch(`http://127.0.0.1:${port}/api/station/${path}`, { method: 'POST', headers: H, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const list = async () => (await (await fetch(`http://127.0.0.1:${port}/api/station/guards?env=demo`, { headers: H })).json()).guards;
  try {
    let r = await post('order', { symbolId: 3, side: 'BUY', type: 'market', lots: 1, trail: { tsl: 0.5, tslAt: 5, ttp: 2, ttpAt: 10 }, token: 'abcdefgh1' });
    assert.equal(r.body.guard.tsl, 0.5); assert.equal(r.body.guard.ttpAt, 10);
    assert.deepEqual((await list()).map((g) => [g.positionId, g.tsl, g.tslAt, g.ttp, g.ttpAt]), [['42', 0.5, 5, 2, 10]]);
    r = await post('guard', { positionId: '42', ttp: null }); assert.equal(r.status, 200); assert.deepEqual((await list()).map((g) => [g.tsl, g.ttp]), [[0.5, null]]);
    r = await post('guard', { positionId: '42', ttp: 1 }); assert.equal(r.status, 400);                          // a trailing take profit needs its profit trigger
    r = await post('guard', { positionId: '42', ttp: 1, ttpAt: 15 }); assert.equal(r.status, 200);
    r = await post('guard', { positionId: '42', tsl: 80 }); assert.equal(r.status, 400);                          // not a sensible percentage
    r = await post('guard', { positionId: '42', tslAt: -3 }); assert.equal(r.status, 400);                        // not a sensible amount
    r = await post('guard', { positionId: '99', tsl: 1 }); assert.equal(r.status, 404);                           // not an open position
    r = await post('order', { symbolId: 3, side: 'BUY', type: 'market', lots: 1, trail: { ttp: 1 }, token: 'abcdefgh2' }); assert.equal(r.status, 400);   // refused before any order goes out
    await post('guard', { positionId: '42', tsl: null, ttp: null }); assert.equal((await list()).length, 0);
  } finally { await app.stop(); }
});
