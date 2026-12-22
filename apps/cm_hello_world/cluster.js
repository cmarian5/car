'use strict';
/**
 * cluster.js - two examples on the instrument cluster, in the map area under BMW's gauges (1088 x 480): a table of live
 * prices, and a picture over the whole area. Drawn through cluster-render (MGU Store: "Cluster renderer"), which shares
 * the cluster between apps; without it the page says so. Of the table only the lines that changed are sent again.
 */
const { ClusterRender } = require('./cluster_render_client');
const { Canvas } = require('./kit/canvas');

const W = 760, H = 300, HEAD = 48, ROW = 41, ROWS = 6;
const UP = '#3ecf6b', DOWN = '#ff5a5f', TEXT = '#f4f7fb', DIM = '#a9b4c4';
const bytes = (cv) => Buffer.from(cv.d.buffer, cv.d.byteOffset, cv.d.length);

/** A picture scaled down into w x h (each pixel the mean of those under it). */
function shrink(p, w, h) {
    const out = Buffer.alloc(w * h * 4, 255);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const x0 = Math.floor(x * p.w / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * p.w / w)), y0 = Math.floor(y * p.h / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * p.h / h));
        let r = 0, g = 0, b = 0;
        for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) { const s = (j * p.w + i) * 4; r += p.data[s]; g += p.data[s + 1]; b += p.data[s + 2]; }
        const n = (x1 - x0) * (y1 - y0), d = (y * w + x) * 4;
        out[d] = r / n; out[d + 1] = g / n; out[d + 2] = b / n;
    }
    return out;
}

/** The part of the table that stands still. */
function panel(cv, x, y) {
    cv.roundRect(x, y, W, H, 24, '#0b111cf2');
    cv.strokeRoundRect(x + 1, y + 1, W - 2, H - 2, 23, 2, '#81c4ff66');
    cv.text('Live prices', x + 32, y + 34, 24, TEXT, { font: 'bold' });
    cv.text('Today', x + W - 32, y + 34, 20, DIM, { align: 'right' });
    for (let i = 0; i < ROWS; i++) cv.fillRect(x + 24, y + HEAD + i * ROW, W - 48, 1, '#ffffff1f');
}
/** s = { text, ok, beat }: the dot changes with every answer, so a table that stopped is seen at once. */
function status(cv, x, y, s) {
    cv.circle(x + 12, y + 23, 7, !s.ok ? '#ffb020' : s.beat ? UP : '#3ecf6b66');
    cv.text(s.text, x + 28, y + 31, 20, s.ok ? DIM : '#ffb020');
}
/** r = { name, price, change (%), moved (1, -1 just after a new price, else 0) } */
function line(cv, x, y, r) {
    const tone = r.change > 0 ? UP : r.change < 0 ? DOWN : DIM;
    if (r.moved) cv.roundRect(x + 16, y + 3, W - 32, ROW - 5, 6, r.moved > 0 ? '#3ecf6b38' : '#ff5a5f38');
    cv.text(r.name, x + 32, y + 30, 26, TEXT);
    cv.text(r.price, x + 520, y + 31, 28, TEXT, { align: 'right', font: 'bold' });
    if (r.change === null) return;
    if (r.change) { const a = x + 556, b = y + 28; cv.fill(r.change > 0 ? [[a, b], [a + 16, b], [a + 8, b - 14]] : [[a, b - 14], [a + 16, b - 14], [a + 8, b]], tone); }
    cv.text((r.change > 0 ? '+' : '') + r.change.toFixed(2) + ' %', x + W - 32, y + 30, 26, tone, { align: 'right' });
}
/** The whole table, for the preview. */
function table(cv, x, y, data) {
    panel(cv, x, y); status(cv, x + STATUS.x, y + STATUS.y, data.status);
    data.rows.forEach((r, i) => line(cv, x, y + HEAD + i * ROW, r));
}
const STATUS = { x: 190, y: 2, w: 360, h: 44 };

/** The rectangle in which two pictures of one size differ, or null. */
function changed(a, b, w, h) {
    const p = new Uint32Array(a.buffer, a.byteOffset, w * h), q = new Uint32Array(b.buffer, b.byteOffset, w * h);
    let x0 = w, x1 = -1, y0 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
        const o = y * w;
        let l = 0, r = w - 1;
        while (l < w && p[o + l] === q[o + l]) l++;
        if (l === w) continue;
        while (p[o + r] === q[o + r]) r--;
        if (y0 < 0) y0 = y;
        y1 = y; if (l < x0) x0 = l; if (r > x1) x1 = r;
    }
    return y0 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

class Cluster {
    constructor(log, make) { this.log = log; this.make = make || (() => new ClusterRender('cm_hello_world')); this.cr = null; this.kind = null; this.state = 'off'; this.shown = false; }
    get on() { return !!this.cr; }
    /** 'table', or 'picture' with pic = { w, h, data } (RGBA) */
    start(kind, pic) {
        if (this.cr) return;
        const cr = this.cr = this.make();
        this.state = 'connecting'; this.shown = false; this.kind = kind; this.pic = pic; this.t0 = Date.now(); this.lines = null; this.sent = [];
        cr.on('ready', () => {
            if (this.cr !== cr) return;
            const m = /(?:^|,)map:(\d+)x(\d+)/.exec(cr.targets || '');
            if (!m) { this.state = 'this car has no map area on the cluster'; return; }
            this.state = 'waiting for the cluster';
            if (this.lines) return;                // a new connection: the client sends its layers again itself
            // contend: in place of BMW's map; guide_hold 0: BMW's turn directions stay visible
            const layer = (z, w, h, px, at) => { const ref = cr.image(Object.assign({ target: 'map', klass: 'content', z, iw: w, ih: h, w, h, contend: 1, guide_hold: 0, sampling: 'bilinear' }, at)); cr.pixels(ref, null, px); return ref; };
            if (kind === 'picture') { const p = this.pic; this.lines = [{ ref: layer(0, p.w, p.h, p.data, { x: 0, y: 0, w: Number(m[1]), h: Number(m[2]) }) }]; return; }
            const x = Math.round((m[1] - W) / 2), y = Math.round((m[2] - H) / 2), back = new Canvas(W, H);
            const empty = (w, h, at) => ({ w, h, ref: layer(1, w, h, bytes(new Canvas(w, h)), at) });
            panel(back, 0, 0); layer(0, W, H, bytes(back), { x, y });
            this.lines = [empty(STATUS.w, STATUS.h, { x: x + STATUS.x, y: y + STATUS.y })];
            for (let i = 0; i < ROWS; i++) this.lines.push(empty(W, ROW, { x, y: y + HEAD + i * ROW }));
        });
        cr.on('target', (name, state, holder) => {
            if (this.cr !== cr || name !== 'map') return;
            this.shown = state === 'shown';
            this.state = this.shown ? 'shown on the cluster' : state === 'waiting' || state === 'parked' ? 'the cluster shows ' + (holder === 'foreign' ? 'another app' : 'something else') + ' there now'
                : state === 'unavailable' ? 'the cluster is not available' : 'waiting for the cluster';
            this.log.info('cluster: ' + state + (holder ? ' (' + holder + ')' : ''));
        });
        cr.on('refused', (op, ref, why) => { if (this.cr === cr) { this.state = 'refused: ' + why; this.log.warn('cluster: ' + op + ' refused: ' + why); } });
        cr.on('quarantine', (why) => { if (this.cr === cr && why) this.state = 'blocked until the next start of the car'; });
        cr.on('disconnected', () => { if (this.cr === cr) { this.shown = false; this.state = 'connection lost, trying again'; } });
        cr.connect();
    }
    /** data = { status, rows } of the table (null for the picture): sends the lines that changed. */
    update(data) {
        const cr = this.cr;
        if (!cr) return;
        if (!cr.ready) { if (this.state === 'connecting' && Date.now() - this.t0 > 3000) this.state = 'Cluster renderer not found. Install it from the Store.'; return; }
        if (!this.lines || this.kind !== 'table') return;
        [data.status].concat(data.rows).forEach((v, i) => {
            const l = this.lines[i], key = JSON.stringify(v);
            if (!l || this.sent[i] === key) return;
            const cv = new Canvas(l.w, l.h);
            if (i) line(cv, 0, 0, v); else status(cv, 0, 0, v);
            if (cr.pixels(l.ref, null, bytes(cv))) this.sent[i] = key;
        });
    }
    /** Another picture of the same size in place of the shown one: sends only the part that differs. */
    replace(pic) {
        const old = this.pic, l = this.lines && this.lines[0];
        this.pic = pic;
        if (!l) return;                            // not sent yet: the new one goes out when the cluster is ready
        const r = changed(old.data, pic.data, pic.w, pic.h);
        if (!r) return;
        const part = Buffer.allocUnsafe(r.w * r.h * 4);
        for (let y = 0; y < r.h; y++) { const at = ((r.y + y) * pic.w + r.x) * 4; pic.data.copy(part, y * r.w * 4, at, at + r.w * 4); }
        this.cr.pixels(l.ref, [r], part);
    }
    stop(why) {
        if (!this.cr) return;
        const cr = this.cr;
        this.cr = null; this.kind = null; this.pic = null; this.lines = null; this.shown = false; this.state = why || 'off';
        cr.close();                                // the service takes the layers away with the connection
    }
}
module.exports = { Cluster, table, shrink, W, H, ROWS };
