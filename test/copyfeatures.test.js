import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { CopyLedger } from '../server/copyledger.js';
import { CopySocial, symbolAllowed } from '../server/copysocial.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';
import { DerivLink } from '../server/derivlink.js';

const quiet = { info() {}, warn() {}, error() {} };
const DAY = 86_400_000;
// A ledger with a clock we move, and a helper that records one closed master trade.
function ledgerWorld() {
  const clock = { t: 1_800_000_000_000 }, l = new CopyLedger({ now: () => clock.t });
  let n = 0;
  const trade = (m, profit, { base = 1000, symbol = 'EURUSD', size = 100000, open = true } = {}) => {
    const id = `p${++n}`; l.masterOpened(m, { id, symbol, side: 'BUY', size, base }); clock.t += 1000;
    if (open) l.masterClosed(m, id, { profit }); clock.t += 1000; return id;
  };
  return { l, clock, trade };
}
const world = (over = {}) => {
  const w = ledgerWorld(); const s = new CopySocial({ now: () => w.clock.t, ledger: w.l, ...over });
  for (const [id, name] of [[1, 'Alice'], [2, 'Bob'], [3, 'Cara'], [4, 'Dan']]) s.touch(id, name);
  s.activate(1, 'master', { headline: 'gold scalper', platform: 'ctrader' }); s.activate(2, 'follower'); s.activate(3, 'follower'); s.activate(4, 'master', { headline: 'swing', platform: 'ctrader', style: 'swing', symbols: 'EURUSD GBPUSD' });
  return { ...w, s };
};

test('ledger: win rate, profit, averages, drawdown, losing streak and the windows come from the trades the engine saw', () => {
  const { l, clock, trade } = ledgerWorld();
  trade(1, -5); clock.t += 40 * DAY; trade(1, 20); trade(1, -10); trade(1, -10); trade(1, 15);
  const all = l.stats(1, 0), d30 = l.stats(1, 30);
  assert.deepEqual([all.trades, all.wins, all.losses, all.winRate, all.profit, all.avgWin, all.avgLoss, all.best, all.worst, all.maxDrawdown, all.losingStreak], [5, 2, 3, 40, 10, 17.5, -8.33, 20, -10, 20, 2]);
  assert.deepEqual([d30.trades, d30.profit], [4, 15]);                                   // the first loss is older than 30 days
  assert.deepEqual(l.stats(99, 0).trades, 0); assert.equal(l.stats(99, 0).winRate, null);
});

test('ledger: a trade only counts if the engine saw it open; a partial close adds its share and the trade stays open until the last part', () => {
  const { l } = ledgerWorld();
  assert.equal(l.masterClosed(1, 'ghost', { profit: 99 }), null); assert.equal(l.stats(1, 0).trades, 0);       // never saw it open: never counted
  l.masterOpened(1, { id: 'a', symbol: 'XAUUSD', side: 'SELL', size: 1000, base: 500 });
  l.masterClosed(1, 'a', { profit: 3, final: false }); assert.equal(l.stats(1, 0).trades, 0); assert.equal(l.info(1).openNow, 1);
  l.masterClosed(1, 'a', { profit: 2, final: true }); assert.deepEqual([l.stats(1, 0).trades, l.stats(1, 0).profit, l.info(1).openNow], [1, 5, 0]);
  l.masterOpened(1, { id: 'a', symbol: 'XAUUSD', side: 'SELL', size: 1 }); assert.equal(l.info(1).openNow, 1);   // a repeated open event is not a second trade
});

test('ledger: equity curve starts at zero, follows the running total and is thinned to the requested number of points', () => {
  const { l, trade } = ledgerWorld();
  for (const p of [4, -1, 2]) trade(1, p);
  assert.deepEqual(l.curve(1, 0).map((x) => x.v), [0, 4, 3, 5]);
  for (let i = 0; i < 100; i++) trade(1, 1);
  const c = l.curve(1, 0, 30); assert.equal(c.length, 30); assert.equal(c[0].v, 0); assert.equal(c[29].v, 105);
  assert.deepEqual(l.curve(2, 0), []);
});

test('ledger: the risk score needs five trades, then rises with drawdown, the worst loss and the losing run; verified needs ten recorded trades', () => {
  const calm = ledgerWorld(), wild = ledgerWorld();
  for (let i = 0; i < 4; i++) calm.trade(1, 5);
  assert.deepEqual([calm.l.risk(1).score, calm.l.risk(1).needs], [null, 1]);
  calm.trade(1, 5); calm.trade(1, -2);                                                  // -0.2% on a 1000 balance
  const rc = calm.l.risk(1); assert.equal(rc.level, 'low'); assert.ok(rc.score <= 3);
  for (const p of [20, -60, -60, -60, 10, 10]) wild.trade(1, p);                         // 6% losses in a row
  const rw = wild.l.risk(1); assert.equal(rw.level, 'high'); assert.ok(rw.score >= 7);
  assert.equal(calm.l.info(1).verified, false); for (let i = 0; i < 4; i++) calm.trade(1, 1); assert.equal(calm.l.info(1).verified, true);
});

test('ledger: copies placed (count, volume, lag), copies closed per account, net per follow, notes, and saving and restoring', () => {
  const { l, clock, trade } = ledgerWorld();
  const id = trade(1, 4, { open: false }); l.copyPlaced(1, id, 2, { volume: 50, lagMs: 800 }); l.copyPlaced(1, id, 3, { volume: 30, lagMs: 1200 });
  assert.deepEqual([l.info(1).copiedTrades, l.info(1).copiedVolume, l.info(1).avgLagMs, l.tradeOf(1, id).copies], [2, 80, 1000, 2]);
  l.copyClosed(2, 1, { profit: -2.5, account: 'demo' }); l.copyClosed(2, 1, { profit: 1, account: 'demo' }); l.copyClosed(2, 1, { profit: 9, account: 'live' });
  assert.deepEqual([l.closedCopies(2, 'demo'), l.closedCopies(2, 'live'), l.net(2, 1), l.copiedCount(2, 1)], [2, 1, 7.5, 3]);
  l.resetNet(2, 1); assert.equal(l.net(2, 1), 0);
  assert.equal(l.setNote(1, id, '  Breakout <b>of</b>   range  ').note, 'Breakout bof/b range'); assert.equal(l.setNote(1, 'nope', 'x'), null); assert.equal(l.setNote(1, id, 'y'.repeat(500)).note.length, 140);
  const r = new CopyLedger({ now: () => clock.t }); r.importState(JSON.parse(JSON.stringify(l.exportState())));
  assert.deepEqual([r.info(1).copiedTrades, r.info(1).avgLagMs, r.closedCopies(2, 'demo'), r.tradeOf(1, id).note.length, r.recent(1)[0].open], [2, 1000, 2, 140, true]);
  const j = new CopyLedger(); assert.equal(j.importState({ masters: { 1: { open: [{ id: 5 }, { id: 'ok', at: 1, closedAt: null }], closed: ['junk', { id: 'c', at: 1, closedAt: 2, profit: 'x' }] } } }), 2);   // junk is dropped, never crashes
});

test('symbol filter: all lets everything through, only and skip use the list, case and punctuation do not matter', () => {
  assert.equal(symbolAllowed({ symbolMode: 'all', symbols: ['EURUSD'] }, 'VOL30'), true);
  assert.equal(symbolAllowed({ symbolMode: 'only', symbols: ['EURUSD'] }, 'eur/usd'), true); assert.equal(symbolAllowed({ symbolMode: 'only', symbols: ['EURUSD'] }, 'XAUUSD'), false);
  assert.equal(symbolAllowed({ symbolMode: 'skip', symbols: ['XAUUSD'] }, 'XAUUSD'), false); assert.equal(symbolAllowed({ symbolMode: 'skip', symbols: [] }, 'XAUUSD'), true);
});

test('follow settings: pause, symbol filter, size limit, reverse and total-loss stop are validated, saved and restored; a bad value changes nothing', () => {
  const { s } = world(); s.follow(2, 1);
  const f0 = s.following(2)[0]; assert.deepEqual([f0.paused, f0.symbolMode, f0.symbols, f0.skipAbove, f0.reverse, f0.stopTotal], [false, 'all', [], 0, false, 0]);
  assert.ok(s.setSettings(2, 1, { symbolMode: 'only', symbols: 'eurusd, GBP/USD  eurusd', skipAbove: '2500.4', reverse: true, stopTotal: '50.456' }).ok);
  const f = s.following(2)[0]; assert.deepEqual([f.symbolMode, f.symbols, f.skipAbove, f.reverse, f.stopTotal], ['only', ['EURUSD', 'GBPUSD'], 2500, true, 50.46]);
  for (const bad of [{ symbolMode: 'some' }, { skipAbove: -1 }, { skipAbove: 'x' }, { stopTotal: -5 }, { stopTotal: 1e9 }]) assert.equal(s.setSettings(2, 1, { reverse: false, ...bad }).ok, false);
  assert.equal(s.following(2)[0].reverse, true);                                         // nothing half applied
  const r = new CopySocial(); r.importState(JSON.parse(JSON.stringify(s.exportState())));
  assert.deepEqual(r.copyTargets(1).map((t) => [t.symbolMode, t.symbols, t.skipAbove, t.reverse, t.stopTotal]), [['only', ['EURUSD', 'GBPUSD'], 2500, true, 50.46]]);
});

test('pause: one follow or all of them; paused follows get no copy targets and resuming fires the callback', () => {
  const { s } = world(); s.follow(2, 1); s.follow(2, 4); const resumed = []; s.onResume = (f, m) => resumed.push([f, m]);
  assert.equal(s.pause(2, 1, true).changed, 1); assert.deepEqual(s.copyTargets(1), []); assert.equal(s.copyTargets(4).length, 1);
  assert.equal(s.pause(2, null, true).changed, 1);                                       // only the one not paused yet changes
  assert.equal(s.pause(2, null, false).changed, 2); assert.deepEqual(resumed.sort(), [[2, 1], [2, 4]]); assert.equal(s.copyTargets(1).length, 1);
  s.setSettings(2, 1, { paused: true }); s.setSettings(2, 1, { paused: false }); assert.equal(resumed.length, 3);
});

test('approval, follower limit and closed doors: requests wait for the master, limits and the open switch stop follows, messages go out', () => {
  const { s } = world(); const sent = []; s.notify = (id, text) => sent.push([id, text]);
  assert.ok(s.activate(1, 'master', { approval: true, maxFollowers: 1 }).ok);
  assert.deepEqual([s.follow(2, 1).pending, s.me(2).requested, s.me(2).following.length], [true, [1], 0]);
  assert.deepEqual(s.requestsFor(1).map((r) => r.name), ['Bob']); assert.ok(sent.some(([id, t]) => id === 1 && /Bob asked to copy you/.test(t)));
  assert.equal(s.follow(2, 1).pending, true); assert.equal(s.requestsFor(1).length, 1);                    // asking twice is still one request
  assert.equal(s.approve(1, 3).ok, false);                                                                  // no request from Cara
  assert.ok(s.approve(1, 2).ok); assert.deepEqual([s.me(2).following.length, s.requestsFor(1).length, s.me(1).master.followers], [1, 0, 1]);
  assert.ok(sent.some(([id, t]) => id === 2 && /approved your request/.test(t)));
  assert.match(s.follow(3, 1).reason, /follower limit/); s.activate(1, 'master', { maxFollowers: 0, approval: true });
  assert.equal(s.follow(3, 1).pending, true); assert.ok(s.decline(1, 3).ok); assert.ok(sent.some(([id, t]) => id === 3 && /did not accept/.test(t)));
  s.activate(1, 'master', { approval: false, open: false }); assert.match(s.follow(3, 1).reason, /not taking new followers/);
  assert.equal(s.me(1).master.open, false); s.unfollow(2, 1); assert.ok(sent.some(([id, t]) => id === 1 && /Bob stopped following you/.test(t)));
  assert.equal(s.activate(1, 'master', { maxFollowers: -1 }).ok, false); assert.equal(s.activate(1, 'master', { style: 'yolo' }).ok, false);
  s.activate(1, 'master', { open: true, approval: true }); s.follow(3, 1); assert.equal(s.unfollow(3, 1), true); assert.equal(s.requestsFor(1).length, 0);       // withdrawing a request
});

test('notification choices: everything is on to start, a person can mute a kind, and muted messages are not sent by the social side', () => {
  const { s } = world(); const sent = []; s.notify = (id, text) => sent.push(id);
  assert.deepEqual(s.notifyOf(1), { opened: true, closed: true, skipped: true, errors: true, notes: true, master: true });
  s.setNotify(1, { master: false, junk: false }); assert.equal(s.notifyOf(1).master, false); s.follow(2, 1); assert.deepEqual(sent, []);
  s.setNotify(1, { master: true }); s.follow(3, 1); assert.deepEqual(sent, [1]);
  const r = new CopySocial(); r.importState(JSON.parse(JSON.stringify(s.exportState()))); assert.equal(r.notifyOf(1).master, true);
  s.setNotify(1, { skipped: false }); const r2 = new CopySocial(); r2.importState(JSON.parse(JSON.stringify(s.exportState()))); assert.equal(r2.wants(1, 'skipped'), false);
});

test('demo-first: switching a follow to live asks the gate, which can refuse with a plain reason; demo and other changes are never blocked', () => {
  const { s } = world(); s.follow(2, 1); let open = false; s.liveGate = () => (open ? { ok: true } : { ok: false, reason: 'Copy on your demo account first: 3 more closed demo copies needed before you can use a live account.' });
  assert.match(s.setSettings(2, 1, { account: 'live' }).reason, /3 more closed demo copies/); assert.equal(s.following(2)[0].account, 'demo');
  assert.ok(s.setSettings(2, 1, { account: 'demo', stake: 3 }).ok); open = true; assert.ok(s.setSettings(2, 1, { account: 'live' }).ok); open = false;
  assert.ok(s.setSettings(2, 1, { account: 'live', stake: 4 }).ok);                      // already live: not asked again
});

test('reviews and favourites: only someone whose copies closed can review, one review each (it can be changed), stars are averaged; stars are per person', () => {
  const { s, l } = world(); s.follow(2, 1);
  assert.match(s.addReview(2, 1, 5, 'great').reason, /Copy at least one/); l.copyClosed(2, 1, { profit: 1 });
  assert.equal(s.addReview(2, 1, 6, 'x').ok, false); assert.ok(s.addReview(2, 1, 4, 'good <b>risk</b> control').ok); assert.ok(s.addReview(2, 1, 5, 'better').ok);
  l.copyClosed(3, 1, { profit: 1 }); assert.ok(s.addReview(3, 1, 2, 'slow').ok);
  assert.deepEqual(s.ratingOf(1), { avg: 3.5, count: 2 }); assert.equal(s.addReview(1, 1, 5, 'me').ok, false);
  const p = s.profileOf(1, 2); assert.deepEqual([p.canReview, p.myReview, p.reviewList.length, p.rating, p.reviews], [true, { stars: 5, text: 'better' }, 2, 3.5, 2]);
  assert.ok(s.setFav(2, 1, true).ok); assert.deepEqual(s.me(2).favs, [1]); assert.deepEqual(s.me(3).favs, []); assert.equal(s.setFav(2, 3, true).ok, false);          // 3 is not a master
  assert.equal(s.masters({ viewer: 2, fav: true }).masters.length, 1); assert.equal(s.masters({ viewer: 3, fav: true }).masters.length, 0);
  const r = new CopySocial({ ledger: l }); r.importState(JSON.parse(JSON.stringify(s.exportState()))); assert.deepEqual([r.ratingOf(1).count, r.me(2).favs], [2, [1]]);
});

test('discover: sort by profit, win rate, calm risk, rating or newest; filter by risk level, style, symbol, verified; windows change the figures', () => {
  const { s, l, clock, trade } = world();
  for (const p of [3, 3, 3, 3, 3, -1]) trade(1, p);                 // Alice: +14, 83% wins, calm
  clock.t += 40 * DAY; for (const p of [-100, -100, ...Array(12).fill(30)]) trade(4, p);        // Dan: two 10% losses first, then a run of wins: wild, ends well ahead, verified
  const names = (o) => s.masters({ viewer: 2, ...o }).masters.map((m) => m.name);
  assert.deepEqual(names({ days: 90 }), ['Alice', 'Dan']);                                        // nobody has followers: the older master first
  assert.deepEqual(names({ sort: 'profit', days: 90 }), ['Dan', 'Alice']); assert.deepEqual(names({ sort: 'profit', days: 7 }), ['Dan', 'Alice']);
  assert.deepEqual(names({ sort: 'risk', days: 90 }), ['Alice', 'Dan']); assert.deepEqual(names({ sort: 'winrate', days: 90 }), ['Dan', 'Alice']);
  assert.deepEqual(names({ risk: 'high' }), ['Dan']); assert.deepEqual(names({ risk: 'low' }), ['Alice']); assert.deepEqual(names({ verified: true }), ['Dan']);
  assert.deepEqual(names({ style: 'swing' }), ['Dan']); assert.deepEqual(names({ symbol: 'gbpusd' }), ['Dan']); assert.deepEqual(names({ symbol: 'eurusd' }).sort(), ['Alice', 'Dan']);
  const dan = s.masters({ viewer: 2, days: 30 }).masters.find((m) => m.name === 'Dan'); assert.equal(dan.stats.days, 30); assert.equal(dan.stats.trades, 14);
  const alice30 = s.masters({ viewer: 2, days: 30 }).masters.find((m) => m.name === 'Alice'); assert.equal(alice30.stats.trades, 0);       // Alice's trades are 40+ days old
  s.setFav(2, 4, true); assert.equal(s.masters({ viewer: 2 }).masters.find((m) => m.id === 4).fav, true);
});

test('master page: figures for 7 / 30 / 90 days and all time, the curve, risk, recent trades with notes, the share code and the strategy', () => {
  const { s, l, trade } = world(); for (const p of [2, -1, 3, 4, 1, -2]) trade(1, p);
  const id = trade(1, 0, { open: false }); l.setNote(1, id, 'waiting for the news candle');
  assert.ok(s.activate(1, 'master', { bio: 'Gold and indices, tight stops <i>always</i>', style: 'day', symbols: 'XAUUSD US30' }).ok);
  const p = s.profileOf(1, 2);
  assert.deepEqual([p.stats.all.trades, p.stats.d7.trades, p.stats.all.profit, p.curves.all.length, p.risk.score !== null, p.share, p.style, p.bio], [6, 6, 7, 7, true, 'copy_1', 'day', 'Gold and indices, tight stops ialways/i']);
  assert.deepEqual([p.recent[0].note, p.recent[0].open, p.info.tradesRecorded, p.info.verified], ['waiting for the news candle', true, 6, false]);
  assert.equal(s.profileOf(2, 1), null);                                                  // Bob is not a master
  assert.equal(new CopySocial().profileOf(1, 2), null);
});

// ---- the API
const TOKEN = '123456:TEST';
const login = (id, name) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex'));
  return p.toString();
};

test('routes: master page, reviews, favourites, pause, approval, notes, notification choices, panic button and the admin page (admins only)', async () => {
  const cfg = { botToken: TOKEN, webappUrl: 'https://app.example', miniAppLink: 'https://t.me/bot/app', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1', adminIds: [1], copyDemoFirst: 2 };
  const link = new DerivLink({ clientId: 'a', redirect: 'https://x/link/callback', key: 'k'.repeat(40) });
  const sent = [];
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, link, bot: { send(id, text) { sent.push([id, text]); return Promise.resolve(); }, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const as = (id, name) => async (path, body) => {
    const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-telegram-init-data': login(id, name), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const alice = as(1, 'Alice'), bob = as(2, 'Bob'), cara = as(3, 'Cara');
  try {
    assert.equal((await alice('/api/copy/role', { role: 'master', headline: 'gold', bio: 'tight stops', style: 'day', symbols: 'XAUUSD', approval: true })).body.master.approval, true);
    for (const x of [bob, cara]) await x('/api/copy/role', { role: 'follower' });
    const page = await bob('/api/copy/master?id=1'); assert.deepEqual([page.status, page.body.bio, page.body.share, page.body.shareUrl, page.body.canReview], [200, 'tight stops', 'copy_1', 'https://t.me/bot/app?startapp=copy_1', false]);
    assert.equal((await bob('/api/copy/master?id=77')).status, 404);
    assert.equal((await bob('/api/copy/follow', { master: 1 })).body.pending, true); assert.deepEqual((await bob('/api/copy/me')).body.requested, [1]);
    assert.deepEqual((await alice('/api/copy/me')).body.master.requests.map((r) => r.name), ['Bob']);
    assert.equal((await bob('/api/copy/approve', { follower: 2 })).status, 400);                       // only the master can approve
    assert.equal((await alice('/api/copy/approve', { follower: 2 })).body.master.requests.length, 0); assert.equal((await bob('/api/copy/me')).body.following.length, 1);
    assert.equal((await cara('/api/copy/follow', { master: 1 })).body.pending, true); assert.equal((await alice('/api/copy/decline', { follower: 3 })).status, 200);
    assert.equal((await bob('/api/copy/review', { master: 1, stars: 5, text: 'nice' })).status, 400);        // nothing copied yet
    assert.equal((await bob('/api/copy/fav', { master: 1 })).body.favs[0], 1); assert.equal((await bob('/api/copy/masters?fav=1&sort=profit&days=7')).body.masters.length, 1);
    assert.equal((await bob('/api/copy/pause', { master: 1, paused: true })).body.following[0].paused, true); assert.equal((await bob('/api/copy/pause', { paused: false })).body.following[0].paused, false);
    const set = await bob('/api/copy/settings', { master: 1, symbolMode: 'only', symbols: 'XAUUSD', skipAbove: 5000, reverse: true, stopTotal: 25 });
    assert.deepEqual([set.status, set.body.following[0].symbols, set.body.following[0].reverse], [200, ['XAUUSD'], true]);
    const gate = await bob('/api/copy/settings', { master: 1, account: 'live' }); assert.equal(gate.status, 400); assert.match(gate.body.error, /2 more closed demo copies/);
    assert.deepEqual((await bob('/api/copy/me')).body.demoFirst, { need: 2, done: 0, exempt: false }); assert.equal((await alice('/api/copy/me')).body.demoFirst.exempt, true);
    assert.equal((await bob('/api/copy/notify', { skipped: false })).body.notify.skipped, false);
    assert.equal((await bob('/api/copy/note', { trade: 'x', text: 'hi' })).status, 400);               // not a master
    assert.equal((await alice('/api/copy/note', { trade: 'x', text: 'hi' })).status, 400);              // no such trade
    const closeAll = await bob('/api/copy/closeall', { pause: true }); assert.deepEqual([closeAll.status, closeAll.body.closed, closeAll.body.following[0].paused], [200, 0, true]);
    assert.equal((await bob('/api/copy/admin')).status, 403); const adm = await alice('/api/copy/admin'); assert.deepEqual([adm.status, adm.body.masters, adm.body.followers, adm.body.pausedFollows], [200, 1, 2, 1]);
    assert.ok(Array.isArray(adm.body.ctrader.watchers));
  } finally { await app.stop(); }
});
