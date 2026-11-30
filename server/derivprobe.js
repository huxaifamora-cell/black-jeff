// DEMO-ONLY engine tests for copy trading. Nothing here can touch a live account: the connection comes from link.otpUrl(id, 'demo'), which takes the
// demo account only and refuses any address that is not Deriv's demo endpoint. The trade is one 1 USD multiplier, opened and closed within seconds.
import { WsSession } from './derivws.js';
import { redact } from './derivlink.js';

const SYMBOL = '1HZ100V', STAKE = 1, MAX_ASK = 1.5, MULTIPLIERS = [20, 40, 10, 60, 100];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A subscription may only answer once something happens (an "all open contracts" stream stays quiet while nothing is open): wait briefly, never fail on silence.
async function subscribe(ses, payload, ms) {
  try { const r = await ses.ask(payload, ms); return { ok: !r.error, detail: errText(r) || undefined }; }
  catch (e) { return e.message === 'no answer in time' ? { ok: true, detail: 'no immediate answer (normal while nothing is open)' } : Promise.reject(e); }
}
const errText = (r) => (r && r.error ? `${r.error.code || ''} ${r.error.message || ''}`.trim().slice(0, 200) : '');

// What came back, boiled down: how many of each message type, and the first two of each (secrets hidden), with the field names.
function summarize(events) {
  const out = {};
  for (const e of events) {
    const t = e.msg_type || (e.error ? 'error' : 'unknown');
    const o = out[t] || (out[t] = { count: 0, samples: [] });
    o.count++;
    if (o.samples.length < 2) { const body = e[t] && typeof e[t] === 'object' ? e[t] : e; o.samples.push({ fields: Object.keys(body).slice(0, 60), body: redact(body) }); }
  }
  return out;
}

export async function demoTradeTest(link, tgId, { WS = link.wsImpl, settleMs = 2500, subscribeMs = 4000 } = {}) {
  const rep = { demoOnly: true, steps: [], tried: [], contract: null, events: {}, balance: {} };
  const step = (name, ok, detail) => { rep.steps.push({ name, ok, ...(detail ? { detail } : {}) }); return ok; };
  const o = await link.otpUrl(tgId, 'demo');
  if (!step('get a demo-only connection', o.ok, o.ok ? `account ${o.account}` : o.error)) return rep;
  const events = [], ses = new WsSession(WS, o.url, { onEvent: (d) => events.push(d) });
  let contractId = null, sold = false;
  try {
    await ses.connect(); step('connected to the demo endpoint', true);
    const b0 = await ses.ask({ balance: 1 }); rep.balance.before = b0.balance ? b0.balance.balance : null;
    step('balance before', !!b0.balance, b0.balance ? `${b0.balance.balance} ${b0.balance.currency || ''}` : errText(b0));

    let w = await subscribe(ses, { transaction: 1, subscribe: 1 }, subscribeMs); step('watch transactions (stream)', w.ok, w.detail);
    w = await subscribe(ses, { proposal_open_contract: 1, subscribe: 1 }, subscribeMs); step('watch all open contracts (stream)', w.ok, w.detail);

    // Price a MULTUP. The valid multipliers for the symbol are not documented where I could read them, so try a few and report which one works.
    let prop = null, used = null;
    for (const multiplier of MULTIPLIERS) {
      if (prop) break;
      for (const limits of [true, false]) {
        const req = { proposal: 1, amount: STAKE, basis: 'stake', contract_type: 'MULTUP', currency: 'USD', multiplier, underlying_symbol: SYMBOL, ...(limits ? { limit_order: { take_profit: 0.5, stop_loss: 0.5 } } : {}) };
        const r = await ses.ask(req);
        rep.tried.push({ multiplier, takeProfitAndStopLoss: limits, ok: !!r.proposal, error: errText(r) || undefined });
        if (r.proposal) { prop = r.proposal; used = req; break; }
      }
    }
    if (!step(`price a ${STAKE} USD multiplier on ${SYMBOL}`, !!prop, prop ? `multiplier ${used.multiplier}, ask ${prop.ask_price}` : 'no combination was accepted, see the list below')) return rep;
    if (!(Number(prop.ask_price) > 0 && Number(prop.ask_price) <= MAX_ASK)) { step('safety check: price is about the 1 USD stake', false, `ask price ${prop.ask_price}, nothing was bought`); return rep; }

    const buy = await ses.ask({ buy: prop.id, price: prop.ask_price });
    contractId = buy.buy && buy.buy.contract_id;
    step('buy on the DEMO account', !!contractId, contractId ? `contract ${contractId}, paid ${buy.buy.buy_price}` : errText(buy));
    if (!contractId) return rep;
    rep.contract = { id: contractId, multiplier: used.multiplier, withLimits: !!used.limit_order, buyFields: Object.keys(buy.buy).slice(0, 60) };

    await sleep(settleMs);                                         // let the streams show us what an open contract looks like
    const poc = await ses.ask({ proposal_open_contract: 1, contract_id: contractId });
    step('read the open contract', !!poc.proposal_open_contract, poc.proposal_open_contract ? undefined : errText(poc));
    if (poc.proposal_open_contract) rep.contract.open = { fields: Object.keys(poc.proposal_open_contract).slice(0, 80), body: redact(poc.proposal_open_contract) };

    for (let i = 0; i < 2 && !sold; i++) {                         // close it; one retry
      const sell = await ses.ask({ sell: contractId, price: 0 });
      sold = !!sell.sell;
      step(i ? 'close it (retry)' : 'close it', sold, sold ? `sold for ${sell.sell.sold_for}` : errText(sell));
    }
    await sleep(settleMs / 2);
    const b1 = await ses.ask({ balance: 1 }); rep.balance.after = b1.balance ? b1.balance.balance : null;
    if (b1.balance && typeof rep.balance.before === 'number') rep.balance.change = Math.round((rep.balance.after - rep.balance.before) * 100) / 100;
  } catch (e) {
    step('test stopped', false, e.message);
  } finally {
    if (contractId && !sold) {                                     // never leave the demo contract open if we can help it
      try { const s = await ses.ask({ sell: contractId, price: 0 }, 5000); step('close it (last try)', !!s.sell, s.sell ? undefined : errText(s)); } catch { /* it still ends by its own limits */ }
    }
    ses.close();
    rep.events = summarize(events);
  }
  return rep;
}

// Watch the demo account for a while and report every event. The person opens a demo trade in Deriv's own app meanwhile: this shows whether trades
// made OUTSIDE our app can be seen, which is what copying a master needs.
export async function demoWatch(link, tgId, { WS = link.wsImpl, ms = 60000, subscribeMs = 4000 } = {}) {
  const rep = { demoOnly: true, steps: [], seconds: Math.round(ms / 1000), events: {}, timeline: [] };
  const step = (name, ok, detail) => { rep.steps.push({ name, ok, ...(detail ? { detail } : {}) }); return ok; };
  const o = await link.otpUrl(tgId, 'demo');
  if (!step('get a demo-only connection', o.ok, o.ok ? `account ${o.account}` : o.error)) return rep;
  const events = [], t0 = Date.now(), ses = new WsSession(WS, o.url, { onEvent: (d) => { events.push(d); if (rep.timeline.length < 40) rep.timeline.push({ atSecond: Math.round((Date.now() - t0) / 1000), type: d.msg_type || (d.error ? 'error' : 'unknown') }); } });
  try {
    await ses.connect(); step('connected to the demo endpoint', true);
    let w = await subscribe(ses, { transaction: 1, subscribe: 1 }, subscribeMs); step('watch transactions (stream)', w.ok, w.detail);
    w = await subscribe(ses, { proposal_open_contract: 1, subscribe: 1 }, subscribeMs); step('watch all open contracts (stream)', w.ok, w.detail);
    await sleep(ms);
    step(`watched for ${rep.seconds} seconds`, true, `${events.length} message(s) after the first answers`);
  } catch (e) { step('watch stopped', false, e.message); }
  finally { ses.close(); rep.events = summarize(events); }
  return rep;
}
