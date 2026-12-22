'use strict';
/**
 * market.js - live prices from the internet: Kraken's public market data, no account and no key. The stocks are
 * Kraken's tokens that follow the share (they trade outside the exchange's hours too, so they can differ from it).
 *
 *   market.start(); market.stop();       asks only while started: prices every second, the chart's history every minute
 *   market.select(i); market.setRange(k)
 *   market.price(i)   { last (the middle of the buy and sell price), change (% since 0:00 UTC), at, moved (1, -1), movedAt } or null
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
const URL = 'https://api.kraken.com/0/public/', ASK_MS = 1000, HISTORY_MS = 60000, AGAIN_MS = 5000;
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
        this.on = false; this.selected = 0; this.range = '1D'; this.prices = {}; this.history = {}; this.error = null; this.at = 0; this.run = 0;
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
    select(i) { this.selected = i; this.wait = 0; this._soon(); }
    setRange(k) { this.range = k; this.wait = 0; this._soon(); }
    _soon() { if (this.on && this.timer) { clearTimeout(this.timer); this.timer = null; this._loop(this.run); } }
    _key() { return LIST[this.selected].pair + ' ' + this.range; }

    /** Every second the prices, then the history if the chart needs it (after an error not for 5 s). */
    async _loop(run) {
        const t0 = Date.now();
        this.timer = null;
        let error = null;
        try { await this._prices(); } catch (e) { error = e.message; }
        const h = this.history[this._key()];
        if (this.run === run && !error && (!h || t0 - h.at > HISTORY_MS) && !(t0 < this.wait)) {
            try { await this._history(); } catch (e) { error = e.message; this.wait = Date.now() + AGAIN_MS; }
        }
        if (this.run !== run) return;
        if (error && this.error !== error) this.log.warn('market: ' + error);
        this.error = error;
        this.timer = setTimeout(() => this._loop(run), Math.max(error ? 2 * ASK_MS : 0, ASK_MS - (Date.now() - t0)));
    }
    async _get(path) {
        const r = await this.ask(URL + path);
        if (r.status !== 200) throw new Error('answer ' + r.status);
        if (r.json.error && r.json.error.length) throw new Error(String(r.json.error[0]));
        return r.json.result || {};
    }
    /** The stocks and the others: two questions, over one connection. */
    async _prices() {
        const groups = [true, false].map((token) => LIST.filter((x) => x.token === token));
        const got = await Promise.all(groups.map((g) => this._get('Ticker?pair=' + g.map((x) => x.pair).join(',') + kind(g[0].token)))), now = Date.now();
        groups.forEach((g, n) => g.forEach((x) => {
            const t = got[n][x.pair], mid = t && (Number(t.a[0]) + Number(t.b[0])) / 2, open = t && Number(t.o), old = this.prices[x.pair];
            if (!(mid > 0)) return;
            const last = Number(mid.toFixed(x.digits)), moved = old && old.last !== last;
            this.prices[x.pair] = { last, change: open > 0 ? (last / open - 1) * 100 : 0, at: now, moved: moved ? (last > old.last ? 1 : -1) : old ? old.moved : 0, movedAt: moved ? now : old ? old.movedAt : 0 };
        }));
        this.at = now; this.answers = (this.answers || 0) + 1;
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
