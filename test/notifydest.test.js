import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { CopySocial, NOTIFY_KINDS } from '../server/copysocial.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';
import { DerivLink } from '../server/derivlink.js';

const quiet = { info() {}, warn() {}, error() {} };

test('extra chats: own switches, routing by kind, limit, save and restore', () => {
  const s = new CopySocial(); s.touch(1, 'Alice');
  assert.deepEqual(s.targets(1, 'opened'), [{ chat: 1, dm: true }]);
  assert.equal(s.addDest(1, { chat: 'abc' }).ok, false);
  assert.ok(s.addDest(1, { chat: -1001234567890, title: 'Gold <b>desk</b>', type: 'channel' }).ok);
  assert.equal(s.destsOf(1)[0].title, 'Gold bdesk/b'); assert.deepEqual(s.destsOf(1)[0].notify, Object.fromEntries(NOTIFY_KINDS.map((k) => [k, true])));
  assert.deepEqual(s.targets(1, 'closed').map((t) => t.chat), [1, '-1001234567890']);
  assert.deepEqual(s.targets(1), [{ chat: 1, dm: true }]);                                      // no kind: own chat only
  s.setDestNotify(1, -1001234567890, { closed: false, junk: false }); assert.deepEqual(s.targets(1, 'closed').map((t) => t.chat), [1]);
  s.setNotify(1, { opened: false }); assert.deepEqual(s.targets(1, 'opened').map((t) => t.chat), ['-1001234567890']);   // muted at home, still on in the channel
  assert.equal(s.hears(1, 'opened'), true); s.setDestNotify(1, '-1001234567890', { opened: false }); assert.equal(s.hears(1, 'opened'), false);
  const r = new CopySocial(); r.importState(JSON.parse(JSON.stringify(s.exportState())));            // a person with only an extra chat is still saved
  assert.deepEqual([r.destsOf(1).length, r.destsOf(1)[0].notify.closed, r.destsOf(1)[0].notify.errors, r.destsOf(1)[0].type], [1, false, true, 'channel']);
  for (let i = 0; i < 4; i++) assert.ok(s.addDest(1, { chat: -100200000 - i }).ok);
  assert.match(s.addDest(1, { chat: -100999999 }).reason, /up to 5/); assert.ok(s.addDest(1, { chat: -100200000 }).ok);   // adding one already there is fine
  assert.equal(s.removeDest(1, -100200000).ok, true); assert.equal(s.removeDest(1, -100200000).ok, false);
  let sent = []; s.notify = (id, text, kind) => sent.push([id, kind]); s.activate(1, 'master', {}); s.touch(2, 'Bob'); s.activate(2, 'follower'); assert.ok(s.follow(2, 1).ok);
  assert.deepEqual(sent, [[1, 'master']]);
});

const TOKEN = '123456:TEST';
const login = (id, name) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex'));
  return p.toString();
};

test('routes: add a channel (admins only), per-chat switches, test message, remove; messages go to every chat that wants the kind', async () => {
  const cfg = { botToken: TOKEN, webappUrl: 'https://app.example', miniAppLink: 'https://t.me/bot/app', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1', adminIds: [1] };
  const link = new DerivLink({ clientId: 'a', redirect: 'https://x/link/callback', key: 'k'.repeat(40) });
  const sent = [];
  const chats = { '@goldroom': { id: -1001111111111, type: 'channel', title: 'Gold room' }, '-1002222222222': { id: -1002222222222, type: 'supergroup', title: 'Trade chat' }, '@bobchat': { id: 2, type: 'private' } };
  const admins = { '-1001111111111': { 1: 'creator' }, '-1002222222222': { 1: 'member' } };
  const bot = {
    send(id, text, button) { if (String(id) === '-1003333333333') return Promise.reject(new Error('telegram sendMessage: Forbidden: bot was kicked from the channel chat')); sent.push([id, text, button]); return Promise.resolve(); },
    async call(m, p) {
      if (m === 'getChat') { const c = chats[String(p.chat_id)]; if (!c) throw new Error('telegram getChat: Bad Request: chat not found'); return c; }
      if (m === 'getChatMember') return { status: (admins[String(p.chat_id)] || {})[p.user_id] || 'left' };
      throw new Error('unexpected ' + m);
    }, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, link, bot, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const as = (id, name) => async (path, body) => {
    const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-telegram-init-data': login(id, name), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const alice = as(1, 'Alice'), bob = as(2, 'Bob');
  try {
    assert.equal((await alice('/api/copy/dest/add', { chat: 'nonsense!' })).status, 400);
    assert.match((await alice('/api/copy/dest/add', { chat: '@nochat' })).body.error, /Could not find that chat/);
    assert.match((await alice('/api/copy/dest/add', { chat: '@bobchat' })).body.error, /private chat/);
    assert.match((await alice('/api/copy/dest/add', { chat: '-1002222222222' })).body.error, /Only an admin/);          // Alice is only a member there
    const add = await alice('/api/copy/dest/add', { chat: 'https://t.me/goldroom' });
    assert.deepEqual([add.status, add.body.dests.length, add.body.dests[0].title, add.body.dests[0].chat], [200, 1, 'Gold room', '-1001111111111']);
    assert.ok(sent.some(([id, t]) => String(id) === '-1001111111111' && /will be sent here/.test(t)));                  // a first message so they know it works
    assert.equal((await bob('/api/copy/me')).body.dests.length, 0);
    assert.equal((await alice('/api/copy/me')).body.dests[0].notify.errors, true);
    assert.equal((await alice('/api/copy/dest/notify', { chat: '-1001111111111', closed: false })).body.dests[0].notify.closed, false);
    assert.equal((await alice('/api/copy/dest/notify', { chat: '-1009', closed: false })).status, 400);
    sent.length = 0;
    await alice('/api/copy/role', { role: 'master' }); await bob('/api/copy/role', { role: 'follower' }); await bob('/api/copy/follow', { master: 1 });
    await new Promise((r) => setTimeout(r, 20));
    const toAlice = sent.filter(([id]) => id === 1 || String(id) === '-1001111111111');                                    // 'started following you' is the master kind: both chats
    assert.deepEqual(toAlice.map(([id]) => String(id)).sort(), ['-1001111111111', '1']);
    assert.equal(toAlice.find(([id]) => id === 1)[2].plain, false); assert.equal(toAlice.find(([id]) => String(id) === '-1001111111111')[2].plain, true);   // mini app button only in a private chat
    await alice('/api/copy/dest/notify', { chat: '-1001111111111', master: false }); sent.length = 0; await bob('/api/copy/unfollow', { master: 1 }); await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(sent.filter(([id]) => id !== 2).map(([id]) => String(id)), ['1']);                                    // channel switched off for that kind
    sent.length = 0; assert.equal((await alice('/api/copy/dest/test', { chat: '-1001111111111' })).status, 200); assert.match(sent[0][1], /Test message/);
    assert.equal((await alice('/api/copy/dest/remove', { chat: '-1001111111111' })).body.dests.length, 0); assert.equal((await alice('/api/copy/dest/remove', { chat: '-1001111111111' })).status, 400);
  } finally { await app.stop(); }
});
