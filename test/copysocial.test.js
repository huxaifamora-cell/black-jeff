import test from 'node:test';
import { normRisk, normGuard } from '../server/copyrisk.js';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { CopySocial, LIMITS } from '../server/copysocial.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';
import { DerivLink } from '../server/derivlink.js';

const quiet = { info() {}, warn() {}, error() {} };
const mk = (over) => new CopySocial(over);
// two people: 1 is a master, 2 a follower
function setup(s = mk()) {
  s.touch(1, 'Alice'); s.touch(2, 'Bob');
  assert.ok(s.activate(1, 'master', { headline: 'V75 multipliers' }).ok);
  assert.ok(s.activate(2, 'follower').ok);
  return s;
}

test('roles: anyone can switch on follower, master or both; names are cleaned', () => {
  const s = mk(); s.touch(7, '  <b>Zed</b>  ');
  assert.equal(s.me(7).follower, false); assert.equal(s.me(7).master, null);
  assert.ok(s.activate(7, 'follower').ok); assert.ok(s.activate(7, 'master', { headline: 'hi <script>x</script>' }).ok);
  const me = s.me(7);
  assert.equal(me.follower, true); assert.ok(me.master); assert.ok(!me.name.includes('<')); assert.ok(!me.master.headline.includes('<'));
  assert.equal(s.activate(7, 'admin').ok, false);
  assert.equal(s.activate(7, 'master', { headline: 'x'.repeat(500) }).ok, true); assert.equal(s.me(7).master.headline.length, LIMITS.headline);
});

test('roles: a subscription check can refuse activation (the place payments plug in)', () => {
  const s = mk({ entitlement: (id, role) => role === 'master' ? { ok: false, reason: 'Subscribe to become a master.' } : { ok: true } });
  s.touch(1, 'A');
  assert.deepEqual(s.activate(1, 'master'), { ok: false, reason: 'Subscribe to become a master.' });
  assert.equal(s.me(1).master, null);
  assert.ok(s.activate(1, 'follower').ok);
  assert.equal(mk({ entitlement: () => null }).activate(1, 'follower').ok, false);          // a broken check never lets anyone in
});

test('follow: needs the follower role and an active master; not yourself; idempotent; safe defaults', () => {
  const s = mk(); s.touch(1, 'A'); s.touch(2, 'B');
  assert.match(s.follow(2, 1).reason, /follower role/);
  s.activate(2, 'follower');
  assert.match(s.follow(2, 1).reason, /not available/);
  s.activate(1, 'master');
  assert.match(s.follow(1, 1).reason, /yourself/);
  const r = s.follow(2, 1);
  assert.deepEqual([r.ok, r.follow.mode, r.follow.account, r.follow.stake], [true, 'manual', 'demo', 1]);
  assert.equal(s.follow(2, 1).already, true); assert.equal(s.following(2).length, 1);
  assert.equal(s.follow(2, 999).ok, false);
});

test('unfollow: removes the follow; doing it twice is harmless; counts follow', () => {
  const s = setup(); s.follow(2, 1);
  assert.equal(s.me(1).master.followers, 1);
  assert.equal(s.unfollow(2, 1), true); assert.equal(s.unfollow(2, 1), false);
  assert.equal(s.me(1).master.followers, 0); assert.equal(s.me(2).followingCount, 0);
});

test('settings: mode, account and stake are validated; unknown follow refused', () => {
  const s = setup(); s.follow(2, 1);
  assert.equal(s.setSettings(2, 1, { mode: 'auto', account: 'live', stake: '12.345' }).follow.stake, 12.35);
  const f = s.following(2)[0]; assert.deepEqual([f.mode, f.account], ['auto', 'live']);
  for (const bad of [{ mode: 'robot' }, { account: 'paper' }, { stake: 0 }, { stake: 1001 }, { stake: 'abc' }, { stake: NaN }]) assert.equal(s.setSettings(2, 1, bad).ok, false);
  assert.equal(s.following(2)[0].stake, 12.35);                                               // nothing half applied
  assert.equal(s.setSettings(2, 99, { mode: 'auto' }).ok, false);
});

test('discover: most followed first, search by name or headline, pages, viewer flags', () => {
  const s = mk();
  for (const [id, n, h] of [[1, 'Alice', 'V75 scalper'], [2, 'Bob', 'Boom 500 swing'], [3, 'Cara', 'v75 trend']]) { s.touch(id, n); s.activate(id, 'master', { headline: h }); }
  for (const id of [10, 11, 12]) { s.touch(id, 'F' + id); s.activate(id, 'follower'); }
  s.follow(10, 3); s.follow(11, 3); s.follow(12, 2);
  const all = s.masters({ viewer: 10 }).masters;
  assert.deepEqual(all.map((m) => m.name), ['Cara', 'Bob', 'Alice']);
  assert.deepEqual([all[0].following, all[1].following, all[0].you], [true, false, false]);
  assert.deepEqual(s.masters({ q: 'V75' }).masters.map((m) => m.name).sort(), ['Alice', 'Cara']);
  assert.equal(s.masters({ viewer: 1 }).masters.find((m) => m.id === 1).you, true);
  for (let i = 100; i < 140; i++) { s.touch(i, 'M' + i); s.activate(i, 'master'); }
  const p1 = s.masters({}); assert.equal(p1.masters.length, LIMITS.page); assert.equal(p1.next, LIMITS.page);
  assert.equal(s.masters({ offset: p1.next }).masters.length, 43 - LIMITS.page);
});

test('roles off: follows are kept but stop working, and come back when the role does', () => {
  const s = setup(); s.follow(2, 1); s.setSettings(2, 1, { mode: 'auto' });
  assert.equal(s.copyTargets(1).length, 1);
  s.deactivate(1, 'master');
  assert.deepEqual(s.copyTargets(1), []); assert.equal(s.masters({}).total, 0); assert.equal(s.following(2)[0].masterActive, false);
  s.activate(1, 'master', { headline: 'back' });
  assert.equal(s.copyTargets(1).length, 1);
  s.deactivate(2, 'follower'); assert.deepEqual(s.copyTargets(1), []); assert.equal(s.me(1).master.followers, 0);
  s.activate(2, 'follower'); assert.equal(s.copyTargets(1)[0].mode, 'auto');
  assert.equal(s.deactivate(5, 'master').ok, true);                                           // never had it: fine
});

test('copyTargets: what the trade engine will use', () => {
  const s = setup(); s.touch(3, 'Cy'); s.activate(3, 'follower'); s.follow(2, 1); s.follow(3, 1);
  s.setSettings(3, 1, { mode: 'auto', stake: 5, account: 'live' });
  assert.deepEqual(s.copyTargets(1).sort((a, b) => a.follower - b.follower), [
    { follower: 2, master: 1, paused: false, symbolMode: 'all', symbols: [], skipAbove: 0, reverse: false, stopTotal: 0, mode: 'manual', stake: 1, account: 'demo', maxOpen: 3, sizing: 'proportional', scale: 1, risk: normRisk().risk, guard: normGuard().guard },
    { follower: 3, master: 1, paused: false, symbolMode: 'all', symbols: [], skipAbove: 0, reverse: false, stopTotal: 0, mode: 'auto', stake: 5, account: 'live', maxOpen: 3, sizing: 'proportional', scale: 1, risk: normRisk().risk, guard: normGuard().guard }]);
  assert.deepEqual(s.copyTargets(2), []);
});

test('saving: export then import restores everything; junk and unknown people are ignored; only active people are written', () => {
  const s = setup(); s.touch(3, 'Idle'); s.follow(2, 1); s.setSettings(2, 1, { mode: 'auto', stake: 7.5, account: 'live' });
  const saved = JSON.parse(JSON.stringify(s.exportState()));
  assert.deepEqual(Object.keys(saved.profiles).sort(), ['1', '2']);                           // the idle visitor is not saved
  const r = mk(); assert.equal(r.importState(saved), 2);
  assert.deepEqual(r.me(2).following[0], { ...s.me(2).following[0] });
  assert.equal(r.me(1).master.headline, 'V75 multipliers'); assert.equal(r.me(1).master.followers, 1);
  const j = mk();
  assert.equal(j.importState(null), 0); assert.equal(j.importState('x'), 0);
  assert.equal(j.importState({ profiles: { a: {}, '5': null, '6': { name: '<i>x</i>', master: { headline: 9 } } }, follows: [{ follower: 6, master: 6 }, { follower: 6, master: 77 }, null, { follower: 'x' }] }), 1);
  assert.equal(j.follows.size, 0);
  const k = mk(); k.importState({ profiles: { 1: { name: 'A', master: { headline: 'h', since: 1 } }, 2: { name: 'B', follower: { since: 1 } } }, follows: [{ follower: 2, master: 1, mode: 'robot', account: 'x', stake: 99999 }] });
  assert.deepEqual([k.following(2)[0].mode, k.following(2)[0].account, k.following(2)[0].stake], ['manual', 'demo', 1]);   // bad values fall back to the safe ones
});

test('saving: every real change calls the hook, visiting alone does not', () => {
  const s = mk(); let n = 0; s.onChange = () => n++;
  s.touch(1, 'A'); s.touch(2, 'B'); assert.equal(n, 0);
  s.activate(1, 'master'); s.activate(2, 'follower'); s.follow(2, 1); s.setSettings(2, 1, { mode: 'auto' }); s.unfollow(2, 1); s.deactivate(1, 'master');
  assert.equal(n, 6);
  s.follow(2, 1); assert.equal(n, 6);                                                         // refused: no master
  s.onChange = () => { throw new Error('boom'); }; assert.ok(s.activate(1, 'master').ok);      // a failing save never breaks the action
});

// ---- the routes, with two people signed in through Telegram
const TOKEN = '123456:TEST';
const login = (id, name) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex'));
  return p.toString();
};

test('routes: roles, discover, follow, settings, unfollow, for two signed in people', async () => {
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1' };
  const link = new DerivLink({ clientId: 'a', redirect: 'https://x/link/callback', key: 'k'.repeat(40) });
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, link, bot: { send() {}, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const as = (id, name) => async (path, body) => {
    const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-telegram-init-data': login(id, name), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const alice = as(1, 'Alice'), bob = as(2, 'Bob');
  try {
    assert.equal((await fetch(`${base}/api/copy/me`)).status, 401);
    assert.deepEqual((({ follower, master, engine, linked }) => ({ follower, master, engine, linked }))((await alice('/api/copy/me')).body), { follower: false, master: null, engine: 'off', linked: false });
    assert.equal((await alice('/api/copy/role', { role: 'master', headline: 'V75 multipliers' })).body.master.headline, 'V75 multipliers');
    assert.equal((await bob('/api/copy/follow', { master: 1 })).status, 400);                  // follower role not on yet
    assert.equal((await bob('/api/copy/role', { role: 'follower' })).body.follower, true);
    const list = (await bob('/api/copy/masters')).body; assert.equal(list.masters[0].name, 'Alice'); assert.equal(list.masters[0].following, false);
    assert.equal((await bob('/api/copy/follow', { master: 1 })).body.followingCount, 1);
    assert.equal((await alice('/api/copy/me')).body.master.followers, 1);
    assert.equal((await bob('/api/copy/follow', { master: 'abc' })).status, 400);
    assert.equal((await bob('/api/copy/settings', { master: 1, mode: 'auto' })).status, 400);  // automatic needs a linked Deriv account
    const set = await bob('/api/copy/settings', { master: 1, stake: 5, account: 'demo' });
    assert.deepEqual([set.status, set.body.following[0].stake, set.body.following[0].mode], [200, 5, 'manual']);
    assert.equal((await bob('/api/copy/settings', { master: 1, stake: -3 })).status, 400);
    assert.equal((await alice('/api/copy/follow', { master: 1 })).status, 400);                // not yourself
    assert.equal((await bob('/api/copy/masters?q=zzz')).body.total, 0);
    const un = await bob('/api/copy/unfollow', { master: 1 }); assert.deepEqual([un.body.ok, un.body.followingCount], [true, 0]);
    assert.equal((await alice('/api/copy/role', { role: 'master', active: false })).body.master, null);
    assert.equal((await bob('/api/copy/nope', {})).status, 404);
    assert.equal((await bob('/api/copy/role', { role: 'boss' })).status, 400);
    assert.equal((await fetch(`${base}/static/copy.js`)).status, 200);
    const home = await (await fetch(`${base}/`)).text();
    assert.ok(home.includes('data-tab="copy"') && home.includes('>Terminal<') && !home.includes('Field guide') && home.includes('/static/copy.js'));            // Copy Ops is the Terminal nav button (it replaced the Field guide one)
  } finally { await app.stop(); }
});

test('routes: automatic copying is allowed once the Deriv account is linked', async () => {
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1' };
  const link = new DerivLink({ clientId: 'a', redirect: 'https://x/link/callback', key: 'k'.repeat(40),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ access_token: 'T', expires_in: 3600 }) }) });
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, link, bot: { send() {}, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const call = async (id, name, path, body) => (await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'x-telegram-init-data': login(id, name), 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  try {
    await call(1, 'Alice', '/api/copy/role', { role: 'master', platform: 'deriv' }); await call(2, 'Bob', '/api/copy/role', { role: 'follower' }); await call(2, 'Bob', '/api/copy/follow', { master: 1 });
    await link.finish({ state: link.start(2).state, code: 'c' });
    const r = await call(2, 'Bob', '/api/copy/settings', { master: 1, mode: 'auto' });
    assert.equal(r.following[0].mode, 'auto');
    assert.equal((await call(2, 'Bob', '/api/copy/me')).linked, true);
  } finally { await app.stop(); }
});

test('risk settings and feed: defaults are cautious, values are validated, a bad value changes nothing', () => {
  const s = setup(); s.follow(2, 1);
  assert.deepEqual([s.following(2)[0].maxOpen, s.following(2)[0].feed], [3, 'demo']);
  assert.deepEqual([s.me(1).master.feed, s.masters({}).masters[0].feed, s.feedOf(1)], ['demo', 'demo', 'demo']);
  assert.ok(s.setSettings(2, 1, { maxOpen: 5 }).ok);
  assert.equal(s.following(2)[0].maxOpen, 5);
  for (const bad of [{ maxOpen: 0 }, { maxOpen: 21 }, { maxOpen: 'x' }, { stake: 0 }]) assert.equal(s.setSettings(2, 1, { stake: 9, ...bad }).ok, false);
  assert.deepEqual([s.following(2)[0].maxOpen, s.following(2)[0].stake], [5, 1]);   // nothing half applied
  assert.equal(s.activate(1, 'master', { feed: 'paper' }).ok, false);
  assert.ok(s.activate(1, 'master', { feed: 'live' }).ok); assert.equal(s.feedOf(1), 'live'); assert.equal(s.following(2)[0].feed, 'live');
  assert.ok(s.activate(1, 'master', { headline: 'new' }).ok); assert.equal(s.feedOf(1), 'live');                    // changing the headline keeps the feed
  assert.deepEqual(s.activeMasters(), [1]); s.unfollow(2, 1); assert.deepEqual(s.activeMasters(), []);
  assert.equal(s.nameOf(1), 'Alice'); assert.equal(s.nameOf(99), 'Trader');
});

test('risk settings and feed: saved and restored, junk falls back to the safe defaults', () => {
  const s = setup(); s.follow(2, 1); s.setSettings(2, 1, { maxOpen: 7 }); s.activate(1, 'master', { feed: 'live' });
  const r = mk(); r.importState(JSON.parse(JSON.stringify(s.exportState())));
  assert.deepEqual([r.following(2)[0].maxOpen, r.feedOf(1)], [7, 'live']);
  const j = mk(); j.importState({ profiles: { 1: { name: 'A', master: { feed: 'paper' } }, 2: { name: 'B', follower: {} } }, follows: [{ follower: 2, master: 1, maxOpen: 500, dailyLoss: 5 }] });
  assert.deepEqual([j.following(2)[0].maxOpen, j.following(2)[0].dailyLoss, j.feedOf(1)], [3, undefined, 'demo']);   // an old saved dailyLoss is ignored
});

test('platform: new masters trade cTrader unless they pick Deriv; it is validated, kept when other things change, and filters the engine\'s masters', () => {
  const s = mk(); for (const [id, n] of [[1, 'A'], [2, 'B'], [3, 'C'], [10, 'F']]) s.touch(id, n);
  s.activate(1, 'master'); s.activate(2, 'master', { platform: 'deriv' }); s.activate(3, 'master', { platform: 'ctrader' }); s.activate(10, 'follower');
  assert.deepEqual([s.platformOf(1), s.platformOf(2), s.platformOf(3), s.platformOf(99)], ['ctrader', 'deriv', 'ctrader', 'deriv']);
  assert.equal(s.activate(1, 'master', { platform: 'mt5' }).ok, false); assert.equal(s.platformOf(1), 'ctrader');
  s.activate(2, 'master', { headline: 'new headline' }); assert.equal(s.platformOf(2), 'deriv');                       // editing the headline keeps the platform
  assert.ok(s.activate(2, 'master', { platform: 'ctrader' }).ok); assert.equal(s.platformOf(2), 'ctrader');
  s.activate(2, 'master', { platform: 'deriv' });
  for (const m of [1, 2, 3]) s.follow(10, m);
  assert.deepEqual(s.activeMasters().sort(), [1, 2, 3]); assert.deepEqual(s.activeMasters('ctrader').sort(), [1, 3]); assert.deepEqual(s.activeMasters('deriv'), [2]);
  assert.deepEqual([s.me(1).master.platform, s.masters({}).masters.find((m) => m.id === 2).platform, s.following(10).find((f) => f.master === 2).platform], ['ctrader', 'deriv', 'deriv']);
});

test('sizing and scale: proportional with scale 1 by default; validated; a bad value changes nothing; saved and restored with safe fallbacks', () => {
  const s = setup(); s.follow(2, 1);
  assert.deepEqual([s.following(2)[0].sizing, s.following(2)[0].scale], ['proportional', 1]);
  assert.ok(s.setSettings(2, 1, { sizing: 'multiple', scale: '0.5' }).ok);
  assert.deepEqual([s.following(2)[0].sizing, s.following(2)[0].scale], ['multiple', 0.5]);
  for (const bad of [{ sizing: 'lots' }, { scale: 0 }, { scale: 0.001 }, { scale: 11 }, { scale: 'x' }, { scale: NaN }]) assert.equal(s.setSettings(2, 1, { stake: 9, ...bad }).ok, false);
  assert.deepEqual([s.following(2)[0].sizing, s.following(2)[0].scale, s.following(2)[0].stake], ['multiple', 0.5, 1]);       // nothing half applied
  const r = mk(); r.importState(JSON.parse(JSON.stringify(s.exportState())));
  assert.deepEqual([r.following(2)[0].sizing, r.following(2)[0].scale, r.platformOf(1)], ['multiple', 0.5, 'ctrader']);
  const j = mk(); j.importState({ profiles: { 1: { name: 'A', master: { headline: 'h' } }, 2: { name: 'B', follower: {} } }, follows: [{ follower: 2, master: 1, sizing: 'x', scale: 99 }] });
  assert.deepEqual([j.following(2)[0].sizing, j.following(2)[0].scale, j.platformOf(1)], ['proportional', 1, 'deriv']);       // older saved data: Deriv Options masters, safe sizing
  assert.deepEqual(j.copyTargets(1).map((t) => [t.sizing, t.scale]), [['proportional', 1]]);
});

test('both roles: one person can be a master and a follower at once; they follow, are followed and are listed independently, and switching one off leaves the other', () => {
  const s = mk(); for (const [id, n] of [[1, 'A'], [2, 'B'], [3, 'C']]) s.touch(id, n);
  s.activate(2, 'master', { headline: 'b', platform: 'ctrader' }); s.activate(1, 'master', { headline: 'a' }); s.activate(2, 'follower'); s.activate(3, 'follower');
  assert.ok(s.follow(2, 1).ok); assert.ok(s.follow(3, 2).ok);                                                     // 2 follows 1, and 3 follows 2
  const me2 = s.me(2); assert.deepEqual([me2.follower, !!me2.master, me2.followingCount, me2.master.followers], [true, true, 1, 1]);
  assert.deepEqual(s.copyTargets(1).map((t) => t.follower), [2]); assert.deepEqual(s.copyTargets(2).map((t) => t.follower), [3]);   // each role has its own targets
  assert.equal(s.masters({ viewer: 2 }).masters.find((m) => m.id === 2).you, true);                              // listed to others, marked as you to themselves
  assert.equal(s.follow(2, 2).ok, false);                                                                        // but never their own master
  assert.deepEqual(s.activeMasters().sort(), [1, 2]);
  s.deactivate(2, 'follower'); assert.deepEqual([s.me(2).follower, !!s.me(2).master], [false, true]); assert.deepEqual(s.copyTargets(1), []); assert.deepEqual(s.copyTargets(2).map((t) => t.follower), [3]);
  s.activate(2, 'follower'); assert.deepEqual(s.copyTargets(1).map((t) => t.follower), [2]);                      // their follow comes back with the role
  s.deactivate(2, 'master'); assert.deepEqual([s.me(2).follower, s.me(2).master], [true, null]); assert.deepEqual(s.copyTargets(2), []); assert.equal(s.copyTargets(1).length, 1);
});
