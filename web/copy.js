// Copy tab: follow masters like a social network, choose manual or automatic copying for each, and switch the follower / master roles on or off.
// Uses api(), esc() and tg from app.js (called later, so load order does not matter). Everything user-written goes through esc().
const CopyTab = (() => {
  let host = null, sub = 'discover', me = null, q = '', list = null, msg = '', pollT = null;
  const stopPoll = () => { clearInterval(pollT); pollT = null; };
  const money = (n) => (n >= 0 ? '+' : '') + Number(n).toFixed(2);
  const engineNote = (m) => m === 'live' ? '' : `<p class="small">${m === 'demo' ? 'Copying is in demo-only mode: copies are placed on demo accounts only.' : 'Trade copying is not switched on yet. You can follow masters and choose your settings now, and nothing is traded for you.'}</p>`;

  const flash = (m) => { msg = m || ''; const el = document.getElementById('cmsg'); if (el) { el.textContent = msg; if (msg && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } };
  const ask = (text, yes) => tg && tg.showConfirm ? tg.showConfirm(text, (ok) => ok && yes()) : (confirm(text) && yes());
  const call = async (path, body) => { try { const r = await api(path, { method: 'POST', body: JSON.stringify(body || {}) }); flash(''); return r; } catch (e) { flash(e.message); return null; } };

  async function load() {
    if (!host || !host.isConnected) return;
    try { me = await api('/api/copy/me'); } catch (e) { host.innerHTML = `<p class="down">${esc(e.message)}</p>`; return; }
    if (sub === 'discover') { try { list = await api('/api/copy/masters?q=' + encodeURIComponent(q)); } catch { list = { masters: [], total: 0 }; } }
    draw();
  }

  function draw() {
    const tabs = [['discover', 'Discover'], ['following', `Following${me.followingCount ? ' ' + me.followingCount : ''}`], ['activity', `Activity${me.pendingOffers ? ' (' + me.pendingOffers + ')' : ''}`], ['me', 'Me']];
    host.innerHTML = `<div class="pills">${tabs.map(([k, n]) => `<button data-s="${k}" class="${sub === k ? 'on' : ''}">${n}</button>`).join('')}</div>
      ${engineNote(me.engine)}
      <p class="down small" id="cmsg">${esc(msg)}</p><div id="cbody"></div>`;
    host.querySelectorAll('.pills [data-s]').forEach((b) => b.onclick = () => { sub = b.dataset.s; flash(''); load(); });
    stopPoll();
    ({ discover: drawDiscover, following: drawFollowing, activity: drawActivity, me: drawMe })[sub]();
  }

  // ---- Discover: masters, most followed first
  function drawDiscover() {
    const body = document.getElementById('cbody');
    body.innerHTML = `<div class="wlsearch"><input id="cq" type="search" placeholder="Search masters" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(q)}"></div>` +
      (list.masters.length ? list.masters.map((m) => `<div class="card"${m.you || m.following ? '' : ` data-card="${m.id}" style="cursor:pointer"`}><h4>${esc(m.name)}${m.you ? ' <span class="small">(you)</span>' : ''}</h4>
        ${m.headline ? `<p class="small">${esc(m.headline)}</p>` : ''}<p class="small">${m.followers} follower${m.followers === 1 ? '' : 's'} &middot; ${m.platform === 'ctrader' ? 'cTrader' : 'Deriv Options'} &middot; ${m.feed === 'live' ? 'live' : 'demo'} trades</p>
        <div class="row">${m.you ? '' : m.following ? `<button class="btn" data-unfollow="${m.id}">Following &#10003;</button>`
          : `<button class="btn" data-follow="${m.id}">Follow</button>`}</div></div>`).join('')
        : '<p class="mut">No masters yet. Be the first: activate the master role under Me.</p>');
    const inp = document.getElementById('cq');
    inp.onkeydown = (e) => { if (e.key === 'Enter') { q = inp.value; load(); } };
    inp.onsearch = () => { q = inp.value; load(); };
    // Follow in one tap: a person who has not switched the follower role on yet gets it switched on first. Tapping the card does the same as its Follow button.
    let busy = false;
    const follow = async (m) => {
      if (busy) return; busy = true;
      try {
        if (!me.follower && !(await call('/api/copy/role', { role: 'follower', active: true }))) return;
        if (await call('/api/copy/follow', { master: m })) load();
      } finally { busy = false; }
    };
    body.querySelectorAll('[data-follow]').forEach((b) => b.onclick = (e) => { e.stopPropagation(); follow(Number(b.dataset.follow)); });
    body.querySelectorAll('[data-card]').forEach((c) => c.onclick = () => follow(Number(c.dataset.card)));
    body.querySelectorAll('[data-unfollow]').forEach((b) => b.onclick = () => ask('Unfollow this master?', async () => { if (await call('/api/copy/unfollow', { master: Number(b.dataset.unfollow) })) load(); }));
    body.querySelectorAll('[data-goto]').forEach((b) => b.onclick = () => { sub = b.dataset.goto; load(); });
  }

  // ---- Following: copy settings per master
  function drawFollowing() {
    const body = document.getElementById('cbody');
    body.innerHTML = me.following.length ? me.following.map((f) => `<div class="card" data-m="${f.master}"><h4>${esc(f.name)}</h4>
      <p class="small">${esc(f.headline)}${f.masterActive ? '' : ' (this master is not active right now)'}</p>
      <p class="small">Copy mode</p><div class="pills"><button data-mode="manual" class="${f.mode === 'manual' ? 'on' : ''}">Manual</button><button data-mode="auto" class="${f.mode === 'auto' ? 'on' : ''}">Automatic</button></div>
      <p class="small">${f.mode === 'auto' ? 'Their trades are copied to your account by themselves. Needs your Deriv account linked (Me).' : 'You get each trade and choose whether to copy it.'}</p>
      <p class="small">Account</p><div class="pills"><button data-acct="demo" class="${f.account === 'demo' ? 'on' : ''}">Demo</button><button data-acct="live" class="${f.account === 'live' ? 'on' : ''}" ${me.engine === 'live' ? '' : 'disabled'}>Live</button></div>
      <p class="small">${me.engine === 'live' ? `This master shares ${f.feed} trades.${f.account === 'live' && f.feed !== 'live' ? ' Nothing is copied to your live account until they share live trades.' : ''}` : 'Live copying is not switched on yet, so copies go to your demo account.'}</p>
      ${f.platform === 'ctrader'
        ? `<p class="small">Trade size (cTrader)</p><div class="pills"><button data-sizing="proportional" class="${f.sizing === 'proportional' ? 'on' : ''}">Match my account to theirs</button><button data-sizing="multiple" class="${f.sizing === 'multiple' ? 'on' : ''}">Fixed multiple</button></div>
           <p class="small">${f.sizing === 'multiple' ? 'Your size = their size x this multiple.' : 'Your size = their size x (your balance / their balance) x this scale. 1 keeps it exactly proportional.'}</p>
           <div class="row"><input data-scale type="number" inputmode="decimal" min="0.01" max="10" step="0.01" value="${f.scale}" style="width:110px"></div>
           <p class="small">Needs cTrader linked with the trading permission (Me). A share below the symbol's smallest size is skipped.</p>`
        : `<p class="small">Stake per trade (USD)</p><div class="row"><input data-stake type="number" inputmode="decimal" min="1" max="1000" step="0.01" value="${f.stake}" style="width:110px"></div>`}
      <p class="small">Most copied trades open at once</p><div class="row"><input data-open type="number" inputmode="numeric" min="1" max="20" step="1" value="${f.maxOpen}" style="width:110px"></div>
      <p class="small">Stop copying for the day after losing (USD)</p><div class="row"><input data-loss type="number" inputmode="decimal" min="1" max="10000" step="0.01" value="${f.dailyLoss}" style="width:110px"><button class="btn" data-save>Save</button></div>
      <div class="row"><button class="btn" data-unf>Unfollow</button></div></div>`).join('')
      : '<p class="mut">You are not following anyone yet. Find masters under Discover.</p>';
    body.querySelectorAll('.card').forEach((card) => {
      const m = Number(card.dataset.m), save = async (patch, ok) => { if (await call('/api/copy/settings', { master: m, ...patch })) { if (ok) flash(ok); await load(); } };
      card.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => b.dataset.mode === 'auto'
        ? ask('Automatic copying places this master\'s trades on your account without asking. Continue?', () => save({ mode: 'auto' })) : save({ mode: 'manual' }));
      card.querySelectorAll('[data-acct]').forEach((b) => b.onclick = () => b.dataset.acct === 'live'
        ? ask('Live uses real money. Switch this follow to your live account?', () => save({ account: 'live' })) : save({ account: 'demo' }));
      card.querySelectorAll('[data-sizing]').forEach((b) => b.onclick = () => save({ sizing: b.dataset.sizing }));
      card.querySelector('[data-save]').onclick = () => save({ ...(card.querySelector('[data-stake]') ? { stake: Number(card.querySelector('[data-stake]').value) } : { scale: Number(card.querySelector('[data-scale]').value) }), maxOpen: Number(card.querySelector('[data-open]').value), dailyLoss: Number(card.querySelector('[data-loss]').value) }, 'Saved.');
      card.querySelector('[data-unf]').onclick = () => ask('Unfollow this master?', async () => { if (await call('/api/copy/unfollow', { master: m })) load(); });
    });
  }

  // ---- Activity: offers to copy, my open copied trades, recent results. Refreshes every 5 seconds while open.
  async function drawActivity() {
    const body = document.getElementById('cbody');
    const paint = (a) => {
      if (!body.isConnected) return stopPoll();
      body.innerHTML = `<p class="small">Today's losses on copied trades: ${a.lostToday.toFixed(2)} USD</p>
        <h4>Offers to copy</h4>${a.offers.length ? a.offers.map((o) => `<div class="card"><h4>${esc(o.masterName)}: ${o.platform === 'ctrader' ? `${esc(o.type)} ${esc(o.symbol)}, volume ${o.volume / 100}` : `${o.type === 'MULTUP' ? 'UP' : 'DOWN'} ${esc(o.symbol)} x${o.multiplier}`}</h4>
          <p class="small">Ends in ${o.secondsLeft}s</p><div class="row"><button class="btn" data-copy="${esc(o.id)}">Copy</button><button class="btn" data-skip="${esc(o.id)}">Skip</button></div></div>`).join('') : '<p class="mut">No offers right now. Masters you follow in manual mode appear here when they trade.</p>'}
        <h4>Open copied trades</h4>${a.open.length ? a.open.map((c) => `<div class="card"><h4>${esc(c.masterName)}: ${c.platform === 'ctrader' ? `${esc(c.type)} ${esc(c.symbol)}` : `${c.type === 'MULTUP' ? 'UP' : 'DOWN'} ${esc(c.symbol)} x${c.multiplier}`}</h4>
          <p class="small">${c.platform === 'ctrader' ? `Volume ${c.volume / 100}` : `Stake ${c.stake} USD`}, ${esc(c.account)} account${c.state === 'close_failed' ? ' (could not close yet, retrying)' : ''}</p><div class="row"><button class="btn" data-close="${esc(c.key)}">Close now</button></div></div>`).join('') : '<p class="mut">Nothing open.</p>'}
        <h4>Recent</h4>${a.recent.length ? a.recent.map((r) => `<p class="small">${r.state === 'closed' ? `${esc(r.masterName)} ${esc(r.symbol)}: ${r.profit === null ? 'closed' : money(r.profit) + ' USD'} (${esc(r.account)})` : `${esc(r.state === 'failed' ? 'Could not copy' : 'Skipped')} ${esc(r.masterName)} ${esc(r.symbol || '')}: ${esc(r.reason || '')}`}</p>`).join('') : '<p class="mut">No results yet.</p>'}`;
      body.querySelectorAll('[data-copy]').forEach((b) => b.onclick = async () => { b.disabled = true; await call('/api/copy/offer', { offer: b.dataset.copy }); refresh(); });
      body.querySelectorAll('[data-skip]').forEach((b) => b.onclick = async () => { await call('/api/copy/offer', { offer: b.dataset.skip, action: 'skip' }); refresh(); });
      body.querySelectorAll('[data-close]').forEach((b) => b.onclick = async () => { b.disabled = true; await call('/api/copy/close', { copy: b.dataset.close }); refresh(); });
    };
    const refresh = async () => { try { paint(await api('/api/copy/activity')); } catch (e) { if (body.isConnected) body.innerHTML = `<p class="down">${esc(e.message)}</p>`; } };
    await refresh(); stopPoll(); pollT = setInterval(refresh, 5000);
  }

  // ---- Me: the Deriv account link first (copying needs it), then the roles
  function drawMe() {
    const body = document.getElementById('cbody'), mm = me.master;
    body.innerHTML = `<div id="ctacct"></div><div id="dacct"></div>
      <div class="card"><h4>Follower</h4>
        <p class="small">${me.follower ? 'Active. You can follow masters and copy their trades.' : 'Switch this on to follow masters and copy their trades.'}</p>
        <div class="row"><button class="btn" id="rf">${me.follower ? 'Switch off' : 'Activate follower role'}</button></div>
        <p class="small">You can be a follower and a master at the same time. Trades this app copies onto your account for you are never copied on to your own followers, so only the trades you place yourself are passed on.</p></div>
      <div class="card"><h4>Master</h4>
        <p class="small">${mm ? `Active. ${mm.followers} follower${mm.followers === 1 ? '' : 's'}. Others can find and follow you.` : 'Switch this on so others can follow you and copy your trades.'}</p>
        <p class="small">Headline shown to others</p><div class="row"><input id="mh" maxlength="80" placeholder="e.g. V75 multipliers, tight stops" value="${esc(mm ? mm.headline : '')}" style="flex:1;min-width:0"></div>
        <p class="small">Where you trade (what followers copy)</p><div class="pills"><button data-platform="ctrader" class="${!mm || mm.platform === 'ctrader' ? 'on' : ''}">cTrader (CFDs)</button><button data-platform="deriv" class="${mm && mm.platform === 'deriv' ? 'on' : ''}">Deriv Options</button></div>
        <p class="small">Which of your accounts followers copy</p><div class="pills"><button data-feed="demo" class="${!mm || mm.feed === 'demo' ? 'on' : ''}">Demo trades</button><button data-feed="live" class="${mm && mm.feed === 'live' ? 'on' : ''}">Live trades</button></div>
        <div class="row"><button class="btn" id="rm">${mm ? 'Save headline' : 'Activate master role'}</button>${mm ? '<button class="btn" id="rmo">Switch off</button>' : ''}</div></div>`;
    let feed = mm ? mm.feed : 'demo', platform = mm ? mm.platform : 'ctrader';
    body.querySelectorAll('[data-platform]').forEach((b) => b.onclick = () => { platform = b.dataset.platform; body.querySelectorAll('[data-platform]').forEach((x) => x.classList.toggle('on', x === b)); if (mm) role('master', true, { headline: document.getElementById('mh').value, feed, platform }); });
    body.querySelectorAll('[data-feed]').forEach((b) => b.onclick = () => {
      const pick = () => { feed = b.dataset.feed; body.querySelectorAll('[data-feed]').forEach((x) => x.classList.toggle('on', x === b)); if (mm) role('master', true, { headline: document.getElementById('mh').value, feed, platform }); };
      b.dataset.feed === 'live' ? ask('Followers with live accounts will copy the trades you make on your LIVE Deriv account. Continue?', pick) : pick();
    });
    CTraderAcct.mount(document.getElementById('ctacct'));         // cTrader account card (web/ctraderacct.js); hidden when cTrader linking is off
    DerivAcct.mount(document.getElementById('dacct'));            // Deriv account card (web/derivacct.js); hidden when linking is off
    const role = async (r, active, extra) => { if (await call('/api/copy/role', { role: r, active, ...extra })) load(); };
    document.getElementById('rf').onclick = () => me.follower ? ask('Switch off the follower role? Your follows are kept but stop working.', () => role('follower', false)) : role('follower', true);
    document.getElementById('rm').onclick = () => role('master', true, { headline: document.getElementById('mh').value, feed, platform });
    const off = document.getElementById('rmo');
    if (off) off.onclick = () => ask('Switch off the master role? Followers stay linked but nothing is copied from you.', () => role('master', false));
  }

  return { mount(h) { stopPoll(); host = h; sub = 'discover'; q = ''; msg = ''; host.innerHTML = '<p class="mut">Loading...</p>'; load(); } };
})();
