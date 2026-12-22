'use strict';
/**
 * web.js - a real web page (HTML, CSS, JavaScript) on the app's screen. Chromium runs without a window on the head
 * unit, draws the page and sends a JPEG each time the page changes; touches go back to it. The engine is the one
 * Beem-Net installs ("Beem-Net engine"); the way to run it follows Beem-Net (MIT, Leon Pllana).
 *
 *   web.start(address); web.stop(why);
 *   web.setSharp(on)         sharp: the screen's own resolution; else 1024 pixels wide, for more pictures a second
 *   web.picture()            a new { w, h, data } to show, or null
 *   tiles(picture)           the same in parts of at most 1024 pixels a side, as the renderer takes them
 *   web.touch(phase, x, y)   1 down, 2 move, 3 up; in the page's own pixels, W x H
 *   web.stats()              { state, shown, decodeMs, kb, memory, free (MB, null where unknown), seconds }
 */
const cp = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { URL } = require('url');
const Jpeg = require('./jpeg');
const { lookup } = require('./net');

// the page is W x H, drawn SCALE times larger: 1722 x 438, the pixels it covers on the screen
const W = 1024, H = 260, SCALE = 1722 / W, MAX_SIDE = 1024;
const WINDOW_MS = 5000, START_MS = 30000, MIN_FREE_MB = 200, MAX_MESSAGE = 16 * 1048576;
const ENGINE = '/var/opt/mgu-browser-engine/current/engine';
const PC = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'];

/** { file, unit }: Beem-Net's engine on the head unit, the PC's browser in the emulator, or null. */
function findEngine() {
    const has = (f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch (e) { return false; } };
    if (has(ENGINE + '/chromium')) return { file: fs.realpathSync(ENGINE) + '/chromium', unit: true };
    const file = PC.find(has);
    return file ? { file, unit: false } : null;
}

function remove(p) {
    let st;
    try { st = fs.lstatSync(p); } catch (e) { return; }
    try {
        if (!st.isDirectory()) { fs.unlinkSync(p); return; }
        fs.readdirSync(p).forEach((n) => remove(path.join(p, n)));
        fs.rmdirSync(p);
    } catch (e) { /* still in use: the next start removes it */ }
}

/* ---------- the page's way to the internet ---------- */
/** Addresses in the car's and the home's own networks (160.48.x.x is used inside the car). */
function isPrivate(ip) {
    const p = String(ip).split('.').map(Number);
    return p.length !== 4 || p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] >= 224 || (p[0] === 100 && p[1] >= 64 && p[1] < 128) || (p[0] === 169 && p[1] === 254)
        || (p[0] === 172 && p[1] >= 16 && p[1] < 32) || (p[0] === 192 && p[1] === 168) || (p[0] === 160 && p[1] === 48);
}
/** Whether the local connection from this port was made by this app's own user (true where that can't be told: a PC). */
function ownConnection(port, file) {
    let text;
    try { text = fs.readFileSync(file || '/proc/net/tcp', 'utf8'); } catch (e) { return true; }
    const at = '0100007F:' + ('000' + port.toString(16).toUpperCase()).slice(-4);
    const row = text.split('\n').map((l) => l.trim().split(/\s+/)).find((c) => c[1] === at);
    return !!row && Number(row[7]) === process.getuid();
}
/**
 * A proxy on this unit for the page only: finds names as apps have to (net.js) and refuses the car's own network, so a
 * web page never reaches a control unit's web interface. home: the host the owner chose, allowed wherever it is.
 */
function startProxy(home, find) {
    const open = (host, port, cb) => (find || lookup)(host, { family: 4 }, (e, ip) => {
        if (e) { cb(e); return; }
        if (isPrivate(ip) && host !== home) { cb(new Error('refused')); return; }
        const s = net.connect(port, ip);
        s.setTimeout(120000, () => s.destroy());
        const fail = (x) => { s.removeListener('connect', ok); cb(x); }, ok = () => { s.removeListener('error', fail); cb(null, s, ip); };
        s.once('connect', ok); s.once('error', fail);
    });
    const socks = new Set();
    const srv = http.createServer((q, r) => {
        let u;
        try { u = new URL(q.url); } catch (e) { u = null; }
        if (!u || u.protocol !== 'http:') { r.statusCode = 400; r.end(); return; }
        const no = () => { if (!r.headersSent) r.statusCode = 502; r.end(); };
        (find || lookup)(u.hostname, { family: 4 }, (e, ip) => {
            if (e || (isPrivate(ip) && u.hostname !== home)) { no(); return; }
            const headers = Object.assign({}, q.headers);
            delete headers['proxy-connection'];
            const up = http.request({ hostname: ip, port: u.port || 80, path: u.pathname + u.search, method: q.method, headers }, (a) => { r.writeHead(a.statusCode, a.headers); a.pipe(r); a.on('aborted', () => r.destroy ? r.destroy() : r.end()); });
            up.on('error', no); r.on('close', () => up.abort()); q.pipe(up);
        });
    });
    srv.on('connect', (q, c, head) => {
        const m = /^([^:]+):(\d+)$/.exec(q.url);
        c.on('error', () => c.destroy());
        if (!m) { c.destroy(); return; }
        open(m[1], Number(m[2]), (e, s) => {
            if (e || c.destroyed) { if (s) s.destroy(); if (!c.destroyed) c.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); return; }
            s.on('error', () => c.destroy()); s.on('close', () => c.destroy()); c.on('close', () => s.destroy());
            c.write('HTTP/1.1 200 OK\r\n\r\n'); if (head.length) s.write(head);
            s.pipe(c); c.pipe(s);
        });
    });
    srv.on('connection', (c) => { if (!ownConnection(c.remotePort)) { c.destroy(); return; } socks.add(c); c.on('close', () => socks.delete(c)); });
    return new Promise((resolve, reject) => {
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, close() { srv.close(); socks.forEach((c) => c.destroy()); } }));
    });
}

/* ---------- Chromium's control connection: JSON messages ending in a zero byte ---------- */
class Pipe {
    constructor(input, output, onEvent) {
        this.input = input; this.calls = new Map(); this.id = 0; this.parts = []; this.size = 0;
        input.on('error', () => {}); output.on('error', () => {});
        output.on('data', (d) => {
            for (let at; (at = d.indexOf(0)) >= 0; d = d.slice(at + 1)) {
                const text = Buffer.concat(this.parts.concat(d.slice(0, at))).toString('utf8');
                this.parts = []; this.size = 0;
                let m;
                try { m = JSON.parse(text); } catch (e) { continue; }
                const c = this.calls.get(m.id);
                if (c) { this.calls.delete(m.id); if (m.error) c.reject(new Error(m.error.message)); else c.resolve(m.result); } else if (m.method) onEvent(m);
            }
            this.size += d.length;
            if (this.size > MAX_MESSAGE) { this.parts = []; this.size = 0; } else if (d.length) this.parts.push(d);
        });
    }
    send(method, params, sessionId) {
        return new Promise((resolve, reject) => {
            const id = ++this.id;
            this.calls.set(id, { resolve, reject });
            this.input.write(JSON.stringify({ id, method, params: params || {}, sessionId }) + '\0');
        });
    }
    close() { this.calls.forEach((c) => c.reject(new Error('Chromium was closed'))); this.calls.clear(); }
}

class Web {
    constructor(opts) {
        this.log = opts.log || { info() {}, warn() {} };
        this.dir = path.join(opts.dir, 'chromium'); this.find = opts.engine || findEngine; this.lookup = opts.lookup; this.sharp = opts.sharp !== false;
        this.on = false; this.state = 'off'; this.jpeg = new Jpeg(); this.run = 0; this.seconds = 0;
        process.on('exit', () => this._kill('SIGKILL'));
    }

    /** address: http, https or file. Resolves when the first picture is there, rejects with the reason. */
    start(address) {
        this.stop('off');
        const run = ++this.run;
        Object.assign(this, { on: true, state: 'starting', frame: null, acks: [], drawn: [], decodeMs: 0, busyUntil: 0, kb: 0, t0: Date.now(), memory: null, free: null, moving: false, last: '' });
        return new Promise((resolve, reject) => {
            this.first = { resolve, reject };
            this.timer = setTimeout(() => this.stop('no picture after ' + START_MS / 1000 + ' s'), START_MS);
            this._start(address, run).catch((e) => { if (this.run === run) this.stop(e.message); });
        });
    }

    async _start(address, run) {
        const mine = () => { if (this.run !== run) throw new Error('stopped'); };
        const u = new URL(address), engine = this.find();
        if (['http:', 'https:', 'file:'].indexOf(u.protocol) < 0) throw new Error('the address must start with http');
        if (!engine) throw new Error('no browser engine: install Beem-Net from the Store');
        const free = freeMemory();
        if (free !== null && free < 2 * MIN_FREE_MB) throw new Error('only ' + free + ' MB memory free');
        await this.closed;                                       // (the last one still uses the folder)
        mine();
        remove(this.dir); fs.mkdirSync(this.dir);
        const proxy = await startProxy(u.hostname, this.lookup);
        if (this.run !== run) { proxy.close(); return; }
        this.proxy = proxy;
        const args = ['--remote-debugging-pipe', '--user-data-dir=' + this.dir, '--no-startup-window', '--no-first-run', '--no-default-browser-check',
            '--proxy-server=http://127.0.0.1:' + proxy.port, '--proxy-bypass-list=<-loopback>', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
            '--disable-gpu', '--use-gl=angle', '--use-angle=swiftshader', '--disable-dev-shm-usage', '--renderer-process-limit=1', '--mute-audio',
            '--disk-cache-size=16777216', '--media-cache-size=1048576', '--disable-sync', '--disable-background-networking', '--disable-extensions',
            '--disable-component-update', '--disable-breakpad', '--password-store=basic', '--use-mock-keychain', '--disable-smooth-scrolling',
            '--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication', '--force-device-scale-factor=' + SCALE, '--window-size=' + W + ',' + H]
            .concat(engine.unit ? ['--ozone-platform=headless', '--ozone-override-screen-size=' + Math.ceil(W * SCALE) + ',' + Math.ceil(H * SCALE)] : ['--headless=new']);
        const home = path.dirname(engine.file);
        const env = engine.unit ? { PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: this.dir, TMPDIR: this.dir, XDG_CACHE_HOME: this.dir, XDG_CONFIG_HOME: this.dir,
            FONTCONFIG_FILE: home + '/fonts.conf', CHROME_DEVEL_SANDBOX: home + '/chrome-sandbox' } : process.env;
        // its own process group, so that all of Chromium's processes end with it
        const child = this.child = cp.spawn(engine.file, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', env });
        this.closed = new Promise((done) => { child.once('exit', done); child.once('error', done); });
        child.on('error', (e) => { if (this.child !== child || child.pid) return; this.child = null; this.stop('cannot start Chromium: ' + (e.code || e.message)); });
        child.stderr.on('data', (d) => { const l = d.toString('utf8').trim().split('\n').pop(); if (l) this.last = l.slice(0, 200); });
        child.once('exit', (code, sig) => { if (this.child === child) { this.child = null; this.log.warn('chromium: ' + this.last); this.stop('Chromium ended (' + (sig || code) + ')'); } });
        const p = this.pipe = new Pipe(child.stdio[3], child.stdio[4], (m) => { if (this.pipe === p) this._event(m); });
        this.watch = setInterval(() => this._memory(), 3000);

        const target = await p.send('Target.createTarget', { url: 'about:blank' });
        const session = (await p.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
        mine();
        this.target = target.targetId; this.session = session;
        const send = (m, a) => p.send(m, a, session);
        await p.send('Target.setDiscoverTargets', { discover: true });
        await p.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
        await send('Page.enable');
        await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 0, mobile: false });
        await send('Emulation.setTouchEmulationEnabled', { enabled: true });
        mine();
        this.state = 'loading';
        const nav = await send('Page.navigate', { url: address });
        if (nav.errorText) throw new Error('page: ' + nav.errorText);
        // (refused for a moment while the page moves to its own process)
        for (let i = 0; ; i++) {
            try { await send('Page.startScreencast', this._format()); break; } catch (e) { mine(); if (i > 20) throw e; }
            await new Promise((r) => setTimeout(r, 100));
        }
    }

    _format() { return Object.assign({ format: 'jpeg' }, this.sharp ? { quality: 90, maxWidth: 2 * MAX_SIDE, maxHeight: MAX_SIDE } : { quality: 75, maxWidth: MAX_SIDE, maxHeight: MAX_SIDE }); }
    setSharp(on) {
        if (this.sharp === on) return;
        this.sharp = on; this.drawn = []; this.frame = null; this.acks = [];
        this._send('Page.stopScreencast').then(() => this._send('Page.startScreencast', this._format()));
    }

    _event(m) {
        const a = m.params;
        if (m.method === 'Page.screencastFrame') {
            // Chromium waits for the answers: it draws no more pictures than the app shows
            this.frame = a.data; this.acks.push(a.sessionId);
        } else if (m.method === 'Page.javascriptDialogOpening') this._send('Page.handleJavaScriptDialog', { accept: false });
        else if (m.method === 'Page.windowOpen' && /^https?:/.test(a.url)) this._send('Page.navigate', { url: a.url });       // one page only: a new window opens in it
        else if (m.method === 'Target.targetCreated' && a.targetInfo.type === 'page' && a.targetInfo.openerId === this.target) this.pipe.send('Target.closeTarget', { targetId: a.targetInfo.targetId }).catch(() => {});
        else if (m.method === 'Inspector.targetCrashed') this.stop('the page crashed');
    }
    _send(method, params) { return this.pipe && this.session ? this.pipe.send(method, params, this.session).catch(() => {}) : Promise.resolve(); }

    _memory() {
        this.free = freeMemory(); this.memory = this.child ? groupMemory(this.child.pid) : null;
        if (this.free !== null && this.free < MIN_FREE_MB) this.stop('stopped: only ' + this.free + ' MB memory free');
    }

    picture() {
        if (!this.on || !this.frame || Date.now() < this.busyUntil) return null;
        const t = Date.now(), file = Buffer.from(this.frame, 'base64');
        this.frame = null;
        this.acks.splice(0).forEach((id) => this._send('Page.screencastFrameAck', { sessionId: id }));
        let p;
        try { p = this.jpeg.decode(file, 2 * MAX_SIDE); } catch (e) { this.log.warn('web page: ' + e.message); return null; }
        const now = Date.now(), ms = now - t;
        this.kb = file.length / 1024; this.decodeMs = this.drawn.length ? this.decodeMs * 0.8 + ms * 0.2 : ms; this.busyUntil = now + ms;
        this.drawn = this.drawn.filter((x) => x > now - WINDOW_MS).concat(now); this.state = 'live';
        if (this.first) { clearTimeout(this.timer); this.first.resolve(p); this.first = null; }
        return p;
    }

    touch(phase, x, y) {
        if (!this.session || (phase === 2 && this.moving)) return;
        if (phase === 2) this.moving = true;
        const points = phase === 3 ? [] : [{ x: Math.max(0, Math.min(W - 1, Math.round(x))), y: Math.max(0, Math.min(H - 1, Math.round(y))) }];
        this._send('Input.dispatchTouchEvent', { type: ['', 'touchStart', 'touchMove', 'touchEnd'][phase], touchPoints: points }).then(() => { if (phase === 2) this.moving = false; });
    }

    stats() {
        const now = Date.now(), span = Math.max(1, Math.min(WINDOW_MS, now - this.t0) / 1000);
        return { state: this.state, shown: this.drawn.filter((x) => x > now - WINDOW_MS).length / span, decodeMs: this.decodeMs, kb: this.kb, memory: this.memory, free: this.free, seconds: Math.round((now - this.t0) / 1000) };
    }

    _kill(sig) {
        const c = this.child;
        if (!c) return;
        try { if (process.platform === 'win32') c.kill(); else process.kill(-c.pid, sig); } catch (e) { /* gone */ }
    }
    stop(why) {
        if (!this.on) return;
        this.on = false; this.run++; this.state = why || 'off'; this.session = null; this.frame = null;
        clearTimeout(this.timer); clearInterval(this.watch);
        const first = this.first, child = this.child, pipe = this.pipe, dir = this.dir;
        this.first = null; this.pipe = null;
        if (this.proxy) { this.proxy.close(); this.proxy = null; }
        if (pipe) { pipe.send('Browser.close').catch(() => {}); pipe.close(); }
        if (child) {
            const force = setTimeout(() => { if (this.child === child) this._kill('SIGKILL'); }, 2000);
            child.removeAllListeners('exit');
            this.closed = new Promise((done) => child.once('exit', () => { clearTimeout(force); this._kill('SIGKILL'); if (this.child === child) this.child = null; remove(dir); done(); }));
        }
        if (first) first.reject(new Error(this.state));
    }
}

const halves = [];
let turn = 0;
/** [{ x, w, h, data }]; the buffers are used again two pictures later. */
function tiles(p) {
    if (p.w <= MAX_SIDE) return [{ x: 0, w: p.w, h: p.h, data: p.data }];
    const left = p.w >> 1, bytes = p.w * p.h * 4;
    turn ^= 1;
    let b = halves[turn];
    if (!b || b.length !== bytes) b = halves[turn] = Buffer.alloc(bytes);
    const a = b.slice(0, left * p.h * 4), c = b.slice(a.length), src = Buffer.from(p.data.buffer, p.data.byteOffset, bytes);
    for (let y = 0; y < p.h; y++) {
        const at = y * p.w * 4;
        src.copy(a, y * left * 4, at, at + left * 4); src.copy(c, y * (p.w - left) * 4, at + left * 4, at + p.w * 4);
    }
    return [{ x: 0, w: left, h: p.h, data: a }, { x: left, w: p.w - left, h: p.h, data: c }];
}

/** Memory the head unit still has, MB; null on a PC without /proc. */
function freeMemory() {
    try { return Math.round(Number(/MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'))[1]) / 1024); } catch (e) { return null; }
}
/** Memory only this process group uses, MB; null where unknown. */
function groupMemory(group) {
    let pages = 0;
    try {
        fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)).forEach((n) => {
            try {
                const st = fs.readFileSync('/proc/' + n + '/stat', 'latin1');
                if (Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[2]) !== group) return;
                const m = fs.readFileSync('/proc/' + n + '/statm', 'latin1').split(' ');
                pages += Number(m[1]) - Number(m[2]);
            } catch (e) { /* ended meanwhile */ }
        });
    } catch (e) { return null; }
    return Math.round(pages / 256);
}

module.exports = { Web, W, H, tiles, isPrivate, ownConnection, startProxy, findEngine };
