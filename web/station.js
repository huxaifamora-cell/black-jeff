// COCKPIT (Terminal > Cockpit): place buy / sell trades on your own linked cTrader account, from the bot's setups or by hand.
// Four tabs, named like the rest of the app:  ARSENAL (instruments + live prices + the order ticket)  ·  INTEL (chart + a small market analysis, the SORK page for symbols the bot reads)
// ·  OPERATIONS (open positions, pending orders, history)  ·  SERVICE PROFILE (your cTrader account figures and link).
// Everything real happens on the server (server/ctraderdesk.js): this file only draws screens and asks. Uses api(), esc(), chart(), openSymbol(), setTab(), tg and CTraderAcct from the other files (called later, so load order does not matter).
const Station = (() => {
  const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* blocked */ } } };
  const IC = {
    arsenal: '<path d="M3 8l9-4 9 4v10l-9 4-9-4zM3 8l9 4 9-4M12 12v10"/>',
    intel: '<circle cx="10" cy="10" r="6.5"/><path d="M15 15l6 6M7 12l2-3 2 2 2-3"/>',
    operations: '<path d="M12 2v5M12 17v5M2 12h5M17 12h5"/><circle cx="12" cy="12" r="3.5"/>',
    profile: '<rect x="5" y="3" width="14" height="18" rx="2"/><circle cx="12" cy="9.5" r="2.4"/><path d="M8 17a4 4 0 018 0M9 6h6"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
  };
  const TABS = [['arsenal', 'Arsenal'], ['intel', 'Intel'], ['operations', 'Ops'], ['profile', 'Profile']];
  const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${IC[k]}</svg>`;
  const TFS = ['m1', 'm5', 'm15', 'm30', 'h1', 'h4', 'd1'];
  // the account badge icons: Demo = a practice target, Live = a shield with a pulse line (real money)
  const ENV_ICON = {
    demo: '<svg class="st-env-i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor"/></svg>',
    live: '<svg class="st-env-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.4 7.6-8 9-4.6-1.4-8-4.5-8-9V6z"/><path d="M7.5 12h2.5l1.5-3 2 6 1.5-3h1.5"/></svg>',
  };

  // ---- state (kept while the person moves between tabs and to the SORK page and back)
  let host = null, st = null, tabk = 'arsenal', scr = null, env = ls.get('bj_stn_env') === 'live' ? 'live' : 'demo', acct = '';
  let list = null, listKey = '', ins = null, tk = null, ops = null, opsOpen = false, posOpen = false, histOpen = false, opsTab = 'positions', histTab = 'mine', posTab = 'mine', hist = null, ed = null, prof = null, prPage = null, intel = null, itf = ls.get('bj_stn_tf') || 'h1';
  let q = '', grp = 'all', sub = 'all', allSel = false, opSel = null, opAll = false, quotes = {}, timer = null, seq = 0, queue = null, flashMsg = '', picking = false;
  let favs = []; try { favs = JSON.parse(ls.get('bj_stn_fav') || '[]').filter(Number.isInteger); } catch { favs = []; }

  // ---- small helpers
  const body = () => document.getElementById('stBody');
  const alive = () => host && host.isConnected;
  const qs = (o) => new URLSearchParams({ env, ...(acct ? { acct } : {}), ...o }).toString();
  const get = (p, o = {}) => api('/api/station/' + p + '?' + qs(o));
  const post = (p, b = {}) => api('/api/station/' + p, { method: 'POST', body: JSON.stringify({ env, acct, ...b }) });
  const num = (v) => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
  const dp = (p) => (p >= 1000 ? 2 : p >= 100 ? 3 : 5);
  const fx = (p, d) => (p === null || p === undefined ? '-' : Number(p).toFixed(d ?? dp(p)));
  const money = (n) => (n === null || n === undefined ? '-' : (n >= 0 ? '+' : '') + Number(n).toFixed(2));
  const plain = (n) => (n === null || n === undefined ? '-' : Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  let hideBal = ls.get('bj_stn_hidebal') === '1';                       // the balance can be hidden: shown as dots everywhere in the cockpit
  const balTxt = (n) => (hideBal ? '\u2022\u2022\u2022\u2022\u2022\u2022' : plain(n));
  const setHide = (v) => { hideBal = v; ls.set('bj_stn_hidebal', v ? '1' : '0'); };
  const cls = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : 'mut');
  const sq = (t) => String(t).replace(/[\s()]/g, '').toLowerCase();
  const token = () => 't' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  const stopTimer = () => { clearInterval(timer); timer = null; };
  // The Ops sub-menu (Positions / Orders / History) lives in a slim bar fixed just above the bottom navigation. It exists only while the Ops list is on screen.
  const subBarPlace = () => { const bar = document.getElementById('stSubBar'), nav = document.getElementById('tabs'); if (!bar) return; bar.style.bottom = (nav ? nav.offsetHeight : 0) + 'px'; document.body.style.setProperty('--subh', bar.offsetHeight + 'px'); };
  const hideSubBar = () => { const bar = document.getElementById('stSubBar'); if (bar) bar.remove(); document.body.style.removeProperty('--subh'); window.removeEventListener('resize', subBarPlace); };
  const showSubBar = (o) => {
    let bar = document.getElementById('stSubBar');
    if (!bar) { bar = document.createElement('div'); bar.id = 'stSubBar'; bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Positions, orders and history'); document.body.appendChild(bar); window.addEventListener('resize', subBarPlace); }
    const key = (k, name, val, col) => `<button data-os=\"${k}\" class=\"${opsTab === k ? 'on' : ''}\" style=\"--c:${col}\" aria-pressed=\"${opsTab === k}\"><span>${name}</span><b>${val}</b></button>`;
    bar.innerHTML = key('positions', 'POSITIONS', o.positions.length, HXC[6]) + key('orders', 'ORDERS', o.orders.length, HXC[8]) + key('history', 'HISTORY', '7D', HXC[2]);
    subBarPlace();
  };
  const every = (fn, ms) => { stopTimer(); timer = setInterval(() => { if (!alive()) return stopTimer(); fn(); }, ms); };
  const saveFavs = () => ls.set('bj_stn_fav', JSON.stringify(favs));
  const ask = (text, yes) => (tg && tg.showConfirm ? tg.showConfirm(text, (ok) => ok && yes()) : (confirm(text) && yes()));
  const tell = (t) => { flashMsg = t; const el = document.getElementById('stMsg'); if (el) { el.textContent = t; el.style.display = t ? '' : 'none'; } };
  const acctRow = () => { const a = ((st && st.accounts) || []).filter((x) => x.live === (env === 'live')); return a.find((x) => String(x.id) === String(acct)) || a[0] || null; };
  const canTrade = () => !!(st && st.canTrade);
  const unlinked = () => `<div class="card st-empty"><h4>Not linked</h4><p class="small">Link your cTrader account to use the Cockpit. You sign in on cTrader's own page. To place trades, link with the trading permission.</p><div class="row"><button class="btn" data-ctlink>LINK CTRADER</button></div></div>`;
  const wireGo = (root) => root.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => go(b.dataset.go));

  // ---- Back (Telegram's button, the browser / phone Back): inside the order ticket, picker or Ops sub-screens it steps back one screen; on any of the four Cockpit tabs it returns to the Terminal page.
  const subOpen = () => scr || picking || tk || prPage || (tabk === 'operations' && opsOpen);
  const backH = () => { if (!alive()) return; if (subOpen()) back(); else { termSub = null; Station.unmount(); renderCopyOps(); } };
  const bindBack = () => { if (tg && tg.BackButton) { tg.BackButton.offClick(backH); tg.BackButton.onClick(backH); tg.BackButton.show(); } };
  const unbindBack = () => { if (alive()) bindBack(); else if (tg && tg.BackButton) { tg.BackButton.offClick(backH); tg.BackButton.hide(); } };   // while the Cockpit is open the Back button stays on (it leads to the Terminal page)
  function back() { if (tk && !scr && !picking) { tk = null; ckRefresh = null; unbindBack(); tell(''); return go('intel'); } if (prPage && !scr && !picking) { prPage = null; unbindBack(); return go('profile'); } if (tabk === 'operations' && opsOpen && !scr && !picking) { if (opsTab === 'positions' && posOpen) posOpen = false; else if (opsTab === 'history' && histOpen) histOpen = false; else opsOpen = false; ed = null; opSel = null; opAll = false; unbindBack(); return go('operations'); } scr = null; picking = false; unbindBack(); tell(''); go(tabk); }

  // ---------------------------------------------------------------- frame
  function frame() {
    host.innerHTML = `<div class="st"><div class="st-acct" id="stAcct"></div>
      <p class="st-msg" id="stMsg" style="display:none"></p><div id="stBody"><p class="mut">Loading...</p></div></div>`;
    PageNav.set(TABS.map(([k, n]) => [k, n, IC[k]]), tabk, (k) => { scr = null; picking = false; tk = null; prPage = null; opsOpen = false; posOpen = false; histOpen = false; opSel = null; opAll = false; unbindBack(); go(k); }, { label: 'Terminal', go: () => { termSub = null; Station.unmount(); renderCopyOps(); } });   // the four tabs take the place of the main menu
  }
  function drawAcct() {
    const el = document.getElementById('stAcct'); if (!el) return;
    const a = acctRow(), many = ((st && st.accounts) || []).filter((x) => x.live === (env === 'live'));
    const live = env === 'live';
    if (tabk === 'operations') { el.className = 'st-acct st-hide'; el.innerHTML = ''; return; }   // Ops shows the account as periodic-table tiles instead
    el.className = 'st-acct' + (live ? ' live' : '');
    el.innerHTML = `<span class="st-env${live ? ' live' : ''}">${ENV_ICON[live ? 'live' : 'demo']}${live ? 'Live Account' : 'Demo Account'}</span>
      <div class="st-who">${st && st.linked ? (a ? `<b>${esc(a.broker || 'cTrader')} &middot; ${esc(a.login)}</b>${a.balance === undefined || tabk === 'intel' ? '' : `<span class="px">${balTxt(a.balance) + (a.currency ? ' ' + esc(a.currency) : '')}</span>`}` : `<span class="mut">no ${env} account on this login</span>`) : '<span class="mut">not linked</span>'}</div>
      ${many.length > 1 ? `<select id="stAcctSel" aria-label="Account">${many.map((x) => `<option value="${x.id}"${String(x.id) === String(acct || (a && a.id)) ? ' selected' : ''}>${esc(x.login)}</option>`).join('')}</select>` : ''}
      ${live ? `<p class="st-warn">${st && st.mode === 'live' ? 'LIVE ACCOUNT: orders use real money.' : 'LIVE is view-only here: this server only allows trading on demo.'}</p>` : ''}`;
    wireAcctSel(el.querySelector('#stAcctSel'));
  }
  function wireAcctSel(sel) { if (sel) sel.onchange = () => { acct = sel.value; tk = null; list = null; ops = null; hist = null; prof = null; intel = null; quotes = {}; go(tabk); }; }
  function setEnv(e) { if (env === e) return; env = e; acct = ''; tk = null; opSel = null; ls.set('bj_stn_env', env); list = null; ops = null; hist = null; prof = null; intel = null; quotes = {}; go(tabk); }
  async function loadState() { try { st = await api('/api/station/state'); } catch (e) { st = { linked: false, error: e.message }; } }

  async function go(k) {
    if (!alive()) return;
    stopTimer(); hideSubBar(); tabk = k; const my = ++seq; if (k !== 'intel' || picking || scr) Trade.release();      // the pending order and trailing lines belong to the Intel chart
    PageNav.active(k);
    drawAcct(); tell(flashMsg && !scr ? flashMsg : ''); flashMsg = '';                 // a result message shows once
    if (!st) { await loadState(); if (my !== seq || !alive()) return; drawAcct(); }
    if (!st.linked && k !== 'profile' && !(k === 'arsenal' && st.feed)) { body().innerHTML = unlinked(); wireGo(body()); return; }   // the instrument list can be browsed without a link (shared server list)
    try {
      if (scr === 'settings') return openSettings();
      if (picking) return await drawArsenal(my);
      ({ arsenal: drawArsenal, intel: drawIntel, operations: drawOps, profile: drawProfile })[k](my);
    } catch (e) { if (my === seq && alive()) body().innerHTML = `<p class="down">${esc(e.message)}</p>`; }
  }

  // ---------------------------------------------------------------- ARSENAL
  async function ensureList() {
    const key = env + '|' + acct;
    if (list && listKey === key && !(list.shared && st && st.linked)) return list;
    list = await get('arsenal'); listKey = key;
    if (!acct && list.account) acct = ''; return list;
  }
  const rowsOf = () => {
    const bot = list.bot || {}, needle = sq(q);
    let rows = list.symbols;
    if (grp === 'fav') rows = rows.filter((s) => favs.includes(s.id)); else if (grp !== 'all') rows = rows.filter((s) => (s.group || 'Other') === grp && (sub === 'all' || (s.sub || 'Other') === sub));
    if (needle) rows = rows.filter((s) => sq(s.name + '|' + s.description).includes(needle));
    rows = rows.slice().sort((a, b) => (favs.includes(b.id) - favs.includes(a.id)) || ((bot[b.id] && bot[b.id].status === 'ready') - (bot[a.id] && bot[a.id].status === 'ready')));
    return rows;
  };
  // The sub-categories of the chosen group (e.g. Cryptocurrencies > Majors, Altcoins), only where the group has more than one: they are shown as a hex grid.
  const subsOf = () => { if (grp === 'all' || grp === 'fav') return []; const m = new Map(); for (const s of list.symbols) if ((s.group || 'Other') === grp) m.set(s.sub || 'Other', (m.get(s.sub || 'Other') || 0) + 1); return m.size > 1 ? [...m].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })) : []; };
  const rowHtml = (s) => { const b = (list.bot || {})[s.id], fav = favs.includes(s.id), pq = quotes[s.id];
    return `<div class="st-row" role="button" tabindex="0" data-id="${s.id}" style="--sc:${subCol(s.group || 'Other', s.sub || 'Other')}"><button class="st-star${fav ? ' on' : ''}" data-fav="${s.id}" aria-label="Favourite">${fav ? '&#9733;' : '&#9734;'}</button>
      <span class="st-nm"><b>${esc(s.name)}</b><small>${esc(s.description && s.description !== s.name ? s.description : s.sub || s.group)}</small></span>
      <span class="st-pq"><i data-b>${pq ? fx(pq.bid) : '-'}</i><i data-a>${pq ? fx(pq.ask) : '-'}</i></span></div>`; };
  // Every level is a honeycomb: tap a category hex, then a sub-category hex (e.g. Derived indices has several), and the last one opens the instruments list.
  const HXC = ['#8FD14F', '#E3C16A', '#E8745A', '#6FA8DC', '#B28DDB', '#E39A5A', '#A3C46B', '#A0A78A', '#D98AAE'];
  // grpCol / subCol: each category has its own colour, and each of its sub-categories gets a different one (stepping on from the category's colour, in the same A-Z order as the sub hex grid), so the colours also carry down to the instruments list.
  const grpNames = () => [...new Set(list.symbols.map((s) => s.group || 'Other'))].sort();
  const grpCol = (g) => HXC[Math.max(0, grpNames().indexOf(g)) % HXC.length];
  const subCol = (g, k) => { const m = new Set(); for (const s of list.symbols) if ((s.group || 'Other') === g) m.add(s.sub || 'Other'); const ks = [...m].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })); return HXC[(Math.max(0, grpNames().indexOf(g)) + 1 + Math.max(0, ks.indexOf(k))) % HXC.length]; };
  const hexPts = (cx, cy, R) => [0, 1, 2, 3, 4, 5].map((k) => { const a = (k * 60 - 30) * Math.PI / 180; return (cx + R * Math.cos(a)).toFixed(1) + ',' + (cy + R * Math.sin(a)).toFixed(1); }).join(' ');
  // hexLines: the name on one or two lines (10 characters a line) so a long sub-category such as "Volatility Indices" still fits inside its hex.
  const hexLines = (n) => {
    const words = String(n).replace(/cryptocurrenc(y|ies)/i, 'Crypto').replace(/commodit(y|ies)/i, 'Commod.').split(/\s+/).filter(Boolean), lines = [];
    for (const w of words) { const last = lines.length - 1; if (last >= 0 && (lines[last] + ' ' + w).length <= 10) lines[last] += ' ' + w; else lines.push(w); }
    const two = lines.slice(0, 2); if (lines.length > 2) two[1] += '.';
    return two.map((l) => (l.length > 10 ? l.slice(0, 9) + '.' : l));
  };
  const hexG = (cx, cy, R, col, name, count, op, attr, ready) => {
    const ln = hexLines(name), fs = ln.some((l) => l.length > 8) ? 10.5 : 12, top = count === null ? cy - (ln.length - 1) * 6.5 : cy - (ln.length === 2 ? 15 : 7);
    return `<g class="hx" ${attr}><title>${esc(name)}</title><polygon points="${hexPts(cx, cy, R)}" fill="${col}" fill-opacity="${op}" stroke="${col}" stroke-width="1.5" stroke-linejoin="round"/>${ln.map((l, k) => `<text x="${cx.toFixed(1)}" y="${(top + k * 13).toFixed(1)}" class="hx-n" style="font-size:${fs}px">${esc(l)}</text>`).join('')}${count === null ? '' : `<text x="${cx.toFixed(1)}" y="${(cy + (ln.length === 2 ? 17 : 12)).toFixed(1)}" class="hx-c">${count}</text>`}${ready ? `<circle class="hx-r" cx="${(cx + R * .6).toFixed(1)}" cy="${(cy - R * .6).toFixed(1)}" r="5"/>` : ''}</g>`;
  };
  // hexGrid: the honeycomb used at every level (categories, then the sub-categories of the chosen category): three to a row, every second row shifted half a hex.
  const hexGrid = (items, colOf, aria, attrOf) => { const rows = Math.ceil(items.length / 3), H = 56 + (rows - 1) * 76 + 56; return `<svg class="hx-svg" viewBox="0 0 380 ${H}" role="group" aria-label="${esc(aria)}">${items.map((it, i) => hexG(77 + (i % 3) * 90 + (Math.floor(i / 3) % 2 ? 45 : 0), 56 + Math.floor(i / 3) * 76, 43, colOf(i), it.name, it.count, .22, attrOf(it, i), it.ready)).join('')}</svg>`; };
  async function drawArsenal(my) {
    await ensureList(); if (my !== seq || !alive()) return;
    const groups = [...new Set(list.symbols.map((s) => s.group || 'Other'))].sort();
    const chip = (k, t) => `<button class="${grp === k ? 'on' : ''}" data-g="${esc(k)}">${t}</button>`;
    body().innerHTML = `${picking ? `<div class="st-bar"><button class="st-back" id="stBk" aria-label="Back">${svg('back')}</button><b>ADD MORE TRADING INSTRUMENTS</b></div>` : ''}
      ${list.shared ? '<p class="small st-ro">Browsing every cTrader instrument. Link your cTrader account to see live prices, open charts and trade. <button class="btn sm ghost" data-ctlink>LINK CTRADER</button></p>' : ''}
      ${(!list.shared && !canTrade() && !picking) ? '<p class="small st-ro">Read-only link: you can look at prices, but not trade. Allow trading in Service profile.</p>' : ''}
      <div class="wlsearch"><input id="stQ" type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Search ${list.symbols.length} instruments (EURUSD, gold, V75)" value="${esc(q)}"></div>
      <div class="pills st-chips" id="stGroups">${chip('all', 'ALL')}${chip('fav', '&#9733;')}</div><div id="stTop"></div><div class="st-subs2" id="stSubs"></div><div id="stList"></div>`;
    const readyIn = (g) => list.symbols.some((s) => (s.group || 'Other') === g && (list.bot || {})[s.id] && list.bot[s.id].status === 'ready');
    const mode = () => { if (q.trim() || grp === 'fav') return 'list'; if (grp === 'all') return 'grid'; return (sub === 'all' && !allSel && subsOf().length >= 2) ? 'subs' : 'list'; };   // grid: categories > subs: the sub-categories of the category > list: the instruments
    const drawTop = () => {
      const el = document.getElementById('stTop'), subEl = document.getElementById('stSubs'); if (!el) return;
      const m = mode(); el.innerHTML = ''; subEl.innerHTML = '';
      if (m === 'grid') {
        el.innerHTML = hexGrid(groups.map((g) => ({ name: g, count: list.symbols.filter((s) => (s.group || 'Other') === g).length, ready: readyIn(g) })), (i) => HXC[i % HXC.length], 'Categories', (it) => `data-g="${esc(it.name)}"`)
          + `<p class="small st-hxk">Tap a category.${groups.some(readyIn) ? ' A pulsing dot means the bot has a setup ready inside it.' : ''}</p>`;
        el.querySelectorAll('.hx').forEach((h) => h.onclick = () => { grp = h.dataset.g; sub = 'all'; allSel = false; paint(); });
      } else if (m === 'subs') {
        const subs = subsOf(), col = HXC[groups.indexOf(grp) % HXC.length];
        el.innerHTML = `<div class="st-bar"><button class="st-back" id="stUp" aria-label="Back">${svg('back')}</button><b>${esc(grp)}</b></div>`
          + hexGrid(subs.map(([k, c]) => ({ name: k, count: c, ready: list.symbols.some((s) => (s.group || 'Other') === grp && (s.sub || 'Other') === k && (list.bot || {})[s.id] && list.bot[s.id].status === 'ready') })), (i) => subCol(grp, subs[i][0]), grp + ' sub-categories', (it) => `data-k="${esc(it.name)}"`)
          + `<p class="small st-hxk">Tap a sub-category to see its instruments.</p><div class="row"><button class="btn sm ghost" id="stAllSub">ALL ${esc(grp.toUpperCase())}</button></div>`;
        document.getElementById('stUp').onclick = () => { grp = 'all'; sub = 'all'; allSel = false; paint(); };
        el.querySelectorAll('.hx').forEach((h) => h.onclick = () => { sub = h.dataset.k; paint(); });
        document.getElementById('stAllSub').onclick = () => { allSel = true; paint(); };
      } else if (grp !== 'all' && grp !== 'fav' && !q.trim()) {
        el.innerHTML = `<div class="st-bar"><button class="st-back" id="stUp" aria-label="Back">${svg('back')}</button><b>${esc(grp)}${sub !== 'all' ? ' &rsaquo; <span style="color:' + subCol(grp, sub) + '">' + esc(sub) + '</span>' : ''}</b></div>`;
        document.getElementById('stUp').onclick = () => { if (sub !== 'all' || allSel) { sub = 'all'; allSel = false; } else grp = 'all'; paint(); };   // the final level: back goes up one level
      }
    };
    const draw = () => {
      const el = document.getElementById('stList'); if (!el) return;
      if (mode() !== 'list') { el.innerHTML = ''; return; }
      const rows = rowsOf();
      el.innerHTML = rows.slice(0, 50).map(rowHtml).join('') + (rows.length > 50 ? `<p class="small">${rows.length - 50} more. Type in the search box to narrow it down.</p>` : '') + (rows.length ? '' : `<p class="mut">${grp === 'fav' && !q ? 'No favourites yet: tap the star on an instrument.' : 'No instrument matches.'}</p>`);
      el.querySelectorAll('.st-row').forEach((r) => { r.onclick = () => pick(Number(r.dataset.id)); r.onkeydown = (e) => { if (e.key === 'Enter') pick(Number(r.dataset.id)); }; });
      el.querySelectorAll('.st-star').forEach((b) => b.onclick = (e) => { e.stopPropagation(); const id = Number(b.dataset.fav); favs = favs.includes(id) ? favs.filter((x) => x !== id) : [...favs, id]; saveFavs(); draw(); poll(); });
    };
    const paint = () => { drawTop(); draw(); body().querySelectorAll('#stGroups button').forEach((x) => x.classList.toggle('on', x.dataset.g === grp)); poll(); };
    document.getElementById('stQ').oninput = (e) => { q = e.target.value; paint(); };
    body().querySelectorAll('#stGroups button').forEach((b) => b.onclick = () => { grp = b.dataset.g; sub = 'all'; allSel = false; paint(); });
    const bk = document.getElementById('stBk'); if (bk) bk.onclick = back;
    wireGo(body());
    const poll = async () => {
      if (!alive() || scr || tabk !== 'arsenal' || mode() !== 'list' || list.shared) return;     // the shared list has no live prices
      const ids = [...new Set([...favs, ...rowsOf().slice(0, 14).map((s) => s.id)])].slice(0, 30); if (!ids.length) return;
      try {
        const r = await get('quotes', { ids: ids.join(',') });
        for (const [id, p] of Object.entries(r.quotes || {})) {
          const old = quotes[id]; quotes[id] = p;
          const row = document.querySelector(`.st-row[data-id="${id}"]`); if (!row) continue;
          const b = row.querySelector('[data-b]'), a = row.querySelector('[data-a]'); b.textContent = fx(p.bid); a.textContent = fx(p.ask);
          if (old) { b.className = p.bid > old.bid ? 'up' : p.bid < old.bid ? 'down' : b.className; a.className = p.ask > old.ask ? 'up' : p.ask < old.ask ? 'down' : a.className; }
        }
      } catch { /* the next tick tries again */ }
    };
    drawTop(); draw(); poll(); every(poll, 3000);
  }
  // Tapping an instrument opens its cockpit (Intel). The SELL / BUY buzzers there open the order console.
  function pick(id) {
    const s = list.symbols.find((x) => x.id === id); if (!s) return;
    if (list.shared) { const m = 'Link your cTrader account to open charts and trade this instrument.'; tell(m); return CTLink.offer(m); }
    picking = false; ins = s; intel = null; tk = null; unbindBack(); go('intel');
  }

  // ---------------------------------------------------------------- INTEL: the cockpit (chart + SELL / BUY buzzers + the order console)
  // The chart is the app's own canvas chart (pan, pinch, crosshair), seen through a canopy. Press a buzzer and the dashboard turns into the order console;
  // the entry / SL / TP lines then sit on the chart with flags on the left that you can drag. Everything the old order ticket did is still here.
  const FLAG = { sl: ['SL', '#E8745A'], tp: ['TP', '#8FD14F'], price: ['', '#E3C16A'] };
  let ckHits = [], ckDrag = null, ckRefresh = null;
  const ckCv = () => document.getElementById('stChart');
  // ON-CHART TOOLS (price alert, position box, drawing tools): the same ones as the live symbol chart, started by holding the chart. They are keyed by the Deriv symbol that matches this
  // instrument by name, so a box or alert made here also shows on that symbol's live page (Deriv, or the cTrader price source, checks them).
  // An instrument with NO Deriv match keeps its boxes under 'stn:<id>' in this browser, and its price alerts and drawing tools are stored on the server under 'stn:<env>:<account>:<id>':
  // the server then checks them against this account's cTrader price (server/stnwatch.js), also with the app closed.
  let dSyms = null;
  const ovKey = (id) => { const m = dSyms && dSyms.find((x) => sq(x.name) === sq(ins.name)); return m ? String(m.id) : 'stn:' + id; };
  const srvKey = (id) => { const m = dSyms && dSyms.find((x) => sq(x.name) === sq(ins.name)); const a = acctRow(); return m ? String(m.id) : `stn:${env}:${a ? a.id : ''}:${id}`; };
  const ovStart = (key, sk) => { Pos.open(key); PA.open(sk); Snipe.open(sk); SMC.open(key); };
  async function ovOpen() {
    const id = ins.id; ovStart(ovKey(id), srvKey(id));
    if (!dSyms) { try { dSyms = (await api('/api/symbols')).symbols || []; } catch { dSyms = []; } if (!ins || ins.id !== id || !ckCv()) return; ovStart(ovKey(id), srvKey(id)); ckPaint(); }
  }
  // SINGLE CLICK TRADING (its own switch in the cockpit): with it ON, SELL / BUY send a market order at once, with the lots chosen here (the symbol's minimum until you change it), no stops and no confirmation.
  let sctOn = ls.get('bj_stn_sct') === '1', sctNote = '', sctBusy = false, sctTimer = null, fsDraw = null; const sctD = {};
  const sctStore = () => { try { return JSON.parse(ls.get('bj_stn_sctlots') || '{}') || {}; } catch { return {}; } };
  const sctLot = () => { const d = ins && sctD[ins.id]; if (!d) return null; const v = sctStore()[ins.id]; return Math.max(d.minLots, Math.min(d.maxLots, v > 0 ? v : d.minLots)); };
  const sctFlash = (t) => { sctNote = t; clearTimeout(sctTimer); sctTimer = setTimeout(() => { sctNote = ''; if (fsDraw) fsDraw(); const e = document.getElementById('sctNote'); if (e) e.textContent = ''; }, 6000); if (fsDraw) fsDraw(); const e = document.getElementById('sctNote'); if (e) e.textContent = t; };
  async function sctLoad() { if (!ins || sctD[ins.id]) return; try { sctD[ins.id] = await get('instrument', { id: ins.id }); } catch (e) { sctFlash(e.message); } }
  const sctRefresh = () => { if (fsDraw) fsDraw(); if (!tk && document.getElementById('ckDash')) drawFly(); };
  async function sctToggle(want) { const nx = want === undefined ? !sctOn : !!want; if (nx === sctOn) return; sctOn = nx; ls.set('bj_stn_sct', sctOn ? '1' : '0'); sctNote = ''; if (sctOn) await sctLoad(); sctRefresh(); }
  function sctSet(v) { const d = ins && sctD[ins.id]; if (!d) return v; if (v > 0) { const m = sctStore(); m[ins.id] = v; ls.set('bj_stn_sctlots', JSON.stringify(m)); } return sctLot(); }   // typed lots: kept; returns what will really be used (within the symbol's limits)
  function sctStep(dir) { const d = ins && sctD[ins.id]; if (!d) return; const v = Number(Math.max(d.minLots, Math.min(d.maxLots, sctLot() + dir * d.stepLots)).toFixed(6)); const m = sctStore(); m[ins.id] = v; ls.set('bj_stn_sctlots', JSON.stringify(m)); sctRefresh(); }
  async function sctSend(side) {
    if (sctBusy) return;
    if (!canTrade()) return sctFlash('Read-only link: trading is not allowed. Allow trading in Service profile.');
    await sctLoad(); const d = ins && sctD[ins.id], lots = sctLot(); if (!d || !(lots > 0)) return;
    sctBusy = true; sctFlash(`Sending ${side} ${lots} ${d.name || ins.name}...`);
    try { const r = await post('order', { symbolId: ins.id, side, type: 'market', lots, price: null, sl: null, tp: null, token: token() }); ops = null; sctFlash(r.message || 'Order sent.'); }
    catch (e) { sctFlash(e.message); }
    sctBusy = false;
  }
  const ckPaint = () => { const cv = ckCv(); if (cv && cv._ctx) chart(cv, cv._ctx.s, cv._ctx.tf, cv._ctx.name); };
  function openTicket(s, pre) {
    hideSubBar();
    ins = s; intel = null; scr = null; picking = false; bindBack(); stopTimer();
    const lots = num(ls.get('bj_stn_lots')); tk = { side: pre.side || '', type: 'market', price: pre.price ?? null, sl: pre.sl ?? null, tp: pre.tp ?? null, tsl: null, tslAt: null, ttp: null, ttpAt: null, lots, token: token(), d: null, busy: false };
    go('intel');
  }
  // OPEN TRADES ON THE COCKPIT CHART: for every trade running on this instrument, a blue entry line, a triangle on the candle where it was opened and a tag there with its live profit / loss.
  let ckPos = [], ckClosed = [];
  const ckMoney = (n) => (n >= 0 ? '+' : '') + Number(n).toFixed(2);
  async function ckLoadPos() {
    const id = ins && ins.id; if (!id) return;
    try { const r = await get('operations'); if (!alive() || !ins || ins.id !== id) return; const before = ckPos.length; ckPos = (r.positions || []).filter((p) => p.symbolId === id); if (ckPos.length < before) ckLoadClosed(); if (!ckDrag) ckPaint(); } catch { /* the next tick tries again */ }
  }
  async function ckLoadClosed() {                                                   // closed trades of the last 7 days on this instrument
    const id = ins && ins.id; if (!id) return;
    try { const r = await get('history', { days: 7 }); if (!alive() || !ins || ins.id !== id) return; ckClosed = (r.trades || []).filter((t) => t.symbolId === id && Number.isFinite(t.entry) && Number.isFinite(t.exit) && t.time); if (!ckDrag) ckPaint(); } catch { /* the next time */ }
  }
  function ckTrades(g, m) {
    if (!ckPos.length && !ckClosed.length) return;
    const Y = (p) => Math.max(m.top, Math.min(m.bot, m.bot - (p - m.lo) / (m.hi - m.lo) * (m.bot - m.top))), X = (t) => (t - m.cs0) / m.ivl * m.step + m.step / 2, FS = m.W >= 600 ? 13 : 11, MONO = 'ui-monospace, Menlo, monospace';
    ckClosed.forEach((t) => {                                                       // closed trades: a triangle where it opened, a dot where it closed, a thin line between and the result
      const dir = t.side === 'BUY' ? 1 : -1, xe = X(Math.floor(t.time / 1000)), ye = Y(t.exit), yo = Y(t.entry), xo = t.opened ? X(Math.floor(t.opened / 1000)) : null, win = t.pnl >= 0, col = win ? '#089981' : '#F23645', tcol = win ? '#26A69A' : '#EF5350';
      if ((xo === null ? xe : Math.max(xo, xe)) < 0 || (xo === null ? xe : Math.min(xo, xe)) > m.plotW) return;
      g.save(); g.globalAlpha = .85; g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
      if (xo !== null) {
        g.setLineDash([3, 3]); g.beginPath(); g.moveTo(xo, yo); g.lineTo(xe, ye); g.stroke(); g.setLineDash([]);
        if (xo >= 0 && xo <= m.plotW) { g.strokeStyle = '#fff'; g.beginPath(); if (dir > 0) { g.moveTo(xo, yo - 3); g.lineTo(xo - 6, yo + 8); g.lineTo(xo + 6, yo + 8); } else { g.moveTo(xo, yo + 3); g.lineTo(xo - 6, yo - 8); g.lineTo(xo + 6, yo - 8); } g.closePath(); g.fill(); g.stroke(); }
      }
      if (xe >= 0 && xe <= m.plotW) {
        g.beginPath(); g.arc(xe, ye, 4, 0, Math.PI * 2); g.fill(); g.strokeStyle = '#fff'; g.stroke();
        const lab = Number.isFinite(t.pnl) ? ckMoney(t.pnl) : ''; g.font = `700 ${FS}px ${MONO}`; g.textBaseline = 'alphabetic'; g.textAlign = 'left'; const lw = g.measureText(lab).width;
        g.fillStyle = tcol; g.fillText(lab, Math.max(2, Math.min(m.plotW - lw, xe - lw / 2 + 5)), Math.max(m.top + 8, Math.min(m.bot - 4, ye + (dir > 0 ? -12 : 14))));
      }
      g.restore();
    });
    ckPos.forEach((p) => {
      if (!Number.isFinite(p.entry)) return;
      const dir = p.side === 'BUY' ? 1 : -1, y = Y(p.entry), pl = Number.isFinite(p.pnl) ? p.pnl : null, xo = p.opened ? X(Math.floor(p.opened / 1000)) : null, shown = xo !== null && xo >= 0 && xo <= m.plotW;
      g.save(); g.strokeStyle = '#4A7CFF'; g.lineWidth = 1.5; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(0, y); g.lineTo(m.plotW, y); g.stroke(); g.setLineDash([]);
      if (shown) {                                                                   // where it was opened: a triangle on that candle, pointing the way of the trade
        g.fillStyle = dir > 0 ? '#089981' : '#F23645'; g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.beginPath();
        if (dir > 0) { g.moveTo(xo, y - 3); g.lineTo(xo - 7, y + 10); g.lineTo(xo + 7, y + 10); } else { g.moveTo(xo, y + 3); g.lineTo(xo - 7, y - 10); g.lineTo(xo + 7, y - 10); }
        g.closePath(); g.fill(); g.stroke();
      }
      const txt = `${p.side} ${p.lots}${pl === null ? '' : '  ' + ckMoney(pl)}`, h = FS + 8; g.font = `700 ${FS}px ${MONO}`; const w = g.measureText(txt).width + 12;
      const x = Math.max(2, Math.min(m.plotW - w - 2, (shown ? xo + 10 : 2))), top = Math.max(m.top, Math.min(m.bot - h, y - h / 2));   // the tag sits on the entry line, next to the open candle (at the left edge when that candle is off screen)
      g.fillStyle = pl === null ? '#4A7CFF' : pl >= 0 ? '#089981' : '#F23645'; g.fillRect(x, top, w, h);
      g.fillStyle = '#fff'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(txt, x + 6, top + h / 2 + .5);
      g.restore();
    });
  }
  // drawn on the chart canvas after every chart() call: dashed lines across the chart, flags on the left edge
  function ckFlags(g, m) {
    ckHits = []; ckTrades(g, m); if (!tk) return;
    const Y = (p) => Math.max(m.top, Math.min(m.bot, m.bot - (p - m.lo) / (m.hi - m.lo) * (m.bot - m.top))), dg = intel ? intel.digits : 5, FS = m.W >= 600 ? 13 : 11, MONO = 'ui-monospace, Menlo, monospace';
    const items = [['sl', tk.sl], ['tp', tk.tp]]; if (tk.type !== 'market') items.unshift(['price', tk.price]);
    items.forEach(([k, p]) => {
      if (!Number.isFinite(p)) return;
      const y = Y(p), lab = k === 'price' ? (tk.type === 'limit' ? 'LMT' : 'STP') : FLAG[k][0], col = FLAG[k][1], w = 38, h = FS + 9;
      g.save(); g.strokeStyle = col; g.lineWidth = 1; g.setLineDash([6, 4]); g.beginPath(); g.moveTo(0, y); g.lineTo(m.plotW, y); g.stroke(); g.setLineDash([]);
      g.fillStyle = col; g.beginPath(); g.rect(2, y - h / 2, w, h); g.moveTo(2 + w, y - h / 2); g.lineTo(2 + w + 7, y); g.lineTo(2 + w, y + h / 2); g.closePath(); g.fill();
      g.fillStyle = '#10150C'; g.font = `700 ${FS}px ${MONO}`; g.textBaseline = 'middle'; g.textAlign = 'center'; g.fillText(lab, 2 + w / 2, y + .5);
      g.fillStyle = col; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.font = `${FS}px ${MONO}`; g.fillText(Number(p).toFixed(dg), 2 + w + 12, y - h / 2 - 1);
      g.restore(); ckHits.push({ key: k, x: 0, y: y - h / 2, w: w + 8, h });
    });
  }
  const ckExtent = () => { const v = [...(tk ? [tk.sl, tk.tp, tk.type !== 'market' ? tk.price : null] : []), ...ckPos.map((p) => p.entry)].filter((x) => Number.isFinite(x)); return v.length ? [Math.min(...v), Math.max(...v)] : null; };
  function ckBind(cv) {                                                         // dragging a flag moves its line; anywhere else the chart keeps its own pan / zoom
    const at = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    cv.addEventListener('touchstart', (e) => {                                  // a finger on an order flag drags the flag, it must not scroll the page
      if (!tk || !ckHits.length || e.touches.length !== 1) return; const r = cv.getBoundingClientRect(), x = e.touches[0].clientX - r.left, y = e.touches[0].clientY - r.top;
      if (ckHits.some((f) => x >= f.x && x <= f.x + f.w && y >= f.y - 4 && y <= f.y + f.h + 4)) e.preventDefault();
    }, { passive: false });
    cv.addEventListener('pointerdown', (e) => {
      if (!tk || !ckHits.length) return; const p = at(e), hit = ckHits.find((f) => p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y - 4 && p.y <= f.y + f.h + 4); if (!hit) return;
      e.stopImmediatePropagation(); e.preventDefault(); ckDrag = hit.key; cv._frz = { lo: cv._map.lo, hi: cv._map.hi }; try { cv.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }, true);
    cv.addEventListener('pointermove', (e) => {
      if (!ckDrag || !tk) return; e.stopImmediatePropagation(); const m = cv._map, y = Math.max(m.top, Math.min(m.bot, at(e).y)), dg = intel ? intel.digits : 5;
      const v = Number((m.lo + (m.bot - y) / (m.bot - m.top) * (m.hi - m.lo)).toFixed(dg)); tk[ckDrag] = v;
      const inp = document.getElementById(ckDrag === 'price' ? 'tkPrice' : ckDrag === 'sl' ? 'tkSl' : 'tkTp'); if (inp) inp.value = v;
      if (ckRefresh) ckRefresh(); ckPaint();
    }, true);
    const end = (e) => { if (!ckDrag) return; e.stopImmediatePropagation(); ckDrag = null; cv._frz = null; ckPaint(); };
    cv.addEventListener('pointerup', end, true); cv.addEventListener('pointercancel', end, true);
  }
  const ckPx = (p) => { const f = (x) => fx(x, intel ? intel.digits : (tk && tk.d ? tk.d.digits : undefined)), b = document.getElementById('ckBid'), a = document.getElementById('ckAsk'); if (p && b && a) { b.textContent = f(p.bid); a.textContent = f(p.ask); }
    const fb = document.getElementById('fsBid'), fa = document.getElementById('fsAsk'); if (p && fb && fa) { fb.textContent = f(p.bid); fa.textContent = f(p.ask); } };

  // ---- full screen cockpit controls (the shared fsDockBuild in app.js)
  function fsDock(box) {
    const s = ins, f = (x) => fx(x, intel ? intel.digits : undefined);
    fsDraw = fsDockBuild(box, {
      name: () => s.name, tf: () => itf, tfs: TFS,
      pickTf: (t) => { itf = t; ls.set('bj_stn_tf', itf); intel = null; go('intel'); },
      symbols: async () => { await ensureList(); return favs.map((id) => list.symbols.find((x) => x.id === id)).filter(Boolean).map((x) => [x.id, x.name, x.id === s.id]); },
      pickSym: (id) => { const n = list.symbols.find((x) => String(x.id) === id); if (!n || n.id === s.id) return; ins = n; intel = null; tk = null; unbindBack(); go('intel'); },
      quote: () => { const q0 = quotes[s.id]; return !canTrade() ? { msg: 'Read-only link: trading is not allowed.' } : { bid: q0 ? f(q0.bid) : '-', ask: q0 ? f(q0.ask) : '-' }; },
      trade: (side) => (sctOn ? sctSend(side) : openTicket(s, { side })),
      sct: () => ({ on: sctOn, lots: sctOn && sctD[s.id] ? String(sctLot()) : '', step: sctStep, set: sctSet, toggle: sctToggle, note: sctNote }),
    });
    if (sctOn) sctLoad().then(() => { if (fsDraw) fsDraw(); });
  }

  // The starred symbols (the same stars as the Arsenal list) as a row of buttons on Intel: tap one to open its chart.
  const favStrip = (vertical) => { const rows = list && list.symbols ? favs.map((id) => list.symbols.find((x) => x.id === id)).filter(Boolean) : [];
    if (!rows.length) return '';
    if (vertical) return `<div class="ck-fvl" role="listbox" aria-label="Starred symbols"><div class="ck-fvh">&#9733; STARRED</div>${rows.map((x) => `<button type="button" role="option" aria-selected="false" data-fv="${x.id}"><b>${esc(x.name)}</b><small>${esc(x.description || '')}</small></button>`).join('')}</div>`;   // nothing selected yet: a vertical list to choose from
    return `<div class="pills st-chips ck-tfs ck-favs" role="listbox" aria-label="Starred symbols"><span class="ck-favlab">&#9733;</span>${rows.map((x) => { const on = ins && x.id === ins.id; return `<button type="button" role="option" aria-selected="${!!on}" data-fv="${x.id}" class="${on ? 'on' : ''}">${esc(x.name)}</button>`; }).join('')}</div>`; };   // viewing a symbol: one row that scrolls sideways, the symbol on screen highlighted
  const wireFavs = (root) => root.querySelectorAll('[data-fv]').forEach((b) => b.onclick = () => { const id = Number(b.dataset.fv); if (ins && ins.id === id) return; pick(id); });
  async function drawIntel(my) {
    if (!list) { try { await ensureList(); } catch { /* the strip just stays empty */ } if (my !== seq || !alive()) return; }
    if (!ins) {
      Trade.release();
      body().innerHTML = `<div class="card st-empty"><h4>No target selected</h4><p class="small">${favStrip(true) ? 'Pick one of your starred symbols, or any other instrument.' : 'Pick an instrument to see its chart and trade it.'}</p>${favStrip(true)}<div class="row"><button class="btn" id="stPick">ADD MORE TRADING INSTRUMENTS</button></div></div>`;
      wireFavs(body());
      document.getElementById('stPick').onclick = () => { picking = true; bindBack(); go('arsenal'); }; return;
    }
    // the symbol dropdown (starred symbols, the one on screen always listed, then "More instruments") and the timeframe dropdown
    const cp = {
      name: () => ins.name, tf: () => itf, tfs: TFS,
      pickTf: (t) => { itf = t; ls.set('bj_stn_tf', itf); intel = null; drawIntel(++seq); },
      symbols: async () => { await ensureList(); const ids = favs.includes(ins.id) ? favs : [ins.id, ...favs]; return ids.map((id) => list.symbols.find((x) => x.id === id)).filter(Boolean).map((x) => [x.id, x.name, x.id === ins.id]); },
      pickSym: (id) => { const n = list.symbols.find((x) => String(x.id) === id); if (!n || n.id === ins.id) return; ins = n; intel = null; tk = null; unbindBack(); go('intel'); },
      more: { label: 'More instruments', go: () => { tk = null; picking = true; bindBack(); go('arsenal'); } },
    };
    body().innerHTML = `<div class="ck" id="ck"><i class="ck-rv a"></i><i class="ck-rv b"></i>
      <div class="ck-win"><canvas id="stChart"></canvas></div>
      <div class="ck-dash" id="ckDash"></div></div>`;
    const cv = ckCv(); cv._after = ckFlags; cv._extent = ckExtent; ckBind(cv); ovOpen();
    cv._cp = cp; cv._fsui = fsDock; if (typeof bindZoom === 'function') bindZoom(cv);              // after ckBind: its flag dragging must hear the finger first
    ckRefresh = null; if (tk) drawConsole(my); else drawFly();
    const paintChart = () => { const c = ckCv(); if (c && intel) chart(c, { candles: { [itf]: intel.candles }, overlays: [], price: intel.price, digits: intel.digits }, itf, intel.name); };
    const load = async (first) => {
      try {
        const r = await get('intel', { id: ins.id, tf: itf }); if (!alive() || tabk !== 'intel' || scr || picking) return;
        const had = intel && intel.id === ins.id && intel.tf === itf; intel = r; if (!had) ZOOM = {};
        if (r.quote) quotes[ins.id] = r.quote;
        if (!ckDrag) paintChart(); ckPx(r.quote); if (ckRefresh) ckRefresh();
        const up = document.getElementById('inUp'); if (up) up.textContent = new Date().toLocaleTimeString();
      } catch (e) { if (first && alive()) { const d = document.getElementById('ckDash'); if (d && !tk) d.insertAdjacentHTML('afterbegin', `<p class="down">${esc(e.message)}</p>`); } }
    };
    Trade.cockpit(ins.name, { env, acct, tell: (m) => tell(m) });                  // pending orders and trailing lines on this chart (web/trade.js in Cockpit mode)
    ckPos = []; ckClosed = []; ckLoadPos(); ckLoadClosed();                       // the trades running and the ones closed on this instrument
    await load(true); if (my !== seq || !alive()) return;
    let n = 0;
    every(async () => {                                                            // live price every 2 s, fresh candles every 8 s
      n++;
      try { const r = await get('quotes', { ids: String(ins.id) }), p = (r.quotes || {})[ins.id];
        if (p && alive() && tabk === 'intel' && !scr && !picking) { quotes[ins.id] = p; ckPx(p); if (intel) { intel.price = p.bid; if (!ckDrag) paintChart(); } if (ckRefresh) ckRefresh(); } } catch { /* next tick */ }
      if (n % 4 === 0) load(false);
      if (n % 15 === 0) ckLoadClosed();                                            // closed trades: refreshed every 30 s (and at once when a trade closes)
      if (ckPos.length || n % 2 === 0) ckLoadPos();                                // live profit / loss every 2 s while a trade runs here, otherwise every 4 s to catch a new one
    }, 2000);
  }
  // flight mode: the red and green buzzers
  function drawFly() {
    const d = document.getElementById('ckDash'); if (!d) return; const q0 = quotes[ins.id], dg = intel ? intel.digits : undefined, f = (x) => (q0 ? fx(x, dg) : '-');
    const lotTxt = sctOn && sctD[ins.id] ? String(sctLot()) : '';
    d.innerHTML = `${!canTrade() ? '<p class="small st-ro">Read-only link: you can look at prices, but not trade. Allow trading in Service profile.</p>' : ''}
      <div class="tr-sct"><span class="sct-lab">SINGLE CLICK TRADING</span><button type="button" class="sct-tg${sctOn ? ' on' : ''}" role="switch" aria-checked="${sctOn}" aria-label="Single click trading" id="sctTog"><span class="sct-knob"></span><i class="sct-on-t">ON</i><i class="sct-off-t">OFF</i></button>
        ${sctOn ? `<span class="sct-step"><button type="button" data-sl="-1" aria-label="Fewer lots">&minus;</button><input id="sctLots" type="number" inputmode="decimal" step="any" min="0" value="${lotTxt}" placeholder="..." aria-label="Lots"><button type="button" data-sl="1" aria-label="More lots">+</button></span><small>${env === 'live' ? 'LIVE: ' : ''}a tap on SELL or BUY sends a market order at once.</small>` : ''}
        <small id="sctNote" class="sct-note">${esc(sctNote)}</small></div>
      <div class="ck-fly"><button class="bz sell" data-q="SELL" aria-label="Sell"><span class="bz-dome"></span><span class="bz-t"><small>SELL</small><b id="ckBid">${q0 ? f(q0.bid) : '-'}</b></span></button><button class="bz buy" data-q="BUY" aria-label="Buy"><span class="bz-t"><small>BUY</small><b id="ckAsk">${q0 ? f(q0.ask) : '-'}</b></span><span class="bz-dome"></span></button></div>`;
    d.querySelector('#sctTog').onclick = () => sctToggle();
    const sl = d.querySelector('#sctLots'); if (sl) { sl.oninput = () => { const v = parseFloat(sl.value); if (v > 0) sctSet(v); }; sl.onchange = () => { sl.value = sctSet(parseFloat(sl.value)) ?? ''; }; }   // saved as you type, kept within the symbol's limits when you leave the field
    d.querySelectorAll('[data-sl]').forEach((b) => b.onclick = () => sctStep(Number(b.dataset.sl)));
    if (sctOn && !sctD[ins.id]) sctLoad().then(() => { if (!tk && document.getElementById('ckDash') === d) drawFly(); });
    d.querySelectorAll('[data-q]').forEach((b) => b.onclick = () => { try { window.Telegram.WebApp.HapticFeedback.impactOccurred('heavy'); } catch { /* not in Telegram */ } if (sctOn) return sctSend(b.dataset.q); openTicket(ins, { side: b.dataset.q }); });   // a firm tap, like a real buzzer
  }
  // armed: the order console
  async function drawConsole(my) {
    const dash = document.getElementById('ckDash'); if (!dash) return; dash.innerHTML = '<p class="mut">Loading...</p>';
    if (!tk.d) { try { tk.d = await get('instrument', { id: ins.id }); } catch (e) { dash.innerHTML = `<p class="down">${esc(e.message)}</p>`; return; } }
    if (my !== seq || !alive() || !tk) return;
    const d = tk.d; if (tk.lots === null || !(tk.lots > 0)) tk.lots = d.minLots; tk.lots = Math.max(d.minLots, Math.min(d.maxLots, tk.lots));
    if (d.quote && !quotes[ins.id]) quotes[ins.id] = d.quote;
    const fmt = (p) => fx(p, d.digits), stepP = Math.pow(10, -(d.digits > 1 ? d.digits - 1 : 1));
    const row = (id, lab, sub, val, ph, extra = '') => `<label class="st-f"><span>${lab}<small>${sub}</small></span><span class="ck-in"><input id="${id}" type="number" inputmode="decimal" step="${stepP}" value="${val ?? ''}"${ph ? ` placeholder="${ph}"` : ''}>${extra}</span></label>`;
    dash.innerHTML = `<div class="ck-con"><div class="ck-ch"><div class="ck-sides"><button class="ck-sd sell${tk.side === 'SELL' ? ' on' : ''}" data-side="SELL">SELL</button><button class="ck-sd buy${tk.side === 'BUY' ? ' on' : ''}" data-side="BUY">BUY</button></div><small class="ck-spr" id="tkSpr"></small><button class="ck-abort" id="tkAbort">ABORT</button></div>
      <div class="pills st-type" role="group" aria-label="Order type">${['market', 'limit', 'stop'].map((t) => `<button data-ty="${t}" class="${tk.type === t ? 'on' : ''}">${t.toUpperCase()}</button>`).join('')}</div>
      <div id="tkPriceRow"${tk.type === 'market' ? ' hidden' : ''}>${row('tkPrice', 'PRICE', 'where the order waits (or drag the flag)', tk.price, '')}</div>
      <label class="st-f"><span>VOLUME (LOTS)<small id="tkUnits"></small></span><span class="st-stp"><button type="button" data-l="-1" aria-label="Less">&minus;</button><input id="tkLots" type="number" inputmode="decimal" step="${d.stepLots}" value="${tk.lots}"><button type="button" data-l="1" aria-label="More">+</button></span></label>
      ${row('tkSl', 'STOP LOSS', 'drag the SL flag, or type', tk.sl, 'none', '<button type="button" class="ck-set" data-set="sl">SET</button><button type="button" class="ck-x" data-clr="sl" aria-label="Clear">&times;</button>')}
      ${row('tkTp', 'TAKE PROFIT', 'drag the TP flag, or type', tk.tp, 'none', '<button type="button" class="ck-set" data-set="tp">SET</button><button type="button" class="ck-x" data-clr="tp" aria-label="Clear">&times;</button>')}
      <div id="tkTrail"${tk.type === 'market' ? '' : ' hidden'}>
        <label class="st-f"><span>TRAILING STOP LOSS %<small>keeps the stop x% behind the best price, once the trigger below is reached</small></span><input id="tkTsl" type="number" inputmode="decimal" step="1" min="1" value="${tk.tsl ?? ''}" placeholder="none"></label>
        <label class="st-f"><span>TSL TRIGGER ($)<small>profit in $, e.g. 10. Empty = trails from the start</small></span><input id="tkTslAt" type="number" inputmode="decimal" step="any" min="0" value="${tk.tslAt ?? ''}" placeholder="from the start"></label>
        <label class="st-f"><span>TRAILING TAKE PROFIT %<small>closes the trade when the price falls x% from its best, once the trigger below is reached</small></span><input id="tkTtp" type="number" inputmode="decimal" step="1" min="1" value="${tk.ttp ?? ''}" placeholder="none"></label>
        <label class="st-f"><span>TTP TRIGGER ($)<small>profit in $, e.g. 10. Needed for a trailing take profit</small></span><input id="tkTtpAt" type="number" inputmode="decimal" step="any" min="0" value="${tk.ttpAt ?? ''}" placeholder="required"></label>
        <p class="small">Kept by the server and watched every few seconds, even with the app closed. Market orders only: a limit / stop order has no trade yet.</p></div>
      <p class="small" id="tkInfo"></p><button class="btn st-send" id="tkSend"></button><p class="small">Trades from here carry the label <span class="px">bjeff-station</span> in cTrader.</p></div>`;
    const g = (id) => document.getElementById(id);
    const refresh = () => {
      const lots = num(g('tkLots').value) ?? 0, units = lots * d.unitsPerLot; g('tkUnits').textContent = `${Number(units.toPrecision(6))} units`;
      const q0 = quotes[ins.id], ref = tk.type !== 'market' ? num(g('tkPrice').value) : q0 ? (tk.side === 'SELL' ? q0.bid : q0.ask) : null;
      const sl = num(g('tkSl').value), tp = num(g('tkTp').value);
      let info = ''; if (ref && sl) { const r = Math.abs(ref - sl); info += `Risk ${fmt(r)} price units`; if (tp) info += ` &middot; reward ${fmt(Math.abs(tp - ref))} &middot; <b>1 : ${(Math.abs(tp - ref) / r).toFixed(2)}</b>`; }
      const tsl = num(g('tkTsl').value), ttp = num(g('tkTtp').value), tslAt = num(g('tkTslAt').value), ttpAt = num(g('tkTtpAt').value);
      if (tk.type === 'market') { if (tsl) info += `${info ? ' &middot; ' : ''}Trailing SL ${tsl}%${tslAt ? ', trigger +$' + tslAt : ' from the start'}`; if (ttp) info += `${info ? ' &middot; ' : ''}Trailing TP ${ttp}% trigger +$${ttpAt || '?'}`; }
      g('tkInfo').innerHTML = info;
      if (q0) g('tkSpr').textContent = `SPREAD ${fmt(q0.ask - q0.bid)}`;
      const btn = g('tkSend'), side = tk.side;
      btn.className = 'btn st-send' + (side === 'BUY' ? ' buy' : side === 'SELL' ? ' sell' : '');
      btn.disabled = !side || !canTrade() || tk.busy;
      btn.textContent = !canTrade() ? 'READ-ONLY LINK: TRADING NOT ALLOWED' : !side ? 'PICK BUY OR SELL' : `SEND ${side} ${tk.type.toUpperCase()} ${lots} ${d.name}`;
    };
    ckRefresh = refresh;
    const read = () => { tk.lots = num(g('tkLots').value); tk.price = num(g('tkPrice').value); tk.sl = num(g('tkSl').value); tk.tp = num(g('tkTp').value); tk.tsl = num(g('tkTsl').value); tk.tslAt = num(g('tkTslAt').value); tk.ttp = num(g('tkTtp').value); tk.ttpAt = num(g('tkTtpAt').value); };
    const refPx = () => { const q0 = quotes[ins.id]; return tk.type !== 'market' && tk.price ? tk.price : q0 ? (tk.side === 'SELL' ? q0.bid : q0.ask) : null; };
    const span = () => { const m = ckCv() && ckCv()._map; return m ? (m.hi - m.lo) : stepP * 100; };
    const dirOf = () => (tk.side === 'SELL' ? -1 : 1);
    const defPrice = () => { const q0 = quotes[ins.id]; if (!q0) return; const buy = tk.side !== 'SELL', base = buy ? q0.ask : q0.bid, dd = span() * .1; tk.price = Number((buy === (tk.type === 'limit') ? base - dd : base + dd).toFixed(d.digits)); g('tkPrice').value = tk.price; };
    dash.querySelectorAll('[data-side]').forEach((b) => b.onclick = () => { tk.side = b.dataset.side; dash.querySelectorAll('[data-side]').forEach((x) => x.classList.toggle('on', x === b)); if (tk.type !== 'market') defPrice(); refresh(); ckPaint(); });
    dash.querySelectorAll('[data-ty]').forEach((b) => b.onclick = () => { tk.type = b.dataset.ty; dash.querySelectorAll('[data-ty]').forEach((x) => x.classList.toggle('on', x === b)); g('tkPriceRow').hidden = tk.type === 'market'; g('tkTrail').hidden = tk.type !== 'market'; if (tk.type !== 'market') { if (!num(g('tkPrice').value)) defPrice(); } read(); refresh(); ckPaint(); });
    dash.querySelectorAll('[data-l]').forEach((b) => b.onclick = () => { const i = g('tkLots'), v = (num(i.value) ?? d.minLots) + Number(b.dataset.l) * d.stepLots; i.value = Number(Math.max(d.minLots, Math.min(d.maxLots, v)).toFixed(6)); read(); refresh(); });
    dash.querySelectorAll('[data-set]').forEach((b) => b.onclick = () => { const k = b.dataset.set, ref = refPx(); if (!ref) return tell('Waiting for a price.'); const dd = span() * .12, v = Number((k === 'sl' ? ref - dirOf() * dd : ref + dirOf() * dd * 1.5).toFixed(d.digits)); tk[k] = v; g(k === 'sl' ? 'tkSl' : 'tkTp').value = v; refresh(); ckPaint(); });
    dash.querySelectorAll('[data-clr]').forEach((b) => b.onclick = () => { const k = b.dataset.clr; tk[k] = null; g(k === 'sl' ? 'tkSl' : 'tkTp').value = ''; refresh(); ckPaint(); });
    dash.querySelectorAll('input').forEach((i) => i.oninput = () => { read(); refresh(); ckPaint(); });
    g('tkSend').onclick = () => send(d);
    g('tkAbort').onclick = () => { tk = null; ckRefresh = null; unbindBack(); tell(''); go('intel'); };
    if (tk.type !== 'market' && !tk.price) defPrice();
    refresh(); ckPaint();
  }
  function send(d) {
    if (tk.busy) return;
    const lots = num(document.getElementById('tkLots').value), price = num(document.getElementById('tkPrice').value), sl = num(document.getElementById('tkSl').value), tp = num(document.getElementById('tkTp').value);
    if (!tk.side) return tell('Pick buy or sell.');
    if (!(lots > 0)) return tell('Enter the volume in lots.');
    if (tk.type !== 'market' && !price) return tell('Enter the order price.');
    const m = tk.type === 'market', tsl = m ? num(document.getElementById('tkTsl').value) : null, tslAt = m ? num(document.getElementById('tkTslAt').value) : null, ttp = m ? num(document.getElementById('tkTtp').value) : null, ttpAt = m ? num(document.getElementById('tkTtpAt').value) : null;
    for (const [v, n] of [[tsl, 'trailing stop loss'], [ttp, 'trailing take profit']]) if (v !== null && !(Number.isInteger(v) && v >= 1)) return tell(`The ${n} percentage must be a whole number, 1 or more.`);
    if ((tslAt !== null && tslAt < 0) || (ttpAt !== null && ttpAt < 0)) return tell('A profit trigger is an amount of money, 0 or more.');
    if (ttp && !(ttpAt > 0)) return tell('A trailing take profit needs its profit trigger (an amount above 0).');
    const where = env === 'live' ? 'LIVE ACCOUNT (real money)' : 'DEMO account';
    ask(`${tk.side} ${tk.type.toUpperCase()} ${lots} lot ${d.name}${price && tk.type !== 'market' ? ' at ' + price : ''}\nStop loss ${sl || 'none'}, take profit ${tp || 'none'}${tsl ? `\nTrailing stop loss ${tsl}%${tslAt ? ', trigger +$' + tslAt : ' from the start'} (kept by the server)` : ''}${ttp ? `\nTrailing take profit ${ttp}%, trigger +$${ttpAt} (kept by the server)` : ''}\n${where}`, async () => {
      tk.busy = true; tell(''); document.getElementById('tkSend').disabled = true; document.getElementById('tkSend').textContent = 'SENDING...';
      try {
        const r = await post('order', { symbolId: ins.id, side: tk.side, type: tk.type, lots, price, sl, tp, token: tk.token, ...(tsl || ttp ? { trail: { tsl: tsl || null, tslAt: tsl ? (tslAt || 0) : 0, ttp: ttp || null, ttpAt: ttp ? ttpAt : 0 } } : {}) });
        ls.set('bj_stn_lots', String(lots)); ops = null; tk.token = token(); tk.busy = false;
        flashMsg = (r.message || 'Order sent.') + ((tsl || ttp) ? (r.guard ? ' Trailing guard set: the server is watching it.' : ' The trade was sent but the trailing guard was not set; add it from the chart.') : ''); const wasMarket = tk.type === 'market'; tk = null; ckRefresh = null; scr = null; unbindBack(); tabk = 'operations'; opsTab = wasMarket ? 'positions' : 'orders'; opsOpen = true; posOpen = wasMarket; if (wasMarket) posTab = 'mine'; go('operations');
      } catch (e) { tk.busy = false; tell(e.message); const b = document.getElementById('tkSend'); if (b) { b.disabled = false; b.textContent = 'SEND AGAIN'; } }
    });
  }

  // ---------------------------------------------------------------- OPERATIONS: fuel gauges
  // Every position is a gauge: the needle is the live price between its stop loss (left end) and its take profit (right end), the white tick is where it was entered.
  // A pending order is the same gauge on standby (the needle parked on the entry tick); a closed trade is a gauge with its needle locked where it ended.
  // Copied trades and personal trades are kept apart: two sections in Positions, two tabs in History. Who was copied is shown on every copied trade.
  const fromHtml = (name) => `<div class="st-from small">Copied from <b>${name ? esc(name) : 'a master trader'}</b></div>`;
  const secHtml = (title, body_, pl, empty, n) => `<div class="st-sec"><b>${title} <span>${n}</span></b>${pl === null || pl === undefined ? '' : `<em class="${cls(pl)}">${money(pl)}</em>`}</div>${n ? body_ : `<p class="mut st-secnone">${empty}</p>`}`;
  const sumPl = (xs) => xs.reduce((a, x) => a + (Number(x.pnl) || 0), 0);
  // The fuel gauge itself (dial, needle, odometer) lives in gauge.js, shared with Copy trading.
  const { GC, gexe, milo, gauge, swing } = Gauge;
  const edHtml = (p) => ed.mode === 'close'
    ? `<div class="st-ed"><label class="st-f"><span>CLOSE LOTS<small>of ${p.lots}</small></span><input id="edLots" type="number" inputmode="decimal" step="any" value="${p.lots}"></label><div class="st-fuel"><i id="edBar" style="width:100%"></i></div><div class="row"><button class="btn sm danger" id="edGo">CLOSE NOW</button><button class="btn sm ghost" id="edNo">CANCEL</button></div></div>`
    : `<div class="st-ed"><label class="st-f"><span>STOP LOSS<small>empty = none</small></span><input id="edSl" type="number" inputmode="decimal" step="any" value="${p.sl ?? ''}"></label><label class="st-f"><span>TAKE PROFIT<small>empty = none</small></span><input id="edTp" type="number" inputmode="decimal" step="any" value="${p.tp ?? ''}"></label><div class="row"><button class="btn sm" id="edGo">SAVE</button><button class="btn sm ghost" id="edNo">CANCEL</button></div></div>`;
  const ordEd = (o) => `<div class="st-ed"><label class="st-f"><span>PRICE</span><input id="edPx" type="number" inputmode="decimal" step="any" value="${o.price ?? ''}"></label><label class="st-f"><span>STOP LOSS</span><input id="edSl" type="number" inputmode="decimal" step="any" value="${o.sl ?? ''}"></label><label class="st-f"><span>TAKE PROFIT</span><input id="edTp" type="number" inputmode="decimal" step="any" value="${o.tp ?? ''}"></label><div class="row"><button class="btn sm" id="edGo">SAVE</button><button class="btn sm ghost" id="edNo">CANCEL</button></div></div>`;
  const isSel = (id) => opSel !== null && String(opSel) === String(id);
  const gCard = (o, kind, mx) => {
    const sideTag = `${kind === 'ord' ? o.type + ' ' : ''}${o.side} ${o.lots}`;
    return `<div class="st-gc ${o.side === 'BUY' ? 'b' : 's'}${isSel(o.id) && kind !== 'his' ? ' sel' : ''}" data-gid="${kind === 'his' ? '' : o.id}" data-pid="${kind === 'pos' ? o.id : ''}" data-kind="${kind}"${kind === 'his' ? '' : ' role="button" tabindex="0"'}>${gauge(o, kind, 0, mx)}
      <b>${esc(o.symbol)}</b>${o.copied ? '<em class="st-bot st-copy">COPY</em>' : ''}<small>${sideTag}</small>
      ${kind === 'pos' ? `<span class="st-pl ${cls(o.pnl)}" data-pl>${o.pnl === null ? '-' : money(o.pnl)}</span>` : kind === 'ord' ? `<span class="px">${fx(o.price, o.digits)}</span><i class="st-stby">STANDBY</i>` : `<span class="st-pl ${cls(o.pnl)}">${money(o.pnl)}</span><small>${fx(o.entry, o.digits)} &rarr; ${fx(o.exit, o.digits)}</small><small>${o.time ? new Date(o.time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</small>${o.copied ? `<small class="st-from">from <b>${o.master ? esc(o.master) : 'a master trader'}</b></small>` : ''}`}</div>`;
  };
  const detPos = (p) => `<div class="st-det" data-pid="${p.id}"><div class="st-ph"><b>${esc(p.symbol)}</b><em class="st-side ${p.side === 'BUY' ? 'b' : 's'}">${p.side} ${p.lots}</em>${p.mine ? '<em class="st-bot">STATION</em>' : ''}${p.copied ? '<em class="st-bot st-copy">COPY</em>' : ''}<span class="st-pl ${cls(p.pnl)}" data-pl>${p.pnl === null ? '-' : money(p.pnl)}</span></div>${p.copied ? fromHtml(p.master) : ''}${gauge(p, 'pos', 1)}
    <div class="st-pr small">entry <span class="px">${fx(p.entry, p.digits)}</span> &rarr; now <span class="px" data-now>${p.price === null ? '-' : fx(p.price, p.digits)}</span> &middot; SL <span class="px">${p.sl ? fx(p.sl, p.digits) : 'none'}</span> &middot; TP <span class="px">${p.tp ? fx(p.tp, p.digits) : 'none'}</span></div>
    ${ed && ed.kind === 'pos' && String(ed.id) === String(p.id) ? edHtml(p) : `<div class="row"><button class="btn sm" data-act="mod" data-id="${p.id}">MODIFY</button><button class="btn sm danger" data-act="close" data-id="${p.id}">CLOSE</button></div>`}</div>`;
  const detOrd = (o) => `<div class="st-det"><div class="st-ph"><b>${esc(o.symbol)}</b><em class="st-side ${o.side === 'BUY' ? 'b' : 's'}">${o.type} ${o.side} ${o.lots}</em><span class="px st-pl">${fx(o.price, o.digits)}</span></div>${gauge(o, 'ord', 1)}
    <div class="st-pr small">SL <span class="px">${o.sl ? fx(o.sl, o.digits) : 'none'}</span> &middot; TP <span class="px">${o.tp ? fx(o.tp, o.digits) : 'none'}</span></div>
    ${ed && ed.kind === 'ord' && String(ed.id) === String(o.id) ? ordEd(o) : `<div class="row"><button class="btn sm" data-act="omod" data-id="${o.id}">EDIT</button><button class="btn sm danger" data-act="ocancel" data-id="${o.id}">CANCEL ORDER</button></div>`}</div>`;
  const gGrid = (list_, kind, det, mx) => { let out = '<div class="st-gg">'; list_.forEach((o, i) => { out += gCard(o, kind, mx); if (kind !== 'his' && (i % 2 === 1 || i === list_.length - 1) && list_.slice(i - (i % 2), i + 1).some((x) => isSel(x.id))) out += det(list_.find((x) => isSel(x.id))); }); return out + '</div>'; };
  // opsTable: the Ops header as a periodic table. Every stat is an element tile (number, symbol, value, name) painted like the Arsenal hexes: its own colour from the HXC palette at a 22% fill with a solid outline. Positions, Orders and History are tiles too.
  // opsTable: the Ops header: READOUTS only (balance, account, P/L, margin, open), tiles to look at. The Positions / Orders / History buttons are the sub-menu bar at the bottom (showSubBar).
  const opsTable = (o) => {
    const a = acctRow(), live = env === 'live', many = ((st && st.accounts) || []).filter((x) => x.live === live);
    const tile = (n, val, name, col, extra, more) => `<div class=\"ot${extra ? ' ' + extra : ''}\" style=\"--c:${col}\"><i>${n}</i><small>${name}</small>${val}${more || ''}</div>`;
    const sel = many.length > 1 ? `<select id=\"stAcctSel\" aria-label=\"Account\">${many.map((x) => `<option value=\"${x.id}\"${String(x.id) === String(acct || (a && a.id)) ? ' selected' : ''}>${esc(x.login)}</option>`).join('')}</select>` : '';
    const eye = `<button class=\"ot-eye\" id=\"opEye\" aria-pressed=\"${hideBal}\" aria-label=\"${hideBal ? 'Show balance' : 'Hide balance'}\"><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/>${hideBal ? '<path d=\"M3 3l18 18\"/>' : ''}</svg></button>`;
    return `<div class=\"ot-grid\">`
      + tile('01', `<b>${a && a.balance !== undefined ? balTxt(a.balance) : '-'}</b>`, 'BALANCE' + (a && a.currency ? ' &middot; ' + esc(a.currency) : ''), HXC[0], 'big', eye)
      + tile('02', `<b>${a ? esc(a.login) : '-'}</b>${sel}`, (live ? 'LIVE' : 'DEMO') + ' &middot; ' + esc((a && a.broker) || 'cTrader'), live ? HXC[2] : HXC[1], 'wide')
      + tile('03', `<b class=\"${cls(o.pnl)}\" id=\"opPl\">${money(o.pnl)}</b>`, 'P/L', HXC[3])
      + tile('04', `<b>${plain(o.margin)}</b>`, 'MARGIN USED', HXC[5])
      + tile('05', `<b>${o.positions.length}</b><span class=\"st-lamps\" id=\"opLamps\">${o.positions.map((p) => `<i class=\"${p.pnl >= 0 ? 'u' : 'd'}\"></i>`).join('')}</span>`, 'OPEN', HXC[4], 'strip' + (o.positions.length ? ' blink' : ''))
      + `</div>${live ? `<p class=\"st-warn\">${st && st.mode === 'live' ? 'LIVE ACCOUNT: orders use real money.' : 'LIVE is view-only here: this server only allows trading on demo.'}</p>` : ''}`;
  };
  // Ops home: three dog tags. Positions (open count), Orders (pending count), History (last 7 days). Tap one to open its page.
  const OPS_IC = { positions: '<path d="M4 17a8 8 0 1116 0"/><path d="M12 17l4-5"/>', orders: '<rect x="5" y="4" width="14" height="16" rx="2"/><path d="M9 9h6M9 13h6M9 17h3"/>', history: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>' };
  // Positions and History each open on two dog tags: My trades and Copied trades (the periodic table is only on the Positions pages).
  const TW_IC = { mine: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0114 0"/>', copied: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>' };
  const twoTags = (attr, T) => `<div class="cs-tgs pa-tgs">${T.map(([k, name, n, subtxt, col, ic]) => `<button type="button" class="cs-tg${n ? ' has' : ''}" style="--c:${col}" ${attr}="${k}"><i class="cs-tg-hole"></i><em class="cs-tg-bdg">${n}</em><span class="cs-tg-in"><span class="cs-tg-ic"><svg class="cs-i" viewBox="0 0 24 24" aria-hidden="true">${ic}</svg></span><b>${name}</b><small>${subtxt}</small></span></button>`).join('')}</div>`;
  const opsHome = (o) => {
    const T = [['positions', 'Positions', o.positions.length, `${o.positions.length} open`, '#8FD14F'], ['orders', 'Orders', o.orders.length, `${o.orders.length} pending`, '#E3C16A'], ['history', 'History', '7D', 'Closed in the last 7 days', '#8DC3FF']];
    return `<div class="cs-tgs pa-tgs">${T.map(([k, name, n, subtxt, col]) => `<button type="button" class="cs-tg${n ? ' has' : ''}" style="--c:${col}" data-os="${k}"><i class="cs-tg-hole"></i><em class="cs-tg-bdg">${n}</em><span class="cs-tg-in"><span class="cs-tg-ic"><svg class="cs-i" viewBox="0 0 24 24" aria-hidden="true">${OPS_IC[k]}</svg></span><b>${name}</b><small>${subtxt}</small></span></button>`).join('')}</div>`;
  };
  async function drawOps(my) {
    const sub = (k, t, n) => `<button data-os="${k}" class="${opsTab === k ? 'on' : ''}">${t}${n === undefined ? '' : ` <span>${n}</span>`}</button>`;
    if (!ops) { body().innerHTML = '<p class="mut">Loading...</p>'; ops = await get('operations'); if (my !== seq || !alive()) return; }
    const paint = () => {
      if (!alive() || tabk !== 'operations') return;
      const o = ops;
      if (!opsOpen) {                                                                       // Ops opens on three dog tags: Positions, Orders, History
        unbindBack(); body().innerHTML = opsHome(o);   // the tags only: the account tiles (periodic table) show on the three pages
        sigOf = ops.positions.map((p) => p.id + '|' + p.sl + '|' + p.tp + '|' + p.lots).join(',') + '#' + ops.orders.map((x) => x.id + '|' + x.price + '|' + x.sl + '|' + x.tp).join(',');
        wireOps(paint); wireAcctSel(document.getElementById('stAcctSel')); return;
      }
      bindBack();
      let inner = '';
      if (opsTab === 'positions') inner = (() => {
        const cp = o.positions.filter((p) => p.copied), me = o.positions.filter((p) => !p.copied), copied = posTab === 'copied', xs = copied ? cp : me;
        const ptab = (k, t, n) => `<button data-pt=\"${k}\" class=\"${posTab === k ? 'on' : ''}\" aria-pressed=\"${posTab === k}\">${t} <span>${n}</span></button>`;
        if (!posOpen) return twoTags('data-pt', [['mine', 'My trades', me.length, `${me.length} open`, '#8FD14F', TW_IC.mine], ['copied', 'Copied trades', cp.length, `${cp.length} open`, '#E3C16A', TW_IC.copied]]);
        return ''
          + (xs.length ? '<p class=\"small st-key\">needle = live price &middot; left end = stop loss &middot; right end = take profit &middot; white tick = entry &middot; tap a gauge</p>' : '')
          + secHtml(copied ? 'COPIED TRADES' : 'MY TRADES', gGrid(xs, 'pos', detPos), xs.some((p) => p.pnl !== null) ? sumPl(xs) : null, copied ? 'No copied trades open.' : 'No personal trades open.', xs.length)
          + (o.positions.length > 1 ? (opAll ? `<div class=\"row st-allrow\"><button class=\"btn sm danger\" id=\"opAll\">CONFIRM: CLOSE ALL ${o.positions.length}</button><button class=\"btn sm ghost\" id=\"opCover\">COVER</button></div>` : '<div class=\"row st-allrow\"><button class=\"btn sm st-guard\" id=\"opLift\">CLOSE ALL POSITIONS: LIFT GUARD</button></div>') : '');
      })();
      else if (opsTab === 'orders') inner = o.orders.length ? gGrid(o.orders, 'ord', detOrd) : '<p class="mut">No pending orders.</p>';
      else inner = hist ? histHtml() : '<p class="mut">Loading...</p>';
      const bar = `<div class="st-bar"><button class="st-back" id="opBk" aria-label="Back">${svg('back')}</button><b>${opsTab === 'positions' ? (posOpen ? (posTab === 'copied' ? 'COPIED TRADES' : 'MY TRADES') : 'POSITIONS') : opsTab === 'history' ? (histOpen ? (histTab === 'copied' ? 'COPIED HISTORY' : 'MY HISTORY') : 'HISTORY') : 'ORDERS'}</b></div>`;
      body().innerHTML = `${bar}${opsTab === 'positions' && posOpen ? opsTable(o) : ''}${inner}`;   // the periodic table is for the Positions pages only
      sigOf = ops.positions.map((p) => p.id + '|' + p.sl + '|' + p.tp + '|' + p.lots).join(',') + '#' + ops.orders.map((x) => x.id + '|' + x.price + '|' + x.sl + '|' + x.tp).join(',');
      wireOps(paint); wireAcctSel(document.getElementById('stAcctSel')); swing();
    };
    // History has one tab for copied trades and one for personal trades: each shows only its own trades, count and result.
    const histHtml = () => {
      const cp = hist.trades.filter((t) => t.copied), me = hist.trades.filter((t) => !t.copied), copied = histTab === 'copied', xs = copied ? cp : me;
      const tab = (k, t, n) => `<button data-ht="${k}" class="${histTab === k ? 'on' : ''}" aria-pressed="${histTab === k}">${t} <span>${n}</span></button>`;
      if (!histOpen) return twoTags('data-ht', [['mine', 'My trades', me.length, `${me.length} closed`, '#8FD14F', TW_IC.mine], ['copied', 'Copied trades', cp.length, `${cp.length} closed`, '#E3C16A', TW_IC.copied]]);
      const tabs = '';
      if (!xs.length) return `${tabs}<p class="mut">No ${copied ? 'copied' : 'personal'} trades closed in the last 7 days.</p>`;
      const mx = Math.max(1, ...xs.map((t) => Math.abs(Number(t.pnl) || 0))), total = sumPl(xs);
      return `${tabs}<p class="small">Last 7 days &middot; result <b class="${cls(total)}">${money(total)}</b> &middot; the needle is locked where each trade ended: left = loss, right = profit</p>${gGrid(xs, 'his', null, mx)}`;
    };
    let sigOf = '';
    const wireOps = (repaint) => {
      document.querySelectorAll('[data-os]').forEach((b) => b.onclick = async () => { opsTab = b.dataset.os; opsOpen = true; ed = null; opSel = null; opAll = false; repaint(); if (opsTab === 'history' && !hist) { try { hist = await get('history'); } catch (e) { hist = { trades: [], total: 0 }; tell(e.message); } repaint(); } });
      const bk = document.getElementById('opBk'); if (bk) bk.onclick = () => back();
      const eye = document.getElementById('opEye'); if (eye) eye.onclick = () => { setHide(!hideBal); repaint(); };
      body().querySelectorAll('[data-pt]').forEach((b) => b.onclick = () => { posTab = b.dataset.pt; posOpen = true; ed = null; opSel = null; opAll = false; repaint(); });
      body().querySelectorAll('[data-ht]').forEach((b) => b.onclick = () => { histTab = b.dataset.ht; histOpen = true; repaint(); });
      body().querySelectorAll('.st-gc[data-gid]:not([data-gid=""])').forEach((c) => { const t = () => { opSel = isSel(c.dataset.gid) ? null : c.dataset.gid; ed = null; repaint(); }; c.onclick = t; c.onkeydown = (e) => { if (e.key === 'Enter') t(); }; });
      body().querySelectorAll('[data-act]').forEach((b) => b.onclick = () => {
        const id = b.dataset.id, a = b.dataset.act;
        if (a === 'mod') { ed = { kind: 'pos', mode: 'mod', id: Number(id) }; repaint(); }
        else if (a === 'close') { ed = { kind: 'pos', mode: 'close', id: Number(id) }; repaint(); }
        else if (a === 'omod') { ed = { kind: 'ord', id: Number(id) }; repaint(); }
        else if (a === 'ocancel') ask('Cancel this pending order?', () => act('cancel', { orderId: id }, 'Order cancelled.', repaint));
      });
      const no = document.getElementById('edNo'); if (no) no.onclick = () => { ed = null; repaint(); };
      const lots = document.getElementById('edLots'); if (lots) lots.oninput = () => { const p = ops.positions.find((x) => x.id === ed.id), v = num(lots.value) || 0, bar = document.getElementById('edBar'); if (bar && p) bar.style.width = Math.max(0, Math.min(100, v / p.lots * 100)) + '%'; };
      const go2 = document.getElementById('edGo');
      if (go2) go2.onclick = () => {
        const v = (id) => { const el = document.getElementById(id); return el ? (el.value.trim() === '' ? null : num(el.value)) : undefined; };
        if (ed.kind === 'pos' && ed.mode === 'close') { const lots_ = v('edLots'), p = ops.positions.find((x) => x.id === ed.id); ask(`Close ${lots_ || p.lots} lot ${p.symbol}?${env === 'live' ? '\nLIVE ACCOUNT (real money)' : ''}`, () => act('close', { positionId: ed.id, lots: lots_ }, 'Closed.', repaint)); }
        else if (ed.kind === 'pos') act('amend', { positionId: ed.id, sl: v('edSl'), tp: v('edTp') }, 'Stop loss and take profit updated.', repaint);
        else act('amend-order', { orderId: ed.id, price: v('edPx'), sl: v('edSl'), tp: v('edTp') }, 'Order updated.', repaint);
      };
      const lift = document.getElementById('opLift'); if (lift) lift.onclick = () => { opAll = true; repaint(); };
      const cover = document.getElementById('opCover'); if (cover) cover.onclick = () => { opAll = false; repaint(); };
      const all = document.getElementById('opAll'); if (all) all.onclick = () => ask(`Close ALL ${ops.positions.length} positions?${env === 'live' ? '\nLIVE ACCOUNT (real money)' : ''}`, () => act('close-all', {}, 'Closed.', repaint));
    };
    const act = async (path, b, okMsg, repaint) => {
      tell(''); stopTimer();
      try { const r = await post(path, b); ed = null; opSel = null; opAll = false; flashMsg = r.message || okMsg; ops = await get('operations'); hist = null; tell(flashMsg); repaint(); }
      catch (e) { tell(e.message); }
      every(refreshOps, 3000);
    };
    const refreshOps = async () => {
      if (!alive() || tabk !== 'operations' || scr) return;
      try {
        const n = await get('operations'); if (tabk !== 'operations') return;
        const sig = n.positions.map((p) => p.id + '|' + p.sl + '|' + p.tp + '|' + p.lots).join(',') + '#' + n.orders.map((x) => x.id + '|' + x.price + '|' + x.sl + '|' + x.tp).join(','); ops = n;
        if (sig !== sigOf && !ed) return paint();
        for (const p of n.positions) {
          body().querySelectorAll(`[data-pid="${p.id}"]`).forEach((row) => { const pl = row.querySelector('[data-pl]'); if (pl) { pl.textContent = p.pnl === null ? '-' : money(p.pnl); pl.className = 'st-pl ' + cls(p.pnl); } const nw = row.querySelector('[data-now]'); if (nw) nw.textContent = p.price === null ? '-' : fx(p.price, p.digits);
            const nd = row.querySelector('svg.st-dial [data-n]'); if (nd) { nd.style.transform = `rotate(${(gexe(p, 'pos').t * 180).toFixed(1)}deg)`; const ln = nd.firstElementChild; if (ln) ln.setAttribute('stroke', p.pnl >= 0 ? GC.up : GC.down); const mg = row.querySelector('svg.st-dial [data-mi]'); if (mg) mg.outerHTML = milo(p, 'pos', mg.dataset.big === '1', Number(mg.dataset.cx), Number(mg.dataset.cy)); const pg = row.querySelector('[data-plg]'); if (pg) { pg.textContent = p.pnl === null ? '-' : money(p.pnl); pg.setAttribute('fill', p.pnl >= 0 ? GC.up : GC.down); } } });
        }
        const t = document.getElementById('opPl'); if (t) { t.textContent = money(n.pnl); t.className = cls(n.pnl); }
        const lm = document.getElementById('opLamps'); if (lm) lm.innerHTML = n.positions.map((p) => `<i class="${p.pnl >= 0 ? 'u' : 'd'}"></i>`).join('');
      } catch { /* next tick */ }
    };
    paint(); every(refreshOps, 3000);
  }

  // ---------------------------------------------------------------- SERVICE PROFILE: dog tags
  // Tag 1: broker, login and the link mode. Tag 2: the balance as a rolling counter. The DEMO / LIVE switch, the live warning and SETTINGS sit under the tags.
  let odoN = 0;
  function odoSvg(str, x, y, ch, cw, sz) {
    return [...str].map((c, i) => { const px = x + i * cw;
      if (!/\d/.test(c)) return `<text class="dt-o" x="${px + cw / 2}" y="${y + ch / 2}" font-size="${sz}">${c}</text>`;
      const id = 'bjod' + (odoN++);
      return `<clipPath id="${id}"><rect x="${px}" y="${y}" width="${cw}" height="${ch}"/></clipPath><g clip-path="url(#${id})"><g class="dt-dg" data-d="${c}" data-ch="${ch}">${[...Array(10).keys()].map((k) => `<text class="dt-o" x="${px + cw / 2}" y="${y + k * ch + ch / 2}" font-size="${sz}">${k}</text>`).join('')}</g></g>`; }).join('');
  }
  const odoRoll = (root) => requestAnimationFrame(() => requestAnimationFrame(() => root.querySelectorAll('.dt-dg').forEach((g) => { g.style.transform = `translateY(${-Number(g.dataset.d) * Number(g.dataset.ch)}px)`; })));
  function tagsSvg(a, linked, liveSide) {   // liveSide: which side the tags show (the Live / Demo account page); default is the active one
    const live = liveSide === undefined ? env === 'live' : liveSide, has = linked && a;
    const tag = (x, y, r, inner) => `<g transform="rotate(${r} ${x + 80} ${y + 9})"><rect class="dt-tag${has ? '' : ' off'}${has && live ? ' live' : ''}" x="${x}" y="${y}" width="160" height="124" rx="20"/>${has ? `<rect class="dt-in" x="${x + 6}" y="${y + 6}" width="148" height="112" rx="15"/>` : ''}<circle class="dt-hole" cx="${x + 80}" cy="${y + 14}" r="5"/>${inner}</g>`;
    let t1, t2;
    if (!linked) { t1 = `<text class="dt-n" x="102" y="100" text-anchor="middle" font-size="14">NOT LINKED</text>`; t2 = `<text class="dt-n" x="280" y="104" text-anchor="middle" font-size="26">-</text>`; }
    else if (!a) { t1 = `<text class="dt-n" x="102" y="96" text-anchor="middle" font-size="14">NO ${live ? 'LIVE' : 'DEMO'}</text><text class="dt-n" x="102" y="114" text-anchor="middle" font-size="12">ACCOUNT</text>`; t2 = `<text class="dt-n" x="280" y="104" text-anchor="middle" font-size="26">-</text>`; }
    else {
      const bal = plain(a.balance === undefined ? 0 : a.balance), cw = Math.min(14.5, 128 / bal.length), sz = Math.round(cw * 1.5);
      const trade = canTrade(), broker = String(a.broker || 'cTrader').toUpperCase().slice(0, 12), lg = String(a.login);
      t1 = `<rect class="dt-rb ${trade ? 'tr' : 'ro'}" x="36" y="62" width="132" height="18" rx="3"/><text class="dt-rt" x="102" y="71.5" text-anchor="middle">${trade ? 'TRADING' : 'READ-ONLY'}</text><text class="dt-l" x="36" y="104">BROKER</text><text class="dt-b" x="36" y="126" font-size="${broker.length > 9 ? 16 : 20}">${esc(broker)}</text><text class="dt-w" x="36" y="148" font-size="12">LOGIN ${esc(lg)}</text>`;
      t2 = `<rect class="dt-rb ${live ? 'lv' : 'dm'}" x="214" y="66" width="132" height="18" rx="3"/><text class="dt-rt w" x="280" y="75.5" text-anchor="middle">${live ? 'LIVE' : 'DEMO'}</text><text class="dt-l" x="216" y="108">BALANCE</text><g id="prOdo">${hideBal ? '<text class="dt-o" x="280" y="130" font-size="26" text-anchor="middle">\u2022\u2022\u2022\u2022\u2022\u2022</text>' : odoSvg(bal, 216, 116, 28, cw, sz)}</g><text class="dt-l" x="216" y="158" font-size="12">${a.currency ? esc(a.currency) : ''}</text>`;
    }
    return `<svg class="dt-svg" viewBox="0 0 380 176" role="img" aria-label="Account dog tags"><path class="dt-chain" d="M100 6 Q190 52 280 6"/>${tag(22, 34, -4, t1)}${tag(200, 38, 3, t2)}</svg>`;
  }
  // Profile opens on three dog tags: Live account, Demo account, Settings. Each opens its page; Back returns to the tags.
  const PR_IC = {
    live: '<circle cx="12" cy="12" r="3"/><path d="M5.6 5.6a9 9 0 000 12.8M18.4 5.6a9 9 0 010 12.8"/>',
    demo: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 002 3h10a2 2 0 002-3l-5-9V3M8 15h8"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/>',
  };
  function drawProfileHome() {
    const who = (liveSide) => { if (!st.linked) return 'Not linked'; const a = ((st.accounts) || []).find((x) => x.live === liveSide); return a ? `${esc(a.broker || 'cTrader')} &middot; ${esc(a.login)}` : 'No account on this login'; };
    const T = [['live', 'Live account', who(true), '#E08A6A'], ['demo', 'Demo account', who(false), '#8FD14F'], ['settings', 'Settings', 'Link, allow trading, unlink', '#E3C16A']];
    body().innerHTML = `<p class="small st-lab" style="text-align:center">Pick an account, or open the settings.</p><div class="cs-tgs pa-tgs">${T.map(([k, name, subtxt, col]) => `<button type="button" class="cs-tg${k === 'live' && env === 'live' || k === 'demo' && env === 'demo' ? ' on' : ''}" style="--c:${col}" data-pr="${k}"><i class="cs-tg-hole"></i><span class="cs-tg-in"><span class="cs-tg-ic"><svg class="cs-i" viewBox="0 0 24 24" aria-hidden="true">${PR_IC[k]}</svg></span><b>${name}</b><small>${subtxt}</small></span></button>`).join('')}</div>`;
    body().querySelectorAll('[data-pr]').forEach((b) => b.onclick = () => {
      const k = b.dataset.pr;
      if (k === 'settings') return openSettings();
      prPage = k; go('profile');   // opens the page only: the account type changes only with the button inside the page
    });
  }
  // The account of one side (live or demo): the active one is the cockpit's current pick, the other side shows its first account.
  const acctOf = (liveSide) => (liveSide === (env === 'live') ? acctRow() : (((st && st.accounts) || []).find((x) => x.live === liveSide) || null));
  async function drawProfile(my) {
    if (!prPage) return drawProfileHome();
    bindBack();
    const live = prPage === 'live', active = env === 'live', head = `<div class="st-bar"><button class="st-back" id="prBk" aria-label="Back">${svg('back')}</button><b>${live ? 'LIVE ACCOUNT' : 'DEMO ACCOUNT'}</b></div>`;
    const bk = () => { const x = document.getElementById('prBk'); if (x) x.onclick = () => back(); };
    if (!st.linked) { body().innerHTML = `${head}${tagsSvg(null, false)}<div class="card st-empty"><h4>Not linked</h4><p class="small">Link your cTrader account to trade from the Cockpit.</p><div class="row"><button class="btn" data-ctlink>LINK CTRADER</button></div></div>`; bk(); return; }
    const a = acctOf(live), other = active ? 'demo' : 'live';
    body().innerHTML = `${head}<div id="prTags">${tagsSvg(a, true, live)}</div>${a ? '' : `<p class="small st-lab" style="text-align:center">No ${live ? 'live' : 'demo'} account on this login.</p>`}
      <p class="small st-lab" style="text-align:center">The Cockpit is on your <b>${active ? 'LIVE' : 'DEMO'}</b> account.</p>
      <div class="row"><button class="btn${other === 'live' ? '' : ' ghost'}" id="prSwitch">SWITCH TO ${other.toUpperCase()} ACCOUNT</button><button class="btn ghost" id="prHide" aria-pressed="${hideBal}">${hideBal ? 'SHOW BALANCE' : 'HIDE BALANCE'}</button></div>`;
    bk(); odoRoll(body());
    document.getElementById('prSwitch').onclick = () => { const go2 = () => setEnv(other); if (other === 'live') ask('Switch the Cockpit to your LIVE account? Orders will use real money.', go2); else go2(); };   // the only place the account type changes
    document.getElementById('prHide').onclick = () => { setHide(!hideBal); go(tabk); };
    every(async () => {                                                            // the balance refreshes every 10 seconds: the digits roll to the new figure
      if (!alive() || tabk !== 'profile' || scr || !prPage) return; await loadState(); const x = acctOf(live); drawAcct();
      const holder = document.getElementById('prTags'); if (!holder || !x || x.balance === undefined) return;
      const cur_ = plain(x.balance).replace(/\D/g, ''), now_ = [...holder.querySelectorAll('.dt-dg')].map((g) => g.dataset.d).join('');
      if (cur_.length !== now_.length) { holder.innerHTML = tagsSvg(x, true, live); odoRoll(holder); return; }
      holder.querySelectorAll('.dt-dg').forEach((g, i) => { g.dataset.d = cur_[i]; }); odoRoll(holder);
    }, 10000);
  }
  // Settings: the cTrader link card (link, allow trading, unlink), one tap behind Service profile.
  function openSettings() {
    stopTimer(); scr = 'settings'; bindBack();
    body().innerHTML = `<div class="st-bar"><button class="st-back" id="stSetBk" aria-label="Back">${svg('back')}</button><b>SETTINGS</b></div><h3>Linked cTrader</h3><div id="stAcctCard"></div>`;
    document.getElementById('stSetBk').onclick = () => { loadState().then(() => back()); };
    CTraderAcct.mount(document.getElementById('stAcctCard'));
  }

  window.addEventListener('ctrader-linked', () => { if (alive()) { st = null; list = null; go(tabk); } });   // linked from a warning: load the Cockpit again

  return {
    // opts.onDepth is not needed here: the station always shows its own tab bar
    async mount(h) {
      host = h; stopTimer(); frame(); bindBack(); drawAcct(); await loadState();
      if (!alive()) return;
      if (queue) {                                                                   // sent here from the symbol page: show that instrument's cockpit chart (no ticket and no bot plan opened)
        const qn = queue; queue = null; tabk = 'arsenal';
        try { await ensureList(); const s = list.symbols.find((x) => sq(x.name) === sq(qn.name)); if (s) return pick(s.id); tell(`${qn.name} is not offered on your ${env} account.`); } catch (e) { tell(e.message); }
      }
      go(scr ? 'arsenal' : tabk);
    },
    unmount() { stopTimer(); hideSubBar(); Trade.release(); host = null; unbindBack(); PageNav.clear(); },
    goBack() { backH(); },                                                         // the browser / phone Back (app.js) uses the same path as Telegram's button
    // Called from the SORK symbol page: open the cockpit (Intel) for that symbol (by its Deriv / cTrader name)
    queue(name) { queue = { name }; scr = null; picking = false; },
  };
})();
