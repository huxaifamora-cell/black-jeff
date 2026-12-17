// Copy Ops (Barracks > Copy Ops): one question per screen. Every screen shows two to four things; the details sit one tap deeper.
// Uses api(), esc() and tg from app.js (called later, so load order does not matter). Everything user-written goes through esc().
// Screens: home, discover (+ filter), master page (+ terms, promised vs delivered, results, recent, reviews), follow in 2 steps (account, confirm; no starter kits, every rule starts off),
// my follows, rules per master (trade size, exits, extras, mode and account), account protection, live ops, Profile (accounts, symbols, roles, alerts, master page).
const CopyTab = (() => {
  let host = null, onExit = null, onDepth = null, me = null, stack = [], pollT = null, pending = null, msg = '', seq = 0, win = 'd30';
  const F = { q: '', sort: 'followers', days: 30, risk: '', style: '', fav: false, verified: false };      // Discover filters
  const IC = {
    mast: '<path d="M12 11v10M8 21h8"/><circle cx="12" cy="9" r="2"/><path d="M7.5 5.5a6.5 6.5 0 019 0M4.5 2.5a11 11 0 0115 0"/>',
    users: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20a6 6 0 0112 0M16 5.5a3 3 0 010 5.5M18 20a5 5 0 00-3-4.6"/>',
    stripes: '<path d="M5 8l7-5 7 5M5 14l7-5 7 5M5 20l7-5 7 5"/>',
    scope: '<circle cx="12" cy="12" r="7"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/>',
    pulse: '<path d="M3 12h4l2.5-6 4 12 2.5-6H21"/>', id: '<rect x="3" y="5" width="18" height="14"/><circle cx="9" cy="11" r="2.2"/><path d="M6 16a3.2 3.2 0 016 0M14 10h4M14 14h4"/>',
    flag: '<path d="M5 21V4M5 4h12l-2 4 2 4H5"/>', shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M8.5 12l2.5 2.5L16 9.5"/>',
    bell: '<path d="M6 9a6 6 0 0112 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 004 0"/>', link: '<path d="M10 14a4 4 0 005.6 0l3-3a4 4 0 00-5.6-5.6l-1 1M14 10a4 4 0 00-5.6 0l-3 3a4 4 0 005.6 5.6l1-1"/>',
    chev: '<path d="M9 5l7 7-7 7"/>', back: '<path d="M15 5l-7 7 7 7"/>', plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', warn: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>', star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/>', filter: '<path d="M4 5h16l-6 7v6l-4 2v-8z"/>', share: '<circle cx="6" cy="12" r="2.4"/><circle cx="17" cy="6" r="2.4"/><circle cx="17" cy="18" r="2.4"/><path d="M8.2 11l6.6-3.8M8.2 13l6.6 3.8"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>', lock: '<rect x="5" y="11" width="14" height="9"/><path d="M8 11V8a4 4 0 018 0v3"/>', bolt: '<path d="M13 2L5 14h6l-1 8 8-12h-6z"/>',
  };
  const ico = (k, c = '') => `<svg class="cs-i ${c}" viewBox="0 0 24 24" aria-hidden="true">${IC[k]}</svg>`;
  const STYLES = { scalping: 'Scalping', day: 'Day trading', swing: 'Swing', position: 'Position' };
  const SORTS = [['followers', 'Followers'], ['profit', 'Profit'], ['winrate', 'Win rate'], ['risk', 'Lowest risk'], ['rating', 'Rating'], ['new', 'Newest']];
  const SESS = [['sydney', 'Sydney'], ['tokyo', 'Tokyo'], ['london', 'London'], ['newyork', 'New York']];
  const DEF = { trailPips: 15, beAt: 10, partialPips: 20, closeAfterHours: 6, equityStopPct: 10, dailyLoss: 30, dailyProfit: 60, autoPauseDdPct: 15 };

  const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage may be blocked */ } }, del: (k) => { try { localStorage.removeItem(k); } catch { /* blocked */ } } };
  const money = (n) => (n >= 0 ? '+' : '') + Number(n).toFixed(2);
  const sec = (ms) => (ms === null || ms === undefined ? '' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
  const ctOnly = (arr) => (arr || []).filter((x) => x.platform !== 'deriv');      // Deriv Options is hidden: only cTrader masters, follows and trades are shown
  const fl = () => ctOnly(me.following);
  const folOf = (m) => fl().find((x) => x.master === m);
  const G = () => me.guard || {};
  const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  const stopPoll = () => { clearInterval(pollT); pollT = null; };
  const flash = (m) => { msg = m || ''; const el = document.getElementById('cmsg'); if (el) { el.textContent = msg; el.style.display = msg ? '' : 'none'; if (msg && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } };
  const askRisk = (text, yes) => (ls.get('cpyNoConfirm') === '1' ? yes() : ask(text, yes));       // the Settings switch "Confirm before auto-copy and live" can turn these safety prompts off
  const defMode = () => (ls.get('cpyDefMode') === 'manual' ? 'manual' : 'auto');       // defaults for a new follow (Settings > Trading preferences)
  const balHidden = () => ls.get('bj_stn_hidebal') === '1';       // the same switch as the Combat Station balance eye
  const ask = (text, yes) => tg && tg.showConfirm ? tg.showConfirm(text, (ok) => ok && yes()) : (confirm(text) && yes());
  const call = async (path, body) => { try { const r = await api(path, { method: 'POST', body: JSON.stringify(body || {}) }); flash(''); return r; } catch (e) { flash(e.message); return null; } };
  const loadMe = async () => { me = await api('/api/copy/me'); };
  const share = (url, name) => {
    if (!url) return flash('Sharing needs the app link to be set up by the owner.');
    const text = `Copy ${name} on Black Jeff`;
    if (tg && tg.openTelegramLink) tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`);
    else if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => flash('Link copied.'), () => flash(url));
    else flash(url);
  };

  // ---------------------------------------------------------------- small building blocks (strings)
  const P = (p) => esc(JSON.stringify(p || {}));
  const tile = (go, p, icon, title, desc, badge = '') => `<button class="cs-tile" data-go="${go}" data-p="${P(p)}"><span class="cs-ib"><span>${ico(icon)}</span></span><span class="cs-tx"><b>${title}</b><span>${desc}</span></span>${badge ? `<em class="cs-bdg">${badge}</em>` : ''}${ico('chev', 'cs-ch')}</button>`;
  // tagsOf: a menu as dog tags on chains (same look as the Copy Trading home). fn gets a tile() that makes one tag; each tag gets the next colour.
  const TGC = ['#8FD14F', '#E3C16A', '#6FA8DC', '#B28DDB', '#E39A5A', '#A3C46B', '#D98AAE', '#E8745A'];
  const tagsOf = (fn) => { let i = 0; const t = (go, p, icon, name, sub, badge = '') => `<button type="button" class="cs-tg" style="--c:${TGC[i++ % TGC.length]}" data-go="${go}" data-p="${P(p)}"><i class="cs-tg-hole"></i>${badge ? `<em class="cs-tg-bdg">${badge}</em>` : ''}<span class="cs-tg-in"><span class="cs-tg-ic">${ico(icon)}</span><b>${name}</b><small>${sub}</small></span></button>`; return `<div class="cs-tgs">${fn(t)}</div>`; };
  const row = (title, sub, ctl = '', o = {}) => `<div class="cs-r${o.go ? ' cs-go' : ''}"${o.go ? ` data-go="${o.go}" data-p="${P(o.p)}"` : ''}><span class="cs-tx"><b>${title}${o.star ? '<i class="cs-star">&#9733;</i>' : ''}</b>${sub ? `<span>${sub}</span>` : ''}</span>${ctl}${o.chev ? ico('chev', 'cs-ch') : ''}</div>`;
  const stp = (f, v, o = {}) => `<span class="cs-stp${o.dim ? ' dim' : ''}${o.big ? ' big' : ''}" data-f="${f}" data-step="${o.step ?? 1}" data-min="${o.min ?? 0}" data-max="${o.max ?? 1e6}" data-dp="${o.dp ?? 0}"><button type="button" data-d="-1" aria-label="Less">${ico('minus')}</button><input type="number" inputmode="decimal" step="any" value="${esc(String(v ?? 0))}" aria-label="${esc(o.label || f)}"><button type="button" data-d="1" aria-label="More">${ico('plus')}</button>${o.unit ? `<em>${o.unit}</em>` : ''}</span>`;
  const gated = (title, sub, key, on, inner, o = {}) => `<div class="cs-g${on ? '' : ' off'}"><div class="cs-r"><span class="cs-tx"><b>${title}${o.star ? '<i class="cs-star">&#9733;</i>' : ''}</b>${sub ? `<span>${sub}</span>` : ''}</span>${sw(key, on)}</div><div class="cs-gs">${inner}</div></div>`;
  const l2 = (label, inner) => `<div class="cs-l2"><span>${label}</span>${inner}</div>`;
  const sw = (f, on) => `<button type="button" class="cs-sw${on ? ' on' : ''}" role="switch" aria-checked="${on ? 'true' : 'false'}" data-f="${f}"></button>`;
  const opt = (f, v, title, desc, on, o = {}) => `<div class="cs-op${on ? ' on' : ''}${o.lk ? ' lk' : ''}" data-f="${f}" data-v="${v}"><i class="cs-rd"></i><span><b>${title}${o.star ? '<i class="cs-star">&#9733;</i>' : ''}</b><span>${desc}</span></span></div>`;
  const seg = (f, items, cur, o = {}) => `<div class="cs-seg${o.wrap ? ' wrap' : ''}" data-f="${f}">${items.map(([v, n, lk]) => `<div data-v="${esc(String(v))}" class="${String(cur) === String(v) ? 'on' : ''}${lk ? ' lk' : ''}">${n}</div>`).join('')}</div>`;
  const note = (t, kind = '') => `<div class="cs-note ${kind}">${ico(kind === 'ok' ? 'shield' : 'warn')}<span>${t}</span></div>`;
  const gauge = (fill, mark, l, m, r) => `<div class="cs-gg"><i style="width:${Math.max(0, Math.min(100, fill))}%"></i>${mark === null ? '' : `<u style="left:${Math.max(0, Math.min(100, mark))}%"></u>`}</div><div class="cs-gl"><span>${l}</span><span class="gold">${m}</span><span>${r}</span></div>`;
  const lab = (t) => `<p class="cs-lab">${t}</p>`;
  const btn = (label, o = {}) => `<button class="cs-btn${o.cls ? ' ' + o.cls : ''}"${o.id ? ` id="${o.id}"` : ''}${o.dis ? ' disabled' : ''}>${label}</button>`;
  const lnk = (label, id) => `<button class="cs-lnk" id="${id}">${label}</button>`;
  const meter = (n) => { const c = n <= 3 ? 'var(--up)' : n <= 6 ? 'var(--gold)' : 'var(--down)'; return `<span class="cs-meter">${Array.from({ length: 10 }, (_, i) => `<i style="background:${i < n ? c : '#27331c'}"></i>`).join('')}</span>`; };
  const avatar = (c = '') => `<span class="cs-av ${c}"><span>${ico('stripes')}</span></span>`;
  const riskOf = (r) => (r && r.score ? { n: r.score, level: r.level } : null);

  // ---------------------------------------------------------------- the screen frame, the router and the form widgets
  const S = {};
  const cur = () => stack[stack.length - 1];
  const sameTop = (name) => stack.length && cur().name === name;
  function go(name, params = {}, replace = false) { stopPoll(); if (replace && stack.length) stack[stack.length - 1] = { name, params }; else stack.push({ name, params }); msg = ''; window.scrollTo(0, 0); render(); }
  function back() { stopPoll(); msg = ''; if (stack.length > 1) { stack.pop(); window.scrollTo(0, 0); render(); } else if (onExit) { unbindBack(); onExit(); } }
  function popTo(name, params) {            // back to an earlier screen of the same kind (for example the rules of one master), or open it fresh
    const i = stack.map((s) => s.name).lastIndexOf(name);
    if (i >= 0) { stack.length = i + 1; window.scrollTo(0, 0); render(); } else go(name, params);
  }
  const backH = () => { if (host && host.isConnected) back(); };
  const bindBack = () => { if (tg && tg.BackButton) { tg.BackButton.offClick(backH); tg.BackButton.onClick(backH); tg.BackButton.show(); } };
  const unbindBack = () => { if (tg && tg.BackButton) { tg.BackButton.offClick(backH); tg.BackButton.hide(); } };

  function frame(o) {
    const right = o.right || (o.step ? `<span class="cs-step">${o.step}</span>` : '');
    return `<div class="cs"><div class="cs-top"><button class="cs-back" id="cback" aria-label="Back">${ico('back')}</button><span class="cs-sect">${o.sect || 'COPY TRADING'}</span><span class="cs-right">${right}</span></div>
      ${o.title ? `<h2 class="cs-t1">${o.title}</h2>` : ''}${o.sub ? `<p class="cs-t2">${o.sub}</p>` : ''}<p class="cs-msg" id="cmsg"${msg ? '' : ' style="display:none"'}>${esc(msg)}</p>
      <div class="cs-body" id="cbody">${o.body || ''}</div>${o.foot ? `<div class="cs-foot" id="cfoot">${o.foot}</div>` : ''}</div>`;
  }
  async function render() {
    if (!host || !host.isConnected) { unbindBack(); return; }
    const my = ++seq, s = cur(), def = S[s.name];
    if (onDepth) onDepth(stack.length);
    if (!def) return go('home', {}, true);
    try { if (!me) await loadMe(); } catch (e) { host.innerHTML = `<p class="down">${esc(e.message)}</p>`; return; }
    let data = null;
    if (def.load) { try { data = await def.load(s.params); } catch (e) { msg = e.message; data = null; } }
    if (my !== seq || !host.isConnected) return;
    const o = def.draw(s.params, data); if (!o) return;
    host.innerHTML = frame(o);
    bindBack(); wire(host);
    const bk = document.getElementById('cback'); if (bk) bk.onclick = back;
    if (o.wire) o.wire(host, s.params, data);
  }
  const refresh = async () => { try { await loadMe(); } catch { /* keep what we have */ } render(); };

  function wire(root) {
    root.querySelectorAll('[data-go]').forEach((el) => el.onclick = () => { let p = {}; try { p = JSON.parse(el.dataset.p || '{}'); } catch { /* none */ } go(el.dataset.go, p); });
    root.querySelectorAll('.cs-stp').forEach((s) => {
      const inp = s.querySelector('input'), st = num(s.dataset.step, 1), mn = num(s.dataset.min), mx = num(s.dataset.max, 1e6), dp = num(s.dataset.dp);
      s.onclick = (e) => e.stopPropagation();
      s.querySelectorAll('[data-d]').forEach((b) => b.onclick = (e) => {
        e.stopPropagation(); const v = num(inp.value); inp.value = Math.min(mx, Math.max(mn, Math.round((v + num(b.dataset.d) * st) * 10 ** dp) / 10 ** dp));
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      });
    });
    root.querySelectorAll('.cs-sw').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); const on = !b.classList.contains('on'); b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); const g = b.closest('.cs-g') || b.closest('.cs-r'); if (g) g.classList.toggle('off', !on); }));
    root.querySelectorAll('.cs-op').forEach((o) => o.onclick = () => { if (o.classList.contains('lk')) return; root.querySelectorAll(`.cs-op[data-f="${o.dataset.f}"]`).forEach((x) => x.classList.toggle('on', x === o)); });
    root.querySelectorAll('.cs-seg > [data-v]').forEach((o) => o.onclick = () => { if (o.classList.contains('lk')) return; o.parentNode.querySelectorAll('[data-v]').forEach((x) => x.classList.toggle('on', x === o)); o.parentNode.dispatchEvent(new Event('change', { bubbles: true })); });
    root.querySelectorAll('.cs-chip[data-ses]').forEach((c) => c.onclick = () => c.classList.toggle('on'));
  }
  function collect(root) {
    const o = {};
    root.querySelectorAll('[data-f]').forEach((el) => {
      const k = el.dataset.f;
      if (el.classList.contains('cs-stp')) o[k] = num(el.querySelector('input').value);
      else if (el.classList.contains('cs-sw')) o[k] = el.classList.contains('on');
      else if (el.classList.contains('cs-op')) { if (el.classList.contains('on')) o[k] = el.dataset.v; }
      else if (el.classList.contains('cs-seg')) { const on = el.querySelector('.on'); o[k] = on ? on.dataset.v : ''; }
      else if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') o[k] = el.value;
    });
    return o;
  }
  // Save into one follow (partial patch: the server merges risk fields), then come back to the rules of that master.
  const saveFollow = async (m, patch) => { const r = await call('/api/copy/settings', { master: m, ...patch }); if (!r) return false; await loadMe(); return true; };
  const saveGuard = async (g) => { const r = await call('/api/copy/guard', { guard: g }); if (!r) return false; await loadMe(); return true; };
  const saveRules = async (rules) => { const r = await call('/api/copy/rules', { rules }); if (!r) return false; await loadMe(); return true; };
  const mfields = (mm, over = {}) => ({ headline: mm ? mm.headline : '', bio: mm ? mm.bio : '', symbols: mm ? mm.symbols : '', style: mm ? mm.style : '', feed: mm ? mm.feed : 'demo', platform: 'ctrader', open: mm ? mm.open : true, approval: mm ? mm.approval : false, maxFollowers: mm ? mm.maxFollowers : 0, ...over });
  const setRole = async (role, active, extra) => { const r = await call('/api/copy/role', { role, active, ...extra }); if (!r) return false; await loadMe(); return true; };

  // ================================================================ screens
  // ---------------------------------------------------------------- home + discover
  S.home = { draw() {
    const nf = fl().length;
    const off = me.engine === 'live' ? '' : note(me.engine === 'demo' ? 'Copying is in demo-only mode: copies are placed on demo accounts only.' : 'Trade copying is not switched on yet. You can follow masters and choose your rules now, and nothing is traded for you.');
    const tg = (go, icon, name, sub, col, badge = '') => `<button type="button" class="cs-tg" style="--c:${col}" data-go="${go}" data-p="${P({})}"><i class="cs-tg-hole"></i>${badge ? `<em class="cs-tg-bdg">${badge}</em>` : ''}<span class="cs-tg-in"><span class="cs-tg-ic">${ico(icon)}</span><b>${name}</b><small>${sub}</small></span></button>`;      // one dog tag per section, the same metal as the Combat Station tags
    return { title: 'Copy Trading', sub: 'Follow a trader. Keep your own rules.',
      body: `<div class="cs-tgs">${tg('discover', 'scope', 'Discover', 'Find masters to follow', '#8FD14F')}${tg('portfolio', 'pulse', 'Portfolio', nf ? `Following ${nf}` : 'Copies and money', '#E3C16A', me.pendingOffers ? String(me.pendingOffers) : '')}${tg('me', 'id', 'Profile', 'Master and follower', '#6FA8DC')}${tg('settings', 'bolt', 'Settings', 'Account, trading, help', '#B28DDB')}${me.admin ? tg('admin', 'shield', 'Admin', 'Copy engine status', '#E39A5A') : ''}</div>` + off };
  } };

  function mcard(m) {
    const st = m.stats || {}, pos = (st.profit || 0) >= 0;
    const act = m.you ? '' : m.following ? `<button class="cs-btn ghost" data-go="hub" data-p="${P({ m: m.id })}">Rules ${ico('chev')}</button>`
      : m.requested ? '<button class="cs-btn ghost" disabled>Requested</button>' : !m.open ? '<button class="cs-btn" disabled>Closed to new followers</button>' : m.full ? '<button class="cs-btn" disabled>Follower limit reached</button>'
      : `<button class="cs-btn" data-fm="${m.id}">${ico('plus')}${m.approval ? 'Ask to follow' : 'Follow'}</button>`;
    const rib = m.you ? ['YOU', 'ro'] : m.following ? ['FOLLOWING', 'ro'] : [m.style ? STYLES[m.style] : 'MASTER', 'tr'];       // the ribbon: same strip as TRADING / DEMO on the Combat Station tags
    const meterBox = st.riskScore ? `${meter(st.riskScore)}<b>${st.riskScore}/10</b>` : '<em>not enough trades yet</em>';
    return `<div class="cs-dt" data-go="profile" data-p="${P({ id: m.id })}"><i class="cs-dt-hole"></i><div class="cs-dt-in">
      <span class="cs-dt-rb ${rib[1]}">${esc(String(rib[0]).toUpperCase())}</span>
      <div class="cs-dt-nm"><b>${esc(m.name)}${m.you ? ' <small>(you)</small>' : ''}${st.verified ? '<i class="cs-vf">&#10003;</i>' : ''}</b><span>${esc(m.headline || (m.style ? STYLES[m.style] : ''))}</span></div>
      <div class="cs-dt-grid"><div><small class="cs-dt-l">PROFIT &middot; ${F.days} DAYS</small>${st.trades ? `<div class="cs-big ${pos ? 'up' : 'down'}">${money(st.profit)}<small>USD</small></div>` : '<div class="cs-big mut">No trades</div>'}</div>
        <div><small class="cs-dt-l">RISK</small><div class="cs-rk">${meterBox}</div></div></div>${act}</div></div>`;
  }
  S.discover = {
    load: () => api('/api/copy/masters?' + new URLSearchParams({ q: F.q, sort: F.sort, days: F.days, risk: F.risk, style: F.style, fav: F.fav ? '1' : '0', verified: F.verified ? '1' : '0' })),
    draw(p, list) {
      const masters = ctOnly(list ? list.masters : []), nfil = [F.risk, F.style, F.fav, F.verified].filter(Boolean).length;
      return { sect: 'COPY TRADING · FIND', title: 'Discover masters', sub: `Sorted by ${SORTS.find((x) => x[0] === F.sort)[1].toLowerCase()}`,
        body: `<div class="cs-search"><span class="cs-sq">${ico('search')}<input id="cq" type="search" placeholder="Search a master" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(F.q)}"></span><button class="cs-fb" data-go="filter" aria-label="Filters">${ico('filter')}${nfil ? `<b>${nfil}</b>` : ''}</button></div>`
          + (masters.length ? masters.map(mcard).join('') + (list.next ? '<p class="cs-hint">Showing the first 25. Search to narrow it down.</p>' : '') : '<p class="cs-empty">No masters match. Change the search or the filters.</p>'),
        wire(root) {
          const inp = root.querySelector('#cq'); inp.onkeydown = (e) => { if (e.key === 'Enter') { F.q = inp.value; render(); } }; inp.onsearch = () => { F.q = inp.value; render(); };
          root.querySelectorAll('[data-fm]').forEach((b) => b.onclick = (e) => { e.stopPropagation(); go('facct', { m: Number(b.dataset.fm) }); });
          root.querySelectorAll('.cs-mc button[data-go], .cs-dt button[data-go]').forEach((b) => b.addEventListener('click', (e) => e.stopPropagation()));
        } };
    } };
  S.filter = { draw() {
    return { sect: 'COPY TRADING · FILTER', title: 'Filter', sub: 'Narrow the list.',
      body: lab('Sort by') + seg('sort', SORTS, F.sort, { wrap: true }) + lab('Period') + seg('days', [[7, '7 days'], [30, '30 days'], [90, '90 days']], F.days, { wrap: true })
        + lab('Risk') + seg('risk', [['', 'Any'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], F.risk, { wrap: true }) + lab('Style') + seg('style', [['', 'Any'], ...Object.entries(STYLES)], F.style, { wrap: true })
        + row('Verified only', 'Every trade recorded by the app', sw('verified', F.verified)) + row('Favourites only', 'Masters you added to favourites', sw('fav', F.fav)),
      foot: btn('Show results', { id: 'fapply' }) + lnk('Reset', 'freset'),
      wire(root) {
        root.querySelector('#fapply').onclick = () => { const v = collect(root); Object.assign(F, { sort: v.sort || 'followers', days: num(v.days, 30), risk: v.risk || '', style: v.style || '', verified: !!v.verified, fav: !!v.fav }); win = 'd' + F.days; back(); };
        root.querySelector('#freset').onclick = () => { Object.assign(F, { sort: 'followers', days: 30, risk: '', style: '', verified: false, fav: false }); back(); };
      } };
  } };

  // ---------------------------------------------------------------- a master's page and its details
  const WINS = [['d7', '7 days'], ['d30', '30 days'], ['d90', '90 days'], ['all', 'All time']];
  const loadProf = (p) => api('/api/copy/master?id=' + p.id);
  const gone = { title: 'Master', body: '<p class="cs-empty">This page is not available.</p>' };
  function curve(pts, h = 70) {
    if (!pts || pts.length < 2) return '<p class="cs-hint">The curve appears after a few closed trades.</p>';
    const W = 320, vs = pts.map((p) => p.v), lo = Math.min(0, ...vs), hi = Math.max(0, ...vs), span = hi - lo || 1, y = (v) => (h - 6 - ((v - lo) / span) * (h - 12)).toFixed(1);
    const line = pts.map((p, i) => `${((i / (pts.length - 1)) * W).toFixed(1)},${y(p.v)}`).join(' '), up = vs[vs.length - 1] >= 0, col = up ? 'var(--up)' : 'var(--down)';
    return `<svg viewBox="0 0 ${W} ${h}" style="width:100%;height:${h}px" role="img" aria-label="Equity curve"><line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="var(--edge)" stroke-dasharray="3 3"/><polyline points="${line}" fill="none" stroke="${col}" stroke-width="2.5" stroke-linejoin="round"/></svg>`;
  }
  const followFoot = (d) => d.you ? '' : d.following ? btn(`Rules ${ico('chev')}`, { id: 'frules' }) + lnk(d.paused ? 'Resume copying' : 'Pause copying', 'fpause')
    : d.requested ? btn('Requested (cancel)', { id: 'funf', cls: 'ghost' }) : !d.open ? btn('Closed to new followers', { dis: 1 }) : d.full ? btn('Follower limit reached', { dis: 1 })
    : btn(`${ico('plus')}${d.approval ? 'Ask to follow' : 'Follow'}`, { id: 'ffollow' });
  function wireFollowFoot(root, d) {
    const q = (id) => root.querySelector('#' + id);
    if (q('ffollow')) q('ffollow').onclick = () => go('facct', { m: d.id });
    if (q('frules')) q('frules').onclick = () => go('hub', { m: d.id });
    if (q('fpause')) q('fpause').onclick = async () => { if (await call('/api/copy/pause', { master: d.id, paused: !d.paused })) refresh(); };
    if (q('funf')) q('funf').onclick = () => ask('Cancel your request?', async () => { if (await call('/api/copy/unfollow', { master: d.id })) refresh(); });
  }
  S.profile = { load: loadProf, draw(p, d) {
    if (!d) return gone;
    const st = d.stats ? d.stats[win] : null, i = d.info || {}, r = riskOf(d.risk), ru = d.rules || {};
    const hasTerms = ru.requireSl !== 'off' || ru.minBalance || ru.recLeverage || ru.sharingPaused || ru.passOn, hasPromise = ru.declaredDdPct || ru.maxOpen || ru.maxLot || ru.autoPauseDdPct;
    const pos = st && st.profit >= 0;
    return { sect: 'COPY TRADING · MASTER', title: '',
      right: `<button class="cs-ico${d.fav ? ' on' : ''}" id="pstar" aria-label="Favourite">${ico('star')}</button><button class="cs-ico" id="pshare" aria-label="Share">${ico('share')}</button>`,
      body: `<div class="cs-hero"><div class="cs-plate">${avatar('lg')}<span><b>${esc(d.name)}</b><small>${i.verified ? '<i class="up">&#10003; VERIFIED</i> &nbsp;' : ''}${esc(((d.style ? STYLES[d.style] : '') + ' ' + symShort(d.symbols)).trim().toUpperCase())}</small></span></div></div>
        ${d.headline ? `<p class="cs-sum">${esc(d.headline)}</p>` : ''}
        ${st && st.trades ? `<div class="cs-big ${pos ? 'up' : 'down'}">${money(st.profit)}<small>USD &middot; ${WINS.find((w) => w[0] === win)[1]}</small></div>${curve((d.curves || {})[win])}` : '<div class="cs-big mut">No trades<small>in this period</small></div>'}
        <div class="cs-rk"><span>RISK</span>${r ? `${meter(r.n)}<b class="${r.level === 'high' ? 'down' : r.level === 'low' ? 'up' : ''}">${r.n}/10 ${esc(r.level.toUpperCase())}</b>` : '<em>not enough closed trades</em>'}</div>
        ${symParse(d.symbols).length ? row('Instruments he trades', esc(symShort(d.symbols, 4).toUpperCase()), `<b class="cs-val up">${symParse(d.symbols).length}</b>`, { go: 'p-symbols', p: { id: d.id }, chev: true }) : ''}
        ${row('Terms to follow', hasTerms ? 'Min balance, leverage, stop loss' : 'None set', '', { go: 'terms', p: { id: d.id }, chev: true })}
        ${hasPromise ? row('Promised vs delivered', 'Does he keep his word?', '', { go: 'promised', p: { id: d.id }, chev: true }) : ''}
        ${row('Results', 'Win rate, best, worst, recent trades', '', { go: 'results', p: { id: d.id }, chev: true })}
        ${row('Reviews', d.rating !== null && d.rating !== undefined ? `&#9733; ${Number(d.rating).toFixed(1)} from ${d.reviews}` : 'No reviews yet', '', { go: 'reviews', p: { id: d.id }, chev: true })}`,
      foot: followFoot(d),
      wire(root) {
        wireFollowFoot(root, d);
        root.querySelector('#pstar').onclick = async () => { if (await call('/api/copy/fav', { master: d.id, on: !d.fav })) render(); };
        root.querySelector('#pshare').onclick = () => share(d.shareUrl, d.name);
      } };
  } };
  S['p-symbols'] = { load: loadProf, draw(p, d) {
    if (!d) return gone;
    const list = symParse(d.symbols).sort(nat);
    return { sect: 'COPY TRADING · MASTER', title: 'Instruments he trades', sub: `${esc(d.name)} lists ${list.length}.`,
      body: list.length ? `<div class="cs-chips">${list.map((x) => `<span class="cs-chip on">${esc(x)}</span>`).join('')}</div>` : '<p class="cs-empty">He has not listed any symbols.</p>' };
  } };
  S.terms = { load: loadProf, draw(p, d) {
    if (!d) return gone; const ru = d.rules || {};
    const warn = ru.minBalance && me.balance && me.balance < ru.minBalance ? note(`Your balance is ${Math.round(me.balance)}. You can follow, but this master suggests at least ${ru.minBalance}.`) : '';
    return { sect: 'COPY TRADING · MASTER', title: 'Terms to follow', sub: `${esc(d.name)} asks for:`,
      body: (ru.sharingPaused ? note(`Sharing is paused${ru.sharingWhy ? ': ' + esc(ru.sharingWhy) : ''}. New trades are not copied until they resume.`) : '')
        + row('Min balance', ru.minBalance ? 'Smaller accounts are not suited' : 'Not set', `<b class="cs-val gold">${ru.minBalance || '-'}</b>`) + row('Leverage', 'Recommended', `<b class="cs-val gold">${ru.recLeverage ? '1:' + ru.recLeverage : '-'}</b>`)
        + row('Stop loss', ru.requireSl === 'block' ? 'Trades without one are not shared' : ru.requireSl === 'flag' ? 'Trades without one are flagged' : 'Not required', `<b class="cs-val ${ru.requireSl === 'off' ? 'mut' : 'up'}">${ru.requireSl === 'block' ? 'ALWAYS' : ru.requireSl === 'flag' ? 'FLAGGED' : 'OFF'}</b>`)
        + (ru.passOn ? row('Re-share copied trades', 'Also shares trades he copies from other masters', '<b class="cs-val gold">YES</b>') : '') + warn,
      foot: btn('Got it', { id: 'cdone' }), wire(root) { root.querySelector('#cdone').onclick = back; } };
  } };
  S.promised = { load: loadProf, draw(p, d) {
    if (!d) return gone; const ru = d.rules || {}, r = d.risk || {}, real = r.score ? r.drawdownPct : null;
    const dd = ru.declaredDdPct ? `<p class="cs-sub">Drawdown</p>${real === null ? `<p class="cs-hint">Promised up to ${ru.declaredDdPct}%. Not enough closed trades to say yet.</p>` : gauge((real / (Math.max(real, ru.declaredDdPct) * 1.25)) * 100, (ru.declaredDdPct / (Math.max(real, ru.declaredDdPct) * 1.25)) * 100, `so far ${real}%`, `promised ${ru.declaredDdPct}%`, real <= ru.declaredDdPct ? '<span class="up">&#10003; inside</span>' : '<span class="down">over it</span>')}` : '';
    return { sect: 'COPY TRADING · MASTER', title: 'Promised vs delivered', sub: `What ${esc(d.name)} promised.`,
      body: dd + (ru.maxOpen ? row('Open trades at once', 'Promised limit', `<b class="cs-val gold">${ru.maxOpen}</b>`) : '') + (ru.maxLot ? row('Biggest lot', 'Promised limit', `<b class="cs-val gold">${ru.maxLot}</b>`) : '')
        + (ru.autoPauseDdPct ? row('Auto-pause', `Stops sharing if the balance falls ${ru.autoPauseDdPct}% from its peak`, '') : ''),
      foot: btn('Back', { id: 'cdone', cls: 'ghost' }), wire(root) { root.querySelector('#cdone').onclick = back; } };
  } };
  S.results = { load: loadProf, draw(p, d) {
    if (!d) return gone; const st = d.stats ? d.stats[win] : null, pos = st && st.profit >= 0;
    const tile4 = (l, v, c = '') => `<div><small>${l}</small><b class="${c}">${v}</b></div>`;
    return { sect: 'COPY TRADING · MASTER', title: 'Results', sub: esc(d.name),
      body: seg('win', WINS, win) + (st && st.trades ? `<div class="cs-big ${pos ? 'up' : 'down'}">${money(st.profit)}<small>USD from ${st.trades} trade${st.trades === 1 ? '' : 's'}</small></div>${curve((d.curves || {})[win])}
        <div class="cs-sg">${tile4('Win rate', st.winRate + '%')}${tile4('Avg win / loss', `<span class="up">${st.avgWin === null ? '-' : money(st.avgWin)}</span> / <span class="down">${st.avgLoss === null ? '-' : money(st.avgLoss)}</span>`)}${tile4('Best / worst', `<span class="up">${money(st.best)}</span> / <span class="down">${money(st.worst)}</span>`)}${tile4('Dip / losing run', `${st.maxDrawdown.toFixed(2)} / ${st.losingStreak}`)}</div>` : '<p class="cs-empty">No closed trades in this period yet.</p>')
        + row('Recent trades', 'With the master\'s notes', '', { go: 'recent', p: { id: d.id }, chev: true }),
      wire(root) { root.querySelector('.cs-seg[data-f="win"]').addEventListener('change', (e) => { const on = e.target.querySelector('.on'); if (on) { win = on.dataset.v; render(); } }); } };
  } };
  S.recent = { load: loadProf, draw(p, d) {
    if (!d) return gone;
    return { sect: 'COPY TRADING · MASTER', title: 'Recent trades', sub: esc(d.name),
      body: (d.recent || []).length ? d.recent.map((t) => row(`${esc(t.side)} ${esc(t.symbol)}${t.noSl ? ' <small class="down">no stop</small>' : ''}`, `${t.copies} cop${t.copies === 1 ? 'y' : 'ies'}${t.note ? ` &middot; <i>&ldquo;${esc(t.note)}&rdquo;</i>` : ''}`, t.open ? '<b class="cs-val mut">open</b>' : t.profit === null ? '' : `<b class="cs-val ${t.profit >= 0 ? 'up' : 'down'}">${money(t.profit)}</b>`)).join('') : '<p class="cs-empty">No trades recorded yet.</p>' };
  } };
  S.reviews = { load: loadProf, draw(p, d) {
    if (!d) return gone; const mine = d.myReview ? d.myReview.stars : 0;
    return { sect: 'COPY TRADING · MASTER', title: 'Reviews', sub: d.rating !== null && d.rating !== undefined ? `&#9733; ${Number(d.rating).toFixed(1)} from ${d.reviews}` : 'No reviews yet',
      body: (d.reviewList || []).slice(0, 6).map((v) => row(`&#9733; ${v.stars} ${esc(v.name)}`, v.text ? esc(v.text) : '')).join('')
        + (d.canReview ? `${lab('Your review')}${seg('stars', [1, 2, 3, 4, 5].map((n) => [n, n + '&#9733;']), mine)}<input class="cs-in" data-f="text" maxlength="200" placeholder="Say how it went (optional)" value="${esc(d.myReview ? d.myReview.text : '')}">` : '<p class="cs-hint">You can review a master after one of your copies of them has closed.</p>'),
      foot: d.canReview ? btn('Save my review', { id: 'rsave' }) : '',
      wire(root) { const b = root.querySelector('#rsave'); if (b) b.onclick = async () => { const v = collect(root); if (!num(v.stars)) return flash('Pick 1 to 5 stars.'); if (await call('/api/copy/review', { master: d.id, stars: num(v.stars), text: v.text || '' })) { msg = 'Thanks, your review is saved.'; render(); } }; } };
  } };

  // ---------------------------------------------------------------- following a master in three steps
  function loadProfM(p) { return api('/api/copy/master?id=' + p.m); }
  const liveState = () => { const dm = me.demoFirst || { need: 0, done: 0, exempt: false }, locked = !dm.exempt && dm.need > dm.done; return { dm, locked, ok: me.engine === 'live' && !locked }; };
  S.facct = { draw(p) {
    const { dm, locked, ok } = liveState();
    return { sect: 'FOLLOW', title: 'Demo or live?', sub: 'Practise first. It costs nothing. Every rule starts off; you set them yourself later.', step: '1/2',
      body: opt('account', 'demo', 'Demo', 'Virtual money, real market', true) + opt('account', 'live', 'Live', locked ? `Real money. Unlocks after ${dm.need} demo copies` : me.engine === 'live' ? 'Real money' : 'Live copying is not switched on yet', false, { lk: !ok })
        + (locked ? gauge((Math.min(dm.done, dm.need) / dm.need) * 100, null, 'Demo copies', '', `${Math.min(dm.done, dm.need)} / ${dm.need}`) : ''),
      foot: btn(`Next ${ico('chev')}`, { id: 'fnext' }), wire(root) { root.querySelector('#fnext').onclick = () => go('fconfirm', { m: p.m, account: collect(root).account || 'demo' }); } };
  } };
  S.fconfirm = { load: loadProfM, draw(p, d) {
    if (!d) return gone;
    return { sect: 'FOLLOW', title: 'Confirm follow', sub: 'Check and go.', step: '2/2',
      body: `<div class="cs-sumr"><span>Master</span><b>${esc(d.name)}</b></div><div class="cs-sumr"><span>Rules</span><b>All off (you set them)</b></div><div class="cs-sumr"><span>Account</span><b>${p.account === 'live' ? 'Live' : 'Demo'}</b></div><div class="cs-sumr"><span>Mode</span><b>${canAuto() && defMode() === 'auto' ? 'Auto-copy' : 'Manual copy'}</b></div>`
        + (canAuto() ? '' : '<p class="cs-hint">Link cTrader with the trading permission to use auto-copy. Until then each trade is offered to you to copy by hand.</p><div class="row"><button type="button" class="btn sm" data-ctlink>LINK CTRADER</button></div>')
        + (d.approval ? '<p class="cs-hint">This master approves each follower. You will get a message when they answer.</p>' : ''),
      foot: btn(`${ico('check')}${d.approval ? 'Ask to follow' : 'Start following'}`, { id: 'fgo' }) + lnk('Change something', 'fchange'),
      wire(root) { root.querySelector('#fchange').onclick = back; root.querySelector('#fgo').onclick = (e) => { e.target.disabled = true; startFollow(p.m, p.account); }; } };
  } };
  const canAuto = () => !!(me && me.ctLinked && me.ctScope === 'trading');
  async function applyFollow(m, account) {
    const patch = { account: account === 'live' ? 'live' : 'demo', mode: canAuto() && defMode() === 'auto' ? 'auto' : 'manual' };      // automatic by default (your Settings default), manual until cTrader is linked with the trading permission
    await call('/api/copy/settings', { master: m, ...patch });      // no risk rules are filled in: every rule stays off until the person sets it
  }
  async function startFollow(m, account) {
    if (!me.follower && !(await setRole('follower', true))) return render();
    const r = await call('/api/copy/follow', { master: m }); if (!r) return render();
    if (r.pending) { ls.set('cpyKit' + m, JSON.stringify({ account })); msg = 'Request sent. You will get a message when they answer.'; }
    else { await applyFollow(m, account); msg = 'You are following. Copies start on your demo account unless you chose live.'; }
    await loadMe(); stack = [{ name: 'home', params: {} }, { name: 'portfolio', params: {} }, { name: 'follows', params: {} }]; render();
  }
  async function applyPendingKits() {        // a follow request that was approved since: give it the account chosen at the time
    for (const f of fl()) { const k = ls.get('cpyKit' + f.master); if (!k) continue; ls.del('cpyKit' + f.master); try { const v = JSON.parse(k); await applyFollow(f.master, v.account); await loadMe(); } catch { /* skip */ } }
    return null;
  }

  // ---------------------------------------------------------------- my follows and the rules of one master
  S.follows = { load: applyPendingKits, draw() {
    const f = fl();
    const card = (x) => `<div class="cs-dt"><i class="cs-dt-hole"></i><div class="cs-dt-in">
      <span class="cs-dt-rb ${x.paused ? 'ro' : 'tr'}">${x.paused ? 'PAUSED' : 'COPYING'}</span>
      <div class="cs-dt-nm" data-go="profile" data-p="${P({ id: x.master })}" style="cursor:pointer"><b>${esc(x.name)}</b><span>${x.copied ? `${x.copied} closed ${x.copied === 1 ? 'copy' : 'copies'}` : 'No closed copies yet'}</span></div>
      <div class="cs-dt-grid"><div><small class="cs-dt-l">NET PROFIT</small>${x.copied ? `<div class="cs-big ${x.net >= 0 ? 'up' : 'down'}">${money(x.net)}<small>USD</small></div>` : '<div class="cs-big mut">-</div>'}</div>
        <span class="cs-pw"><button type="button" class="cs-sw${x.paused ? '' : ' on'}" role="switch" aria-label="Copying ${esc(x.name)}" data-pm="${x.master}"></button><small>${x.paused ? 'PAUSED' : 'COPYING'}</small></span></div>
      <div class="cs-chips" role="group" aria-label="Copy mode"><button type="button" class="cs-chip${x.mode === 'auto' ? '' : ' on'}" data-md="manual" data-m="${x.master}" aria-pressed="${x.mode === 'auto' ? 'false' : 'true'}">Manual copy</button><button type="button" class="cs-chip${x.mode === 'auto' ? ' on' : ''}" data-md="auto" data-m="${x.master}" aria-pressed="${x.mode === 'auto' ? 'true' : 'false'}">Auto-copy</button></div>
      <button class="cs-btn ghost" data-go="hub" data-p="${P({ m: x.master })}">Rules ${ico('chev')}</button></div></div>`;
    const allBar = f.length > 1 ? `<p class="cs-lab">All masters</p><div class="cs-chips"><button type="button" class="cs-chip${f.every((x) => x.mode !== 'auto') ? ' on' : ''}" data-mall="manual">All: Manual copy</button><button type="button" class="cs-chip${f.every((x) => x.mode === 'auto') ? ' on' : ''}" data-mall="auto">All: Auto-copy</button></div>` : '';
    return { sect: 'COPY TRADING · FOLLOWING', title: 'Masters I copy', sub: f.length ? 'Switch between manual copy and auto-copy any time. Tap Rules for the rest.' : 'Nobody yet.',
      body: f.length ? allBar + f.map(card).join('') : `<p class="cs-empty">You are not following anyone yet.</p>${btn('Discover masters', { id: 'ffind' })}`,
      foot: f.length ? btn(f.every((x) => x.paused) ? 'Resume all' : 'Pause all', { id: 'fpall', cls: 'ghost' }) : '',
      wire(root) {
        const find = root.querySelector('#ffind'); if (find) find.onclick = () => go('discover');
        root.querySelectorAll('[data-pm]').forEach((b) => b.addEventListener('click', async () => { const on = b.classList.contains('on'); if (await call('/api/copy/pause', { master: Number(b.dataset.pm), paused: !on })) refresh(); else render(); }));
        // Manual or automatic, switched right here (the same setting as Rules > Copy mode). Going automatic asks first, because trades are then placed without a tap.
        const setMode = async (ms, mode) => { let ok = true; for (const m of ms) if (!(await saveFollow(m, { mode }))) ok = false; if (ok) msg = mode === 'auto' ? 'Auto-copy is on.' : 'Back to manual copy.'; render(); };
        root.querySelectorAll('[data-md]').forEach((b) => b.addEventListener('click', () => {
          const m = Number(b.dataset.m), mode = b.dataset.md, cur = f.find((x) => x.master === m);
          if (!cur || cur.mode === mode) return;
          if (mode === 'auto') return askRisk(`Auto-copy places ${cur.name}'s trades on your account without asking. Continue?`, () => setMode([m], 'auto'));
          setMode([m], 'manual');
        }));
        root.querySelectorAll('[data-mall]').forEach((b) => b.addEventListener('click', () => {
          const mode = b.dataset.mall, todo = f.filter((x) => (x.mode === 'auto') !== (mode === 'auto')).map((x) => x.master);
          if (!todo.length) return;
          if (mode === 'auto') return askRisk('Auto-copy places every master\'s trades on your account without asking. Continue?', () => setMode(todo, 'auto'));
          setMode(todo, 'manual');
        }));
        const pa = root.querySelector('#fpall'); if (pa) pa.onclick = async () => { if (await call('/api/copy/pause', { paused: !f.every((x) => x.paused) })) refresh(); };
      } };
  } };
  const sizeSum = (f) => { const r = f.risk || {}, n = Object.keys(r.fixedLots || {}).length;
    const base = r.riskPct > 0 ? `Risk ${r.riskPct}% per trade` : n ? `Fixed lot, ${n} symbol${n === 1 ? '' : 's'}` : f.sizing === 'multiple' ? `Master size x ${f.scale}` : `Match my balance${f.scale !== 1 ? ' x ' + f.scale : ''}`;
    return base + (r.maxLot ? `, max ${r.maxLot} lot` : ''); };
  const exitSum = (f) => { const r = f.risk || {}, a = []; if (r.ownSl && r.ownSl.mode !== 'off') a.push('own stop'); if (r.trailPips) a.push(`trail ${r.trailPips}p`); if (r.beAt) a.push(`break-even +${r.beAt}p`); if (r.partialPips) a.push(`partial ${r.partialPct}%`); if (r.closeAfterHours) a.push(`${r.closeAfterHours}h limit`); return a.join(', ') || 'Nothing switched on'; };
  const guardSum = (g) => { const a = []; if (g.equityStopPct) a.push(`equity stop ${g.equityStopPct}%`); if (g.maxSlipPips) a.push(`slip ${g.maxSlipPips}p`); if (g.minMarginLevel) a.push(`margin ${g.minMarginLevel}%`); if (g.dailyLoss) a.push(`daily loss ${g.dailyLoss}`); if ((g.sessions || []).length) a.push('sessions'); return a.join(', ') || 'Nothing switched on'; };
  S.hub = { draw(p) {
    const f = folOf(p.m); if (!f) return { title: 'Rules', body: '<p class="cs-empty">You are not following this master.</p>' };
    return { sect: 'COPY TRADING · RULES', title: 'Rules', sub: esc(f.name),
      body: tile('s-method', { m: p.m }, 'scope', 'Trade size', esc(sizeSum(f))) + tile('x-list', { m: p.m }, 'flag', 'Exits', esc(exitSum(f))) + tile('p-list', { m: p.m }, 'shield', 'Protection', esc(guardSum(G())))
        + tile('mode', { m: p.m }, 'id', 'Copy mode', `${f.mode === 'auto' ? 'Auto-copy' : 'Manual copy'}, ${f.account === 'live' ? 'Live' : 'Demo'}`) + tile('e-list', { m: p.m }, 'bolt', 'More options', 'Symbols, reverse, limits'),
      foot: btn('Unfollow', { id: 'funf', cls: 'ghost' }),
      wire(root) { root.querySelector('#funf').onclick = () => ask('Unfollow this master?', async () => { if (await call('/api/copy/unfollow', { master: p.m })) { await loadMe(); stack = [{ name: 'home', params: {} }, { name: 'portfolio', params: {} }, { name: 'follows', params: {} }]; render(); } }); } };
  } };
  S.mode = { draw(p) {
    const f = folOf(p.m); if (!f) return gone; const { locked, ok, dm } = liveState();
    return { sect: 'RULES · MODE', title: 'Copy mode', sub: esc(f.name),
      body: lab('Mode') + seg('mode', [['manual', 'Manual copy'], ['auto', 'Auto-copy']], f.mode) + '<p class="cs-hint">Manual copy: you get each trade and choose whether to copy it. Auto-copy: copied by itself, needs cTrader linked with the trading permission.</p>'
        + lab('Account') + seg('account', [['demo', 'Demo'], ['live', 'Live', !ok]], f.account) + `<p class="cs-hint">${locked ? `Live unlocks after ${dm.need} closed copies on demo (you have ${dm.done}).` : me.engine === 'live' ? `This master shares ${esc(f.feed || 'demo')} trades.` : 'Live copying is not switched on yet, so copies go to your demo account.'}</p>`,
      foot: btn('Save', { id: 'msave' }),
      wire(root) { root.querySelector('#msave').onclick = () => { const v = collect(root), go2 = async () => { if (await saveFollow(p.m, { mode: v.mode, account: v.account })) popTo('hub', { m: p.m }); };
        if (v.mode === 'auto' && f.mode !== 'auto') return askRisk('Auto-copy places this master\'s trades on your account without asking. Continue?', () => v.account === 'live' && f.account !== 'live' ? askRisk('Live uses real money. Switch this follow to your live account?', go2) : go2());
        if (v.account === 'live' && f.account !== 'live') return askRisk('Live uses real money. Switch this follow to your live account?', go2); go2(); }; } };
  } };
  S['e-list'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone;
    return { sect: 'RULES · MORE OPTIONS', title: 'More options', sub: esc(f.name),
      body: row('Symbols for this master', f.symbolMode === 'all' ? 'All symbols' : `${f.symbolMode === 'only' ? 'Only' : 'Skip'}: ${esc((f.symbols || []).join(', ') || 'none listed')}`, '', { go: 'e-symbols', p: { m: p.m }, chev: true })
        + row('Limits', `Open ${f.maxOpen}${f.skipAbove ? `, skip above ${f.skipAbove}` : ''}${f.stopTotal ? `, stop at -${f.stopTotal}` : ''}`, '', { go: 'e-limits', p: { m: p.m }, chev: true })
        + row('Reverse copy', f.reverse ? 'You take the OPPOSITE side of every trade' : 'Off: same side as the master', sw('rev', f.reverse)),
      wire(root) { const b = root.querySelector('[data-f="rev"]'); b.addEventListener('click', () => { const on = b.classList.contains('on'), done = async () => { if (await saveFollow(p.m, { reverse: on })) render(); else render(); };
        if (on) ask('Reverse copy takes the OPPOSITE side of every trade this master makes. If they win you lose, and the other way round. Turn it on?', done); else done(); }); } };
  } };
  // Symbol chips: the symbols this master traded lately plus the ones he lists on his page, as tappable chips (used by Symbols for this master and Lot per symbol).
  const symShort = (v, n = 6) => { const l = symParse(v); return l.length > n ? l.slice(0, n).join(' ') + ` +${l.length - n} more` : l.join(' '); };      // a master's page shows the first few symbols, not all of them
  const SYMMAX = 2000;       // keep in step with LIMITS.symbols in server/copysocial.js
  const symNorm = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9_.]/g, '');
  const symParse = (v) => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/)).map(symNorm).filter((x) => x.length >= 2 && x.length <= 15))];
  const nat = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;       // A to Z, and 2 before 10 (US30 before US500, Volatility 10 before Volatility 100)
  const symChip = (s, on) => `<button type="button" class="cs-chip${on ? ' on' : ''}" data-chip="${esc(s)}" aria-pressed="${on ? 'true' : 'false'}">${esc(s)}</button>`;
  const symBox = (d, chosen) => {           // d = the master's page data (may be missing if it did not load); chosen = symbols already switched on
    const list = symParse([...((d && d.recent) || []).map((t) => t.symbol), ...symParse(d && d.symbols), ...chosen]);      // recent trades first, then his page, then anything already on
    return `<div class="cs-chips" data-symchips>${list.map((s) => symChip(s, chosen.includes(s))).join('')}</div><p class="cs-hint">Tap a symbol to switch it on or off. These are what he traded lately and what he lists on his page. Use the box for anything else.</p>`;
  };
  const symSync = (box, chosen) => {        // make the chips match the chosen list (a symbol typed in the box gets its own chip)
    chosen.forEach((s) => { if (!box.querySelector(`[data-chip="${s}"]`)) box.insertAdjacentHTML('beforeend', symChip(s, true)); });
    box.querySelectorAll('[data-chip]').forEach((c) => { const on = chosen.includes(c.dataset.chip); c.classList.toggle('on', on); c.setAttribute('aria-pressed', on ? 'true' : 'false'); });
  };
  S['e-symbols'] = { load: loadProfM, draw(p, d) {
    const f = folOf(p.m); if (!f) return gone;
    return { sect: 'RULES · MORE OPTIONS', title: 'Symbols for this master', sub: 'All, only some, or all but some.',
      body: seg('symbolMode', [['all', 'All'], ['only', 'Only these'], ['skip', 'Skip these']], f.symbolMode) + symBox(d, symParse(f.symbols)) + `<input class="cs-in" data-f="symbols" placeholder="Another symbol, e.g. EURUSD, XAUUSD" value="${esc((f.symbols || []).join(', '))}" autocapitalize="characters" spellcheck="false">`,
      foot: btn('Save', { id: 'ssave' }),
      wire(root) {
        const box = root.querySelector('[data-symchips]'), inp = root.querySelector('[data-f="symbols"]'), mode = root.querySelector('.cs-seg[data-f="symbolMode"]'), sync = () => symSync(box, symParse(inp.value));
        box.onclick = (e) => {
          const c = e.target.closest('[data-chip]'); if (!c) return;
          const s = c.dataset.chip, now = symParse(inp.value), adding = !now.includes(s);
          inp.value = (adding ? [...now, s] : now.filter((x) => x !== s)).join(', ');
          if (adding && mode.querySelector('[data-v="all"].on')) mode.querySelectorAll('[data-v]').forEach((x) => x.classList.toggle('on', x.dataset.v === 'only'));      // picking a symbol while on "All" means "Only these"
          sync();
        };
        inp.addEventListener('input', sync);
        root.querySelector('#ssave').onclick = async () => { const v = collect(root); if (await saveFollow(p.m, { symbolMode: v.symbolMode, symbols: v.symbols || '' })) popTo('e-list', { m: p.m }); };
      } };
  } };
  S['e-limits'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone;
    return { sect: 'RULES · MORE OPTIONS', title: 'Limits', sub: 'Keep one master from taking over.',
      body: row('Most open copies', 'At the same time', stp('maxOpen', f.maxOpen, { min: 1, max: 20, label: 'Most open copies' })) + row('Skip big trades', 'Ignore trades above this size (units, 0 = off)', stp('skipAbove', f.skipAbove, { step: 1000, max: 1e9 }))
        + row('Stop at a total loss', 'Pause this follow when my net result falls to -USD (0 = off)', stp('stopTotal', f.stopTotal, { step: 10, dp: 2, max: 1e6 })),
      foot: btn('Save', { id: 'lsave' }), wire(root) { root.querySelector('#lsave').onclick = async () => { const v = collect(root); if (await saveFollow(p.m, { maxOpen: v.maxOpen, skipAbove: v.skipAbove, stopTotal: v.stopTotal })) popTo('e-list', { m: p.m }); }; } };
  } };

  // ---------------------------------------------------------------- trade size (5 small steps)
  const toHub = (m) => popTo('hub', { m });
  const bigstp = (f, v, o = {}) => `<div class="cs-bs">${stp(f, v, { ...o, big: true })}</div>`;
  const fxRow = (sym, v) => `<div class="cs-r fx" data-sym="${esc(sym)}"><span class="cs-tx"><b>${esc(sym)}</b></span>${stp('fl:' + sym, v, { step: 0.01, dp: 3, min: 0.001, max: 1000, label: 'Lot for ' + sym })}<button type="button" class="cs-x" aria-label="Remove">${ico('x')}</button></div>`;
  S['s-method'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone; const r = f.risk || {}, cur = r.riskPct > 0 ? 'risk' : Object.keys(r.fixedLots || {}).length ? 'fixed' : f.sizing;
    return { sect: 'RULES · TRADE SIZE', title: 'How big?', sub: 'Pick one way to size copies.', step: '1/5',
      body: opt('method', 'proportional', 'Match my balance', 'Same share of balance as the master', cur === 'proportional') + opt('method', 'multiple', 'Fixed multiple', 'Master size times a number', cur === 'multiple')
        + opt('method', 'fixed', 'Fixed lot per symbol', 'Same lot every time', cur === 'fixed', { star: true }) + opt('method', 'risk', 'Risk per trade', 'Same % at risk each time', cur === 'risk'),
      foot: btn(`Next ${ico('chev')}`, { id: 'snext' }),
      wire(root) { root.querySelector('#snext').onclick = () => { const m = collect(root).method || 'proportional'; go({ proportional: 's-scale', multiple: 's-scale', fixed: 's-fixed', risk: 's-risk' }[m], { m: p.m, method: m }); }; } };
  } };
  S['s-scale'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone; const mult = p.method === 'multiple';
    return { sect: 'RULES · TRADE SIZE', title: mult ? 'Multiple' : 'Scale', sub: mult ? 'Your size = their size times this number.' : 'Your size = their size x (your balance / theirs) x this scale. 1 keeps it exactly proportional.', step: '2/5',
      body: bigstp('scale', f.scale, { step: 0.05, dp: 2, min: 0.01, max: 10, unit: 'x', label: 'Scale' }),
      foot: btn(`Next ${ico('chev')}`, { id: 'snext' }), wire(root) { root.querySelector('#snext').onclick = async () => { const v = collect(root); if (await saveFollow(p.m, { sizing: p.method, scale: v.scale, risk: { fixedLots: {}, riskPct: 0 } })) go('s-caps', { m: p.m }); }; } };
  } };
  S['s-fixed'] = { load: loadProfM, draw(p, d) {
    const f = folOf(p.m); if (!f) return gone; const fx = Object.entries((f.risk && f.risk.fixedLots) || {});
    return { sect: 'RULES · TRADE SIZE', title: 'Lot per symbol', sub: 'Same lot every trade, no scaling.', step: '2/5',
      body: symBox(d, fx.map(([s]) => s)) + `<div id="fxlist">${fx.map(([s, v]) => fxRow(s, v)).join('')}</div><div class="cs-add"><input class="cs-in" id="fxnew" placeholder="Another symbol, e.g. EURUSD" autocapitalize="characters" spellcheck="false"><button class="cs-btn ghost sm" id="fxadd">${ico('plus')}Add</button></div><p class="cs-hint">A symbol listed here always gets exactly this lot. Other symbols are sized the usual way.</p>`,
      foot: btn(`Next ${ico('chev')}`, { id: 'snext' }),
      wire(root) {
        const list = root.querySelector('#fxlist'), inp = root.querySelector('#fxnew'), box = root.querySelector('[data-symchips]');
        const sync = () => symSync(box, [...list.querySelectorAll('.fx')].map((el) => el.dataset.sym));
        const hook = (el) => { el.querySelector('.cs-x').onclick = () => { el.remove(); sync(); }; };
        list.querySelectorAll('.fx').forEach(hook);
        const put = (sym) => { const d = document.createElement('div'); d.innerHTML = fxRow(sym, 0.01); const el = d.firstElementChild; list.appendChild(el); wire(el); hook(el); sync(); };
        const add = () => { const sym = symNorm(inp.value); if (sym.length < 2) return flash('Type a symbol, for example EURUSD.'); if (list.querySelector(`[data-sym="${sym}"]`)) return flash(`${sym} is already in the list.`);
          put(sym); inp.value = ''; flash(''); };
        box.onclick = (e) => { const c = e.target.closest('[data-chip]'); if (!c) return; const row = list.querySelector(`[data-sym="${c.dataset.chip}"]`); if (row) { row.remove(); sync(); } else put(c.dataset.chip); flash(''); };
        root.querySelector('#fxadd').onclick = add; inp.onkeydown = (e) => { if (e.key === 'Enter') add(); };
        root.querySelector('#snext').onclick = async () => { const v = collect(root), fixed = {}; for (const [k, n] of Object.entries(v)) if (k.startsWith('fl:')) fixed[k.slice(3)] = n;
          if (!Object.keys(fixed).length) return flash('Add at least one symbol, or go back and pick another way to size.');
          if (await saveFollow(p.m, { risk: { fixedLots: fixed, riskPct: 0 } })) go('s-caps', { m: p.m }); };
      } };
  } };
  S['s-risk'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone;
    return { sect: 'RULES · TRADE SIZE', title: 'Risk per trade', sub: 'Each trade risks the same % of your balance.', step: '2/5',
      body: bigstp('riskPct', f.risk.riskPct || 1, { step: 0.1, dp: 1, min: 0.1, max: 10, unit: '%', label: 'Risk per trade' }) + note('The lot is worked out from the stop loss distance, so it needs a stop loss (theirs or your own under Exits). It works when the pair\'s quote or base currency is your account currency; other pairs are skipped with a message, so give those a fixed lot.'),
      foot: btn(`Next ${ico('chev')}`, { id: 'snext' }), wire(root) { root.querySelector('#snext').onclick = async () => { const v = collect(root); if (await saveFollow(p.m, { risk: { riskPct: v.riskPct, fixedLots: {} } })) go('s-caps', { m: p.m }); }; } };
  } };
  S['s-caps'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone;
    return { sect: 'RULES · TRADE SIZE', title: 'Never bigger than', sub: 'A hard cap, whatever the size works out to.', step: '3/5',
      body: row('Max lot per trade', 'For this master. 0 = off', stp('maxLot', f.risk.maxLot, { step: 0.05, dp: 3, max: 1000, unit: 'lot', label: 'Max lot per trade' }), { star: true })
        + row('Max lot per symbol', 'All your open copies of one symbol added up, for every master. 0 = off', stp('maxLotSymbol', G().maxLotSymbol, { step: 0.1, dp: 3, max: 10000, unit: 'lot', label: 'Max lot per symbol' }), { star: true }),
      foot: btn(`Next ${ico('chev')}`, { id: 'snext' }),
      wire(root) { root.querySelector('#snext').onclick = async () => { const v = collect(root); if ((await saveFollow(p.m, { risk: { maxLot: v.maxLot } })) && (await saveGuard({ maxLotSymbol: v.maxLotSymbol }))) go('s-expo', { m: p.m }); }; } };
  } };
  S['s-expo'] = { draw(p) {
    return { sect: 'RULES · TRADE SIZE', title: 'Total exposure', sub: 'Stops copies stacking up. For every master you follow.', step: '4/5',
      body: row('Total open lots', 'Across all copies. 0 = off', stp('maxTotalLots', G().maxTotalLots, { step: 0.5, dp: 3, max: 10000, unit: 'lots', label: 'Total open lots' })) + row('Copies per symbol', 'Most open at once. 0 = off', stp('maxPerSymbol', G().maxPerSymbol, { max: 50, label: 'Copies per symbol' })),
      foot: btn(`Next ${ico('chev')}`, { id: 'snext' }), wire(root) { root.querySelector('#snext').onclick = async () => { const v = collect(root); if (await saveGuard({ maxTotalLots: v.maxTotalLots, maxPerSymbol: v.maxPerSymbol })) go('s-small', { m: p.m }); }; } };
  } };
  S['s-small'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone;
    return { sect: 'RULES · TRADE SIZE', title: 'Minimum lot', sub: 'When the size is below the broker\'s smallest size.', step: '5/5',
      body: opt('smallShare', 'skip', 'Skip the trade', 'Do nothing', f.risk.smallShare !== 'min') + opt('smallShare', 'min', 'Round up', 'Use the smallest size', f.risk.smallShare === 'min'),
      foot: btn('Save', { id: 'ssave' }), wire(root) { root.querySelector('#ssave').onclick = async () => { if (await saveFollow(p.m, { risk: { smallShare: collect(root).smallShare || 'skip' } })) { msg = 'Trade size saved.'; toHub(p.m); } }; } };
  } };

  // ---------------------------------------------------------------- exits
  S['x-list'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone; const r = f.risk;
    const own = r.ownSl.mode !== 'off' || r.ownTp.mode !== 'off', ownSum = [r.ownSl.mode !== 'off' ? `stop ${r.ownSl.value}${r.ownSl.mode === 'pct' ? '%' : ' pips'}` : '', r.ownTp.mode !== 'off' ? `target ${r.ownTp.value}${r.ownTp.mode === 'rr' ? 'R' : r.ownTp.mode === 'pct' ? '%' : ' pips'}` : ''].filter(Boolean).join(', ') || 'Not set';
    const R = (key, title, sub, on, to, star) => row(title, sub, sw(key, on), { go: to, p: { m: p.m }, star });
    return { sect: 'RULES · EXITS', title: 'Exits', sub: 'Switch on what you want.',
      body: R('own', 'My own SL / TP', ownSum, own, 'x-own', true) + R('trail', 'Trailing stop', r.trailPips ? `${r.trailPips} pips` : 'Off', r.trailPips > 0, 'x-trail', true) + R('be', 'Break-even', r.beAt ? `At +${r.beAt} pips` : 'Off', r.beAt > 0, 'x-trail', true)
        + R('partial', 'Partial close', r.partialPips ? `${r.partialPct}% at +${r.partialPips} pips` : 'Off', r.partialPips > 0, 'x-partial') + R('time', 'Auto-close after', r.closeAfterHours ? `After ${r.closeAfterHours} hours` : 'Off', r.closeAfterHours > 0, 'x-time') + R('master', 'When the master edits a trade', 'Copy their stop and target edits', r.copySlTp, 'x-master'),
      wire(root) {
        const OFF = { own: { ownSl: { mode: 'off' }, ownTp: { mode: 'off' } }, trail: { trailPips: 0 }, be: { beAt: 0 }, partial: { partialPips: 0 }, time: { closeAfterHours: 0 } };
        const TO = { own: 'x-own', trail: 'x-trail', be: 'x-trail', partial: 'x-partial', time: 'x-time' };
        root.querySelectorAll('.cs-sw').forEach((b) => b.addEventListener('click', async () => {
          const k = b.dataset.f, on = b.classList.contains('on');
          if (k === 'master') { if (await saveFollow(p.m, { risk: { copySlTp: on } })) render(); else render(); return; }
          if (on) return go(TO[k], { m: p.m, on: k });
          if (await saveFollow(p.m, { risk: OFF[k] })) render(); else render();
        }));
      } };
  } };
  S['x-own'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone; const r = f.risk, own = r.ownSl.mode !== 'off' || r.ownTp.mode !== 'off' || p.on === 'own', ovr = r.ownSl.override || r.ownTp.override;
    return { sect: 'RULES · EXITS', title: 'My own SL / TP', sub: 'Use yours when the master has none.', step: '1/2',
      body: row('Use my own', 'Stop loss and take profit', sw('on', own), { star: true }) + opt('ovr', 'no', 'Only if master has none', 'Keep his if he sets one', !ovr) + opt('ovr', 'yes', 'Override master\'s', 'Always use mine', ovr),
      foot: btn(`Next ${ico('chev')}`, { id: 'xnext' }),
      wire(root) { root.querySelector('#xnext').onclick = async () => { const v = collect(root);
        if (!v.on) { if (await saveFollow(p.m, { risk: { ownSl: { mode: 'off' }, ownTp: { mode: 'off' } } })) popTo('x-list', { m: p.m }); return; }
        go('x-levels', { m: p.m, ovr: v.ovr === 'yes' }); }; } };
  } };
  S['x-levels'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone; const r = f.risk;
    const unit = r.ownTp.mode === 'rr' ? 'rr' : r.ownSl.mode === 'pct' || (r.ownSl.mode === 'off' && r.ownTp.mode === 'pct') ? 'pct' : 'pips';
    const sl = r.ownSl.mode !== 'off' ? r.ownSl.value : unit === 'pct' ? 1 : 25, tp = r.ownTp.mode !== 'off' ? r.ownTp.value : unit === 'rr' ? 2 : unit === 'pct' ? 2 : 50;
    return { sect: 'RULES · EXITS', title: 'Set the levels', sub: 'Pips, percent or risk:reward.', step: '2/2',
      body: seg('unit', [['pips', 'Pips'], ['pct', '%'], ['rr', 'R:R']], unit) + row('<span id="slLab">Stop loss</span>', '0 = none', stp('sl', sl, { step: unit === 'pct' ? 0.1 : 1, dp: unit === 'pct' ? 2 : 0, max: unit === 'pct' ? 100 : 10000, label: 'Stop loss' }))
        + row('<span id="tpLab">Take profit</span>', '0 = none', stp('tp', tp, { step: unit === 'rr' ? 0.5 : unit === 'pct' ? 0.1 : 1, dp: unit === 'pips' ? 0 : 2, max: unit === 'pct' ? 100 : unit === 'rr' ? 20 : 10000, label: 'Take profit' })),
      foot: btn('Save', { id: 'xsave' }),
      wire(root) {
        const sl = root.querySelector('.cs-stp[data-f="sl"]'), tp = root.querySelector('.cs-stp[data-f="tp"]'), lab = () => { const u = collect(root).unit;
          root.querySelector('#slLab').textContent = u === 'pct' ? 'Stop loss (% of price)' : 'Stop loss (pips)'; root.querySelector('#tpLab').textContent = u === 'rr' ? 'Take profit (x the stop)' : u === 'pct' ? 'Take profit (% of price)' : 'Take profit (pips)';
          Object.assign(sl.dataset, { step: u === 'pct' ? 0.1 : 1, dp: u === 'pct' ? 2 : 0, max: u === 'pct' ? 100 : 10000 }); Object.assign(tp.dataset, { step: u === 'rr' ? 0.5 : u === 'pct' ? 0.1 : 1, dp: u === 'pips' ? 0 : 2, max: u === 'pct' ? 100 : u === 'rr' ? 20 : 10000 }); };
        lab(); root.querySelector('.cs-seg[data-f="unit"]').addEventListener('change', lab);
        root.querySelector('#xsave').onclick = async () => { const v = collect(root), ovr = !!p.ovr;
          if (v.unit === 'rr' && v.tp > 0 && !(v.sl > 0)) return flash('Risk:reward needs a stop loss distance.');
          const ownSl = v.sl > 0 ? { mode: v.unit === 'pct' ? 'pct' : 'pips', value: v.sl, override: ovr } : { mode: 'off' }, ownTp = v.tp > 0 ? { mode: v.unit, value: v.tp, override: ovr } : { mode: 'off' };
          if (await saveFollow(p.m, { risk: { ownSl, ownTp } })) { msg = 'Exit levels saved.'; popTo('x-list', { m: p.m }); } };
      } };
  } };
  S['x-trail'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone; const r = f.risk;
    return { sect: 'RULES · EXITS', title: 'Break-even & trailing stop', sub: 'Two ways to protect a winning trade.',
      body: gated('Trailing stop', 'The stop follows price. cTrader trails it on the position itself.', 'trOn', r.trailPips > 0 || p.on === 'trail', stp('trailPips', r.trailPips || DEF.trailPips, { step: 1, dp: 1, max: 10000, unit: 'pips', label: 'Trailing distance' }), { star: true })
        + gated('Break-even', 'Move the stop to entry once the trade is this far in profit.', 'beOn', r.beAt > 0 || p.on === 'be', stp('beAt', r.beAt || DEF.beAt, { step: 1, dp: 1, max: 10000, unit: 'pips', label: 'Break-even trigger' }), { star: true })
        + '<p class="cs-hint">While the trailing stop is on, the master\'s stop loss changes and break-even do not move your stop. Break-even needs a live price connection while the trade is open.</p>',
      foot: btn('Save', { id: 'xsave' }),
      wire(root) { root.querySelector('#xsave').onclick = async () => { const v = collect(root); if (await saveFollow(p.m, { risk: { trailPips: v.trOn ? v.trailPips : 0, beAt: v.beOn ? v.beAt : 0 } })) { msg = 'Saved.'; popTo('x-list', { m: p.m }); } }; } };
  } };
  S['x-partial'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone; const r = f.risk;
    return { sect: 'RULES · EXITS', title: 'Partial close', sub: 'Close part, let the rest run.',
      body: gated('Partial take profit', 'If closing that share would leave less than the smallest size, nothing is closed.', 'paOn', r.partialPips > 0 || p.on === 'partial', l2('Close', stp('partialPct', r.partialPct || 50, { step: 5, min: 1, max: 99, unit: '%', label: 'Percent to close' })) + l2('At', stp('partialPips', r.partialPips || DEF.partialPips, { step: 1, dp: 1, max: 10000, unit: 'pips', label: 'Pips in profit' }))),
      foot: btn('Save', { id: 'xsave' }),
      wire(root) { root.querySelector('#xsave').onclick = async () => { const v = collect(root); if (await saveFollow(p.m, { risk: { partialPips: v.paOn ? v.partialPips : 0, partialPct: v.partialPct || 50 } })) { msg = 'Saved.'; popTo('x-list', { m: p.m }); } }; } };
  } };
  S['x-time'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone; const r = f.risk, g = G();
    return { sect: 'RULES · EXITS', title: 'Auto-close after', sub: 'Do not hold forever.',
      body: gated('Close after', 'Longest a copy stays open', 'tiOn', r.closeAfterHours > 0 || p.on === 'time', stp('closeAfterHours', r.closeAfterHours || DEF.closeAfterHours, { step: 0.5, dp: 1, max: 720, unit: 'hours', label: 'Hours' }))
        + row('Before the weekend', 'Close my copies on Friday before the market closes', sw('wk', g.closeBeforeWeekend)) + row('Before news', 'Close ahead of the news times you list', sw('nw', g.newsClose))
        + `<input class="cs-in" id="newsin" data-f="newsTimes" placeholder="News times, UTC: 2027-01-15 13:30, 2027-02-05 13:30" value="${esc((g.newsTimes || []).join(', '))}" ${g.newsClose ? '' : 'style="display:none"'}>`,
      foot: btn('Save', { id: 'xsave' }),
      wire(root) {
        const nw = root.querySelector('[data-f="nw"]'); nw.addEventListener('click', () => { root.querySelector('#newsin').style.display = nw.classList.contains('on') ? '' : 'none'; });
        root.querySelector('#xsave').onclick = async () => { const v = collect(root);
          if ((await saveFollow(p.m, { risk: { closeAfterHours: v.tiOn ? v.closeAfterHours : 0 } })) && (await saveGuard({ closeBeforeWeekend: !!v.wk, newsClose: !!v.nw, newsTimes: v.nw ? v.newsTimes || '' : (g.newsTimes || []).join(', ') }))) { msg = 'Saved.'; popTo('x-list', { m: p.m }); } };
      } };
  } };
  S['x-master'] = { draw(p) {
    const f = folOf(p.m); if (!f) return gone; const r = f.risk;
    return { sect: 'RULES · EXITS', title: 'When the master edits a trade', sub: 'What to do when he edits a trade.',
      body: row('Copy his stop & target edits', 'When he moves or adds a stop or a target', sw('cs', r.copySlTp)) + row('Mirror partial closes', 'Off: you only close when they close all of it', sw('mp', r.mirrorPartial)),
      foot: btn('Save', { id: 'xsave' }), wire(root) { root.querySelector('#xsave').onclick = async () => { const v = collect(root); if (await saveFollow(p.m, { risk: { copySlTp: !!v.cs, mirrorPartial: !!v.mp } })) popTo('x-list', { m: p.m }); }; } };
  } };

  // ---------------------------------------------------------------- account protection (for every master you follow)
  S['p-list'] = { draw(p) {
    const g = G(), R = (to, title, sub, star) => row(title, sub, '', { go: to, p, chev: true, star });
    const eq = g.equityStopPct ? `Pause at ${g.equityStopPct}% down` : 'Off', pre = [g.maxSlipPips ? `slip ${g.maxSlipPips}p` : '', g.maxSpreadPips ? `spread ${g.maxSpreadPips}p` : ''].filter(Boolean).join(', ') || 'Off',
      acc = [g.minMarginLevel ? `margin ${g.minMarginLevel}%` : '', g.maxLeverage ? `leverage ${g.maxLeverage}x` : ''].filter(Boolean).join(', ') || 'Off', day = [g.dailyLoss ? `loss -${g.dailyLoss}` : '', g.dailyProfit ? `profit +${g.dailyProfit}` : ''].filter(Boolean).join(', ') || 'Off',
      pace = [g.maxTradesDay ? `${g.maxTradesDay} a day` : '', g.cooldownLosses ? `rest after ${g.cooldownLosses} losses` : ''].filter(Boolean).join(', ') || 'Off', hrs = [(g.sessions || []).length ? g.sessions.map((s) => (SESS.find((x) => x[0] === s) || [0, s])[1]).join(' + ') : '', g.skipWeekends ? 'no weekends' : ''].filter(Boolean).join(', ') || 'Any time';
    return { sect: 'RULES · PROTECTION', title: 'Protection', sub: 'For your whole account.', body: R('p-equity', 'Equity stop', eq, true) + R('p-trade', 'Trade filters', pre, true) + R('p-acct', 'Margin & leverage', acc, true) + R('p-daily', 'Daily limits', day) + R('p-pace', 'Loss streak pause', pace) + R('p-hours', 'Sessions', hrs) };
  } };
  const pback = (p) => popTo('p-list', p);
  S['p-equity'] = { draw(p) {
    const g = G();
    return { sect: 'PROTECTION', title: 'Equity stop', sub: 'Pause everything if you fall this far from your peak.',
      body: row('Switch on', 'Checked about every 30 seconds while you have copies open', sw('on', true), { star: true }) + bigstp('pct', g.equityStopPct || DEF.equityStopPct, { step: 1, min: 1, max: 90, dp: 1, unit: '%', label: 'Equity drawdown' })
        + seg('action', [['pause', 'Pause all my follows'], ['close', 'Close all and pause']], g.equityStopAction || 'pause') + '<p class="cs-hint">Pause keeps open copies open. It uses your floating result when your broker reports it, otherwise your balance.</p>',
      foot: btn('Save', { id: 'psave' }), wire(root) { root.querySelector('#psave').onclick = async () => { const v = collect(root); if (await saveGuard({ equityStopPct: v.on ? v.pct : 0, equityStopAction: v.action || 'pause' })) pback(p); }; } };
  } };
  S['p-trade'] = { draw(p) {
    const g = G();
    return { sect: 'PROTECTION', title: 'Trade filters', sub: 'Skip a copy if the market is not right.',
      body: row('Max slippage', 'Skip if the market moved this far from the master\'s entry. 0 = off', stp('maxSlipPips', g.maxSlipPips, { step: 0.5, dp: 1, max: 10000, unit: 'pips', label: 'Max slippage' }), { star: true }) + row('Max spread', 'Skip when the spread is wider. 0 = off', stp('maxSpreadPips', g.maxSpreadPips, { step: 0.5, dp: 1, max: 10000, unit: 'pips', label: 'Max spread' }))
        + '<p class="cs-hint">Copies land a moment after the master. The slippage guard needs a price reading at that time; if none arrives the trade is skipped.</p>',
      foot: btn('Save', { id: 'psave' }), wire(root) { root.querySelector('#psave').onclick = async () => { if (await saveGuard(collect(root))) pback(p); }; } };
  } };
  S['p-acct'] = { draw(p) {
    const g = G();
    return { sect: 'PROTECTION', title: 'Margin & leverage', sub: 'Keep your margin and leverage in check.',
      body: row('Margin guard', 'Skip new copies when margin level is below this %. 0 = off', stp('minMarginLevel', g.minMarginLevel, { step: 10, max: 100000, unit: '%', label: 'Margin level' }), { star: true }) + row('Free margin', 'Skip when free margin is below this % of equity. 0 = off', stp('minFreeMarginPct', g.minFreeMarginPct, { step: 5, max: 100, unit: '%', label: 'Free margin' }))
        + row('Leverage cap', 'Skip once open positions reach this many times your equity. 0 = off', stp('maxLeverage', g.maxLeverage, { step: 1, dp: 1, max: 1000, unit: 'x', label: 'Leverage cap' })),
      foot: btn('Save', { id: 'psave' }), wire(root) { root.querySelector('#psave').onclick = async () => { if (await saveGuard(collect(root))) pback(p); }; } };
  } };
  S['p-daily'] = { draw(p) {
    const g = G();
    return { sect: 'PROTECTION', title: 'Daily limits', sub: 'Optional. Your choice, not forced. The day is UTC.',
      body: gated('Daily loss limit', 'Stops new copies for the rest of the day. Open copies stay open.', 'lOn', g.dailyLoss > 0, stp('dailyLoss', g.dailyLoss || DEF.dailyLoss, { step: 5, dp: 2, max: 1e6, unit: 'USD', label: 'Daily loss' })) + gated('Daily profit limit', 'Bank the day and stop', 'pOn', g.dailyProfit > 0, stp('dailyProfit', g.dailyProfit || DEF.dailyProfit, { step: 5, dp: 2, max: 1e6, unit: 'USD', label: 'Daily profit' })),
      foot: btn('Save', { id: 'psave' }), wire(root) { root.querySelector('#psave').onclick = async () => { const v = collect(root); if (await saveGuard({ dailyLoss: v.lOn ? v.dailyLoss : 0, dailyProfit: v.pOn ? v.dailyProfit : 0 })) pback(p); }; } };
  } };
  S['p-pace'] = { draw(p) {
    const g = G();
    return { sect: 'PROTECTION', title: 'Loss streak pause', sub: 'Slow down when it is not your day.',
      body: row('Copies per day', 'Most copies opened per day. 0 = off', stp('maxTradesDay', g.maxTradesDay, { max: 200, label: 'Copies per day' })) + row('Rest after losses', 'After this many losses in a row. 0 = off', stp('cooldownLosses', g.cooldownLosses, { max: 20, label: 'Losses in a row' }))
        + row('Rest length', 'No new copies for this long', stp('cooldownMin', g.cooldownMin || 60, { step: 10, min: 1, max: 1440, unit: 'min', label: 'Minutes' })),
      foot: btn('Save', { id: 'psave' }), wire(root) { root.querySelector('#psave').onclick = async () => { if (await saveGuard(collect(root))) pback(p); }; } };
  } };
  S['p-hours'] = { draw(p) {
    const g = G();
    return { sect: 'PROTECTION', title: 'Sessions', sub: 'Copy only in these sessions. None picked means any time (UTC).',
      body: `<div class="cs-chips">${SESS.map(([k, n]) => `<button type="button" class="cs-chip${(g.sessions || []).includes(k) ? ' on' : ''}" data-ses="${k}">${n}</button>`).join('')}</div>` + row('Skip weekends', 'Nothing from Friday 21:00 to Sunday 22:00 UTC', sw('skipWeekends', g.skipWeekends)),
      foot: btn('Save', { id: 'psave' }), wire(root) { root.querySelector('#psave').onclick = async () => { const v = collect(root), ses = [...root.querySelectorAll('[data-ses].on')].map((c) => c.dataset.ses); if (await saveGuard({ sessions: ses, skipWeekends: !!v.skipWeekends })) pback(p); }; } };
  } };

  // ---------------------------------------------------------------- live ops
  const lagTxt = (ms) => (ms === null || ms === undefined ? '' : ` &middot; ${sec(ms)} after them`);
  // ---- fuel gauges (the same dial as Combat station > Ops, drawn by gauge.js).
  // Open copy: needle = live price between the stop loss (left end) and take profit (right end), white tick = entry. Closed copy: needle locked on the result.
  const pc = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : 'mut');
  const mny = (n) => (n === null || n === undefined || !isFinite(n) ? '-' : (n >= 0 ? '+' : '') + Number(n).toFixed(2));
  const fxp = (p, d) => (p === null || p === undefined ? '-' : Number(p).toFixed(d ?? 5));
  const sideCls = (t) => (String(t).toUpperCase() === 'BUY' ? 'b' : String(t).toUpperCase() === 'SELL' ? 's' : '');
  const fromTag = (name) => `<small class="st-from">from <b>${name ? esc(name) : 'a master trader'}</b></small>`;
  // Gauge data of an open copy, joined from the person's own cTrader positions (the copy carries the position id). null while the position is not readable yet.
  const gdata = (c, pos) => (pos && pos.entry !== null && pos.entry !== undefined ? { id: c.key, symbol: c.symbol, side: String(c.type).toUpperCase(), lots: pos.lots, entry: pos.entry, price: pos.price, sl: pos.sl, tp: pos.tp, pnl: pos.pnl, digits: pos.digits } : null);
  const gcard = (c, g, sel, still) => `<div class="st-gc ${sideCls(c.type)}${sel ? ' sel' : ''}" data-ck="${esc(c.key)}" role="button" tabindex="0">${Gauge.gauge(g, 'pos', 0, 0, still)}
    <b>${esc(c.symbol)}</b><em class="st-bot st-copy">COPY</em><small>${esc(c.type)} ${g.lots}</small><span class="st-pl ${pc(g.pnl)}">${g.pnl === null ? '-' : mny(g.pnl)}</span>${fromTag(c.masterName)}</div>`;
  const gdet = (c, g, still) => `<div class="st-det"><div class="st-ph"><b>${esc(c.symbol)}</b><em class="st-side ${sideCls(c.type)}">${esc(c.type)} ${g.lots}</em><em class="st-bot st-copy">COPY</em><span class="st-pl ${pc(g.pnl)}">${g.pnl === null ? '-' : mny(g.pnl)}</span></div>
    <div class="st-from small">Copied from <b>${c.masterName ? esc(c.masterName) : 'a master trader'}</b>${c.reversed ? ' (reversed)' : ''}</div>${Gauge.gauge(g, 'pos', 1, 0, still)}
    <div class="st-pr small">entry <span class="px">${fxp(g.entry, g.digits)}</span> &rarr; now <span class="px">${fxp(g.price, g.digits)}</span> &middot; SL <span class="px">${g.sl ? fxp(g.sl, g.digits) : 'none'}</span> &middot; TP <span class="px">${g.tp ? fxp(g.tp, g.digits) : 'none'}</span></div>
    <p class="cs-hint">${esc(c.account)} account${lagTxt(c.lagMs)}${c.state === 'close_failed' ? ' &middot; <span class="down">could not close yet, retrying</span>' : ''}</p>${c.note ? `<div class="cs-quote">&ldquo;${esc(c.note)}&rdquo;</div>` : ''}
    <div class="row"><button class="btn sm danger" data-close="${esc(c.key)}">CLOSE NOW</button></div></div>`;
  // Same layout as Ops: two gauges a row, the detail of the tapped one opens full width under its row.
  const gridOf = (items, sel, still) => {
    let out = '<div class="st-gg">';
    items.forEach((it, i) => {
      out += gcard(it.c, it.g, it.c.key === sel, still);
      const rowEnd = i % 2 === 1 || i === items.length - 1, pick = rowEnd ? items.slice(i - (i % 2), i + 1).find((x) => x.c.key === sel) : null;
      if (pick) out += gdet(pick.c, pick.g, still);
    });
    return out + '</div>';
  };
  S.ops = { draw() {
    return { sect: 'COPY TRADING · LIVE', title: 'Open copies', sub: 'Copy offers and open copies. Updates every few seconds.', body: '<div id="opsbody"><p class="cs-hint">Loading...</p></div>', foot: '<div id="opsfoot"></div>',
      wire(root) {
        const body = root.querySelector('#opsbody'), foot = root.querySelector('#opsfoot');
        let sel = null, last = null, drawn = false;
        const paint = (a, pos) => {
          if (!body.isConnected) return stopPoll();
          last = { a, pos };
          const offers = ctOnly(a.offers), open = ctOnly(a.open), still = drawn;
          const gs = open.map((c) => ({ c, g: gdata(c, pos[c.position]) })), withG = gs.filter((x) => x.g), noGauge = gs.filter((x) => !x.g).map((x) => x.c);
          if (sel && !open.some((c) => c.key === sel)) sel = null;
          const total = withG.some((x) => x.g.pnl !== null) ? withG.reduce((t, x) => t + (Number(x.g.pnl) || 0), 0) : null;
          body.innerHTML = offers.map((o) => `<div class="cs-mc gold"><div class="cs-hd"><span class="cs-ring"><b>${o.secondsLeft}s</b></span><span class="cs-tx"><b>${esc(o.masterName)}</b><span>${esc(o.type)} ${esc(o.symbol)} &middot; volume ${o.volume / 100}</span></span></div><div class="cs-two"><button class="cs-btn" data-copy="${esc(o.id)}">${ico('check')}Copy</button><button class="cs-btn ghost" data-skip="${esc(o.id)}">Skip</button></div></div>`).join('')
            + (open.length ? `<div class="st-sec"><b>OPEN COPIES <span>${open.length}</span></b>${total === null ? '' : `<em class="${pc(total)}">${mny(total)}</em>`}</div>` : '')
            + (withG.length ? '<p class="small st-key">needle = live price &middot; left end = stop loss &middot; right end = take profit &middot; white tick = entry &middot; tap a gauge</p>' + gridOf(withG, sel, still) : '')
            + noGauge.map((c) => `<div class="cs-mc"><div class="cs-trade"><span class="cs-side ${sideCls(c.type) || 'b'}">${esc(c.type)}</span><b>${esc(c.symbol)}</b>${c.reversed ? '<small>reversed</small>' : ''}</div>
              <p class="cs-hint">${esc(c.masterName)} &middot; volume ${c.volume / 100} &middot; ${esc(c.account)}${lagTxt(c.lagMs)}${c.state === 'close_failed' ? ' &middot; <span class="down">could not close yet, retrying</span>' : ''}</p>
              ${c.note ? `<div class="cs-quote">&ldquo;${esc(c.note)}&rdquo;</div>` : ''}<button class="cs-btn ghost" data-close="${esc(c.key)}">Close now</button></div>`).join('')
            + (offers.length || open.length ? '' : '<p class="cs-empty">Nothing right now. Copy offers from masters you follow in manual mode, and your open copies, show up here.</p>')
            + `<p class="cs-hint">Today's losses on copies: ${a.lostToday.toFixed(2)} USD &middot; closed ${a.closed.demo} demo, ${a.closed.live} live</p>` + row('Copy history', 'What was copied, skipped or failed', '', { go: 'ops-recent', chev: true });
          if (!drawn) { drawn = true; Gauge.swing(); }
          foot.innerHTML = offers.length || open.length ? btn(`${ico('x')}Close all copies`, { id: 'panic', cls: 'danger' }) + lnk('Close all and pause everything', 'panicp') : '';
          wire(body);
          body.querySelectorAll('.st-gc').forEach((g) => { const go2 = () => { sel = sel === g.dataset.ck ? null : g.dataset.ck; if (last) paint(last.a, last.pos); }; g.onclick = go2; g.onkeydown = (e) => { if (e.key === 'Enter') go2(); }; });
          body.querySelectorAll('[data-copy]').forEach((b) => b.onclick = async () => { b.disabled = true; await call('/api/copy/offer', { offer: b.dataset.copy }); tick(); });
          body.querySelectorAll('[data-skip]').forEach((b) => b.onclick = async () => { await call('/api/copy/offer', { offer: b.dataset.skip, action: 'skip' }); tick(); });
          body.querySelectorAll('[data-close]').forEach((b) => b.onclick = async () => { b.disabled = true; await call('/api/copy/close', { copy: b.dataset.close }); tick(); });
          const panic = (pause) => ask(pause ? 'Close every copied trade now and pause all your follows so nothing new is copied?' : 'Close every copied trade you have open now? Your follows stay active.', async () => {
            const r = await call('/api/copy/closeall', { pause }); if (r) flash(`Closed ${r.closed}${r.failed ? `, ${r.failed} would not close yet (retrying)` : ''}.`); tick(); });
          const p1 = foot.querySelector('#panic'); if (p1) p1.onclick = () => panic(false);
          const p2 = foot.querySelector('#panicp'); if (p2) p2.onclick = () => panic(true);
        };
        // The gauges need the price, stop loss and take profit: they come from the person's own cTrader positions (the Ops data), one call per account type that has a copy.
        const positions = async (open) => {
          const map = {};
          for (const env of [...new Set(open.map((c) => (c.account === 'live' ? 'live' : 'demo')))]) {
            try { const r = await api('/api/station/operations?env=' + env); for (const p of r.positions || []) map[String(p.id)] = p; } catch { /* no gauge for these: the plain card shows */ }
          }
          return map;
        };
        const tick = async () => { try { const a = await api('/api/copy/activity'); paint(a, await positions(ctOnly(a.open))); } catch (e) { if (body.isConnected) body.innerHTML = `<p class="down">${esc(e.message)}</p>`; } };
        tick(); stopPoll(); pollT = setInterval(tick, 5000);
      } };
  } };
  // Copy history: every closed copy is a gauge with its needle locked on the result (red half = loss, green half = profit); skipped and failed copies stay as short lines.
  S['ops-recent'] = { load: () => api('/api/copy/activity'), draw(p, a) {
    const rec = a ? a.recent : [], done = rec.filter((r) => r.state === 'closed'), other = rec.filter((r) => r.state !== 'closed'), mx = Math.max(1, ...done.map((r) => Math.abs(Number(r.profit) || 0)));
    const card = (r) => { const g = { symbol: r.symbol, pnl: r.profit === null || r.profit === undefined ? 0 : Number(r.profit) };
      return `<div class="st-gc ${sideCls(r.type)}" data-kind="his">${Gauge.gauge(g, 'his', 0, mx, true)}<b>${esc(r.symbol)}</b><em class="st-bot st-copy">COPY</em>${r.type ? `<small>${esc(r.type)}${r.volume ? ' ' + r.volume / 100 : ''}</small>` : ''}
        <span class="st-pl ${pc(r.profit)}">${r.profit === null || r.profit === undefined ? 'closed' : mny(r.profit)}</span>${fromTag(r.masterName)}<small>${esc(r.account)} account${lagTxt(r.lagMs)}</small></div>`; };
    const total = done.some((r) => r.profit !== null && r.profit !== undefined) ? done.reduce((t, r) => t + (Number(r.profit) || 0), 0) : null;
    return { sect: 'COPY TRADING · LIVE', title: 'Copy history', sub: 'Copied, skipped or failed.',
      body: (done.length ? `<div class="st-sec"><b>CLOSED COPIES <span>${done.length}</span></b>${total === null ? '' : `<em class="${pc(total)}">${mny(total)}</em>`}</div><p class="small st-key">needle on the right = profit &middot; on the left = loss</p><div class="st-gg">${done.map(card).join('')}</div>` : '')
        + (other.length ? `<div class="st-sec"><b>SKIPPED OR FAILED <span>${other.length}</span></b></div>` + other.map((r) => row(`${r.state === 'failed' ? 'Could not copy' : 'Skipped'} ${esc(r.masterName)} ${esc(r.symbol || '')}`, esc(r.reason || ''))).join('') : '')
        + (rec.length ? '' : '<p class="cs-empty">No results yet.</p>') };
  } };

  // ---------------------------------------------------------------- Settings: account, trading preferences, notifications, privacy and safety, help
  S.settings = { draw() {
    const g = G(), f = fl(), allPaused = f.length > 0 && f.every((x) => x.paused);
    return { sect: 'COPY TRADING · SETTINGS', title: 'Settings', sub: 'How copy trading works for you.',
      body: tagsOf((tile) => tile('set-acct', {}, 'id', 'Account', me.ctLinked ? (me.ctScope === 'trading' ? 'cTrader linked, can trade' : 'cTrader linked, read-only') : 'Link cTrader, roles, balance')
        + tile('set-trade', {}, 'scope', 'Trading', g.symbolsOnly ? `Symbol filter on, ${(g.symbols || []).length} switched on` : 'Symbols, protection, defaults')
        + tile('alerts', {}, 'bell', 'Alerts', 'Telegram messages')
        + tile('set-safe', {}, 'shield', 'Safety', allPaused ? 'All copying is paused' : 'Pause all, confirmations')
        + tile('set-help', {}, 'flag', 'Help', 'Guide, glossary, report a problem')) };
  } };
  S['set-acct'] = { draw() {
    const mm = me.master;
    return { sect: 'SETTINGS', title: 'Account settings', sub: 'Your accounts and roles.',
      body: row('Linked accounts', me.ctLinked ? (me.ctScope === 'trading' ? 'cTrader linked, can trade' : 'cTrader linked, read-only') : 'Link cTrader to copy trades', '', { go: 'accounts', chev: true })
        + row('Roles', `Follower ${me.follower ? 'on' : 'off'}, master ${mm ? 'on' : 'off'}`, '', { go: 'roles', chev: true })
        + row('Hide balance', 'Shows dots instead of the figure, here and in the Combat Station', sw('hb', balHidden())),
      wire(root) { root.querySelector('[data-f="hb"]').addEventListener('click', (e) => { ls.set('bj_stn_hidebal', e.currentTarget.classList.contains('on') ? '0' : '1'); render(); }); } };
  } };
  S['set-trade'] = { draw() {
    const g = G();
    return { sect: 'SETTINGS', title: 'Trading preferences', sub: 'What gets copied, and how it starts.',
      body: row('Symbol filter', g.symbolsOnly ? `${(g.symbols || []).length} switched on` : 'All symbols are copied', '', { go: 'symbols', chev: true })
        + row('Per-symbol preferences', prefCount(g) ? `${prefCount(g)} symbol${prefCount(g) === 1 ? '' : 's'} with own settings` : 'Lot, direction and exits for each symbol', '', { go: 'sym-prefs', chev: true })
        + row('Account protection', guardSum(g), '', { go: 'p-list', p: {}, chev: true })
        + row('Defaults for new follows', defMode() === 'auto' ? 'Auto-copy' : 'Manual copy', '', { go: 'set-defaults', chev: true }) };
  } };
  S['set-defaults'] = { draw() {
    return { sect: 'SETTINGS', title: 'Defaults for new follows', sub: 'Used when you follow someone new. You can still change each one.',
      body: lab('Copy mode') + seg('mode', [['auto', 'Auto-copy'], ['manual', 'Manual copy']], defMode()) + '<p class="cs-hint">Auto-copy only applies once cTrader is linked with the trading permission. Until then every new follow starts on manual copy.</p>' + (canAuto() ? '' : '<div class="row"><button type="button" class="btn sm" data-ctlink>LINK CTRADER</button></div>'),
      foot: btn('Save', { id: 'dsave' }),
      wire(root) { root.querySelector('#dsave').onclick = () => { const v = collect(root); ls.set('cpyDefMode', v.mode === 'manual' ? 'manual' : 'auto'); flash('Saved.'); back(); }; } };
  } };
  S['set-safe'] = { draw() {
    const f = fl(), allPaused = f.length > 0 && f.every((x) => x.paused);
    return { sect: 'SETTINGS', title: 'Privacy and safety', sub: 'Quick stops and safety prompts.',
      body: row('Pause all copying', f.length ? 'Stops new copies from every master you follow. Open copies stay open.' : 'You are not following anyone yet.', sw('pa', allPaused))
        + row('Confirm before auto-copy and live', 'Ask first when you switch to auto-copy or to a live account', sw('cf', ls.get('cpyNoConfirm') !== '1'))
        + '<p class="cs-hint">To close every open copy at once, use Close all copies under Portfolio, Open copies.</p>',
      wire(root) {
        root.querySelector('[data-f="pa"]').addEventListener('click', async (e) => { if (!f.length) return render(); const on = e.currentTarget.classList.contains('on'); if (await call('/api/copy/pause', { paused: !on })) { await loadMe(); } render(); });
        root.querySelector('[data-f="cf"]').addEventListener('click', (e) => { const on = e.currentTarget.classList.contains('on');
          if (on) return ask('Turning this off means auto-copy and live accounts switch on without a warning. Turn it off?', () => { ls.set('cpyNoConfirm', '1'); render(); });
          ls.del('cpyNoConfirm'); render(); });
      } };
  } };
  S['set-help'] = { draw() {
    const on = (me.engine === 'live' ? 'Live copying is on' : me.engine === 'demo' ? 'Demo copies only' : 'Copying is not switched on yet');
    return { sect: 'SETTINGS', title: 'Help and support', sub: 'Learn the basics or get a problem looked at.',
      body: row('How copy trading works', 'Follow, copy, protect, in four steps', '', { go: 'help-how', chev: true })
        + row('Glossary', 'Master, follower, manual, auto-copy and more', '', { go: 'help-gloss', chev: true })
        + row('Report a problem', 'Copies a short note with no personal details', '<button type="button" class="cs-chip" id="hrep">Copy</button>')
        + lab('About') + row('Copy engine', on, '') + row('Your setup', `${me.follower ? 'Follower' : ''}${me.follower && me.master ? ' and ' : ''}${me.master ? 'master' : ''}${me.follower || me.master ? '' : 'No role on yet'}, cTrader ${me.ctLinked ? (me.ctScope === 'trading' ? 'trading' : 'read-only') : 'not linked'}`, ''),
      wire(root) { root.querySelector('#hrep').onclick = () => {
        const txt = `Copy trading problem. Engine: ${me.engine}. Follower: ${me.follower ? 'on' : 'off'}. Master: ${me.master ? 'on' : 'off'}. cTrader: ${me.ctLinked ? me.ctScope : 'not linked'}. Following: ${fl().length}. What happened: `;
        if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => flash('Copied. Paste it into a message to the app owner and add what happened.'), () => flash(txt)); else flash(txt); }; } };
  } };
  S['help-how'] = { draw() {
    const need = (me.demoFirst && me.demoFirst.need) || 0;
    return { sect: 'HELP', title: 'How copy trading works', sub: 'Four steps.',
      body: row('1. Discover', 'Open Discover masters. Search, filter by risk and style, and read a master\'s page: results, terms, promised vs delivered and reviews.')
        + row('2. Follow', 'Choose demo or live and confirm. Every rule starts off. ' + (need ? `Live unlocks after ${need} closed copies on demo.` : 'Start on demo to practise for free.'))
        + row('3. Copy', 'Manual copy offers you each trade to accept or skip. Auto-copy places it for you. Both need your own rules to pass first.')
        + row('4. Protect and review', 'Account protection and each master\'s rules cap your risk. Portfolio shows your open copies, profit and history, and you can pause or close everything.') };
  } };
  const GLOSS = [['Master', 'A trader whose trades others can copy.'], ['Follower', 'Someone who copies a master\'s trades.'], ['Manual copy', 'Each trade is offered to you. Nothing is placed until you accept.'], ['Auto-copy', 'Trades are placed on your account by themselves. Needs cTrader linked with the trading permission.'],
    ['Reverse copy', 'Takes the opposite side of every trade. If the master wins, you lose.'], ['Account protection', 'Limits for your whole account, such as an equity stop, trade filters and trading hours.'], ['Equity stop', 'Pauses copying when your account falls by a set percentage.'], ['Demo and live', 'Demo uses virtual money. Live uses real money.'], ['Paused', 'A paused follow copies nothing new. Open copies stay open.']];
  S['help-gloss'] = { draw() { return { sect: 'HELP', title: 'Glossary', sub: 'Plain words for the terms in the app.', body: GLOSS.map(([t, d]) => row(t, d)).join('') }; } };

  // ---------------------------------------------------------------- Me
  // ---------------------------------------------------------------- Portfolio: money and positions. Dog tag pair on top, then the tabs that moved here from Home and Profile.
  S.portfolio = { draw() {
    const f = fl(), nf = f.length, nOn = f.filter((x) => x.mode === 'auto').length, net = f.reduce((t, x) => t + (Number(x.net) || 0), 0), copied = f.reduce((t, x) => t + (Number(x.copied) || 0), 0);
    const linked = !!me.ctLinked, trade = me.ctScope === 'trading', bal = me.balance;
    const rib1 = !linked ? ['NOT LINKED', 'ro'] : trade ? ['TRADING', 'tr'] : ['READ-ONLY', 'ro'];
    const eng = me.engine === 'live' ? 'Live copying on' : me.engine === 'demo' ? 'Demo copies only' : 'Copying not on yet';
    const tags = `<div class="cs-pt"><div class="cs-dt"><i class="cs-dt-hole"></i><div class="cs-dt-in"><span class="cs-dt-rb ${rib1[1]}">${rib1[0]}</span>
        <small class="cs-dt-l">BALANCE</small><div class="cs-big ${bal === null || bal === undefined ? 'mut' : ''}">${bal === null || bal === undefined ? '-' : balHidden() ? '\u2022\u2022\u2022\u2022\u2022\u2022' : Number(bal).toFixed(2)}</div><small class="cs-dt-s">${eng}</small></div></div>
      <div class="cs-dt"><i class="cs-dt-hole"></i><div class="cs-dt-in"><span class="cs-dt-rb ${nf ? 'tr' : 'ro'}">${nf ? `FOLLOWING ${nf}` : 'NO FOLLOWS'}</span>
        <small class="cs-dt-l">COPIED PROFIT</small><div class="cs-big ${copied ? (net >= 0 ? 'up' : 'down') : 'mut'}">${copied ? money(net) : '-'}<small>USD</small></div><small class="cs-dt-s">${copied} closed ${copied === 1 ? 'copy' : 'copies'}</small></div></div></div>`;
    return { sect: 'COPY TRADING · PORTFOLIO', title: 'Portfolio', sub: 'Your money and your copies.',
      body: tags + tagsOf((tg) => tg('ops', {}, 'pulse', 'Open copies', 'Copy offers and trades open now', me.pendingOffers ? String(me.pendingOffers) : '')      // the three doors are dog tags on chains, like Profile and Settings
        + tg('follows', {}, 'users', 'Masters I copy', nf ? `${nf} following, ${nOn} on auto-copy` : 'Nobody yet')
        + tg('ops-recent', {}, 'check', 'Copy history', 'What was copied, skipped or failed')) };
  } };
  S.me = { draw() {
    const mm = me.master, req = mm ? mm.requests.length : 0, nf = fl().length;
    return { sect: 'COPY TRADING · PROFILE', title: 'Profile', sub: 'Your setup.',
      body: tagsOf((tile) => tile('m-hub', {}, 'flag', 'Master profile', mm ? `${mm.followers} follower${mm.followers === 1 ? '' : 's'}` : 'Let others copy you', req ? String(req) : '')        + tile('f-hub', {}, 'id', 'Follower profile', me.follower ? (nf ? `Following ${nf}` : 'Not following anyone yet') : 'Copy other masters')) };
  } };
  // Follower profile: the follower's own corner of the Profile. Masters I copy now lives in Portfolio.
  S['f-hub'] = { draw() {
    const nf = fl().length, nOn = fl().filter((x) => x.mode === 'auto').length;
    if (!me.follower) return { sect: 'COPY TRADING · FOLLOWER PROFILE', title: 'Follower profile', sub: 'Copy the trades of masters you pick.', body: note('Switch the follower role on first. Then you can follow masters and set your own rules for each.'), foot: btn('Switch on the follower role', { id: 'fon' }),
      wire(root) { root.querySelector('#fon').onclick = async () => { if (await setRole('follower', true)) render(); }; } };
    return { sect: 'COPY TRADING · FOLLOWER PROFILE', title: 'Follower profile', sub: nf ? `Following ${nf} master${nf === 1 ? '' : 's'}` : 'Nobody yet.',
      body: tagsOf((tile) => tile('discover', {}, 'scope', 'Discover masters', 'See who is worth following')) };
  } };
  // Symbols settings: every symbol cTrader offers, grouped by index (asset class) and sub-index (category), with how many are on in each. With "Copy only these symbols" on,
  // a master's trade on any other symbol is skipped (for every master you follow).
  // Shared symbol picker: every symbol cTrader offers, grouped by index and sub-index, each with an on/off switch. Used by Profile > Symbols and by Master profile > Public profile.
  // onPick() runs when the person switches something on. Returns the Set of symbols that are on.
  const symPickerHtml = (d) => '<div id="symbody">' + (d ? '' : note('The list of cTrader symbols could not be loaded. Link cTrader to load it. You can still type a symbol in the box.') + '<div class="row"><button type="button" class="btn sm" data-ctlink>LINK CTRADER</button></div>')
    + '<input class="cs-in" id="symq" type="search" placeholder="Search, or type a symbol" autocomplete="off" autocapitalize="characters" spellcheck="false">'
    + '<div class="cs-chips"><button type="button" class="cs-chip" id="symon">Only those on</button><button type="button" class="cs-chip" id="symall">Turn these on</button><button type="button" class="cs-chip" id="symclr">Turn all off</button></div>'
    + '<p class="cs-hint" id="symcount"></p><div id="symlist"></div></div>';
  const symPicker = (root, d, initial, onPick) => {
        const known = new Map(((d && d.symbols) || []).map((x) => [symNorm(x.name), x])), sel = new Set(symParse(initial)), MAX = 200, OTHER = 'Other';
        const box = root.querySelector('#symlist'), qin = root.querySelector('#symq'), cnt = root.querySelector('#symcount'), bOn = root.querySelector('#symon');
        // index -> sub-index -> symbols. Symbols you typed that cTrader does not list go under Other. Without any grouping from cTrader everything sits in one list.
        const tree = new Map(), put = (k, grp, sub) => { grp = grp || OTHER; if (!tree.has(grp)) tree.set(grp, new Map()); const m = tree.get(grp); if (!m.has(sub)) m.set(sub, []); m.get(sub).push(k); };
        const grouped = [...known.values()].some((x) => x.group || x.sub);
        known.forEach((x, k) => grouped ? put(k, x.group, x.sub || '') : put(k, 'All symbols', ''));
        const extras = () => [...sel].filter((k) => !known.has(k));
        let onlyOn = false, matches = [], open = new Set(), ids = {};
        const paint = () => {
          const needle = qin.value.trim().toLowerCase(), key = symNorm(qin.value), filtering = !!(needle || onlyOn);
          const hit = (k) => (!onlyOn || sel.has(k)) && (!needle || k.toLowerCase().includes(needle) || ((known.get(k) || {}).description || '').toLowerCase().includes(needle));
          const t = new Map([...tree].map(([gn, m]) => [gn, new Map([...m].map(([sn, ks]) => [sn, ks.slice()]))]));
          const ex = extras(); if (ex.length) { if (!t.has(OTHER)) t.set(OTHER, new Map()); const m = t.get(OTHER); m.set('Added by you', [...(m.get('Added by you') || []), ...ex]); }
          matches = []; ids = {};
          const cn = (ks) => `<b class="cs-val ${ks.filter((k) => sel.has(k)).length ? 'up' : 'mut'}">${ks.filter((k) => sel.has(k)).length}/${ks.length}</b>`;
          const rowFor = (k) => { const x = known.get(k); return row(esc(x ? x.name : k), x ? (x.description && x.description !== x.name ? esc(x.description) : '') : 'Added by you', `<button type="button" class="cs-sw${sel.has(k) ? ' on' : ''}" role="switch" aria-checked="${sel.has(k) ? 'true' : 'false'}" aria-label="${esc(k)}" data-s="${esc(k)}"></button>`); };
          const head = (id, title, ks, lvl) => `<div class="cs-r cs-go" data-gt="${id}" style="${lvl ? 'padding-left:18px' : ''}"><span class="cs-tx"><b>${esc(title)}</b></span>${cn(ks)}<svg class="cs-i cs-ch" viewBox="0 0 24 24" aria-hidden="true" style="${open.has(id) || filtering ? 'transform:rotate(90deg)' : ''}">${IC.chev}</svg></div>`;
          const bulk = (id) => `<div class="cs-chips" style="padding-left:18px"><button type="button" class="cs-chip" data-bon="${id}">All on</button><button type="button" class="cs-chip" data-boff="${id}">All off</button></div>`;
          const add = key.length >= 2 && !known.has(key) && !sel.has(key) ? `<div class="cs-r"><span class="cs-tx"><b>${esc(key)}</b><span>Not in the cTrader list. Add it anyway</span></span><button type="button" class="cs-btn ghost sm" id="symadd">${ico('plus')}Add</button></div>` : '';
          let html = '', gi = 0;
          for (const [gn, subs] of [...t].sort((a, b) => (a[0] === OTHER) - (b[0] === OTHER) || nat(a[0], b[0]))) {
            const gid = 'g' + gi++, gAll = [...subs.values()].flat(), gHit = gAll.filter(hit); if (!gHit.length) continue;
            const gOpen = open.has(gid) || filtering; ids[gid] = gHit; matches.push(...gHit);
            html += head(gid, gn, gAll, 0);
            if (!gOpen) continue;
            let si = 0, flat = !(subs.size > 1 || [...subs.keys()][0]);
            html += bulk(gid);
            for (const [sn, ks] of [...subs].sort((a, b) => nat(a[0], b[0]))) {
              const sid = gid + 's' + si++, sHit = ks.filter(hit).sort((a, b) => nat((known.get(a) || { name: a }).name, (known.get(b) || { name: b }).name)); if (!sHit.length) continue; ids[sid] = sHit;
              const sub = !!sn || subs.size > 1;
              if (sub) { html += head(sid, sn || OTHER, ks, 1); if (!(open.has(sid) || filtering)) continue; html += bulk(sid); }
              html += sHit.slice(0, MAX).map(rowFor).join('') + (sHit.length > MAX ? `<p class="cs-hint">Showing the first ${MAX} of ${sHit.length}. Search to narrow it down.</p>` : '');
            }
          }
          box.innerHTML = (matches.length ? '' : add) + html + (!matches.length && !add ? '<p class="cs-empty">No symbol matches.</p>' : '');
          cnt.textContent = `${sel.size} switched on${known.size ? ` of ${known.size}` : ''}`; bOn.classList.toggle('on', onlyOn);
        };
        const bulkSet = (id, v) => { (ids[id] || []).forEach((k) => (v ? sel.add(k) : sel.delete(k))); if (v && (ids[id] || []).length) onPick(); paint(); };
        box.onclick = (e) => {
          const sw1 = e.target.closest('[data-s]');
          if (sw1) { const k = sw1.dataset.s; if (sel.has(k)) sel.delete(k); else { sel.add(k); onPick(); } paint(); return; }
          const h = e.target.closest('[data-gt]'); if (h) { const id = h.dataset.gt; if (open.has(id)) open.delete(id); else open.add(id); paint(); return; }
          const bo = e.target.closest('[data-bon]'), bf = e.target.closest('[data-boff]');
          if (bo) return bulkSet(bo.dataset.bon, true); if (bf) return bulkSet(bf.dataset.boff, false);
          if (e.target.closest('#symadd')) { sel.add(symNorm(qin.value)); onPick(); qin.value = ''; paint(); }
        };
        qin.addEventListener('input', paint);
        qin.onkeydown = (e) => { if (e.key === 'Enter') { const a = box.querySelector('#symadd'); if (a) a.click(); } };
        bOn.onclick = () => { onlyOn = !onlyOn; paint(); };
        root.querySelector('#symall').onclick = () => { matches.forEach((k) => sel.add(k)); if (matches.length) onPick(); paint(); };
        root.querySelector('#symclr').onclick = () => { sel.clear(); paint(); };
        paint();
        return sel;
  };
  // Hex picker for Master profile > Instruments I trade: the same honeycomb as the Combat Station Arsenal (categories, then sub-categories, then the symbols with their on/off switches).
  // Each hex shows how many symbols are on out of how many it holds, and glows brighter once something inside it is on. Returns the Set of symbols that are on.
  const HXC = ['#8FD14F', '#E3C16A', '#E8745A', '#6FA8DC', '#B28DDB', '#E39A5A', '#A3C46B', '#A0A78A', '#D98AAE'];
  const hexPts = (cx, cy, R) => [0, 1, 2, 3, 4, 5].map((k) => { const a = (k * 60 - 30) * Math.PI / 180; return (cx + R * Math.cos(a)).toFixed(1) + ',' + (cy + R * Math.sin(a)).toFixed(1); }).join(' ');
  const hexLines = (n) => {      // the name on one or two lines (10 characters a line), as in the Arsenal
    const words = String(n).replace(/cryptocurrenc(y|ies)/i, 'Crypto').replace(/commodit(y|ies)/i, 'Commod.').split(/\s+/).filter(Boolean), lines = [];
    for (const w of words) { const last = lines.length - 1; if (last >= 0 && (lines[last] + ' ' + w).length <= 10) lines[last] += ' ' + w; else lines.push(w); }
    const two = lines.slice(0, 2); if (lines.length > 2) two[1] += '.';
    return two.map((l) => (l.length > 10 ? l.slice(0, 9) + '.' : l));
  };
  const hexG = (cx, cy, R, col, name, count, op, attr) => {
    const ln = hexLines(name), fs = ln.some((l) => l.length > 8) ? 10.5 : 12, top = cy - (ln.length === 2 ? 15 : 7);
    return `<g class="hx" ${attr}><title>${esc(name)}</title><polygon points="${hexPts(cx, cy, R)}" fill="${col}" fill-opacity="${op}" stroke="${col}" stroke-width="1.5" stroke-linejoin="round"/>${ln.map((l, k) => `<text x="${cx.toFixed(1)}" y="${(top + k * 13).toFixed(1)}" class="hx-n" style="font-size:${fs}px">${esc(l)}</text>`).join('')}<text x="${cx.toFixed(1)}" y="${(cy + (ln.length === 2 ? 17 : 12)).toFixed(1)}" class="hx-c">${count}</text></g>`;
  };
  const hexGrid = (items, colOf, aria, attrOf) => { const rows = Math.ceil(items.length / 3), H = 56 + (rows - 1) * 76 + 56; return `<svg class="hx-svg" viewBox="0 0 380 ${H}" role="group" aria-label="${esc(aria)}">${items.map((it, i) => hexG(77 + (i % 3) * 90 + (Math.floor(i / 3) % 2 ? 45 : 0), 56 + Math.floor(i / 3) * 76, 43, colOf(i), it.name, it.count, it.on ? .45 : .22, attrOf(it, i))).join('')}</svg>`; };
  const symHexHtml = () => '<div id="symbody"><input class="cs-in" id="symq" type="search" placeholder="Search, or type a symbol" autocomplete="off" autocapitalize="characters" spellcheck="false">'
    + '<div class="cs-chips"><button type="button" class="cs-chip" id="symon">Only those on</button><button type="button" class="cs-chip" id="symclr">Turn all off</button></div>'
    + '<p class="cs-hint" id="symcount"></p><div id="symtop"></div><div id="symlist"></div></div>';
  const symHexPicker = (root, d, initial, onPick) => {
    const known = new Map(((d && d.symbols) || []).map((x) => [symNorm(x.name), x])), sel = new Set(symParse(initial)), MAX = 200, OTHER = 'Other';
    const qin = root.querySelector('#symq'), top = root.querySelector('#symtop'), box = root.querySelector('#symlist'), cnt = root.querySelector('#symcount'), bOn = root.querySelector('#symon');
    const tree = new Map(), put = (k, grp, sub) => { grp = grp || OTHER; if (!tree.has(grp)) tree.set(grp, new Map()); const m = tree.get(grp); if (!m.has(sub)) m.set(sub, []); m.get(sub).push(k); };
    const grouped = [...known.values()].some((x) => x.group || x.sub);
    known.forEach((x, k) => grouped ? put(k, x.group, x.sub || '') : put(k, 'All symbols', ''));
    const nm = (k) => (known.get(k) || { name: k }).name, onIn = (ks) => ks.filter((k) => sel.has(k)).length;
    let grp = null, sub = null, allSel = false, onlyOn = false, shown = [];
    const paint = () => {
      const needle = qin.value.trim().toLowerCase(), key = symNorm(qin.value), searching = !!(needle || onlyOn);
      const t = new Map([...tree].map(([gn, m]) => [gn, new Map([...m].map(([sn, ks]) => [sn, ks.slice()]))]));
      const ex = [...sel].filter((k) => !known.has(k)); if (ex.length) { if (!t.has(OTHER)) t.set(OTHER, new Map()); const m = t.get(OTHER); m.set('Added by you', [...(m.get('Added by you') || []), ...ex]); }
      const gnames = [...t.keys()].sort((a, b) => (a === OTHER) - (b === OTHER) || nat(a, b)), single = gnames.length === 1;
      if (single && grp === null) grp = gnames[0];
      if (grp !== null && !t.has(grp)) { grp = single ? gnames[0] : null; sub = null; allSel = false; }
      const snames = (g) => [...t.get(g).keys()].sort(nat), subs = grp !== null ? snames(grp) : [];
      if (sub !== null && !(t.get(grp) || new Map()).has(sub)) sub = null;
      const gcol = (g) => HXC[Math.max(0, gnames.indexOf(g)) % HXC.length];
      const scol = (g, s) => HXC[(Math.max(0, gnames.indexOf(g)) + 1 + Math.max(0, snames(g).indexOf(s))) % HXC.length];
      const all = (g) => [...t.get(g).values()].flat();
      const hit = (k) => (!onlyOn || sel.has(k)) && (!needle || k.toLowerCase().includes(needle) || ((known.get(k) || {}).description || '').toLowerCase().includes(needle));
      const mode = searching ? 'list' : grp === null ? 'grid' : (sub === null && !allSel && subs.length > 1) ? 'subs' : 'list';
      const canUp = !(single && sub === null && !allSel);
      const bar = (title) => `<div class="st-bar">${canUp ? `<button type="button" class="st-back" id="symup" aria-label="Back">${ico('back')}</button>` : ''}<b>${title}</b></div>`;
      let rows = [], topHtml = '';
      if (mode === 'grid') {
        topHtml = hexGrid(gnames.map((g) => ({ name: g, count: `${onIn(all(g))}/${all(g).length}`, on: onIn(all(g)) > 0 })), (i) => gcol(gnames[i]), 'Categories', (it) => `data-g="${esc(it.name)}"`) + '<p class="small st-hxk">Tap a category, then switch on the symbols you trade.</p>';
      } else if (mode === 'subs') {
        topHtml = bar(esc(grp)) + hexGrid(subs.map((k) => { const ks = t.get(grp).get(k); return { name: k || OTHER, key: k, count: `${onIn(ks)}/${ks.length}`, on: onIn(ks) > 0 }; }), (i) => scol(grp, subs[i]), grp + ' sub-categories', (it) => `data-k="${esc(it.key)}"`)
          + `<p class="small st-hxk">Tap a sub-category to see its symbols.</p><div class="row"><button type="button" class="btn sm ghost" id="symallsub">ALL ${esc(grp.toUpperCase())}</button></div>`;
      } else {
        if (searching) { for (const g of gnames) rows.push(...all(g).filter(hit)); }
        else rows = (sub !== null ? t.get(grp).get(sub) : all(grp)).slice();
        rows = [...new Set(rows)].sort((a, b) => nat(nm(a), nm(b)));
        const title = searching ? '' : `${esc(grp)}${sub !== null ? ' &rsaquo; <span style="color:' + scol(grp, sub) + '">' + esc(sub || OTHER) + '</span>' : ''}`;
        topHtml = (searching ? '' : bar(title)) + (rows.length ? `<div class="cs-chips"><button type="button" class="cs-chip" id="symbon2">${searching ? 'Turn these on' : 'All on'}</button><button type="button" class="cs-chip" id="symboff2">${searching ? 'Turn these off' : 'All off'}</button></div>` : '');
      }
      shown = rows;
      const rowFor = (k) => { const x = known.get(k); return row(esc(x ? x.name : k), x ? (x.description && x.description !== x.name ? esc(x.description) : '') : 'Added by you', `<button type="button" class="cs-sw${sel.has(k) ? ' on' : ''}" role="switch" aria-checked="${sel.has(k) ? 'true' : 'false'}" aria-label="${esc(k)}" data-s="${esc(k)}"></button>`); };
      const add = searching && key.length >= 2 && !known.has(key) && !sel.has(key) ? `<div class="cs-r"><span class="cs-tx"><b>${esc(key)}</b><span>Not in the cTrader list. Add it anyway</span></span><button type="button" class="cs-btn ghost sm" id="symadd">${ico('plus')}Add</button></div>` : '';
      top.innerHTML = topHtml;
      box.innerHTML = mode === 'list' ? (rows.length ? '' : add) + rows.slice(0, MAX).map(rowFor).join('') + (rows.length > MAX ? `<p class="cs-hint">Showing the first ${MAX} of ${rows.length}. Search to narrow it down.</p>` : '') + (!rows.length && !add ? '<p class="cs-empty">No symbol matches.</p>' : '') : '';
      cnt.textContent = `${sel.size} switched on${known.size ? ` of ${known.size}` : ''}`; bOn.classList.toggle('on', onlyOn);
    };
    const bulkSet = (v) => { shown.forEach((k) => (v ? sel.add(k) : sel.delete(k))); if (v && shown.length) onPick(); paint(); };
    top.onclick = (e) => {
      const hx = e.target.closest('.hx');
      if (hx) { if (hx.dataset.g !== undefined) { grp = hx.dataset.g; sub = null; allSel = false; } else if (hx.dataset.k !== undefined) sub = hx.dataset.k; paint(); return; }
      if (e.target.closest('#symup')) { if (sub !== null || allSel) { sub = null; allSel = false; } else grp = null; paint(); return; }
      if (e.target.closest('#symallsub')) { allSel = true; paint(); return; }
      if (e.target.closest('#symbon2')) return bulkSet(true);
      if (e.target.closest('#symboff2')) return bulkSet(false);
    };
    box.onclick = (e) => {
      const sw1 = e.target.closest('[data-s]');
      if (sw1) { const k = sw1.dataset.s; if (sel.has(k)) sel.delete(k); else { sel.add(k); onPick(); } paint(); return; }
      if (e.target.closest('#symadd')) { sel.add(symNorm(qin.value)); onPick(); qin.value = ''; paint(); }
    };
    qin.addEventListener('input', paint);
    qin.onkeydown = (e) => { if (e.key === 'Enter') { const a = box.querySelector('#symadd'); if (a) a.click(); } };
    bOn.onclick = () => { onlyOn = !onlyOn; paint(); };
    root.querySelector('#symclr').onclick = () => { sel.clear(); paint(); };
    paint();
    return sel;
  };
  S.symbols = { load: () => api('/api/copy/symbols'), draw(p, d) {
    const g = G(), on = !!g.symbolsOnly;
    return { sect: 'COPY TRADING · SETTINGS', title: 'Symbol filter', sub: 'Which symbols your account copies.',
      body: row('Copy only these symbols', 'Off: every symbol a master trades is copied', sw('only', on))
        + symPickerHtml(d),
      foot: btn('Save', { id: 'symsave' }),
      wire(root) {
        const only = root.querySelector('[data-f="only"]'), body = root.querySelector('#symbody');
        const dim = () => { body.style.opacity = only.classList.contains('on') ? '' : '0.55'; };
        const turnOn = () => { if (!only.classList.contains('on')) { only.classList.add('on'); only.setAttribute('aria-checked', 'true'); dim(); } };      // picking a symbol means you want the list to apply
        const sel = symPicker(root, d, g.symbols, turnOn);
        only.addEventListener('click', dim); dim();
        root.querySelector('#symsave').onclick = () => {
          const go2 = async () => { if (await saveGuard({ symbolsOnly: only.classList.contains('on'), symbols: [...sel] })) { msg = 'Symbols saved.'; popTo('me'); } };
          if (only.classList.contains('on') && !sel.size) return ask('No symbol is switched on, so nothing will be copied. Save anyway?', go2); go2();
        };
      } };
  } };
  // Per-symbol preferences: the person's own settings for one symbol, over every master they copy. 0 = use the normal rule.
  const prefCount = (g) => Object.keys(g.symbolPrefs || {}).length;
  const prefOf = (s) => ({ side: 'both', lot: 0, maxLot: 0, maxOpen: 0, slPips: 0, tpPips: 0, trailPips: 0, beAt: 0, ...(G().symbolPrefs || {})[s] });
  const prefSum = (s) => {
    const p = prefOf(s), a = [];
    if (p.side !== 'both') a.push(`${p.side} only`);
    if (p.lot) a.push(`${p.lot} lot`); if (p.maxLot) a.push(`max ${p.maxLot} lot`); if (p.maxOpen) a.push(`max ${p.maxOpen} open`);
    if (p.slPips) a.push(`SL ${p.slPips}p`); if (p.tpPips) a.push(`TP ${p.tpPips}p`); if (p.trailPips) a.push(`trail ${p.trailPips}p`); if (p.beAt) a.push(`break-even ${p.beAt}p`);
    return a.join(', ') || 'Normal rules';
  };
  const savePref = (s, patch) => saveGuard({ symbolPrefs: { [s]: patch } });
  S['sym-prefs'] = { load: () => api('/api/copy/symbols').catch(() => null), draw(p, d) {
    const names = new Map(((d && d.symbols) || []).map((x) => [symNorm(x.name), x.name])), name = (k) => names.get(k) || k;
    const item = (k, sub) => row(esc(name(k)), esc(sub), '', { go: 'sym-pref', p: { s: k, n: name(k) }, chev: true });
    return { sect: 'COPY TRADING · SETTINGS', title: 'Per-symbol preferences', sub: 'Search a symbol to give it its own settings.',
      body: '<input class="cs-in" id="prefq" type="search" placeholder="Search a symbol" autocomplete="off" spellcheck="false"><div id="preflist"></div>',
      wire(root) {
        const q = root.querySelector('#prefq'), box = root.querySelector('#preflist'), mine = Object.keys(G().symbolPrefs || {});
        const paint = () => {
          const needle = q.value.trim().toLowerCase(), key = symNorm(q.value);
          if (!needle) box.innerHTML = mine.length ? mine.map((k) => item(k, prefSum(k))).join('') : '<p class="cs-empty">No symbol has its own settings yet.</p>';
          else {
            const hits = [...new Set([...names.keys(), ...mine])].filter((k) => name(k).toLowerCase().includes(needle) || (key && k.includes(key))).slice(0, 20);
            if (!hits.length && key.length >= 2) hits.push(key);      // not in the cTrader list (or the list did not load): still allow it
            box.innerHTML = hits.map((k) => item(k, prefSum(k))).join('');
          }
          wire(box);
        };
        q.addEventListener('input', paint); paint();
      } };
  } };
  S['sym-pref'] = { draw(p) {
    const v = prefOf(p.s);
    const num2 = (label, sub, f, o) => row(label, sub, stp(f, v[f], { ...o, label }));
    return { sect: 'SYMBOL SETTINGS', title: esc(p.n), sub: '0 = use your normal rule.',
      body: lab('Trades to copy') + seg('side', [['both', 'Buy and sell'], ['buy', 'Buy only'], ['sell', 'Sell only']], v.side, { wrap: true })
        + num2('Lot size', 'Same lot every time', 'lot', { step: 0.01, dp: 3, max: 1000, unit: 'lot' })
        + num2('Max lot per trade', '', 'maxLot', { step: 0.05, dp: 3, max: 1000, unit: 'lot' })
        + num2('Max open copies', '', 'maxOpen', { step: 1, max: 50 })
        + row('Exits', 'Stop loss, take profit, trailing', '', { go: 'sym-exits', p, chev: true }),
      foot: btn('Save', { id: 'psave' }) + lnk('Reset to normal rules', 'preset'),
      wire(root) {
        root.querySelector('#psave').onclick = async () => { if (await savePref(p.s, collect(root))) { msg = 'Saved.'; popTo('sym-prefs'); } };
        root.querySelector('#preset').onclick = async () => { if (await savePref(p.s, null)) { msg = 'Back to your normal rules.'; popTo('sym-prefs'); } };
        // keep what was typed here when moving on to Exits
        const exits = root.querySelector('[data-go="sym-exits"]'); exits.onclick = async () => { if (await savePref(p.s, collect(root))) go('sym-exits', p); };
      } };
  } };
  S['sym-exits'] = { draw(p) {
    const v = prefOf(p.s), f = (label, sub, k) => row(label, sub, stp(k, v[k], { step: 1, dp: 1, max: 10000, unit: 'pips', label }));
    return { sect: 'SYMBOL SETTINGS', title: 'Exits', sub: `${esc(p.n)}. 0 = use your normal rule.`,
      body: f('Stop loss', 'Replaces the master\'s', 'slPips') + f('Take profit', 'Replaces the master\'s', 'tpPips') + f('Trailing stop', 'Follows the price', 'trailPips') + f('Break-even', 'Move stop to entry at', 'beAt'),
      foot: btn('Save', { id: 'esave' }),
      wire(root) { root.querySelector('#esave').onclick = async () => { if (await savePref(p.s, collect(root))) { msg = 'Exits saved.'; popTo('sym-pref', p); } }; } };
  } };
  S.accounts = { draw() {
    return { sect: 'COPY TRADING · SETTINGS', title: 'Linked accounts', sub: 'Where trades are placed.', body: '<div id="ctacct"></div><div id="dacct"></div>',
      wire(root) { CTraderAcct.mount(root.querySelector('#ctacct')); DerivAcct.mount(root.querySelector('#dacct'));
        setTimeout(() => { const a = root.querySelector('#ctacct'), d = root.querySelector('#dacct'); if (a && d && !a.children.length && !d.children.length) a.innerHTML = note('Linking accounts is not switched on for this app yet. The owner sets it up in the server settings.'); }, 2500); } };
  } };
  S.roles = { draw() {
    const mm = me.master;
    return { sect: 'COPY TRADING · SETTINGS', title: 'Roles', sub: 'What do you want to do?',
      body: row('Follower', 'Copy masters', sw('fol', me.follower)) + row('Master', 'Let others copy you', sw('mas', !!mm)) + note('Trades the app copies for you stay with you, unless you switch on Re-share copied trades under Master profile.', 'ok'),
      wire(root) {
        root.querySelector('[data-f="fol"]').addEventListener('click', (e) => { const on = e.currentTarget.classList.contains('on');
          if (on) setRole('follower', true).then(render); else ask('Switch off the follower role? Your follows are kept but stop working.', async () => { await setRole('follower', false); render(); }); if (!on) render(); });
        root.querySelector('[data-f="mas"]').addEventListener('click', (e) => { const on = e.currentTarget.classList.contains('on');
          if (on) setRole('master', true, mfields(null)).then(render); else ask('Switch off the master role? Followers stay linked but nothing is copied from you.', async () => { await setRole('master', false); render(); }); if (!on) render(); });
      } };
  } };
  const NOTES = [['opened', 'Copies opened'], ['closed', 'Copies closed'], ['skipped', 'Skipped trades'], ['errors', 'Errors & failed copies'], ['notes', 'Trade comments'], ['master', 'Followers and requests']];
  // Notifications: the same six switches for my own Telegram chat and for each extra group or channel (up to 5), so a channel can get only copies opened and closed, say.
  const DEST_MAX = 5, onCount = (n) => NOTES.filter(([k]) => n[k]).length;
  const destOf = (chat) => (me.dests || []).find((d) => d.chat === chat);
  S.alerts = { draw() {
    const ds = me.dests || [];
    return { sect: 'COPY TRADING · SETTINGS', title: 'Notifications', sub: 'Telegram messages. Choose what is sent, and where.',
      body: lab('My Telegram chat') + NOTES.map(([k, n]) => row(n, '', sw('n:' + k, me.notify[k]))).join('')
        + lab('Groups and channels')
        + (ds.length ? ds.map((d) => row(esc(d.title), `${d.type === 'channel' ? 'Channel' : 'Group'}, ${onCount(d.notify)} of ${NOTES.length} on${d.error ? ' &middot; <span class="down">cannot send</span>' : ''}`, '', { go: 'alert-dest', p: { chat: d.chat }, chev: true })).join('') : '<p class="cs-hint">None yet. Add a Telegram group or channel to get the same messages there too.</p>')
        + (ds.length < DEST_MAX ? row('Add a group or channel', 'Pick what it receives', '', { go: 'alert-add', chev: true }) : '<p class="cs-hint">You can add up to ' + DEST_MAX + '. Remove one to add another.</p>'),
      wire(root) { root.querySelectorAll('.cs-sw').forEach((b) => b.addEventListener('click', async () => { const k = b.dataset.f.slice(2), on = b.classList.contains('on'); if (await call('/api/copy/notify', { [k]: on })) await loadMe(); else render(); })); } };
  } };
  S['alert-dest'] = { draw(p) {
    const d = destOf(p.chat); if (!d) return gone;
    return { sect: 'COPY TRADING · NOTIFICATIONS', title: esc(d.title), sub: `${d.type === 'channel' ? 'Channel' : 'Group'}. Only the messages switched on are sent here.`,
      body: (d.error ? note(`The last message did not arrive: ${esc(d.error)}`) : '') + NOTES.map(([k, n]) => row(n, '', sw('n:' + k, d.notify[k]))).join(''),
      foot: btn('Send a test message', { id: 'dtest', cls: 'ghost' }) + lnk('Remove this chat', 'drem'),
      wire(root) {
        root.querySelectorAll('.cs-sw').forEach((b) => b.addEventListener('click', async () => { const k = b.dataset.f.slice(2), on = b.classList.contains('on'); if (await call('/api/copy/dest/notify', { chat: p.chat, [k]: on })) await loadMe(); else render(); }));
        root.querySelector('#dtest').onclick = async () => { const r = await call('/api/copy/dest/test', { chat: p.chat }); if (r) { await loadMe(); msg = 'Test message sent.'; render(); } else await refresh(); };
        root.querySelector('#drem').onclick = () => ask('Stop sending messages to this chat?', async () => { if (await call('/api/copy/dest/remove', { chat: p.chat })) { await loadMe(); msg = 'Removed.'; popTo('alerts'); } });
      } };
  } };
  S['alert-add'] = { draw() {
    return { sect: 'COPY TRADING · NOTIFICATIONS', title: 'Add a group or channel', sub: 'You must be an admin of it.',
      body: lab('Telegram group') + '<p class="cs-hint">Add this bot to the group, then send <b>/linkalerts</b> in the group. It links itself.</p>'
        + lab('Telegram channel') + '<p class="cs-hint">Add this bot to the channel as an admin that can post messages. Then type the channel @username here. A private channel needs its number, which starts with -100.</p>'
        + '<input class="cs-in" data-f="chat" placeholder="@mychannel" autocapitalize="none" autocomplete="off" spellcheck="false" aria-label="Channel or group username">'
        + '<p class="cs-hint">Every message is on to start. Open the chat afterwards to switch some off.</p>',
      foot: btn('Add', { id: 'dadd' }),
      wire(root) { root.querySelector('#dadd').onclick = async (e) => { const v = collect(root); if (!String(v.chat || '').trim()) return flash('Type the channel or group @username.'); e.target.disabled = true; const r = await call('/api/copy/dest/add', { chat: v.chat }); e.target.disabled = false; if (r) { await loadMe(); msg = 'Added. A first message was sent there.'; popTo('alerts'); } }; } };
  } };

  // ---------------------------------------------------------------- my master page
  S['m-hub'] = { draw() {
    const mm = me.master;
    if (!mm) return { sect: 'COPY TRADING · PROFILE', title: 'Master profile', sub: 'Let others copy your trades.', body: note('Switch the master role on first. Others can then find and follow you.'), foot: btn('Switch on the master role', { id: 'mon' }),
      wire(root) { root.querySelector('#mon').onclick = async () => { if (await setRole('master', true, mfields(null))) render(); }; } };
    const ru = mm.rules || {};
    return { sect: 'COPY TRADING · MASTER PROFILE', title: 'Master profile', sub: mm.sharingPaused ? '<span class="down">Sharing is paused</span>' : `${mm.followers} follower${mm.followers === 1 ? '' : 's'}`,
      body: tagsOf((tile) => tile('m-page', {}, 'id', 'Public profile', esc(mm.headline || 'Headline, about, style')) + tile('m-symbols', {}, 'scope', 'Instruments I trade', symParse(mm.symbols).length ? `${symParse(mm.symbols).length} on, followers see them` : 'Switch on the ones you trade') + tile('m-who', {}, 'users', 'Follower settings', `${mm.open ? 'Taking new followers' : 'Closed'}, ${mm.approval ? 'you approve each' : 'anyone'}`)
        + tile('m-sl', {}, 'shield', 'Follower protection', ru.requireSl === 'off' ? 'No stop loss rule' : ru.requireSl === 'block' ? 'Stop loss required' : 'Stop loss flagged') + tile('m-promise', {}, 'flag', 'Risk limits', ru.declaredDdPct ? `Drawdown up to ${ru.declaredDdPct}%` : 'Drawdown, open trades, lot size')
        + tile('m-pass', {}, 'link', 'Re-share copied trades', ru.passOn ? 'Shared with my followers' : 'Kept to myself') + tile('m-requests', {}, 'bell', 'Pending followers', mm.requests.length ? `${mm.requests.length} waiting` : 'None waiting', mm.requests.length ? String(mm.requests.length) : '') + tile('m-notes', {}, 'pulse', 'Trade comments', 'Tell followers why')),
      foot: btn(`${ico('share')}Share my page`, { id: 'mshare', cls: 'ghost' }) + lnk('Switch off the master role', 'moff'),
      wire(root) {
        root.querySelector('#mshare').onclick = async () => { try { const p = await api('/api/copy/master?id=' + me.id); share(p.shareUrl, me.name); } catch (e) { flash(e.message); } };
        root.querySelector('#moff').onclick = () => ask('Switch off the master role? Followers stay linked but nothing is copied from you.', async () => { if (await setRole('master', false)) { stack = [{ name: 'home', params: {} }, { name: 'me', params: {} }]; render(); } });
      } };
  } };
  S['m-page'] = { draw() {
    const mm = me.master; if (!mm) return gone;
    return { sect: 'MASTER PROFILE', title: 'Public profile', sub: 'What others see first.',
      body: `${lab('Headline')}<input class="cs-in" data-f="headline" maxlength="80" placeholder="e.g. gold scalper, tight stops" value="${esc(mm.headline)}">${lab('About your trading')}<textarea class="cs-in" data-f="bio" maxlength="200" rows="3" placeholder="Strategy, hours, risk habits">${esc(mm.bio)}</textarea>`
        + lab('Style') + seg('style', [['', 'Not set'], ...Object.entries(STYLES)], mm.style, { wrap: true }),
      foot: btn('Save', { id: 'msave' }), wire(root) { root.querySelector('#msave').onclick = async () => { const v = collect(root); if (await setRole('master', true, mfields(mm, { headline: v.headline, bio: v.bio, style: v.style }))) { msg = 'Saved.'; popTo('m-hub'); } }; } };
  } };
  // The symbols a master trades: his own sub menu. Every symbol cTrader offers, laid out as the Arsenal honeycomb (categories, sub-categories, symbols); the ones switched on show on his page for followers.
  S['m-symbols'] = { load: () => api('/api/copy/symbols').catch(() => null), draw(p, d) {
    const mm = me.master; if (!mm) return gone;
    const have = !!(d && d.symbols && d.symbols.length), n = symParse(mm.symbols).length;
    return { sect: 'MASTER PROFILE', title: 'Instruments I trade', sub: 'Followers see these on your page.',
      body: `<div class="cs-big ${n ? 'up' : 'mut'}" id="symbig">${n}<small>SYMBOL${n === 1 ? '' : 'S'} ON &middot; SHOWN TO FOLLOWERS</small></div>`
        + (have ? symHexHtml() : `${d ? '' : note('The cTrader symbol list could not be loaded. Link cTrader to pick from the full list. You can type symbols here meanwhile.') + '<div class="row"><button type="button" class="btn sm" data-ctlink>LINK CTRADER</button></div>'}<input class="cs-in" data-f="symbols" maxlength="${SYMMAX}" placeholder="e.g. XAUUSD EURUSD US30" value="${esc(mm.symbols)}">`),
      foot: btn('Save', { id: 'msave' }),
      wire(root) {
        let sel = null; const big = root.querySelector('#symbig');
        if (have) {
          sel = symHexPicker(root, d, mm.symbols, () => {});
          const count = () => { big.className = `cs-big ${sel.size ? 'up' : 'mut'}`; big.innerHTML = `${sel.size}<small>SYMBOL${sel.size === 1 ? '' : 'S'} ON &middot; SHOWN TO FOLLOWERS</small>`; };
          root.addEventListener('click', () => setTimeout(count, 0));
        }
        root.querySelector('#msave').onclick = async () => {
          const symbols = sel ? [...sel].join(' ') : collect(root).symbols;
          if (await setRole('master', true, mfields(mm, { symbols }))) { msg = 'Saved.'; popTo('m-hub'); }
        };
      } };
  } };
  S['m-who'] = { draw() {
    const mm = me.master; if (!mm) return gone;
    return { sect: 'MASTER PROFILE', title: 'Follower settings', sub: 'Shown on your public profile.',
      body: lab('Followers copy your') + seg('feed', [['demo', 'Demo trades'], ['live', 'Live trades']], mm.feed) + row('Taking new followers', '', sw('open', mm.open)) + row('I approve each one', '', sw('approval', mm.approval)) + row('Follower limit', '0 = no limit', stp('maxFollowers', mm.maxFollowers, { step: 10, max: 10000, label: 'Follower limit' })),
      foot: btn('Save', { id: 'msave' }),
      wire(root) { root.querySelector('#msave').onclick = () => { const v = collect(root), go2 = async () => { if (await setRole('master', true, mfields(mm, { feed: v.feed, open: !!v.open, approval: !!v.approval, maxFollowers: v.maxFollowers }))) { msg = 'Saved.'; popTo('m-hub'); } };
        if (v.feed === 'live' && mm.feed !== 'live') return ask('Followers with live accounts will copy the trades you make on your LIVE cTrader account. Continue?', go2); go2(); }; } };
  } };
  S['m-sl'] = { draw() {
    const mm = me.master; if (!mm) return gone; const ru = mm.rules;
    return { sect: 'MASTER PROFILE', title: 'Stop loss rule', sub: 'Followers need to know their risk.', step: '1/2',
      body: row('Mandatory stop loss', 'The app waits a few seconds after a trade opens, because the stop is often set just after', sw('on', ru.requireSl !== 'off'), { star: true }) + opt('mode', 'block', 'Not shared', 'Trades without a stop loss are not copied', ru.requireSl === 'block') + opt('mode', 'flag', 'Flagged', 'Shared, but followers are told there is no stop loss', ru.requireSl !== 'block'),
      foot: btn(`Next ${ico('chev')}`, { id: 'mnext' }),
      wire(root) {
        const swOn = root.querySelector('[data-f="on"]');      // choosing Not shared or Flagged means the rule is wanted, so the switch goes on with it
        root.querySelectorAll('.cs-op').forEach((o) => o.addEventListener('click', () => { if (swOn && !swOn.classList.contains('on')) { swOn.classList.add('on'); swOn.setAttribute('aria-checked', 'true'); } }));
        root.querySelector('#mnext').onclick = async () => { const v = collect(root); if (await saveRules({ requireSl: v.on ? v.mode || 'flag' : 'off' })) go('m-terms'); };
      } };
  } };
  S['m-terms'] = { draw() {
    const mm = me.master; if (!mm) return gone; const ru = mm.rules;
    return { sect: 'MASTER PROFILE', title: 'Follower requirements', sub: 'Shown on your public profile. It does not block anyone.', step: '2/2',
      body: row('Smallest follower balance', 'You recommend. 0 = not shown', stp('minBalance', ru.minBalance, { step: 50, max: 1e9, label: 'Smallest balance' }), { star: true }) + row('Leverage you recommend', '1:N. 0 = not shown', stp('recLeverage', ru.recLeverage, { step: 10, max: 3000, label: 'Leverage' }), { star: true }),
      foot: btn('Save', { id: 'msave' }), wire(root) { root.querySelector('#msave').onclick = async () => { if (await saveRules(collect(root))) { msg = 'Saved.'; popTo('m-hub'); } }; } };
  } };
  S['m-promise'] = { draw() {
    const mm = me.master; if (!mm) return gone; const ru = mm.rules;
    return { sect: 'MASTER PROFILE', title: 'Risk limits', sub: 'Followers see it beside your real numbers.', step: '1/2',
      body: row('Drawdown target', 'The deepest dip you promise to stay within. 0 = not shown', stp('declaredDdPct', ru.declaredDdPct, { step: 0.5, dp: 1, max: 100, unit: '%', label: 'Drawdown target' })) + row('Max open trades', 'Trades past this are not shared. 0 = no limit', stp('maxOpen', ru.maxOpen, { max: 200, label: 'Max open trades' }))
        + row('Max lot per trade', 'Bigger trades are not shared. 0 = no limit', stp('maxLot', ru.maxLot, { step: 0.05, dp: 3, max: 1000, label: 'Max lot' })),
      foot: btn(`Next ${ico('chev')}`, { id: 'msave' }), wire(root) { root.querySelector('#msave').onclick = async () => { if (await saveRules(collect(root))) go('m-pause'); }; } };
  } };
  S['m-pause'] = { draw() {
    const mm = me.master; if (!mm) return gone; const ru = mm.rules;
    return { sect: 'MASTER PROFILE', title: 'Auto-pause', sub: 'Stop sharing if you lose too much.', step: '2/2',
      body: (mm.sharingPaused ? note(`Sharing is paused${mm.sharingWhy ? ': ' + esc(mm.sharingWhy) : ''}. Followers are not copying your new trades.`) + btn('Resume sharing', { id: 'mres', cls: 'ghost' }) : '')
        + gated('Stop sharing at', 'When your balance falls this % from its peak. You resume it yourself.', 'on', ru.autoPauseDdPct > 0, stp('autoPauseDdPct', ru.autoPauseDdPct || DEF.autoPauseDdPct, { step: 0.5, dp: 1, max: 100, unit: '%', label: 'Auto-pause drawdown' })),
      foot: btn('Save', { id: 'msave' }),
      wire(root) {
        const rs = root.querySelector('#mres'); if (rs) rs.onclick = async () => { if (await call('/api/copy/rules', { paused: false })) { msg = 'Sharing resumed.'; await loadMe(); render(); } };
        root.querySelector('#msave').onclick = async () => { const v = collect(root); if (await saveRules({ autoPauseDdPct: v.on ? v.autoPauseDdPct : 0 })) { msg = 'Saved.'; popTo('m-hub'); } };
      } };
  } };
  S['m-pass'] = { draw() {
    const mm = me.master; if (!mm) return gone; const ru = mm.rules;
    return { sect: 'MASTER PROFILE', title: 'Re-share copied trades', sub: 'Trades you copy from other masters.',
      body: row('Share them with my followers', 'Followers copy them too, and see a note saying who you copied', sw('on', ru.passOn)) + '<p class="cs-hint">Your followers treat these like your own trades: their rules apply, and so do your public profile limits (stop loss rule, max lot, open trades, paused sharing). Closing works the same way. A trade is never passed back to a master it came through, so two masters who copy each other cannot loop. Off: only trades you make yourself are shared.</p>'
        + (me.follower ? '' : note('You are not following anyone yet. Switch on the follower role under Roles to copy other masters.')),
      foot: btn('Save', { id: 'msave' }), wire(root) { root.querySelector('#msave').onclick = async () => { if (await saveRules({ passOn: !!collect(root).on })) { msg = 'Saved.'; popTo('m-hub'); } }; } };
  } };
  S['m-requests'] = { draw() {
    const mm = me.master; if (!mm) return gone;
    return { sect: 'MASTER PROFILE', title: 'Pending followers', sub: mm.approval ? 'People waiting for your answer.' : 'Only needed when you approve each follower.',
      body: mm.requests.length ? mm.requests.map((r) => `<div class="cs-mc"><div class="cs-hd">${avatar()}<span class="cs-tx"><b>${esc(r.name)}</b></span></div><div class="cs-two"><button class="cs-btn" data-approve="${r.follower}">Approve</button><button class="cs-btn ghost" data-decline="${r.follower}">Decline</button></div></div>`).join('') : '<p class="cs-empty">No requests waiting.</p>',
      wire(root) {
        root.querySelectorAll('[data-approve]').forEach((b) => b.onclick = async () => { if (await call('/api/copy/approve', { follower: Number(b.dataset.approve) })) refresh(); });
        root.querySelectorAll('[data-decline]').forEach((b) => b.onclick = async () => { if (await call('/api/copy/decline', { follower: Number(b.dataset.decline) })) refresh(); });
      } };
  } };
  S['m-notes'] = { load: () => api('/api/copy/master?id=' + me.id), draw(p, d) {
    const tr = d ? (d.recent || []).slice(0, 5) : [];
    return { sect: 'MASTER PROFILE', title: 'Trade comments', sub: 'Tell followers why you took a trade. People copying it are sent your note.',
      body: tr.length ? tr.map((t) => `<div class="cs-mc">${row(`${esc(t.side)} ${esc(t.symbol)}`, t.open ? 'open' : t.profit === null ? '' : money(t.profit))}<div class="cs-add"><input class="cs-in" data-note="${esc(t.id)}" maxlength="140" placeholder="Why this trade?" value="${esc(t.note)}"><button class="cs-btn ghost sm" data-savenote="${esc(t.id)}">Post</button></div></div>`).join('') : '<p class="cs-empty">Your trades appear here once the app has seen you place one.</p>',
      wire(root) { root.querySelectorAll('[data-savenote]').forEach((b) => b.onclick = async () => { const i = root.querySelector(`[data-note="${b.dataset.savenote}"]`); if (await call('/api/copy/note', { trade: b.dataset.savenote, text: i.value })) flash('Note posted.'); }); } };
  } };

  // ---------------------------------------------------------------- admin (owner only)
  S.admin = { load: () => api('/api/copy/admin'), draw(p, a) {
    if (!a) return { sect: 'COPY TRADING · ADMIN', title: 'Admin', body: '<p class="cs-empty">Not available.</p>' };
    const side = (n, v) => row(n, `${esc(v.mode)}, watching ${v.watchers.length} master${v.watchers.length === 1 ? '' : 's'} (${v.watchers.map((w) => `${esc(w.name)} ${w.connected ? 'connected' : 'NOT connected'}, ${w.open} open`).join('; ') || 'none'}), ${v.open.length} open cop${v.open.length === 1 ? 'y' : 'ies'}, ${v.pendingOffers} offer(s) waiting`);
    const errs = [...a.ctrader.errors, ...a.deriv.errors].sort((x, y) => y.at - x.at).slice(0, 8);
    return { sect: 'COPY TRADING · ADMIN', title: 'Admin', sub: `${a.masters} master${a.masters === 1 ? '' : 's'}, ${a.followers} follower${a.followers === 1 ? '' : 's'}, ${a.follows} follow${a.follows === 1 ? '' : 's'} (${a.pausedFollows} paused). Avg lag ${a.avgLagMs === null ? 'unknown' : sec(a.avgLagMs)}.`,
      body: side('cTrader', a.ctrader) + lab('Recent problems') + (errs.length ? errs.map((e) => row(`${new Date(e.at).toLocaleTimeString()} ${esc(e.symbol || '')}`, esc(e.reason || ''))).join('') : '<p class="cs-hint">None.</p>'),
      foot: btn('Refresh', { id: 'admr', cls: 'ghost' }), wire(root) { root.querySelector('#admr').onclick = () => render(); } };
  } };

  window.addEventListener('ctrader-linked', () => { if (host && host.isConnected) refresh(); });   // linked from a warning: load the page again

  return {
    // onExit: called when the person goes back from the Copy Ops home (Barracks shows its own home then)
    mount(h, opts = {}) {
      stopPoll(); host = h; onExit = opts.onExit || null; onDepth = opts.onDepth || null; msg = ''; me = null; seq++; win = 'd' + F.days;
      stack = [{ name: 'home', params: {} }];
      if (pending !== null) { stack.push({ name: 'profile', params: { id: pending } }); pending = null; }
      host.innerHTML = '<p class="mut">Loading...</p>'; render();
    },
    openMaster(id) { pending = Number.isInteger(id) ? id : null; },       // a shared link: the next mount opens that master's page
    unmount() { stopPoll(); unbindBack(); host = null; },
    goBack() { if (host && host.isConnected) back(); },                       // the browser / phone Back (app.js)
  };
})();
