'use strict';
/**
 * cluster.js - an example on the instrument cluster: a dial with a moving needle and a picture, in the map area under
 * BMW's gauges (1088 x 480). Drawn through cluster-render (MGU Store: "Cluster renderer"), which shares the cluster
 * between apps; without it the page says so. The card is sent once; after that only the needle's angle and the number.
 */
const { ClusterRender } = require('./cluster_render_client');
const { Canvas } = require('./kit/canvas');

const W = 760, H = 300, NEEDLE = 240, CX = 160, CY = 160, NUM = { x: 100, y: 200, w: 120, h: 48 }, PIC = { x: 330, y: 78, w: 400, h: 190 };
const MAX_RPM = 8000, angle = (rpm) => -135 + 270 * Math.max(0, Math.min(MAX_RPM, rpm)) / MAX_RPM;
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

/** The part that stands still: panel, dial, title, picture. */
function card(pic) {
    const cv = new Canvas(W, H);
    cv.roundRect(0, 0, W, H, 24, '#0b111ce6');
    cv.strokeRoundRect(1, 1, W - 2, H - 2, 23, 2, '#81c4ff66');
    cv.arc(CX, CY, 108, 120, -135, 135, '#1b2638');
    cv.arc(CX, CY, 108, 120, angle(6500), 135, '#ef2b2d');
    for (let k = 0; k <= 8; k++) {
        const a = angle(k * 1000) * Math.PI / 180, s = Math.sin(a), c = -Math.cos(a);
        cv.line(CX + s * 94, CY + c * 94, CX + s * 106, CY + c * 106, 3, '#f4f7fb');
        cv.text(String(k), CX + s * 76, CY + c * 76 + 7, 20, '#c9d0da', { align: 'center' });
    }
    cv.text('Hello cluster', PIC.x, 50, 32, '#f4f7fb', { font: 'bold' });
    if (pic) {
        const k = Math.min(PIC.w / pic.w, PIC.h / pic.h), w = Math.round(pic.w * k), h = Math.round(pic.h * k);
        cv.drawImage(shrink(pic, w, h), w, h, PIC.x, PIC.y + Math.round((PIC.h - h) / 2), w, h);
    } else {
        cv.roundRect(PIC.x, PIC.y, PIC.w, PIC.h, 12, '#1b2638');
        cv.text('No picture', PIC.x + PIC.w / 2, PIC.y + PIC.h / 2, 24, '#8a95a6', { align: 'center' });
    }
    return cv;
}
function needle() {
    const cv = new Canvas(NEEDLE, NEEDLE), c = NEEDLE / 2;
    cv.line(c, c + 14, c, c - 88, 6, '#ff5a5f');
    cv.circle(c, c, 12, '#f4f7fb');
    return cv;
}

class Cluster {
    constructor(log, make) { this.log = log; this.make = make || (() => new ClusterRender('cm_hello_world')); this.cr = null; this.state = 'off'; this.shown = false; }
    get on() { return !!this.cr; }
    start(cardCanvas) {
        if (this.cr) return;
        const cr = this.cr = this.make();
        this.state = 'connecting'; this.shown = false; this.rpm = null; this.num = null; this.t0 = Date.now(); this.sent = 0;
        cr.on('ready', () => {
            if (this.cr !== cr) return;
            const m = /(?:^|,)map:(\d+)x(\d+)/.exec(cr.targets || '');
            if (!m) { this.state = 'this car has no map area on the cluster'; return; }
            this.state = 'waiting for the cluster';
            if (this.back) return;                 // a new connection: the client sends its layers again itself
            const x = Math.round((m[1] - W) / 2), y = Math.round((m[2] - H) / 2);
            // contend: in place of BMW's map; guide_hold 0: BMW's turn directions stay visible
            const layer = (z, cv, at) => { const ref = cr.image(Object.assign({ target: 'map', klass: 'content', z, iw: cv.w, ih: cv.h, w: cv.w, h: cv.h, contend: 1, guide_hold: 0, sampling: 'bilinear' }, at)); cr.pixels(ref, null, bytes(cv)); return ref; };
            this.back = layer(0, cardCanvas, { x, y });
            this.pin = layer(1, needle(), { x: x + CX - NEEDLE / 2, y: y + CY - NEEDLE / 2, rotate: angle(0) });
            this.label = layer(2, new Canvas(NUM.w, NUM.h), { x: x + NUM.x, y: y + NUM.y });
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
    /** The needle and the number, at most ten times a second and only when they changed. */
    update(rpm) {
        const cr = this.cr, now = Date.now();
        if (!cr) return;
        if (!cr.ready) { if (this.state === 'connecting' && now - this.t0 > 3000) this.state = 'Cluster renderer not found. Install it from the Store.'; return; }
        if (!this.back || now - this.sent < 100) return;
        if (this.rpm === null || Math.abs(rpm - this.rpm) > 15) { this.rpm = rpm; this.sent = now; cr.set(this.pin, { rotate: Math.round(angle(rpm) * 10) / 10 }); }
        const n = String(Math.round(rpm / 50) * 50);
        if (n !== this.num) { this.num = n; const cv = new Canvas(NUM.w, NUM.h); cv.text(n, NUM.w / 2, 38, 36, '#f4f7fb', { align: 'center', font: 'num' }); cr.pixels(this.label, null, bytes(cv)); }
    }
    stop(why) {
        if (!this.cr) return;
        const cr = this.cr;
        this.cr = null; this.back = 0; this.shown = false; this.state = why || 'off';
        cr.close();                                // the service takes the layers away with the connection
    }
}
module.exports = { Cluster, card, angle, W, H, CX, CY };
