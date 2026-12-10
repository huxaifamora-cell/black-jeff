// cTrader Open API over WebSocket in JSON mode (wss://live.ctraderapi.com:5036 or demo.ctraderapi.com:5036, see help.ctrader.com/open-api).
// Every message is { clientMsgId, payloadType, payload }. ask() sends one and resolves with the reply that carries the same clientMsgId;
// anything else (execution events, heartbeats from the server) goes to onEvent. A heartbeat (payloadType 51) is sent every 10 seconds, as the API asks.
export const PT = { HEARTBEAT: 51, APP_AUTH_REQ: 2100, APP_AUTH_RES: 2101, ACCOUNT_AUTH_REQ: 2102, ACCOUNT_AUTH_RES: 2103, NEW_ORDER_REQ: 2106, SYMBOLS_REQ: 2114, SYMBOLS_RES: 2115, ASSET_LIST_REQ: 2112, SYMBOLS_FOR_CONVERSION_REQ: 2118, SYMBOLS_FOR_CONVERSION_RES: 2119, ASSET_LIST_RES: 2113, ASSET_CLASS_LIST_REQ: 2153, ASSET_CLASS_LIST_RES: 2154, SYMBOL_CATEGORY_REQ: 2160, SYMBOL_CATEGORY_RES: 2161, SYMBOL_BY_ID_REQ: 2116, SYMBOL_BY_ID_RES: 2117, AMEND_POSITION_SLTP_REQ: 2110, CLOSE_POSITION_REQ: 2111,
  TRADER_REQ: 2121, TRADER_RES: 2122, RECONCILE_REQ: 2124, RECONCILE_RES: 2125, EXECUTION_EVENT: 2126, ERROR_RES: 2142, ACCOUNTS_BY_TOKEN_REQ: 2149, ACCOUNTS_BY_TOKEN_RES: 2150,
  // Added for the copy risk rules (price guard, break-even, partial take profit, equity). Not used by any earlier code, and not yet run against the live API: see the status file.
  SUBSCRIBE_SPOTS_REQ: 2127, SUBSCRIBE_SPOTS_RES: 2128, UNSUBSCRIBE_SPOTS_REQ: 2129, UNSUBSCRIBE_SPOTS_RES: 2130, SPOT_EVENT: 2131, GET_POSITION_UNREALIZED_PNL_REQ: 2187, GET_POSITION_UNREALIZED_PNL_RES: 2188,
  // market data for the cTrader price source (ctraderdata.js)
  SUBSCRIBE_LIVE_TRENDBAR_REQ: 2135, UNSUBSCRIBE_LIVE_TRENDBAR_REQ: 2136, GET_TRENDBARS_REQ: 2137, GET_TRENDBARS_RES: 2138,
  // Combat Station (ctraderdesk.js): cancel / amend pending orders, order errors, closed deals
  CANCEL_ORDER_REQ: 2108, AMEND_ORDER_REQ: 2109, ORDER_ERROR_EVENT: 2132, DEAL_LIST_REQ: 2133, DEAL_LIST_RES: 2134,
  // Operations > History: the orders of a period, to read the label / comment that tells a copied trade from a personal one
  ORDER_LIST_REQ: 2175, ORDER_LIST_RES: 2176 };

export class CtSession {
  constructor(WS, url, { onEvent, heartbeatMs = 10000 } = {}) {
    Object.assign(this, { WS, url, onEvent, heartbeatMs, ws: null, seq: 0, closed: false, hb: null });
    this.pending = new Map();
  }
  connect(ms = 10000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { reject(new Error('connection timeout')); this.close(); }, ms);
      try { this.ws = new this.WS(this.url); } catch (e) { clearTimeout(t); return reject(e); }
      this.ws.onopen = () => {
        clearTimeout(t);
        this.hb = setInterval(() => { try { this.ws.send(JSON.stringify({ payloadType: PT.HEARTBEAT, payload: {} })); } catch { /* closing */ } }, this.heartbeatMs);
        this.hb.unref?.(); resolve();
      };
      this.ws.onerror = () => { clearTimeout(t); reject(new Error('connection error')); };
      this.ws.onmessage = (ev) => this.#message(ev);
      this.ws.onclose = () => {
        this.closed = true; clearInterval(this.hb);
        for (const p of this.pending.values()) { clearTimeout(p.t); p.reject(new Error('connection closed')); }
        this.pending.clear();
      };
    });
  }
  #message(ev) {
    let d; try { d = JSON.parse(String(ev.data)); } catch { return; }
    if (!d || d.payloadType === PT.HEARTBEAT) return;
    const p = d.clientMsgId != null ? this.pending.get(d.clientMsgId) : null;
    if (p) { this.pending.delete(d.clientMsgId); clearTimeout(p.t); p.resolve(d); }
    else if (this.onEvent) { try { this.onEvent(d); } catch { /* a listener must not break the connection */ } }
  }
  // Resolves with { payloadType, payload }. An error from cTrader arrives as payloadType 2142 with { errorCode, description }: use isError().
  ask(payloadType, payload = {}, ms = 15000) {
    return new Promise((resolve, reject) => {
      if (this.closed || !this.ws) return reject(new Error('connection closed'));
      const id = `m${++this.seq}`;
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error('no answer in time')); }, ms);
      this.pending.set(id, { resolve, reject, t });
      try { this.ws.send(JSON.stringify({ clientMsgId: id, payloadType, payload })); } catch (e) { clearTimeout(t); this.pending.delete(id); reject(e); }
    });
  }
  close() { this.closed = true; clearInterval(this.hb); try { this.ws && this.ws.close(); } catch { /* already closed */ } }
}
export const isError = (m) => !m || m.payloadType === PT.ERROR_RES || (m.payload && m.payload.errorCode !== undefined && m.payload.errorCode !== null);
export const errorText = (m) => (m && m.payload && (m.payload.errorCode || m.payload.description)) ? `${m.payload.errorCode || ''} ${m.payload.description || ''}`.trim().slice(0, 200) : 'no answer';
