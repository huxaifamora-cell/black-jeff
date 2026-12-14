// HTTP server: Telegram mini app + JSON API + background feed and bot loops. No npm dependencies.
// Run:  node server/app.js
import http from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyInitData } from './auth.js';
import { loadConfig } from './config.js';
import { Deriv } from './deriv.js';
import { CTraderData } from './ctraderdata.js';
import { PriceSource } from './pricesource.js';
import { DerivLink } from './derivlink.js';
import { CopySocial } from './copysocial.js';
import { CopyEngine } from './copyengine.js';
import { CTraderCopyEngine } from './ctradercopy.js';
import { CTraderLink } from './ctraderlink.js';
import { CTraderDesk, DeskError, TIMEFRAMES } from './ctraderdesk.js';
import { TrailGuard } from './trailguard.js';
import { StationWatch, isStn, parseStn } from './stnwatch.js';
import { SYMBOLS, norm } from './symbols.js';
import { demoTradeTest, demoWatch } from './derivprobe.js';
import { Bot } from './telegram.js';
import { TelegramBackup } from './backup.js';
import { CopyLedger } from './copyledger.js';
import { Service, formatAlert, formatSniperAlert, isSmcAlert } from './service.js';
import { renderChart } from './chartimg.js';
import { SmcFeed, TF_SECONDS as SMC_TF } from './smcfeed.js';
import { alertParam, alertId, checkParam, isAlertId, xpStatusText } from './alertlink.js';
import { alertStatus } from './alertstatus.js';
import { rankTag } from './ranks.js';
import { liveUsd, ctLiveUsd } from './balancerank.js';
import { PRIVATE_TYPES, GENERAL_TYPES, PRIVATE_ONLY_KINDS, NOT_GENERAL_KINDS, privateTypesOf } from './privatealerts.js';
import { ALL_CONCEPTS, MAX_PRICE_ALERTS, MAX_SNIPER_FLOWS, Store } from './store.js';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.json': 'application/json' };
const sleep = (ms, signal) => new Promise((r) => { const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });

const HELP = '<b>B-JEFF bot</b>\nOpen the B-Jeff terminal';

export function createApp({ cfg = loadConfig(), store, svc, deriv, prices, bot, link, ctrader, social, engine, ctEngine, desk, guards, log = console, background = true, ledger } = {}) {
  store ||= new Store(cfg.dbPath);
  svc ||= new Service(store, undefined, log);
  svc.smcAlerts = !!cfg.smcAlerts; svc.smcOnly = !!cfg.smcOnly; svc.smcParams = { swingLen: cfg.smcSwingLen || 3, internalLen: cfg.smcInternalLen || 2, earlySwingLen: cfg.smcEarlySwingLen };
  deriv ||= new Deriv(cfg.derivUrls, cfg.derivAppId, log);
  bot ||= cfg.botToken ? new Bot(cfg.botToken) : null;
  link ||= new DerivLink({ clientId: cfg.derivOauthClientId, redirect: cfg.derivOauthRedirect, key: cfg.derivLinkKey, scope: cfg.derivOauthScope || 'trade' });
  ctrader ||= new CTraderLink({ clientId: cfg.ctraderClientId, clientSecret: cfg.ctraderClientSecret, redirect: cfg.ctraderRedirect, key: cfg.ctraderKey, scope: cfg.ctraderScope || 'accounts' });
  // Price sources: most symbols come from Deriv, the ones in cfg.ctraderSymbols from cTrader (see pricesource.js). The SMC / SORK rules do not know the difference.
  const dataUser = cfg.ctraderDataUser || (cfg.adminIds || [])[0] || 0;
  prices ||= new PriceSource({ deriv, ids: cfg.ctraderSymbols || [], log, ct: new CTraderData({ clientId: cfg.ctraderClientId, clientSecret: cfg.ctraderClientSecret, accountId: cfg.ctraderDataAccount,
    env: cfg.ctraderDataEnv, symbolMap: cfg.ctraderSymbolMap || {}, log, tokenFor: async () => cfg.ctraderDataToken || (dataUser ? ctrader.accessToken(dataUser) : null) }) });
  // Every cTrader symbol, read once by the server's own price login (like the Deriv list): people do not have to link cTrader to see it. null when the price login is not set up or could not read it.
  const sharedSymbols = async () => { try { return prices.ct && prices.ct.configured && prices.ct.catalogue ? await prices.ct.catalogue() : null; } catch { return null; } };
  ledger ||= social && social.ledger ? social.ledger : new CopyLedger();
  social ||= new CopySocial({ ledger });
  social.ledger ||= ledger;
  engine ||= new CopyEngine({ social, link, ledger, mode: cfg.copyEngine || 'off', log,
    notify: async (id, text, kind) => {      // one place where every copy message leaves: the person's own chat, plus each extra group or channel that wants this kind
      if (!bot) return;
      const to = social.targets ? social.targets(id, kind) : [{ chat: id, dm: true }];
      await Promise.all(to.map(async (t) => {
        try {
          // The mini app button only works in a private chat, so groups and channels get a plain link button.
          await (cfg.webappUrl ? bot.send(t.chat, text, { text: 'Open Copy', url: cfg.webappUrl, plain: !t.dm }) : bot.send(t.chat, text));
          if (!t.dm && social.destResult) social.destResult(id, t.chat, '');
        } catch (e) { if (!t.dm && social.destResult) social.destResult(id, t.chat, String(e.message || e).replace(/^telegram \w+: /, '')); /* a blocked bot or a removed chat must not stop copying */ }
      }));
    } });
  // Whenever someone links, unlinks, follows or changes a role, the engine re-checks which masters to watch.
  const resync = () => { const t = setTimeout(() => { engine.sync().catch(() => {}); ctEngine.sync().catch(() => {}); }, 0); t.unref?.(); };
  ctEngine ||= new CTraderCopyEngine({ social, ctrader, ledger, mode: cfg.copyEngine || 'off', log, notify: (...a) => engine.notify(...a), settleMs: Number(cfg.probeSettleMs) > 0 ? Number(cfg.probeSettleMs) : 6000 });
  link.onChange ||= resync; social.onChange ||= resync; ctrader.onChange ||= resync;
  // Cockpit: trading on the person's own cTrader account. A cTrader instrument that has the same name as a symbol the bot analyses is tied to it (SETUP READY, entry, Intel).
  const botByName = new Map(SYMBOLS.map((s) => [norm(s.name), s]));
  let botRows = { at: 0, map: new Map() };
  const botOf = (name) => {
    const s = botByName.get(norm(String(name || ''))); if (!s) return null;
    if (Date.now() - botRows.at > 3000) { botRows = { at: Date.now(), map: new Map(svc.overview().map((r) => [r.id, r])) }; }
    const r = botRows.map.get(s.id);
    return { id: s.id, short: s.short, status: r ? r.status : 'quiet', dir: r && r.plan ? r.plan.dir : null, entry: r && r.plan ? r.plan.entry : null, sl: r && r.plan ? r.plan.sl : null, tp: r && r.plan ? r.plan.tp : null, type: r && r.plan ? r.plan.type : null, trend: r ? r.trend : null };
  };
  desk ||= new CTraderDesk({ link: ctrader, mode: cfg.stationMode || 'demo', botOf, copyOf: (uid, pos, comment) => (ctEngine.copyFor ? ctEngine.copyFor(uid, pos, comment) : null), log, settleMs: Number(cfg.probeSettleMs) > 0 ? Number(cfg.probeSettleMs) : 6000 });
  guards ||= new TrailGuard({ store, desk, log, intervalMs: Number(cfg.trailGuardMs) >= 1000 ? Number(cfg.trailGuardMs) : 3000, notify: (uid, text) => (bot ? bot.send(uid, text) : null) });   // trailing SL / TP in percent, watched every few seconds
  const isAdmin = (id) => (cfg.adminIds || []).includes(id);
  // Messages from the social side (new follower, approvals) go out the same way as the engines' messages; each kind can be muted by the person.
  social.notify ||= (id, text, kind) => engine.notify(id, text, kind);
  const tell = (id, kind, text) => { if (social.hears(id, kind)) Promise.resolve().then(() => engine.notify(id, text, kind)).catch(() => {}); };
  // Demo-first: before a follow can be switched to live, the person needs some closed copies on their demo account (admins are exempt).
  social.liveGate ||= (f) => {
    const need = Number(cfg.copyDemoFirst) || 0, done = ledger.closedCopies(f, 'demo');
    return need <= 0 || isAdmin(f) || done >= need ? { ok: true } : { ok: false, reason: `Copy on your demo account first: ${need - done} more closed demo cop${need - done === 1 ? 'y' : 'ies'} needed before you can use a live account.` };
  };
  social.onResume ||= (f, m) => ledger.resetNet(f, m);         // a follow that was paused (maybe by the total-loss stop) starts counting its net result again
  if (!link.enabled && cfg.derivOauthClientId) log.warn('Deriv link is off: it needs DERIV_OAUTH_REDIRECT (or a public URL) and a DERIV_LINK_KEY of 32+ characters');
  const abort = new AbortController();
  let tasks = [];
  let warm = false;                                   // first feed pass only fills the alert list, it does not message anyone
  const backup = bot && cfg.stateChatId ? new TelegramBackup(bot, cfg.stateChatId, log) : null;

  // SMC indicator: live market structure / BOS / CHoCH / inducement / sweeps from the Deriv WebSocket (see smcfeed.js). Off with SMC=0.
  const smc = cfg.smc ? new SmcFeed({
    deriv: prices, log, codeOf: (id) => { const s = svc.byId.get(id); return (s && s.code) || null; },
    params: { swingLen: cfg.smcSwingLen || 3, internalLen: cfg.smcInternalLen || 2, earlySwingLen: cfg.smcEarlySwingLen },
    timeframes: (cfg.smcTimeframes || ['m5', 'h1', 'h4']).map((x) => SMC_TF[x]).filter(Boolean), pinned: cfg.smcPinned || [] }) : null;
  const sseClients = new Set();

  const priceNow = (sid) => { const st = svc.states.get(sid); return st && st.price != null ? st.price : null; };
  // The live price a price alert is set against. A symbol of the bot uses its own price (Deriv, or the cTrader price source for the symbols listed in symbols.js).
  // An instrument with no Deriv match (Cockpit key "stn:...") uses the person's own cTrader quote, the same price the server later watches (stnwatch.js).
  async function alertPrice(uid, sym) {
    if (!isStn(sym)) { const cur = priceNow(sym); return cur === null ? { error: 'No live price for this symbol yet.' } : { cur }; }
    if (!parseStn(sym)) return { error: 'This symbol is not monitored.' };
    try {
      const sp = await stn.spot(uid, sym);
      if (!sp) return { error: 'Your cTrader account does not have this instrument.' };
      return sp.price > 0 ? { cur: sp.price } : { error: 'No live price for this instrument right now (market closed?).' };
    } catch (e) { if (e instanceof DeskError) return { error: e.message }; throw e; }
  }
  // ------------------------------------------------------------ http
  const json = (res, code, data) => {
    const body = JSON.stringify(data);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  };

  function serveFile(res, file, cache) {
    let st;
    try { st = statSync(file); } catch { st = null; }
    if (!st || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Content-Length': st.size,
      'Cache-Control': cache ? 'public, max-age=3600' : 'no-cache' });
    createReadStream(file).pipe(res);
  }

  function readJson(req) {
    return new Promise((resolveBody, reject) => {
      let n = 0; const chunks = [];
      req.on('data', (c) => { n += c.length; if (n > 20000) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => { try { resolveBody(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch (e) { reject(e); } });
      req.on('error', reject);
    });
  }

  function authUser(req) {
    const raw = req.headers['x-telegram-init-data'] || '';
    const user = cfg.botToken ? verifyInitData(String(raw), cfg.botToken) : null;
    if (user) return user;
    return cfg.requireAuth ? null : { id: 0, first_name: 'dev' };      // DEV_ALLOW_NO_AUTH=1 is for local testing only
  }

  // Live chart: refresh just the symbol that is open, at most once per 1.5 s however many viewers there are.
  const liveBusy = new Map(), liveLast = new Map();
  async function liveRefresh(id) {
    if (liveBusy.has(id)) return liveBusy.get(id);
    if (Date.now() - (liveLast.get(id) || 0) < 1500) return;
    const job = (async () => {
      try { for (const a of await svc.refresh(prices, id)) { log.info('alert', a.key); await notify(a); } await checkPriceAlerts(id); await checkSniperFlows(id); }
      catch (e) { log.warn('live refresh', id, 'failed:', e.message); }
      finally { liveLast.set(id, Date.now()); liveBusy.delete(id); }
    })();
    liveBusy.set(id, job); return job;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const path = url.pathname;
    if (path === '/healthz') return json(res, 200, { ok: true });
    if (path === '/' || path === '/index.html') return serveFile(res, join(WEB, 'index.html'), false);
    if (path.startsWith('/static/')) {
      const file = normalize(join(WEB, path.slice('/static/'.length)));
      if (!file.startsWith(WEB)) { res.writeHead(403); return res.end(); }
      return serveFile(res, file, /\.(png|pdf)$/.test(file));
    }
    if (path === '/ctrader/go' && req.method === 'GET') return ctraderGo(url, res);                 // browser: set the cookie, then on to cTrader's login page
    if (path === '/ctrader/callback' && req.method === 'GET') return ctraderCallback(req, url, res);   // cTrader sends the browser back here
    if (path === '/link/callback' && req.method === 'GET') return linkCallback(url, res);   // Deriv sends the browser here: no Telegram header, the one-time state says who it is
    if (!path.startsWith('/api/')) { res.writeHead(404); return res.end('not found'); }

    const user = authUser(req);
    if (!user) return json(res, 401, { error: 'open this app from Telegram' });
    const q = url.searchParams;
    if (path === '/api/symbols' && req.method === 'GET') return json(res, 200, { symbols: svc.overview() });
    if (path.startsWith('/api/symbol/') && req.method === 'GET') {
      const id = decodeURIComponent(path.slice('/api/symbol/'.length));
      if (q.get('live') === '1') await liveRefresh(id);          // the open chart asks for fresh data every few seconds
      const v = svc.symbolView(id);
      return v ? json(res, 200, v) : json(res, 404, { error: 'unknown symbol' });
    }
    // ---- SMC indicator. GET /api/smc?symbol=V75&tf=m5 = the current snapshot; GET /api/smc/stream = the same plus live pushes (Server-Sent Events).
    if ((path === '/api/smc' || path === '/api/smc/stream') && req.method === 'GET') {
      if (!smc) return json(res, 404, { error: 'SMC indicator is off' });
      const sym = q.get('symbol') || '', tfKey = (q.get('tf') || 'm5').toLowerCase(), tf = SMC_TF[tfKey];
      if (!svc.byId.has(sym) || !tf || !smc.supports(tf)) return json(res, 400, { error: 'unknown symbol or timeframe' });
      const first = (await smc.watch(sym, tf)) || { sym, tf, state: 'starting', trend: 0, annotations: [], live: [] };
      if (path === '/api/smc') return json(res, 200, first);
      if (sseClients.size >= 300) return json(res, 503, { error: 'too many live viewers' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      const send = (ev, data) => { try { res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* closed */ } };
      const mine = (m) => m.sym === sym && m.tf === tf;
      const onSnap = (m) => mine(m) && send('snapshot', m.snap), onUpd = (m) => mine(m) && send('update', m), onLive = (m) => mine(m) && send('live', m);
      smc.on('snapshot', onSnap); smc.on('update', onUpd); smc.on('live', onLive);
      const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch { /* closed */ } smc.touch(sym, tf); }, 15000);
      const done = () => { clearInterval(hb); smc.off('snapshot', onSnap); smc.off('update', onUpd); smc.off('live', onLive); sseClients.delete(res); };
      sseClients.add(res); req.on('close', done); res.on('close', done);
      res.write('retry: 3000\n\n'); send('snapshot', first);
      return;
    }
    // ---- the SORK rules on the SMC order flow: GET /api/smc/flow?symbol=V75 = overlays (key level, M5 POI, 50% POI, bjeff zone, QML), reclamation steps and checklist
    if (path === '/api/smc/flow' && req.method === 'GET') {
      if (!svc.smcAlerts) return json(res, 404, { error: 'SMC flow is off' });
      const v = svc.smcView(q.get('symbol') || '');
      return v ? json(res, 200, v) : json(res, 400, { error: 'unknown symbol' });
    }
    if (path === '/api/alerts' && req.method === 'GET') {
      const chatC = cfg.chatConcepts || ['R', 'K', 'QML', 'ADV'];
      // oid: the id the app remembers for the alert; xp: true when the alert was posted to the channel with an XP link
      const alerts = store.recentAlerts({ symbol: q.get('symbol') || undefined, concept: q.get('concept') || undefined,
        limit: q.get('limit') || 50, before: q.get('before') || undefined, smcOnly: !!cfg.smcOnly })
        .map((a) => { const oid = alertId(a), xp = chatC.includes(a.concept) && !CHAT_SKIP_KINDS.has(a.kind);
          return { ...a, oid, xp, inv: xp && alertStatus(store, svc, a.symbol, oid) !== 'active' }; });   // inv: invalidated, so it no longer pays XP
      return json(res, 200, { alerts });
    }
    if (path === '/api/alert-open' && req.method === 'POST') {       // the app asks whether a button link is a real, recent alert
      const b = await readJson(req);
      let r = checkParam(b.p, cfg.botToken);
      if (r.ok) {                                                // a real alert link: it pays XP only while the alert is not invalidated (age does not matter)
        const status = alertStatus(store, svc, r.symbol, r.id);
        if (status !== 'active') r = { ok: false, reason: status === 'invalidated' ? 'alert invalidated' : 'alert not found' };
      }
      if (r.ok && user) store.xpMark(user.id, r.id, 1);         // remembered per person, so the channel post can show their XP status privately
      return json(res, 200, r);
    }
    if (path === '/api/rank' && req.method === 'POST') {            // the app reports the person's rank so the group can show it as a tag
      const b = await readJson(req), tag = rankTag(b.b || null, b.r);
      if (user && tag) { store.upsertUser(user.id, user.first_name || ''); store.rankSet(user.id, tag); applyRankTag(user.id); }
      return json(res, 200, { ok: !!tag });
    }
    // ---- price alerts (the person drags a line on the chart; one message when price gets there)
    // The chart timeframe the alert is set on ('m5' | 'h1' | 'h4') is kept with it: its Telegram picture is a screenshot of that timeframe.
    const TF_SECONDS = { m5: 300, h1: 3600, h4: 14400 }, tfOf = (x) => TF_SECONDS[x] || 300;
    if (path === '/api/price-alerts' && req.method === 'GET') {
      store.upsertUser(user.id, user.first_name || '');
      return json(res, 200, { alerts: store.paList(user.id, q.get('symbol') || undefined) });
    }
    if (path === '/api/price-alerts' && req.method === 'POST') {
      const b = await readJson(req), price = Number(b.price), p = await alertPrice(user.id, b.symbol), cur = p.cur;
      if (p.error) return json(res, 400, { error: p.error });
      if (!(price > 0) || !Number.isFinite(price) || Math.abs(price - cur) < 1e-9) return json(res, 400, { error: 'Pick a price different from the current price.' });
      store.upsertUser(user.id, user.first_name || '');
      const a = store.paAdd(user.id, b.symbol, price, price > cur ? 1 : -1, tfOf(b.tf));
      return a ? json(res, 200, { alert: a }) : json(res, 400, { error: `You can have at most ${MAX_PRICE_ALERTS} price alerts. Remove one first.` });
    }
    if (path === '/api/price-alerts/update' && req.method === 'POST') {
      const b = await readJson(req), mine = store.paList(user.id).find((a) => a.id === b.id), price = Number(b.price);
      if (!mine) return json(res, 404, { error: 'Alert not found.' });
      const p = await alertPrice(user.id, mine.symbol), cur = p.cur;
      if (p.error) return json(res, 400, { error: p.error });
      if (!(price > 0) || !Number.isFinite(price) || Math.abs(price - cur) < 1e-9) return json(res, 400, { error: 'Pick a price different from the current price.' });
      store.paUpdate(user.id, b.id, price, price > cur ? 1 : -1, TF_SECONDS[b.tf] || 0);
      return json(res, 200, { alert: store.paList(user.id).find((a) => a.id === b.id) });
    }
    if (path === '/api/price-alerts/delete' && req.method === 'POST') {
      const b = await readJson(req);
      return json(res, 200, { ok: store.paDelete(user.id, String(b.id || '')) });
    }
    // ---- Sniper Mode: the person sets the order flow (inducement + disruption POIs) by hand; the bot then alerts them to the rest of SORK
    if (path === '/api/sniper' && req.method === 'GET') {
      store.upsertUser(user.id, user.first_name || '');
      const sid = q.get('symbol') || '', flow = store.sniperList(user.id, sid)[0] || null;
      const pois = ((svc.viewState(sid) || {}).o || {}).pois || [], I = pois.find((x) => x.role === 'inducement'), D = pois.find((x) => x.role === 'disruption');
      const suggest = I && D ? { dir: I.dir, ind: { lo: I.lo, hi: I.hi, t: I.ob_t }, dis: { lo: D.lo, hi: D.hi, t: D.ob_t } } : null;     // the bot's own reading: a starting point
      return json(res, 200, { flow, suggest });
    }
    if (path === '/api/sniper' && req.method === 'POST') {
      const b = await readJson(req), sid = String(b.symbol || ''), ct = isStn(sid), s = ct ? null : svc.byId.get(sid), now = Math.floor(Date.now() / 1000);
      if (ct ? !parseStn(sid) : (!s || !s.available)) return json(res, 400, { error: 'This symbol is not monitored.' });      // ct = an instrument with no Deriv match: it is checked against the cTrader price (stnwatch.js)
      const dir = Number(b.dir), poi = (x) => ({ lo: Number(x && x.lo), hi: Number(x && x.hi), t: Math.floor(Number(x && x.t)) });
      const spec = { dir, ind: poi(b.ind), dis: poi(b.dis) };
      if (dir !== 1 && dir !== -1) return json(res, 400, { error: 'Pick bullish or bearish.' });
      for (const [name, x] of [['inducement', spec.ind], ['disruption', spec.dis]]) {
        if (![x.lo, x.hi, x.t].every(Number.isFinite) || !(x.lo > 0) || !(x.hi > x.lo)) return json(res, 400, { error: `Set the ${name} high above its low.` });
        if (x.t <= 0 || x.t > now + 60) return json(res, 400, { error: `The ${name} has no valid time.` });
      }
      if (dir === 1 ? !(spec.ind.lo > spec.dis.hi) : !(spec.ind.hi < spec.dis.lo))
        return json(res, 400, { error: dir === 1 ? 'For a bullish order flow the inducement must sit above the disruption.' : 'For a bearish order flow the inducement must sit below the disruption.' });
      let dead = false;
      if (ct) {
        let c; try { c = await stn.candles(user.id, sid); } catch (e) { if (e instanceof DeskError) return json(res, 400, { error: e.message }); throw e; }
        if (!c) return json(res, 400, { error: 'No cTrader candles for this instrument right now. Try again in a moment.' });
        dead = svc.sniperDeadOn(c.h1, spec);
      } else dead = svc.sniperDead(sid, spec);
      if (dead) return json(res, 400, { error: 'Price already went beyond your disruption since it formed, so this order flow is over. Pick a disruption that still holds.' });
      store.upsertUser(user.id, user.first_name || '');
      const flow = store.sniperSet(user.id, sid, spec, now);
      return flow ? json(res, 200, { flow }) : json(res, 400, { error: `You can have at most ${MAX_SNIPER_FLOWS} Sniper Mode flows. Stop one first.` });
    }
    if (path === '/api/sniper/delete' && req.method === 'POST') {
      const b = await readJson(req);
      return json(res, 200, { ok: store.sniperDelete(user.id, String(b.id || '')) });
    }
    if (path === '/api/ctrader/start' && req.method === 'GET') {
      if (!ctrader.enabled) return json(res, 503, { error: 'cTrader linking is not set up on this server yet.' });
      return json(res, 200, { url: `${new URL(ctrader.redirect).origin}/ctrader/go?n=${ctrader.start(user.id, url.searchParams.get('scope')).nonce}` });   // ?scope=accounts (read-only, for a master) or trading (for a follower)
    }
    if (path === '/api/ctrader/balances' && req.method === 'GET') {                                  // the card in Copy, Me, and in the rank page
      const r = ctrader.enabled ? await ctrader.accounts(user.id) : { enabled: false };
      if (r.linked && !r.error) store.balanceFloorBump(user.id, await liveBalanceUsd(user.id));       // a new live-balance target may have been reached
      return json(res, 200, r);
    }
    if (path === '/api/ctrader/accounts' && req.method === 'GET') return json(res, 200, ctrader.enabled ? await ctrader.report(user.id) : { enabled: false });
    if (path === '/api/ctrader/symbols' && req.method === 'GET') {
      if (!ctrader.enabled) return json(res, 503, { error: 'cTrader linking is not set up on this server yet.' });
      if (!ctrader.status(user.id).linked) return json(res, 400, { error: 'Link your cTrader account first.' });
      const wait = 5000 - (Date.now() - (ctSymLast.get(user.id) || 0)); if (wait > 0) return json(res, 429, { error: `Wait ${Math.ceil(wait / 1000)} seconds before searching again.` });
      ctSymLast.set(user.id, Date.now());
      return json(res, 200, await ctrader.symbols(user.id, String(url.searchParams.get('q') || '').slice(0, 40)));
    }
    if (path === '/api/ctrader/order-test' && req.method === 'POST') return ctraderOrderTest(res, user, await readJson(req));
    if (path === '/api/ctrader/watch' && req.method === 'POST') return ctraderWatch(res, user, await readJson(req));
    if (path === '/api/ctrader/unlink' && req.method === 'POST') return json(res, 200, { ok: ctrader.unlink(user.id), note: 'Also remove the app in your cTrader ID settings.' });
    if (path.startsWith('/api/station/')) return stationApi(path, req, res, user, q);
    if (path.startsWith('/api/copy/')) return copyApi(path, req, res, user);
    // ---- Link Deriv (test): start the login, list what Deriv returns, unlink. Balances only, nothing is saved across restarts.
    if (path === '/api/link/start' && req.method === 'GET') {
      if (!link.enabled) return json(res, 503, { error: 'Linking is not set up on this server yet.' });
      return json(res, 200, { url: link.start(user.id).url });
    }
    if (path === '/api/link/balances' && req.method === 'GET') {                                  // the Barracks card
      const r = link.enabled ? await link.balances(user.id) : { enabled: false };
      if (r.linked && !r.error) store.balanceFloorBump(user.id, await liveBalanceUsd(user.id));    // a new live-balance target may have been reached
      return json(res, 200, r);
    }
    if (path === '/api/rank/floor' && req.method === 'GET') {                                      // XP floor earned by the live balance (0 when not linked); only ever goes up
      const usd = await liveBalanceUsd(user.id);                                               // the live USD balance right now, for the progress bars (null when nothing is linked)
      if (usd !== null) store.balanceFloorBump(user.id, usd);
      return json(res, 200, { xp: store.balanceFloorGet(user.id), usd });
    }
    if ((path === '/api/link/engine-test' || path === '/api/link/engine-watch') && req.method === 'POST') return engineRun(res, user, path.endsWith('test') ? 'test' : 'watch', await readJson(req));
    if (path === '/api/link/accounts' && req.method === 'GET') return json(res, 200, link.enabled ? await link.report(user.id) : { enabled: false });
    if (path === '/api/link/unlink' && req.method === 'POST') return json(res, 200, { ok: link.unlink(user.id), note: 'Also revoke the app in your Deriv account settings.' });
    if (path === '/api/me' && req.method === 'GET') return json(res, 200, { me: store.upsertUser(user.id, user.first_name || ''), concepts: ALL_CONCEPTS, private_types: PRIVATE_TYPES, general_types: GENERAL_TYPES,
      links: { group: /^https:\/\/t\.me\//.test(cfg.groupUrl || '') ? cfg.groupUrl : '', channel: /^https:\/\/t\.me\//.test(cfg.channelUrl || '') ? cfg.channelUrl : '' } });
    if (path === '/api/me/settings' && req.method === 'POST') {
      store.upsertUser(user.id, user.first_name || '');
      const b = await readJson(req);
      return json(res, 200, { me: store.updateSettings(user.id, { subscribed: b.subscribed, muted: b.muted, concepts: b.concepts, private_alerts: b.private_alerts, private_symbols_off: b.private_symbols_off }) });
    }
    return json(res, 404, { error: 'not found' });
  }

  // Rank by live balance counts the person's LIVE USD accounts on every platform they linked (Deriv, cTrader): one is enough, both are added together.
  // null when nothing is linked or no platform could be read right now (never a made-up zero).
  async function liveBalanceUsd(uid) {
    let usd = null;
    if (link.enabled && link.status(uid).linked) { try { const r = await link.balances(uid); if (r.linked && !r.error) usd = (usd || 0) + liveUsd(r.accounts); } catch { /* Deriv not reachable: the other platform still counts */ } }
    if (ctrader.enabled && ctrader.status(uid).linked) { try { const r = await ctrader.accounts(uid); if (r.linked && !r.error) usd = (usd || 0) + ctLiveUsd(r.accounts); } catch { /* same */ } }
    return usd;
  }

  // ---- cTrader login. The cookie ties the login to the browser that started it (cTrader's page may not hand a state value back).
  const ctPage = (res, code, title, msg, extra = {}) => {
    res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', ...extra });
    res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
      `<body style="font:16px system-ui;background:#0b0f14;color:#e6edf3;padding:32px;text-align:center"><h2>${title}</h2><p>${msg}</p>`);
  };
  const cookieOf = (req, name) => ((req.headers.cookie || '').split(';').map((x) => x.trim()).find((x) => x.startsWith(name + '=')) || '').slice(name.length + 1);
  // ---- Cockpit: every answer is for the person who asks (their own link), on the environment they pick (?env=demo|live) and, if they have several, the account (?acct=).
  const moneyOrNull = (v) => { if (v === null || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 1e9 ? Math.round(n * 100) / 100 : undefined; };   // a profit trigger in account money; null = none, undefined = not valid
  const pctOrNull = (v) => { if (v === null || v === 0 || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0.01 && n <= 50 ? Math.round(n * 100) / 100 : undefined; };   // null = none, undefined = not a valid percentage
  const guardView = (g) => ({ positionId: g.position_id, tsl: g.tsl, tslAt: g.tsl_at, tslOn: !!g.tsl_on, tslPeak: g.tsl_peak, ttp: g.ttp, ttpAt: g.ttp_at, ttpOn: !!g.ttp_on, ttpPeak: g.ttp_peak });
  // trailing numbers from a request: tsl / ttp are percents (0.01 to 50), tslAt / ttpAt the profit triggers in money. undefined keeps what is stored, null removes. A trailing take profit needs a trigger above 0.
  function trailValues(b, fresh) {
    const out = {};
    for (const k of ['tsl', 'ttp']) {
      if (b[k] !== undefined) { const n = pctOrNull(b[k]); if (n === undefined) throw new DeskError(400, 'The trailing percentage must be between 0.01 and 50.'); out[k] = n; }
      if (b[k + 'At'] !== undefined) { const n = moneyOrNull(b[k + 'At']); if (n === undefined) throw new DeskError(400, 'The profit trigger must be an amount of money, 0 or more.'); out[k + 'At'] = n; }
      if (k === 'ttp' && out.ttp > 0 && fresh && !(out.ttpAt > 0)) throw new DeskError(400, 'A trailing take profit needs a profit trigger above 0.');
      if (k === 'ttp' && out.ttpAt === 0 && out.ttp !== null) throw new DeskError(400, 'A trailing take profit needs a profit trigger above 0.');
    }
    return out;
  }
  async function stationApi(path, req, res, user, q) {
    const sub = path.slice('/api/station/'.length), env = q.get('env') === 'live' ? 'live' : 'demo', acct = (q.get('acct') || '').replace(/\D/g, '').slice(0, 20), uid = user.id;
    try {
      if (sub === 'state' && req.method === 'GET') {
        const out = { ...desk.info(uid), timeframes: TIMEFRAMES };
        if (!out.linked) out.feed = !!(await sharedSymbols());                  // not linked, but the full instrument list can still be browsed
        if (out.linked) { const a = await ctrader.accounts(uid).catch(() => null); out.accounts = a && a.accounts ? a.accounts : []; out.permission = a && a.scope; }
        return json(res, 200, out);
      }
      if (req.method === 'GET') {
        const id = Number(q.get('id'));
        if (sub === 'arsenal') {
          if (!ctrader.status(uid).linked) { const shared = await sharedSymbols(); if (shared) return json(res, 200, desk.browse(shared)); }
          return json(res, 200, await desk.arsenal(uid, env, acct));
        }
        if (sub === 'quotes') return json(res, 200, await desk.quotes(uid, env, acct, String(q.get('ids') || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 40)));
        if (sub === 'instrument') return json(res, 200, await desk.instrument(uid, env, acct, id));
        if (sub === 'intel') return json(res, 200, await desk.intel(uid, env, acct, id, String(q.get('tf') || 'h1')));
        if (sub === 'operations') return json(res, 200, await desk.operations(uid, env, acct));
        if (sub === 'history') return json(res, 200, await desk.history(uid, env, acct, Number(q.get('days')) || 7));
        if (sub === 'profile') return json(res, 200, await desk.profile(uid, env, acct));
        if (sub === 'guards') return json(res, 200, { guards: store.guardsFor(uid, env).map(guardView) });
      }
      if (req.method === 'POST') {
        const b = await readJson(req), benv = b.env === 'live' ? 'live' : 'demo', bacct = String(b.acct || '').replace(/\D/g, '').slice(0, 20);
        if (sub === 'order') {
          const t = b.trail || {}, v = trailValues(t, true);                       // check the trailing numbers BEFORE the order goes out
          const r = await desk.place(uid, benv, bacct, b);
          if (r.positionId && (v.tsl > 0 || v.ttp > 0)) { const g = store.guardSet(uid, benv, bacct, r.positionId, b.symbolId, v); if (g) r.guard = guardView(g); }
          return json(res, 200, r);
        }
        if (sub === 'guard') {                                                  // set / change / remove a trailing stop loss (tsl) and trailing take profit (ttp) in percent on an open position: undefined keeps, null removes
          const pos = (await desk.watch(uid, benv, bacct)).find((x) => x.id === String(b.positionId)); if (!pos) throw new DeskError(404, 'That position is already closed.');
          await desk.check(uid, benv, bacct);
          const tv = trailValues(b, false), cur = store.guardsFor(uid, benv).find((x) => x.position_id === pos.id);
          const ttpP = tv.ttp !== undefined ? tv.ttp : (cur ? cur.ttp : null), ttpA = tv.ttpAt !== undefined ? tv.ttpAt : (cur ? cur.ttp_at : 0);
          if (ttpP > 0 && !(ttpA > 0)) throw new DeskError(400, 'A trailing take profit needs a profit trigger above 0.');
          const g = store.guardSet(uid, benv, bacct, pos.id, pos.symbolId, tv);
          if (g === false) throw new DeskError(400, 'Too many trailing guards. Remove one first.');
          return json(res, 200, { ok: true, guard: g ? guardView(g) : null, message: g ? 'Trailing stop / take profit saved. The server watches it, even with the app closed.' : 'Trailing stop / take profit removed.' });
        }
        if (sub === 'close') return json(res, 200, await desk.close(uid, benv, bacct, b));
        if (sub === 'close-all') return json(res, 200, await desk.closeAll(uid, benv, bacct));
        if (sub === 'amend') return json(res, 200, await desk.amend(uid, benv, bacct, b));
        if (sub === 'cancel') return json(res, 200, await desk.cancelOrder(uid, benv, bacct, b));
        if (sub === 'amend-order') return json(res, 200, await desk.amendOrder(uid, benv, bacct, b));
      }
      return json(res, 404, { error: 'not found' });
    } catch (e) {
      if (e instanceof DeskError) return json(res, e.status, { error: e.message });
      log.warn('station', sub, 'failed:', e.message); return json(res, 500, { error: 'The station could not do that. Try again.' });
    }
  }
  // The order test places ONE tiny order on the DEMO account (see ctraderlink.js orderTest): one at a time per person, 30 seconds between runs.
  const ctOrdering = new Set(), ctOrderLast = new Map();
  const ctSymLast = new Map();
  async function ctraderOrderTest(res, user, b) {
    if (!ctrader.enabled) return json(res, 503, { error: 'cTrader linking is not set up on this server yet.' });
    if (!ctrader.status(user.id).linked) return json(res, 400, { error: 'Link your cTrader account first.' });
    if (ctOrdering.has(user.id)) return json(res, 429, { error: 'A test is already running. Wait for it to finish.' });
    const wait = 30000 - (Date.now() - (ctOrderLast.get(user.id) || 0));
    if (wait > 0) return json(res, 429, { error: `Wait ${Math.ceil(wait / 1000)} seconds before another test.` });
    ctOrdering.add(user.id);
    try { return json(res, 200, await ctrader.orderTest(user.id, { settleMs: Number(cfg.probeSettleMs) > 0 ? Number(cfg.probeSettleMs) : 6000, symbol: String((b && b.symbol) || '').slice(0, 40) })); }
    finally { ctOrdering.delete(user.id); ctOrderLast.set(user.id, Date.now()); }
  }
  // The watch test holds a connection for up to 90 seconds: one at a time per person, and a pause of 30 seconds between runs.
  const ctWatching = new Set(), ctLast = new Map();
  async function ctraderWatch(res, user, b) {
    if (!ctrader.enabled) return json(res, 503, { error: 'cTrader linking is not set up on this server yet.' });
    if (!ctrader.status(user.id).linked) return json(res, 400, { error: 'Link your cTrader account first.' });
    if (ctWatching.has(user.id)) return json(res, 429, { error: 'A watch is already running. Wait for it to finish.' });
    const wait = 30000 - (Date.now() - (ctLast.get(user.id) || 0));
    if (wait > 0) return json(res, 429, { error: `Wait ${Math.ceil(wait / 1000)} seconds before another watch.` });
    ctWatching.add(user.id);
    try { return json(res, 200, await ctrader.watch(user.id, { env: b && b.env === 'live' ? 'live' : 'demo', ms: Math.min(90, Math.max(1, Number(b && b.seconds) || 60)) * 1000 })); }
    finally { ctWatching.delete(user.id); ctLast.set(user.id, Date.now()); }
  }
  function ctraderGo(url, res) {
    const n = url.searchParams.get('n'), auth = ctrader.enabled ? ctrader.authUrlFor(n) : null;
    if (!auth) return ctPage(res, 400, 'Not started', 'This login link is invalid or expired. Start again from the app.');
    res.writeHead(302, { Location: auth, 'Set-Cookie': `ctl=${n}; HttpOnly; Secure; SameSite=Lax; Path=/ctrader; Max-Age=600`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    res.end();
  }
  async function ctraderCallback(req, url, res) {
    const clear = { 'Set-Cookie': 'ctl=; HttpOnly; Secure; SameSite=Lax; Path=/ctrader; Max-Age=0' };
    if (!ctrader.enabled) return ctPage(res, 503, 'Linking is off', 'This server is not set up for cTrader linking.', clear);
    try {
      const r = await ctrader.finish({ nonce: cookieOf(req, 'ctl'), state: url.searchParams.get('state'), code: url.searchParams.get('code'), error: url.searchParams.get('error') });
      if (r.ok) { log.info('ctrader link done for', r.tgId); return ctPage(res, 200, 'cTrader linked', 'Go back to Telegram and tap Refresh in the app.', clear); }
      return ctPage(res, 400, 'Not linked', r.reason, clear);
    } catch (e) { log.warn('ctrader link callback failed:', e.message); return ctPage(res, 500, 'Not linked', 'Something went wrong. Start again from the app.', clear); }
  }

  // ---- Engine tests (demo account only, see derivprobe.js). One at a time per person and at most one every 30 seconds.
  const probing = new Set(), lastProbe = new Map();
  async function engineRun(res, user, kind, b) {
    if (!link.enabled) return json(res, 503, { error: 'Linking is not set up on this server yet.' });
    if (!link.status(user.id).linked) return json(res, 400, { error: 'Link your Deriv account first.' });
    if (probing.has(user.id)) return json(res, 429, { error: 'A test is already running. Wait for it to finish.' });
    const wait = 30000 - (Date.now() - (lastProbe.get(user.id) || 0));
    if (wait > 0) return json(res, 429, { error: `Wait ${Math.ceil(wait / 1000)} seconds before another test.` });
    probing.add(user.id);
    try {
      const rep = kind === 'test' ? await demoTradeTest(link, user.id, { settleMs: Number(cfg.probeSettleMs) || 2500 }) : await demoWatch(link, user.id, { ms: Math.min(90, Math.max(1, Number(b && b.seconds) || 60)) * 1000 });
      return json(res, 200, rep);
    } finally { probing.delete(user.id); lastProbe.set(user.id, Date.now()); }
  }

  // ---- Copy trading: roles, follow / unfollow, copy settings, offers and copied trades (engine: copyengine.js, switched by COPY_ENGINE).
  // One list for the Activity page: Options copies and cTrader copies together, newest results first.
  const activity = (id) => {
    const a = engine.view(id), c = ctEngine.view(id);
    return { mode: engine.mode, offers: [...a.offers.map((o) => ({ ...o, platform: 'deriv' })), ...c.offers], open: [...a.open.map((o) => ({ ...o, platform: 'deriv' })), ...c.open],
      recent: [...a.recent.map((r) => ({ ...r, platform: r.platform || 'deriv' })), ...c.recent].sort((x, y) => (y.at || 0) - (x.at || 0)).slice(0, 10), lostToday: Math.round((a.lostToday + c.lostToday) * 100) / 100,
      closed: { demo: ledger.closedCopies(id, 'demo'), live: ledger.closedCopies(id, 'live') } };
  };
  const shareUrl = (m) => (cfg.miniAppLink ? `${cfg.miniAppLink}?startapp=copy_${m}` : cfg.webappUrl ? `${cfg.webappUrl}/?copy=${m}` : null);
  const adminSummary = () => {
    const masters = [...social.profiles].filter(([, p]) => p.master), lags = masters.map(([id]) => ledger.info(id).avgLagMs).filter((x) => x !== null);
    return { engine: engine.mode, masters: masters.length, followers: [...social.profiles].filter(([, p]) => p.follower).length, follows: social.follows.size, pausedFollows: [...social.follows.values()].filter((f) => f.paused).length,
      pendingRequests: social.requests.size, avgLagMs: lags.length ? Math.round(lags.reduce((x, y) => x + y, 0) / lags.length) : null, deriv: engine.adminView(), ctrader: ctEngine.adminView() };
  };
  async function copyApi(path, req, res, user) {
    social.touch(user.id, user.first_name);
    const get = req.method === 'GET', post = req.method === 'POST', linked = () => link.enabled && link.status(user.id).linked;
    const bad = (reason) => json(res, 400, { error: reason });
    const id = (v) => { const n = Number(v); return Number.isInteger(n) ? n : null; };
    if (path === '/api/copy/me' && get) return json(res, 200, { ...social.me(user.id), id: user.id, admin: isAdmin(user.id), demoFirst: { need: Number(cfg.copyDemoFirst) || 0, done: ledger.closedCopies(user.id, 'demo'), exempt: isAdmin(user.id) }, linked: !!linked(), ctLinked: ctrader.enabled && ctrader.status(user.id).linked, ctScope: ctrader.enabled ? ctrader.status(user.id).scope : null, engine: engine.mode, pendingOffers: activity(user.id).offers.length, balance: ctEngine.fbal.get(user.id) ?? null });
    if (path === '/api/copy/symbols' && get) {                     // every symbol cTrader offers, for the Symbols settings page
      // Someone who linked cTrader gets the list of their own account (their broker's names). Everybody else, and anyone whose own list fails, gets the server's shared list: no linking needed.
      if (ctrader.enabled && ctrader.status(user.id).linked) { const r = await ctrader.allSymbols(user.id); if (r.ok) return json(res, 200, { symbols: r.symbols }); }
      const shared = await sharedSymbols();
      if (shared) return json(res, 200, { symbols: shared.map(({ name, description, group, sub }) => ({ name, description, group, sub })) });
      if (!ctrader.enabled) return json(res, 503, { error: 'cTrader linking is not set up on this server yet.' });
      return bad('The cTrader symbol list is not available yet. Link your cTrader account (Terminal, Profile, Linked accounts).');
    }
    if (path === '/api/copy/masters' && get) {
      const q = new URL(req.url, 'http://x').searchParams;
      return json(res, 200, social.masters({ q: q.get('q') || '', offset: q.get('offset') || 0, viewer: user.id, platform: 'ctrader', sort: q.get('sort') || 'followers', days: q.get('days') || 30,
        risk: q.get('risk') || '', style: q.get('style') || '', symbol: q.get('symbol') || '', fav: q.get('fav') === '1', verified: q.get('verified') === '1' }));
    }
    if (path === '/api/copy/master' && get) {                      // one master's page: figures, curve, risk, trades, reviews
      const m = id(new URL(req.url, 'http://x').searchParams.get('id')), p = m === null ? null : social.profileOf(m, user.id);
      if (!p) return json(res, 404, { error: 'That master is not available.' });
      return json(res, 200, { ...p, shareUrl: shareUrl(m), preview: p.following ? (p.platform === 'ctrader' ? ctEngine : engine).preview(user.id, m) : null });
    }
    if (path === '/api/copy/admin' && get) return isAdmin(user.id) ? json(res, 200, adminSummary()) : json(res, 403, { error: 'Not allowed.' });
    if (path === '/api/copy/activity' && get) return json(res, 200, activity(user.id));
    if (!post) return json(res, 404, { error: 'not found' });
    const b = await readJson(req);
    if (path === '/api/copy/offer') {                              // copy or skip a manual offer
      const eng = String(b.offer || '').startsWith('ct-') ? ctEngine : engine;     // cTrader offers carry a ct- prefix
      if (b.action === 'skip') return json(res, 200, { ok: eng.skipOffer(user.id, String(b.offer || '')), ...activity(user.id) });
      const r = await eng.acceptOffer(user.id, String(b.offer || ''));
      return r.ok ? json(res, 200, { ok: true, ...activity(user.id) }) : bad(r.reason);
    }
    if (path === '/api/copy/close') {                              // close one of my copied trades now
      const r = await (ctEngine.copies.has(String(b.copy || '')) ? ctEngine : engine).closeNow(user.id, String(b.copy || ''));
      return r.ok ? json(res, 200, { ok: true, ...activity(user.id) }) : bad(r.reason);
    }
    if (path === '/api/copy/role') {
      const role = String(b.role || '');
      const r = b.active === false ? social.deactivate(user.id, role) : social.activate(user.id, role, { headline: b.headline, name: b.name, feed: b.feed, platform: b.platform, bio: b.bio, style: b.style, symbols: b.symbols, open: b.open, maxFollowers: b.maxFollowers, approval: b.approval });
      return r.ok ? json(res, 200, social.me(user.id)) : bad(r.reason);
    }
    if (path === '/api/copy/closeall') {                           // panic button: close everything I have open, optionally pause every follow
      const a = await engine.closeAll(user.id), c = await ctEngine.closeAll(user.id);
      if (b.pause) social.pause(user.id, null, true);
      return json(res, 200, { ok: true, closed: a.closed + c.closed, failed: a.failed + c.failed, ...social.me(user.id), activity: activity(user.id) });
    }
    if (path === '/api/copy/pause') { const m = b.master === undefined || b.master === null ? null : id(b.master); if (b.master !== undefined && b.master !== null && m === null) return bad('Pick a master.'); social.pause(user.id, m, b.paused !== false); return json(res, 200, social.me(user.id)); }
    if (path === '/api/copy/approve' || path === '/api/copy/decline') {
      const f = id(b.follower); if (f === null) return bad('Pick a person.');
      const r = path.endsWith('approve') ? social.approve(user.id, f) : social.decline(user.id, f);
      return r.ok ? json(res, 200, social.me(user.id)) : bad(r.reason);
    }
    if (path === '/api/copy/review') { const m = id(b.master); if (m === null) return bad('Pick a master.'); const r = social.addReview(user.id, m, b.stars, b.text); return r.ok ? json(res, 200, social.profileOf(m, user.id)) : bad(r.reason); }
    if (path === '/api/copy/fav') { const m = id(b.master); if (m === null) return bad('Pick a master.'); const r = social.setFav(user.id, m, b.on !== false); return r.ok ? json(res, 200, { ok: true, favs: social.me(user.id).favs }) : bad(r.reason); }
    if (path === '/api/copy/notify') return json(res, 200, { ok: true, notify: social.setNotify(user.id, b) });
    // Extra Telegram chats (groups, channels) for the same messages, each with its own switches.
    if (path === '/api/copy/dest/add') {
      const r = await linkChat(user.id, b.chat); return r.ok ? json(res, 200, { ok: true, dests: r.dests }) : bad(r.reason);
    }
    if (path === '/api/copy/dest/notify') { const r = social.setDestNotify(user.id, b.chat, b); return r.ok ? json(res, 200, r) : bad(r.reason); }
    if (path === '/api/copy/dest/remove') { const r = social.removeDest(user.id, b.chat); return r.ok ? json(res, 200, r) : bad(r.reason); }
    if (path === '/api/copy/dest/test') {
      const d = social.destsOf(user.id).find((x) => x.chat === String(b.chat)); if (!d) return bad('That chat is not in your list.');
      try { await bot.send(d.chat, 'Test message. Copy trading messages for this account will arrive here.'); social.destResult(user.id, d.chat, ''); return json(res, 200, { ok: true, dests: social.destsOf(user.id) }); }
      catch (e) { const why = telegramWhy(e); social.destResult(user.id, d.chat, why); return bad(why); }
    }
    if (path === '/api/copy/guard') {                              // my account protection (all masters): every rule optional, off by default
      const r = social.setGuard(user.id, b.guard && typeof b.guard === 'object' ? b.guard : {});
      return r.ok ? json(res, 200, social.me(user.id)) : bad(r.reason);
    }
    if (path === '/api/copy/rules') {                              // a master's promises and limits; paused:false resumes sharing after an auto-pause
      if (b.rules && typeof b.rules === 'object') { const r = social.setRules(user.id, b.rules); if (!r.ok) return bad(r.reason); }
      if (b.paused !== undefined) { const r = social.setSharing(user.id, b.paused === true, b.paused === true ? 'paused by the master' : ''); if (!r.ok) return bad(r.reason); }
      return json(res, 200, social.me(user.id));
    }
    if (path === '/api/copy/note') {                               // a master writes why they took a trade; followers with that trade open are told
      if (!(social.profiles.get(user.id) || {}).master) return bad('Switch the master role on first.');
      const t = ledger.setNote(user.id, String(b.trade || ''), b.text);
      if (!t) return bad('That trade is not available.');
      if (t.note) for (const f of (social.platformOf(user.id) === 'ctrader' ? ctEngine : engine).copiersOf(user.id, t.id)) tell(f, 'notes', `${social.nameOf(user.id)} wrote a note on ${t.symbol}: ${t.note}`);
      return json(res, 200, { ok: true, recent: ledger.recent(user.id, 10) });
    }
    if (!['/api/copy/follow', '/api/copy/unfollow', '/api/copy/settings'].includes(path)) return json(res, 404, { error: 'not found' });
    const m = id(b.master);
    if (m === null) return bad('Pick a master.');
    if (path === '/api/copy/follow') {
      const r = social.follow(user.id, m);
      // New follows start automatic. Someone who cannot place trades yet (cTrader not linked with the trading permission) starts on manual, so offers still reach them instead of failing.
      if (r.ok && !r.pending && !(social.platformOf(m) === 'ctrader' ? ctrader.canTrade(user.id) : linked())) social.setSettings(user.id, m, { mode: 'manual' });
      return r.ok ? json(res, 200, { ...social.me(user.id), pending: !!r.pending }) : bad(r.reason); }
    if (path === '/api/copy/unfollow') return json(res, 200, { ok: social.unfollow(user.id, m), ...social.me(user.id) });
    if (path === '/api/copy/settings') {
      if (b.mode === 'auto' && social.platformOf(m) === 'ctrader' && !ctrader.canTrade(user.id)) return bad('Link cTrader with the trading permission first (Terminal, Profile, Linked accounts) to use auto-copy.');
      if (b.mode === 'auto' && social.platformOf(m) !== 'ctrader' && !linked()) return bad('Link your Deriv account first (Terminal, Profile, Linked accounts) to use auto-copy.');
      const r = social.setSettings(user.id, m, { mode: b.mode, stake: b.stake, account: b.account, maxOpen: b.maxOpen, sizing: b.sizing, scale: b.scale, paused: b.paused, symbolMode: b.symbolMode, symbols: b.symbols, skipAbove: b.skipAbove, reverse: b.reverse, stopTotal: b.stopTotal, risk: b.risk });
      return r.ok ? json(res, 200, social.me(user.id)) : bad(r.reason);
    }
    return json(res, 404, { error: 'not found' });
  }

  // The page the person lands on after Deriv's login. Fixed text only: nothing from the address is echoed, and the address (it holds the code) is never logged.
  async function linkCallback(url, res) {
    const page = (code, title, msg) => {
      res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
        `<body style="font:16px system-ui;background:#0b0f14;color:#e6edf3;padding:32px;text-align:center"><h2>${title}</h2><p>${msg}</p>`);
    };
    if (!link.enabled) return page(503, 'Linking is off', 'This server is not set up for Deriv linking.');
    try {
      const r = await link.finish({ state: url.searchParams.get('state'), code: url.searchParams.get('code'), error: url.searchParams.get('error') });
      if (r.ok) { log.info('deriv link done for', r.tgId); return page(200, 'Deriv linked', 'Go back to Telegram and tap Refresh in the app.'); }
      return page(400, 'Not linked', r.reason);
    } catch (e) { log.warn('deriv link callback failed:', e.message); return page(500, 'Not linked', 'Something went wrong. Start again from the app.'); }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      log.error('request failed', req.url, e.message);
      if (!res.headersSent) json(res, 500, { error: 'server error' }); else res.end();
    });
  });

  // ------------------------------------------------------------ background work
  const CHAT_SKIP_KINDS = new Set(['kl_invalid', 'invalidated', 'qml_invalid']);   // alert kinds never posted to groups or channels
  async function notify(alert, force) {
    if (!bot || (!warm && !force && !(alert.payload && alert.payload.catchup))) return;   // the first pass after a start is silent, except key levels that are active and still valid (catchup)
    if (cfg.smcOnly && !isSmcAlert(alert)) return;      // SMC-only mode (default): the bot's own non-SMC SORK alerts are never sent to Telegram (they stay in the app's Alerts tab)
    const short = alert.symbol_name.replace('Volatility ', 'V').replace(' Index', '');
    const label = `Open ${short} chart`;
    // The button opens the symbol on the main bot, straight on the SORK page (concept) that fired. Channels and groups get a
    // signed link: the first open of each alert earns 3 points. Private messages get a plain page link (no points).
    // Button colour (Telegram `style`): green for a buy setup, red for a sell setup. Invalidations and alerts without a direction keep the default colour.
    const style = alert.dir === 1 && !CHAT_SKIP_KINDS.has(alert.kind) ? 'success' : alert.dir === -1 && !CHAT_SKIP_KINDS.has(alert.kind) ? 'danger' : undefined;
    const btn = (signed) => {
      const param = alertParam(alert, cfg.botToken, signed);
      const callback = signed ? { text: 'XP status', data: `xp_${alertId(alert)}` } : undefined;   // channel posts only: a private pop-up
      if (cfg.miniAppLink) return { text: label, url: `${cfg.miniAppLink}?startapp=${param}`, plain: true, style, callback };   // t.me link: works in groups and channels
      return cfg.webappUrl ? { text: label, url: `${cfg.webappUrl}/?p=${param}`, plain: signed, style, callback } : null;
    };
    // Chart screenshot, drawn once and sent to every chat. If it cannot be drawn or sent, the plain text alert goes out as before.
    let chart = null;
    if (alert.snap && bot.sendPhoto) { try { chart = renderChart(alert.snap); } catch (e) { log.warn('chart image failed:', e.message); } }
    const deliver = async (chat, b) => {
      const text = formatAlert(alert);
      if (chart) { try { return await bot.sendPhoto(chat, chart, text, b); } catch (e) { log.warn('chart not sent to', chat + ', sending text only:', e.message); } }
      return bot.send(chat, text, b);
    };
    // Groups and channels: reclamation, key level, QML and bjeff zone only, and never an invalidation or a key level forming alert (low probability entries are posted) (those stay in the app's Alerts tab and in private messages).
    // A key level 'Entry: unmitigated' is posted even when the same key level was already announced as 'Valid key level' (the dup flag only hides it from the Alerts list).
    if ((cfg.chatConcepts || ['R', 'K', 'QML', 'ADV']).includes(alert.concept) && !CHAT_SKIP_KINDS.has(alert.kind) && !PRIVATE_ONLY_KINDS.includes(alert.kind) && !NOT_GENERAL_KINDS.includes(alert.kind) && !(alert.payload && alert.payload.dup && alert.kind !== 'kl_unmitigated') && (!isSmcAlert(alert) || cfg.smcAlertChats || cfg.smcOnly)) {
      for (const chat of cfg.alertChats || []) {
        try { await deliver(chat, btn(true)); }
        catch (e) { log.warn('could not post to', chat + ':', e.message); }
        await sleep(50);
      }
    }
    if (cfg.dmAlerts === false) return;               // channel-only mode: no private alert messages
    // Private messages: only to people who switched on one of the alert's private types (ALERTS > Private, all off by default).
    for (const chatId of store.privateRecipients(alert.symbol, privateTypesOf(alert))) {
      try { await deliver(chatId, btn(false)); } catch (e) { log.warn('could not message', chatId, e.message); }
      await sleep(50);
    }
  }

  // The private message of a price alert that price has reached (with Telegram's notification sound), with the chart picture when there is one.
  const escHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  async function sendPriceAlert(a, { name, digits, short, button, snap }) {
    const text = `🔔 <b>PRICE ALERT</b>\n${escHtml(name)}\nPrice ${a.side === 1 ? 'rose to' : 'fell to'} <b>${a.price.toFixed(digits)}</b>`;
    let png = null;
    if (snap && bot.sendPhoto) { try { png = renderChart(snap); } catch (e) { log.warn('price alert chart failed:', e.message); } }
    try {
      if (png) { try { await bot.sendPhoto(a.tg_id, png, text, button); } catch (e) { log.warn('price alert picture not sent, sending text only:', e.message); await bot.send(a.tg_id, text, button); } }
      else await bot.send(a.tg_id, text, button);
      log.info('price alert sent', short || name, a.price, 'to', a.tg_id);
    } catch (e) { log.warn('could not send the price alert to', a.tg_id + ':', e.message); }
  }

  // Price alerts that price has reached: one private message each and the alert is removed.
  async function checkPriceAlerts(sid) {
    if (!bot) return;
    const list = store.paBySymbol(sid);
    if (!list.length) return;
    for (const a of svc.hitPriceAlerts(sid, list)) {
      if (!store.paDelete(null, a.id)) continue;                                  // already handled (two refreshes at once)
      const s = svc.byId.get(sid), digits = (svc.states.get(sid) || {}).digits ?? 3, short = s.name.replace('Volatility ', 'V').replace(' Index', '');
      const param = alertParam({ symbol: sid, concept: 'K' }, cfg.botToken, false);
      const button = cfg.miniAppLink ? { text: `Open ${short} chart`, url: `${cfg.miniAppLink}?startapp=${param}`, plain: true }
        : cfg.webappUrl ? { text: `Open ${short} chart`, url: `${cfg.webappUrl}/?p=${param}`, plain: false } : null;
      let snap = null; try { snap = svc.priceSnap(sid, a.price, a.tf); } catch (e) { log.warn('price alert chart failed:', e.message); }
      await sendPriceAlert(a, { name: s.name, digits, short, button, snap });
    }
  }

  // Sniper Mode: for every active flow on this symbol, send the person each new SORK event (private message with a chart). The event keys are saved
  // BEFORE sending, so a failed send is never repeated. When the person's disruption was invalidated the flow ends (the person sets the next one).
  // buttonFor(style) = the button under the message (green for a bullish event, red for a bearish one), or null.
  async function sendSniperAlerts(flow, fresh, buttonFor) {
    for (const a of fresh) {
      const style = a.dir === 1 && a.kind !== 'invalidated' ? 'success' : a.dir === -1 && a.kind !== 'invalidated' ? 'danger' : undefined, button = buttonFor(style);
      const text = formatSniperAlert(a); let png = null;
      if (a.snap && bot.sendPhoto) { try { png = renderChart(a.snap); } catch (e) { log.warn('sniper chart failed:', e.message); } }
      try {
        if (png) { try { await bot.sendPhoto(flow.tg_id, png, text, button); } catch (e) { log.warn('sniper picture not sent, sending text only:', e.message); await bot.send(flow.tg_id, text, button); } }
        else await bot.send(flow.tg_id, text, button);
        log.info('sniper alert', a.key, 'to', flow.tg_id);
      } catch (e) { log.warn('could not send the sniper alert to', flow.tg_id + ':', e.message); }
      await sleep(50);
    }
  }
  async function checkSniperFlows(sid) {
    if (!bot) return;
    for (const flow of store.sniperActive(sid)) {
      let r; try { r = svc.sniperEvents(sid, flow); } catch (e) { log.warn('sniper flow', flow.id, 'failed:', e.message); continue; }
      if (!r) continue;
      const fresh = r.alerts.filter((a) => !flow.seen.includes(a.key)).sort((a, b) => a.ts - b.ts);
      if (fresh.length) store.sniperMark(flow.id, fresh.map((a) => a.key));
      const s = svc.byId.get(sid), short = s.name.replace('Volatility ', 'V').replace(' Index', '');
      const param = alertParam({ symbol: sid, concept: 'K' }, cfg.botToken, false);
      await sendSniperAlerts(flow, fresh, (style) => cfg.miniAppLink ? { text: `Open ${short} chart`, url: `${cfg.miniAppLink}?startapp=${param}`, plain: true, style }
        : cfg.webappUrl ? { text: `Open ${short} chart`, url: `${cfg.webappUrl}/?p=${param}`, plain: false, style } : null);
      if (r.ended) store.sniperEnd(flow.id);
    }
  }

  // Price alerts and drawing tools of Cockpit instruments with no Deriv match: watched against the person's cTrader price (see stnwatch.js).
  const stnButton = (style) => cfg.miniAppLink ? { text: 'Open Cockpit', url: cfg.miniAppLink, plain: true, style } : cfg.webappUrl ? { text: 'Open Cockpit', url: cfg.webappUrl, plain: false, style } : null;
  const stn = new StationWatch({ store, desk, svc, log, intervalMs: Number(cfg.stationWatchMs) >= 1000 ? Number(cfg.stationWatchMs) : 3000, send: {
    priceAlert: async (a, { name, digits, snap }) => { if (bot) await sendPriceAlert(a, { name, digits, button: stnButton(), snap }); },
    sniper: async (flow, fresh) => { if (bot) await sendSniperAlerts(flow, fresh, stnButton); },
  } });

  async function feedLoop() {
    while (!abort.signal.aborted) {
      try {
        if (!svc.symbols.some((s) => s.code) || prices.needsRetry()) svc.setCodes(await prices.symbolCodes());   // retried while a cTrader symbol is not resolved yet
        for (const s of svc.symbols) {
          if (abort.signal.aborted) return;
          try {
            for (const a of await svc.refresh(prices, s.id)) { log.info('alert', a.key); await notify(a); }
            await checkPriceAlerts(s.id);
            await checkSniperFlows(s.id);
          } catch (e) { log.warn('refresh', s.id, 'failed:', e.message); }
          await sleep(200, abort.signal);
        }
      } catch (e) { log.warn('feed loop error:', e.message); await sleep(15000, abort.signal); }
      if (!warm) { warm = true; log.info('first feed pass done: alerts are live'); }
      await sleep(cfg.pollSeconds * 1000, abort.signal);
    }
  }

  // Restore recipients after a restart (no database or disk): fixed ids from ALERT_CHAT_IDS, then the Telegram backup.
  async function restoreUsers() {
    if (backup) {
      try { log.info(`restored ${store.importUsers(await backup.load())} users from the Telegram backup`); }
      catch (e) { log.warn('could not read the Telegram backup (is STATE_CHAT_ID right, and did you send /start to the bot?):', e.message); }
    }
    for (const id of cfg.alertChatIds || []) store.upsertUser(id, '');
    if (!backup) return;
    store.importXp((backup.extra || {}).xp); store.importRanks((backup.extra || {}).ranks); store.importBalanceFloors((backup.extra || {}).bf); store.importPriceAlerts((backup.extra || {}).pa); store.importSniper((backup.extra || {}).sf); store.importGuards((backup.extra || {}).tg);
    log.info(`restored ${link.importLinks((backup.extra || {}).dl)} Deriv links (encrypted) from the Telegram backup`);
    log.info(`restored ${ctrader.importLinks((backup.extra || {}).ct)} cTrader links (encrypted) from the Telegram backup`);
    log.info(`restored ${ledger.importState((backup.extra || {}).cl)} copy-trading records from the Telegram backup`);
    log.info(`restored ${social.importState((backup.extra || {}).cs)} copy-trading profiles and ${engine.importState((backup.extra || {}).ce)} open copied trades and ${ctEngine.importState((backup.extra || {}).cc)} open cTrader copies from the Telegram backup`);
    // dl = the linked Deriv logins, ENCRYPTED with DERIV_LINK_KEY. Without that key the file is useless to anyone. With linking off, the saved ones are carried over untouched.
    const extra = () => ({ xp: store.exportXp(), ranks: store.exportRanks(), bf: store.exportBalanceFloors(), pa: store.exportPriceAlerts(), sf: store.exportSniper(), tg: store.exportGuards(), dl: link.enabled ? link.exportLinks() : ((backup.extra || {}).dl || {}), cs: social.exportState(), cl: ledger.exportState(), ce: engine.exportState(), cc: ctEngine.exportState(), ct: ctrader.enabled ? ctrader.exportLinks() : ((backup.extra || {}).ct || {}) });
    store.onUsersChanged = () => backup.schedule(() => store.exportUsers(), extra);
    link.onChange = () => { backup.schedule(() => store.exportUsers(), extra); resync(); };
    social.onChange = () => { backup.schedule(() => store.exportUsers(), extra); resync(); };
    engine.onChange = () => backup.schedule(() => store.exportUsers(), extra);
    ledger.onChange = () => backup.schedule(() => store.exportUsers(), extra);
    ctEngine.onChange = () => backup.schedule(() => store.exportUsers(), extra);
    ctrader.onChange = () => { backup.schedule(() => store.exportUsers(), extra); resync(); };
    backup.schedule(() => store.exportUsers(), extra);       // write once so the backup exists from the start
  }

  // Keep-alive: a request to our own public address counts as traffic, so a free Web Service stays awake.
  function keepAlive() {
    const minutes = cfg.keepAliveMinutes || 0;
    if (!minutes) return;
    if (!cfg.webappUrl) return log.warn('KEEP_ALIVE is on but there is no public URL (set WEBAPP_URL); keep-alive is off');
    const ping = () => fetch(cfg.webappUrl + '/healthz', { signal: AbortSignal.timeout(15000) })
      .catch((e) => log.warn('keep-alive ping failed:', e.message));
    const t = setInterval(ping, minutes * 60 * 1000);
    t.unref?.();
    abort.signal.addEventListener('abort', () => clearInterval(t), { once: true });
    log.info(`keep-alive on: pinging ${cfg.webappUrl}/healthz every ${minutes} min`);
  }

  // Rank tag in the community group (Bot API setChatMemberTag: regular members only, 0-16 characters). Tried again when the person next posts.
  const tagFailed = new Set();
  const inRankGroup = (c) => !!(cfg.rankGroup && c && (String(c.id) === cfg.rankGroup || (c.username && '@' + c.username.toLowerCase() === cfg.rankGroup.toLowerCase())));
  async function applyRankTag(uid) {
    if (!bot || !cfg.rankGroup) return;
    const r = store.rankGet(uid);
    if (!r || r.applied || tagFailed.has(`${uid}:${r.tag}`)) return;
    try { await bot.call('setChatMemberTag', { chat_id: cfg.rankGroup, user_id: uid, tag: r.tag }); store.rankApplied(uid); }
    catch (e) { tagFailed.add(`${uid}:${r.tag}`); log.warn(`rank tag for ${uid} not set:`, e.message); }   // not in the group yet, or an admin
  }

  // Plain words for the usual Telegram refusals when posting to a group or channel.
  const telegramWhy = (e) => { const m = String((e && e.message) || e).replace(/^telegram \w+: /, '');
    if (/kicked|not a member|chat not found|forbidden/i.test(m)) return 'The bot is not in that chat. Add the bot to it first (as an admin for a channel).';
    if (/not enough rights|have no rights|administrator rights|can't send|cannot send/i.test(m)) return 'The bot is not allowed to post there. Make it an admin, or allow it to send messages.';
    return m; };
  // Link a group or channel to a person's copy messages. Only an admin of that chat may do it, so nobody can aim messages at a chat they do not run.
  async function linkChat(uid, input, quiet = false) {
    if (!bot) return { ok: false, reason: 'The Telegram bot is not running on this server.' };
    let ref = String(input ?? '').trim().replace(/^https?:\/\/t\.me\//i, '@').replace(/^t\.me\//i, '@');
    if (/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(ref)) ref = '@' + ref;
    if (!/^@[A-Za-z][A-Za-z0-9_]{4,31}$/.test(ref) && !/^-\d{5,20}$/.test(ref)) return { ok: false, reason: 'Type the channel or group @username (like @mychannel), or its number (starts with -100). A private group is easier: add the bot to it and send /linkalerts there.' };
    let info; try { info = await bot.call('getChat', { chat_id: ref }, AbortSignal.timeout(15000)); } catch (e) { return { ok: false, reason: 'Could not find that chat. Add the bot to it first (as an admin for a channel), then try again.' }; }
    if (info.type === 'private') return { ok: false, reason: 'That is a private chat. Your own messages already come to you.' };
    try { const mem = await bot.call('getChatMember', { chat_id: info.id, user_id: uid }, AbortSignal.timeout(15000)); if (!['creator', 'administrator'].includes(mem.status)) return { ok: false, reason: 'Only an admin of that group or channel can send messages there.' }; }
    catch (e) { return { ok: false, reason: 'Could not check that you are an admin there. Make sure the bot is in the chat (an admin, for a channel).' }; }
    if (!quiet) try { await bot.send(info.id, `Copy trading messages for ${social.nameOf(uid)} will be sent here. Choose which ones in the app: Copy trading, Profile, Notifications.`); }
    catch (e) { return { ok: false, reason: telegramWhy(e) }; }
    return social.addDest(uid, { chat: String(info.id), title: info.title || (info.username && '@' + info.username) || 'Telegram chat', type: info.type });
  }
  async function onUpdate(u) {
    if (u.message && u.message.from && !u.message.from.is_bot && inRankGroup(u.message.chat)) { tagFailed.delete(`${u.message.from.id}:${(store.rankGet(u.message.from.id) || {}).tag}`); await applyRankTag(u.message.from.id); }
    const cq = u.callback_query;
    if (cq && /^xp_[0-9a-z]+_[0-9a-f]{8}$/.test(cq.data || '')) {     // "My XP status" under a channel alert: answered as a pop-up for that person only
      const id = cq.data.slice(3);
      await bot.answerCallback(cq.id, xpStatusText(store.xpState(cq.from.id, id), alertStatus(store, svc, null, id))).catch((e) => log.warn('xp status reply failed:', e.message));
      return;
    }
    const m = u.message || {}, text = (m.text || '').trim(), chat = m.chat && m.chat.id;
    if (!chat || !text.startsWith('/')) return;
    const cmd = text.split(/\s+/)[0].split('@')[0].toLowerCase(), uid = (m.from && m.from.id) || chat;
    store.upsertUser(uid, (m.from && m.from.first_name) || '');
    const button = cfg.webappUrl ? { text: 'Open B-JEFF terminal', url: cfg.webappUrl } : null;
    if (cmd === '/start' || cmd === '/help') await bot.send(chat, HELP, button);
    else if (cmd === '/linktest' && link.enabled && cfg.webappUrl) await bot.send(chat, 'Deriv link test', { text: 'Open link test', url: `${cfg.webappUrl}/static/link-test.html` });   // a mini-app button, so the page gets the Telegram login data
    else if (cmd === '/ctradertest') {
      if (ctrader.enabled && cfg.webappUrl) await bot.send(chat, 'cTrader link test', { text: 'Open cTrader test', url: `${cfg.webappUrl}/static/ctrader-test.html` });
      else {                                                  // never silent: the chat gets a plain answer, the server log says exactly what is missing
        const missing = [!cfg.ctraderClientId && 'CTRADER_CLIENT_ID', !cfg.ctraderClientSecret && 'CTRADER_CLIENT_SECRET', !cfg.ctraderRedirect && 'CTRADER_REDIRECT (or WEBAPP_URL)',
          String(cfg.ctraderKey || '').length < 32 && 'CTRADER_LINK_KEY or DERIV_LINK_KEY (32+ characters)', !cfg.webappUrl && 'WEBAPP_URL'].filter(Boolean);
        log.warn('/ctradertest: cTrader linking is off. Missing:', missing.join(', ') || 'nothing found');
        await bot.send(chat, 'cTrader linking is not set up on this server yet.');
      }
    }
    else if (cmd === '/linkalerts') {                       // sent inside a group by one of its admins: send that person's copy messages here too
      if (m.chat.type !== 'group' && m.chat.type !== 'supergroup') await bot.send(chat, 'Send /linkalerts inside the group you want. For a channel, type its @username in the app: Copy trading, Profile, Notifications.');
      else {
        const r = await linkChat(uid, String(chat), true);
        await bot.send(chat, r.ok ? `Done. ${social.nameOf(uid)}'s copy trading messages will be sent here. Choose which ones in the app: Copy trading, Profile, Notifications.` : r.reason).catch(() => {});
      }
    }
    else if (cmd === '/alerts_on') await bot.send(chat, 'Private alerts are off until you pick them: open the app, go to Alerts, then Private, and switch on the alerts you want.', button);
    else if (cmd === '/alerts_off') { store.updateSettings(uid, { private_alerts: [] }); await bot.send(chat, 'All your private alerts are off. Switch them back on in the app: Alerts, then Private.'); }
  }

  // SMC_SYMBOLS: keep these symbols watched even with nobody on the chart (waits until the symbol codes are known).
  async function pinSmc() {
    for (let n = 0; n < 60 && !abort.signal.aborted; n++) {
      if (svc.symbols.some((s) => s.code)) break;
      await sleep(5000, abort.signal);
    }
    for (const sym of smc.pinned) for (const tf of smc.timeframes) { if (abort.signal.aborted) return; await smc.watch(sym, tf).catch(() => null); }
  }

  async function start(port = cfg.port) {
    await new Promise((r) => server.listen(port, '0.0.0.0', r));
    if (!background) return server.address().port;
    await restoreUsers();
    engine.start(); ctEngine.start(); guards.start(); stn.start();
    sharedSymbols().then((l) => l && log.info(`cTrader symbol list ready: ${l.length} symbols (shared, no linking needed)`));    // read once now, so the first person to open the list does not wait                           // after the backup is read, so open copies and trail guards are known
    keepAlive();
    tasks.push(feedLoop());
    if (smc && smc.pinned.size) tasks.push(pinSmc());
    if (bot) {
      if (cfg.webappUrl) bot.setMenuButton(cfg.webappUrl).catch((e) => log.warn('could not set the menu button:', e.message));
      if (cfg.pollCommands !== false) tasks.push(bot.poll(onUpdate, log));
      else log.info('POLL_COMMANDS=0: bot commands are off, alerts still post to your chats');
    } else log.warn('BOT_TOKEN is not set: the bot is off, only the web API runs');
    return server.address().port;
  }

  async function stop() {
    abort.abort();
    smc?.stop();
    engine.stop(); ctEngine.stop(); guards.stop(); stn.stop(); desk.shutdown();
    for (const r of sseClients) { try { r.end(); } catch { /* ignore */ } }
    bot?.stop();
    await backup?.flush();
    prices.close();                                                              // closes Deriv and cTrader price feeds
    await new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
    await Promise.race([Promise.allSettled(tasks), sleep(2000)]);
    store.close?.();
  }

  return { server, start, stop, svc, store, notify, checkPriceAlerts, checkSniperFlows, smc, prices, desk, stn };
}

// ------------------------------------------------------------ main
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const log = { info: (...a) => console.log(new Date().toISOString(), 'INFO', ...a), warn: (...a) => console.warn(new Date().toISOString(), 'WARN', ...a), error: (...a) => console.error(new Date().toISOString(), 'ERROR', ...a) };
  const cfg = loadConfig();
  const app = createApp({ cfg, log });
  app.start().then((p) => log.info(`SORK listening on ${p}`, cfg.webappUrl ? `(${cfg.webappUrl})` : ''));
  const bye = async () => { log.info('shutting down'); await app.stop(); process.exit(0); };
  process.on('SIGTERM', bye);
  process.on('SIGINT', bye);
}
