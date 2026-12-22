'use strict';
/**
 * market.js - live prices from the internet: Kraken's public market data, no account and no key. The stocks are
 * Kraken's tokens that follow the share (they trade outside the exchange's hours too, so they can differ from it).
 *
 *   market.start(); market.stop();       asks only while started: prices every 2 s, the chart's history every minute
 *   market.select(i); market.setRange(k)
 *   market.price(i)   { last, change (% since 0:00 UTC), at, moved (1, -1), movedAt } or null
 *   market.points()   [[hours from now (negative), price], ...] of the selected one
 */
const https = require('https');
const { api } = require('./probe');

const LIST = [
    ['Apple', 'AAPLxUSD', '$', 2, true], ['Tesla', 'TSLAxUSD', '$', 2, true], ['NVIDIA', 'NVDAxUSD', '$', 2, true], ['S&P 500 (SPY)', 'SPYxUSD', '$', 2, true],
    ['Bitcoin', 'XXBTZEUR', '€', 0], ['Ethereum', 'XETHZEUR', '€', 2], ['Gold, 1 oz (PAXG)', 'PAXGUSD', '$', 2], ['1 euro', 'ZEURZUSD', '$', 4],
].map((r) => ({ name: r[0], pair: r[1], sign: r[2], digits: r[3], token: !!r[4] }));
// hours shown, minutes per point, hours between the marks below the chart, a mark's text
const RANGES = {
    '1D': { hours: 24, every: 15, step: 6, label: (h) => h + ' h' }, '1W': { hours: 168, every: 60, step: 24, label: (h) => h / 24 + ' d' },
    '1M': { hours: 720, every: 240, step: 120, label: (h) => h / 24 + ' d' }, '1Y': { hours: 8760, every: 1440, step: 1460, label: (h) => Math.round(h / 730) + ' mo' },
};
const URL = 'https://api.kraken.com/0/public/', ASK_MS = 2000, HISTORY_MS = 60000;
const kind = (token) => (token ? '&asset_class=tokenized_asset' : '');

/** 12345.6 -> "12,345.60" */
function money(v, digits) {
    const s = v.toFixed(digits).split('.');
    return s[0].replace(/\B(?=(\d{3})+$)/g, ',') + (s[1] ? '.' + s[1] : '');
}

class Market {
    constructor(opts) {
        const o = opts || {};
        this.ask = o.ask || ((url) => api(url, null, null, this.agent));
        this.log = o.log || { warn() {} };
        this.on = false; this.selected = 0; this.range = '1D'; this.prices = {}; this.history = {}; this.error = null; this.at = 0; this.turn = 0; this.run = 0;
    }
    start() {
        if (this.on) return;
        this.on = true; this.agent = new https.Agent({ keepAlive: true, maxSockets: 1 });       // one connection kept open, not one per question
        this._loop(++this.run);
    }
    stop() {
        if (!this.on) return;
        this.on = false; this.run++; clearTimeout(this.timer); this.agent.destroy(); this.agent = null;
    }
    select(i) { this.selected = i; this._soon(); }
    setRange(k) { this.range = k; this._soon(); }
    _soon() { if (this.on && this.timer) { clearTimeout(this.timer); this.timer = null; this._loop(this.run); } }
    _key() { return LIST[this.selected].pair + ' ' + this.range; }

    /** One question at a time: the history if the chart needs it, else the stocks and the others in turn. */
    async _loop(run) {
        this.timer = null;
        const h = this.history[this._key()], hist = (!h || Date.now() - h.at > HISTORY_MS) && !this.lastHist;
        this.lastHist = hist;                                      // (never twice in a row: prices go on when it fails)
        try {
            if (hist) await this._history(); else await this._prices();
            if (this.run !== run) return;
            this.error = null;
        } catch (e) {
            if (this.run !== run) return;
            if (this.error !== e.message) this.log.warn('market: ' + e.message);
            this.error = e.message;
        }
        const k = this.history[this._key()];
        this.timer = setTimeout(() => this._loop(run), this.error ? ASK_MS : !k || this.turn < 2 ? 400 : ASK_MS);
    }
    async _get(path) {
        const r = await this.ask(URL + path);
        if (r.status !== 200) throw new Error('answer ' + r.status);
        if (r.json.error && r.json.error.length) throw new Error(String(r.json.error[0]));
        return r.json.result || {};
    }
    async _prices() {
        const token = this.turn++ % 2 === 0, group = LIST.filter((x) => x.token === token);
        const r = await this._get('Ticker?pair=' + group.map((x) => x.pair).join(',') + kind(token)), now = Date.now();
        group.forEach((x) => {
            const t = r[x.pair], last = t && Number(t.c[0]), open = t && Number(t.o), old = this.prices[x.pair];
            if (!(last > 0)) return;
            const moved = old && old.last !== last;
            this.prices[x.pair] = { last, change: open > 0 ? (last / open - 1) * 100 : 0, at: now, moved: moved ? (last > old.last ? 1 : -1) : old ? old.moved : 0, movedAt: moved ? now : old ? old.movedAt : 0 };
        });
        this.at = now;
    }
    async _history() {
        const x = LIST[this.selected], g = RANGES[this.range], key = this._key();
        const r = await this._get('OHLC?pair=' + x.pair + '&interval=' + g.every + '&since=' + Math.floor(Date.now() / 1000 - g.hours * 3600) + kind(x.token));
        this.history[key] = { at: Date.now(), pts: (r[x.pair] || []).map((c) => [c[0] * 1000, Number(c[4])]).filter((p) => p[1] > 0) };
    }

    price(i) { return this.prices[LIST[i].pair] || null; }
    points() {
        const h = this.history[this._key()], g = RANGES[this.range], p = this.price(this.selected), now = Date.now();
        if (!h) return null;
        const pts = h.pts.map((q) => [(q[0] - now) / 3600000, q[1]]).filter((q) => q[0] >= -g.hours);
        if (p) pts.push([0, p.last]);
        return pts;
    }
}

module.exports = { Market, LIST, RANGES, money };
