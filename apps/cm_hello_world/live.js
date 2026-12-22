'use strict';
/**
 * live.js - a webcam's live stream (MJPEG over http or https). The camera's address is web/camera.txt in this
 * repository. Only the newest picture is decoded, and decoding takes at most half of the app's time.
 *
 *   live.start(); live.stop(why);
 *   live.picture()   a new { w, h, data } to show, or null
 *   live.stats()     { state, w, h, shown, received (pictures a second), decodeMs, kbs, mb, dropped, seconds }
 */
const http = require('http');
const https = require('https');
const { URL } = require('url');
const Jpeg = require('./jpeg');
const { download } = require('./picture');
const { lookup } = require('./net');

const ADDRESS = 'https://raw.githubusercontent.com/cmarian5/car/main/web/camera.txt';
const MAX_FRAME = 2 * 1048576, SILENT_MS = 15000, RETRY_MS = 3000, WINDOW_MS = 5000;

/** Cuts a multipart stream into its pictures: push(chunk) calls onPicture(jpeg) for each whole one. */
class Splitter {
    constructor(boundary, onPicture) { this.end = Buffer.from('\r\n--' + boundary); this.on = onPicture; this.buf = Buffer.alloc(0); this.need = 0; this.from = -1; }
    push(chunk) {
        this.parts = this.parts || []; this.parts.push(chunk); this.size = (this.size || this.buf.length) + chunk.length;
        if (this.size > MAX_FRAME + 65536) throw new Error('picture over 2 MB');
        if (this.need && this.size < this.need) return;
        this.buf = Buffer.concat([this.buf].concat(this.parts)); this.parts = []; this.size = 0;
        for (;;) {
            if (this.from < 0) {
                const h = this.buf.indexOf('\r\n\r\n');
                if (h < 0) return;
                const len = /content-length:\s*(\d+)/i.exec(this.buf.toString('latin1', 0, h));
                this.from = h + 4; this.need = len ? this.from + Number(len[1]) : 0;
                if (this.need > MAX_FRAME) throw new Error('picture over 2 MB');
            }
            let to = this.need;
            if (!to) { to = this.buf.indexOf(this.end, this.from); if (to < 0) return; }
            if (this.buf.length < to) return;
            if (to > this.from) this.on(this.buf.slice(this.from, to));
            this.buf = this.buf.slice(to); this.from = -1; this.need = 0;
        }
    }
}

class Live {
    constructor(opts) {
        const o = opts || {};
        this.log = o.log || { info() {}, warn() {} };
        this.address = o.address || (() => download(ADDRESS).then((b) => b.toString('utf8').trim().split(/\s/)[0]));
        this.on = false; this.state = 'off'; this.jpeg = new Jpeg(); this.run = 0;
    }

    start() {
        if (this.on) return;
        Object.assign(this, { on: true, state: 'connecting', next: null, w: 0, h: 0, bytes: 0, dropped: 0, got: [], drawn: [], decodeMs: 0, busyUntil: 0, t0: Date.now(), error: null });
        this._connect(++this.run);
    }
    stop(why) {
        if (!this.on) return;
        this.on = false; this.run++; this.state = why || 'stopped'; this.next = null;
        clearTimeout(this.retry); clearTimeout(this.silent);
        if (this.req) { this.req.abort(); this.req = null; }
    }

    _connect(run) {
        const mine = () => this.on && this.run === run;
        const fail = (e) => {
            if (!mine()) return;
            const was = this.state;
            this.error = (e && e.message) || String(e); this.state = 'no picture: ' + this.error;
            if (was !== this.state) this.log.warn('camera: ' + this.error);
            clearTimeout(this.silent);
            if (this.req) { const r = this.req; this.req = null; r.abort(); }
            clearTimeout(this.retry); this.retry = setTimeout(() => { if (mine()) this._connect(run); }, RETRY_MS);
        };
        const heard = () => { clearTimeout(this.silent); this.silent = setTimeout(() => fail(new Error('nothing for 15 s')), SILENT_MS); };
        this.address().then((address) => {
            if (!mine()) return;
            const u = new URL(address), tls = u.protocol === 'https:';
            if (!tls && u.protocol !== 'http:') throw new Error('the address must start with http');
            heard();
            const req = this.req = (tls ? https : http).get({ hostname: u.hostname, port: u.port || (tls ? 443 : 80), path: u.pathname + u.search, lookup }, (res) => {
                if (this.req !== req) { res.resume(); return; }
                const m = /boundary="?([^";]+)"?/i.exec(res.headers['content-type'] || '');
                if (res.statusCode !== 200 || !m) { res.resume(); fail(new Error(res.statusCode !== 200 ? 'answer ' + res.statusCode : 'not an MJPEG stream')); return; }
                const split = new Splitter(m[1].replace(/^--/, ''), (j) => this._take(j));
                res.on('data', (c) => { if (this.req !== req) return; heard(); this.bytes += c.length; this.kb = (this.kb || []).concat({ t: Date.now(), n: c.length }).filter((x) => x.t > Date.now() - WINDOW_MS); try { split.push(c); } catch (e) { fail(e); } });
                const gone = () => { if (this.req === req) fail(new Error('connection lost')); };
                res.on('end', gone); res.on('aborted', gone);
            });
            req.on('error', (e) => { if (this.req === req) fail(e); });
        }).catch(fail);
    }
    _take(jpeg) { if (this.next) this.dropped++; this.next = jpeg; this.got = recent(this.got); this.got.push(Date.now()); }

    picture() {
        if (!this.on || !this.next || Date.now() < this.busyUntil) return null;
        const j = this.next, t = Date.now();
        this.next = null;
        let p;
        try { p = this.jpeg.decode(j, 1024); } catch (e) { this.error = e.message; if (!this.drawn.length) this.state = 'no picture: ' + e.message; return null; }
        const ms = Date.now() - t;
        this.decodeMs = this.drawn.length ? this.decodeMs * 0.8 + ms * 0.2 : ms; this.busyUntil = Date.now() + ms;
        this.w = p.w; this.h = p.h; this.state = 'live'; this.error = null; this.drawn = recent(this.drawn); this.drawn.push(Date.now());
        return p;
    }
    stats() {
        const now = Date.now(), span = Math.max(1, Math.min(WINDOW_MS, now - this.t0) / 1000);
        return { state: this.state, w: this.w, h: this.h, shown: recent(this.drawn).length / span, received: recent(this.got).length / span, decodeMs: this.decodeMs,
            kbs: (this.kb || []).filter((x) => x.t > now - WINDOW_MS).reduce((s, x) => s + x.n, 0) / 1024 / span, mb: this.bytes / 1048576, dropped: this.dropped, seconds: Math.round((now - this.t0) / 1000) };
    }
}
const recent = (list) => list.filter((t) => t > Date.now() - WINDOW_MS);

module.exports = { Live, Splitter };
