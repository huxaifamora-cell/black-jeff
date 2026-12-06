// Deriv account card, shown at the bottom of the Barracks tab: link with one tap, see the Live and Demo balances, unlink.
// The card hides itself when the server has linking switched off. Uses api() and esc() from app.js (called later, so load order does not matter).
const DerivAcct = (() => {
  let el = null, pending = false, poll = null, compact = false;   // compact: drawn inside another card (the Missions page), without its own card and long notes

  const money = (b, c) => b == null ? '-' : Number(b).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (c ? ' ' + esc(c) : '');
  const stopPoll = () => { clearInterval(poll); poll = null; };

  function draw(rep) {
    if (!el) return;
    if (!rep || rep.enabled === false) { el.innerHTML = ''; return; }
    if (!rep.linked) {
      const body = `<p class="small">${rep.expired ? 'Your Deriv login ended. ' : ''}${compact ? 'Your Deriv account is not linked yet.' : 'Link your Deriv account to see the same Live and Demo balance as on the Deriv home page.'}</p>
        <p class="small">Deriv has no read-only login, so the link is requested with trading and payment permission. This app only reads your balance: it never trades and never moves money. You can remove its access any time in your Deriv account settings.</p>
        <div class="row"><button class="btn" id="dlink">Link Deriv</button></div>
        ${pending ? '<p class="small">Log in on the Deriv page, then come back here. Your balances load by themselves.</p>' : ''}`;
      el.innerHTML = compact ? body : `<div class="card"><h4>Deriv account</h4>${body}</div>`;
      el.querySelector('#dlink').onclick = start;
      return;
    }
    const order = { live: 0, demo: 1 };
    const rows = (rep.accounts || []).slice().sort((a, b) => (order[a.type] ?? 2) - (order[b.type] ?? 2))
      .map((a) => `<p><b>${a.type === 'live' ? 'Live' : a.type === 'demo' ? 'Demo' : esc(a.type || 'Account')}</b> <span class="px">${money(a.balance, a.currency)}</span> <span class="small">${esc(a.id)}</span></p>`).join('');
    const days = rep.expiresAt ? Math.ceil((rep.expiresAt - Date.now()) / 864e5) : null;
    const soon = days !== null && days <= 3;
    const linkedBody = `
      ${rep.error ? `<p class="down">${esc(rep.error)}</p>` : (rep.total != null ? `<p><b>Total</b> <span class="px">${money(rep.total, rep.totalCurrency)}</span> <span class="small">as on the Deriv home page</span></p>` : '') + rows || '<p class="small">No Deriv accounts were found on this login.</p>'}
      ${rep.walletNote ? `<p class="small">${esc(rep.walletNote)}</p>` : ''}
      ${soon ? `<p class="small">Your login ends in ${Math.max(days, 0)} day(s). Tap Link Deriv to renew it.</p>` : ''}
      <div class="row"><button class="btn" id="drefresh">Refresh</button>${soon ? '<button class="btn" id="dlink">Link Deriv</button>' : ''}<button class="btn" id="dunlink">Unlink</button></div>
      <p class="small">Balances are read from Deriv when you open this tab. Unlinking here forgets the login; also remove the app in your Deriv settings.</p>`;
    el.innerHTML = compact ? linkedBody : `<div class="card"><h4>Deriv account</h4>${linkedBody}</div>`;
    el.querySelector('#drefresh').onclick = load;
    const l = el.querySelector('#dlink'); if (l) l.onclick = start;
    el.querySelector('#dunlink').onclick = () => {
      const go = async () => { try { await api('/api/link/unlink', { method: 'POST', body: '{}' }); } catch { /* shown by load */ } pending = false; load(); };
      tg && tg.showConfirm ? tg.showConfirm('Unlink your Deriv account from this app?', (ok) => ok && go()) : go();
    };
  }

  async function load() {
    if (!el || !el.isConnected) return stopPoll();
    try {
      const rep = await api('/api/link/balances');
      if (rep.linked) { pending = false; stopPoll(); if (compact && typeof syncFloor === 'function') syncFloor(); }   // just linked: check the live-balance promotion now
      draw(rep);
    } catch { if (el) el.innerHTML = ''; stopPoll(); }
  }

  // Deriv's login opens in the phone's browser. While we wait, ask for the balances every 5 seconds (for at most 3 minutes) so the card fills in on its own.
  async function start() {
    try {
      const { url } = await api('/api/link/start');
      tg && tg.openLink ? tg.openLink(url) : window.open(url, '_blank');
      pending = true; stopPoll();
      const until = Date.now() + 180000;
      poll = setInterval(() => { if (Date.now() > until) { pending = false; stopPoll(); return; } load(); }, 5000);
      load();
    } catch (e) { if (el) el.insertAdjacentHTML('beforeend', `<p class="down">${esc(e.message)}</p>`); }
  }

  return { mount(host, inCard) { stopPoll(); el = host; compact = !!inCard; pending = false; el.innerHTML = ''; load(); } };
})();
