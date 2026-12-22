'use strict';
// node tests/test_hello_world.js   (also on Node 8, the head unit's version)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = path.join(__dirname, '..', 'apps', 'cm_hello_world');
const sound = require(path.join(A, 'sound')), probe = require(path.join(A, 'probe')), Inputs = require(path.join(A, 'inputs'));
const Recorder = require(path.join(A, 'recorder')), http = require('http');
const picture = require(path.join(A, 'picture')), { Canvas } = require('../kit/runtime/canvas'), rec = require('../kit/runtime/record'), zlib = require('zlib');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-test-'));

function player(over) {
    const calls = [], answers = Object.assign({ getAudioFocus: () => ({ dynMediaPlayerError: 'OK', token: 7 }) }, over);
    return {
        calls, names: () => calls.map((c) => c.m).filter((m) => m !== 'heartBeat'),
        proxy: async () => ({}), onAvailable: async (p, fn) => fn(true),
        call: async (p, m, a) => { calls.push({ m, a }); return answers[m] ? answers[m](a) : { dynMediaPlayerError: 'OK' }; },
    };
}
const opts = (o) => Object.assign({ dir: tmp, playMs: 60, waitMs: 200 }, o);
const fails = async (p, re) => { let e = null; try { await p; } catch (x) { e = x; } assert(e && re.test(e.message), 'expected ' + re + ', got ' + (e && e.message)); };
const left = () => fs.readdirSync(tmp).filter((n) => /^cm-tone-/.test(n));

const tests = {
    'tone is a quiet, valid WAV': () => {
        const w = sound.makeWav(0.5);
        assert.strictEqual(w.toString('latin1', 0, 4) + w.toString('latin1', 8, 12), 'RIFFWAVE');
        assert.strictEqual(w.readUInt32LE(40), w.length - 44);
        let peak = 0;
        for (let i = 44; i < w.length; i += 2) peak = Math.max(peak, Math.abs(w.readInt16LE(i)));
        assert(peak > 3000 && peak < 4000, 'peak ' + peak);
        assert.strictEqual(w.readInt16LE(44), 0);
    },
    'tone plays, then gives the sound back and deletes its file': async () => {
        let seen = false;
        const s = player({ createPlaylist: (a) => { if (a.newPlaylist.length) seen = fs.existsSync(a.newPlaylist[0].metadata[2].value.stringValue); return { dynMediaPlayerError: 'OK' }; } });
        await sound.playTone(s, opts());
        assert(seen);
        assert.deepStrictEqual(s.names(), ['getAudioFocus', 'createPlaylist', 'setCurrentItemPositionAndTime', 'createPlaylist', 'releaseAudioFocus']);
        assert.deepStrictEqual(left(), []);
    },
    'a refused playlist still gives the sound back': async () => {
        const s = player({ createPlaylist: () => ({ dynMediaPlayerError: 'NOPE' }) });
        await fails(sound.playTone(s, opts()), /createPlaylist refused: NOPE/);
        assert.strictEqual(s.names().pop(), 'releaseAudioFocus');
        assert.deepStrictEqual(left(), []);
    },
    'leaving the page stops the tone': async () => {
        const s = player(), t0 = Date.now();
        await fails(sound.playTone(s, opts({ playMs: 5000, allowed: () => Date.now() - t0 < 100 })), /stopped/);
        assert.strictEqual(s.names().pop(), 'releaseAudioFocus');
    },
    'no focus: nothing to give back': async () => {
        const s = player({ getAudioFocus: () => ({ dynMediaPlayerError: 'BUSY' }) });
        await fails(sound.playTone(s, opts()), /sound refused: BUSY/);
        assert.deepStrictEqual(s.names(), ['getAudioFocus']);
    },
    'a missing or silent player says so': async () => {
        await fails(sound.playTone(Object.assign(player(), { proxy: () => Promise.reject(new Error('x')) }), opts()), /not offered/);
        await fails(sound.playTone(Object.assign(player(), { onAvailable: async () => {} }), opts()), /does not answer/);
    },
    'sources lists names and only asks': async () => {
        const s = player({ getListMainSources: () => ({ amError: 0, listMainSources: [{ name: 'Radio' }, { name: 'OAPGenericMedia' }] }) });
        assert.deepStrictEqual(await sound.sources(s, 200), ['OAPGenericMedia', 'Radio']);
        assert.deepStrictEqual(s.names(), ['getListMainSources']);
    },
    'microphones: finds capture devices and access': () => {
        const r = path.join(tmp, 'root');
        ['', 'proc', 'proc/asound', 'dev', 'dev/snd'].forEach((d) => fs.mkdirSync(path.join(r, d)));
        assert.strictEqual(probe.microphones(path.join(tmp, 'none')).list, null);
        fs.writeFileSync(path.join(r, 'proc/asound/pcm'), '00-00: Out : Out : playback 1\n00-02: Mic In : Mic : capture 1\n01-00: Both : B : playback 1 : capture 1\n');
        fs.writeFileSync(path.join(r, 'dev/snd/pcmC0D2c'), '');
        assert.deepStrictEqual(probe.microphones(r), { tool: false, list: [{ dev: 'pcmC0D2c', name: 'Mic In', open: true }, { dev: 'pcmC1D0c', name: 'Both', open: false }] });
    },
    'inputs: which one is in use': () => {
        const r = path.join(tmp, 'root2'), d = (p) => p.split('/').reduce((a, n) => { const f = path.join(a, n); if (!fs.existsSync(f)) fs.mkdirSync(f); return f; }, r), w = (p, t) => { d(path.posix.dirname(p)); fs.writeFileSync(path.join(r, p), t); };
        fs.mkdirSync(r);
        w('proc/asound/pcm', '00-02: Mic In : Mic : capture 1\n00-05: Tuner : T : capture 2\n01-00: Hidden : H : capture 1\n');
        w('proc/asound/card0/pcm2c/sub0/status', 'state: RUNNING\nowner_pid   : 812\n'); w('proc/asound/card0/pcm2c/sub0/hw_params', 'access: RW_INTERLEAVED\nformat: S16_LE\nsubformat: STD\nchannels: 1\nrate: 16000 (16000/1)\n');
        ['0', '1'].forEach((n) => { w('proc/asound/card0/pcm5c/sub' + n + '/status', 'closed\n'); w('proc/asound/card0/pcm5c/sub' + n + '/hw_params', 'closed\n'); });
        assert.deepStrictEqual(probe.inputs(r).map((x) => [x.dev, x.name, x.active, x.format]), [['pcmC0D2c', 'Mic In', true, 'S16_LE 1 ch 16000 Hz'], ['pcmC0D5c', 'Tuner', false, null], ['pcmC1D0c', 'Hidden', null, null]]);
        assert.deepStrictEqual([probe.inputs(path.join(tmp, 'none')), probe.soundTools(r)], [[], { alsa: false, python: false }]);
    },
    'places: services that may know the car position': () => {
        const f = path.join(tmp, 'places.json'), out = path.join(tmp, 'places-out.json');
        fs.writeFileSync(f, JSON.stringify({ interfaces: { 'a.navigation.Route': { fields: { state: {} }, events: [{ name: 'turn' }] }, 'a.vehicle.CDS': { fields: { statusGPSPosition: {}, rpm: {} } }, 'a.SeatPosition': { fields: { position: {} } }, 'a.Player': { methods: { setCurrentItemPosition: {} } } } }));
        assert.deepStrictEqual(probe.places(out, f), { total: 4, list: [{ name: 'a.vehicle.CDS', members: ['statusGPSPosition'] }, { name: 'a.navigation.Route', members: [] }] });
        assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(out, 'utf8'))), ['a.navigation.Route', 'a.vehicle.CDS']);
        assert.throws(() => probe.places(null, path.join(tmp, 'missing')), /not readable/);
    },
    'interfaces keeps the audio ones': () => {
        const f = path.join(tmp, 'cat.json'), out = path.join(tmp, 'out.json');
        fs.writeFileSync(f, JSON.stringify({ interfaces: { 'a.CDS': {}, 'a.mediaplayer.MediaPlayer': { methods: {} }, 'org.am.X': {} } }));
        assert.deepStrictEqual(probe.interfaces(out, f), { total: 3, names: ['a.mediaplayer.MediaPlayer', 'org.am.X'] });
        assert.strictEqual(Object.keys(JSON.parse(fs.readFileSync(out, 'utf8'))).length, 2);
        assert.throws(() => probe.interfaces(null, path.join(tmp, 'missing')), /not readable/);
    },
    'storage leaves nothing behind': () => { probe.storage(tmp); assert(!fs.existsSync(path.join(tmp, 'storage-test.txt'))); },
    'knob: first message is no input, then turn, wrap, press, push': () => {
        const i = new Inputs(), k = (p, b, d) => i.knob({ frontRotaryEncoderOperation: p, frontRotaryEncoderPushButton: b, frontRotaryEncoderDeflection: d });
        k(65533, 'KEINE_BETAETIGUNG', 'MITTELSTELLUNG'); assert.deepStrictEqual(i.seen, {});
        k(1, 0, 0); assert.strictEqual(i.turned, 4);
        k(1, 'DREHGEBER_KURZ_GEDRUECKT', 0); k(1, 2, 0); k(1, 0, 'WEST_KURZ_GEDRUECKT'); k(1, 0, 7);
        assert.deepStrictEqual(Object.keys(i.seen).sort(), ['down', 'left', 'long', 'press', 'turn']);
        i.reset(); assert.deepStrictEqual(i.log, []);
    },
    'invalid controller values are ignored': () => {
        const i = new Inputs(), bad = { frontRotaryEncoderOperation: 65535, frontRotaryEncoderPushButton: 'SIGNAL_UNGUELTIG', frontRotaryEncoderDeflection: 15 };
        i.knob(bad); i.knob({ frontRotaryEncoderOperation: 5, frontRotaryEncoderPushButton: 15, frontRotaryEncoderDeflection: 15 }); i.knob(bad); i.knob(null);
        assert.deepStrictEqual(i.seen, {});
    },
    'api: GET and POST over a real connection': async () => {
        const got = [];
        const srv = http.createServer((q, r) => { let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => {
            got.push(q.method + ' ' + q.url + ' ' + b);
            r.end(q.url === '/bad' ? '<html>' : q.url === '/big' ? JSON.stringify('x'.repeat(70000)) : JSON.stringify({ args: { test: 'hello' }, json: b ? JSON.parse(b) : null })); }); });
        await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
        const base = 'https://127.0.0.1:' + srv.address().port, call = (u, b) => probe.api(u.replace('https://postman-echo.com', base), b, http.request);
        assert(await probe.apiGet(call) >= 0); assert(await probe.apiPost(call) >= 0);
        assert.deepStrictEqual(got, ['GET /get?test=hello ', 'POST /post {"message":"hello"}']);
        await fails(call(base + '/bad'), /not JSON/);
        await fails(call(base + '/big'), /too large/);
        await new Promise((ok) => srv.close(ok));
        await fails(call(base + '/get'), /ECONNREFUSED/);
        await fails(probe.apiGet(async () => ({ status: 500, json: {} })), /status 500/);
    },
    'recorder: writes batches, skips demo and a car that is off': () => {
        const d = path.join(tmp, 'rec'); fs.mkdirSync(d);
        const r = new Recorder(d, { batch: 2 }), v = { speed: 50.04, rpm: 2000, coolant: 90, oil: undefined, gear: 3 };
        assert(!r.add(Object.assign({ demo: true }, v), 0)); assert(!r.add({ speed: 0, rpm: 0 }, 0)); assert(!r.add({}, 0));
        assert.strictEqual(r.bytes(), 0);
        assert(r.add(v, 0)); assert.strictEqual(r.bytes(), 0);
        r.add(v, 1000);
        assert.strictEqual(fs.readFileSync(r.file, 'utf8'), 'time,speed,rpm,coolant,oil,gear\n1970-01-01T00:00:00.000Z,50,2000,90,,3\n1970-01-01T00:00:01.000Z,50,2000,90,,3\n');
        r.add(v, 2000); r.add({ speed: 0, rpm: 0 }, 3000);           // switched off: the rest is saved
        assert.strictEqual(fs.readFileSync(r.file, 'utf8').trim().split('\n').length, 4);
        r.clear(); assert.strictEqual(r.bytes(), 0); assert.strictEqual(r.count, 0);
    },
    'recorder: stays within two files, and a full disk is no crash': () => {
        const d = path.join(tmp, 'rec2'); fs.mkdirSync(d);
        const r = new Recorder(d, { maxBytes: 2000 });
        for (let i = 0; i < 1000; i++) r.add({ speed: 10, rpm: 1000 }, i * 1000);
        assert.deepStrictEqual(fs.readdirSync(d).sort(), ['live-data-old.csv', 'live-data.csv']);
        assert(r.size() <= 2040 && r.size(r.old) <= 2040); assert.strictEqual(r.recent.length, 300);
        const bad = new Recorder(path.join(tmp, 'nowhere'), { batch: 1 });
        bad.add({ rpm: 900 }, 0); assert(/ENOENT/.test(bad.error));
    },
    'picture: every PNG colour type and row filter': async () => {
        const chunk = (n, b) => { const l = Buffer.alloc(4); l.writeUInt32BE(b.length, 0); return Buffer.concat([l, Buffer.from(n), b, Buffer.alloc(4)]); };
        const png = (w, h, type, raw, extra) => { const i = Buffer.alloc(13); i.writeUInt32BE(w, 0); i.writeUInt32BE(h, 4); i[8] = 8; i[9] = type;
            return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', i)].concat(extra || [], chunk('IDAT', zlib.deflateSync(Buffer.from(raw))), chunk('IEND', Buffer.alloc(0)))); };
        const px = async (b) => Array.from((await picture.decode(b)).data);
        assert.deepStrictEqual(await px(png(1, 1, 2, [0, 1, 2, 3])), [1, 2, 3, 255]);
        assert.deepStrictEqual(await px(png(1, 1, 6, [0, 200, 100, 50, 0])), [0, 0, 0, 255]);
        assert.deepStrictEqual(await px(png(1, 1, 4, [0, 9, 255])), [9, 9, 9, 255]);
        assert.deepStrictEqual(await px(png(1, 1, 3, [0, 1], [chunk('PLTE', Buffer.from([0, 0, 0, 7, 8, 9]))])), [7, 8, 9, 255]);
        // grey 2 x 5, a row per filter: none, sub, up, average, paeth
        const g = (await px(png(2, 5, 0, [0, 10, 20, 1, 5, 5, 2, 1, 1, 3, 1, 1, 4, 1, 1]))).filter((v, i) => i % 4 === 0);
        assert.deepStrictEqual(g, [10, 20, 5, 10, 6, 11, 4, 8, 5, 9]);
        await fails(picture.decode(png(1, 1, 2, Buffer.alloc(100000))), /damaged/);
        await fails(picture.decode(png(1, 1, 2, [0, 1])), /damaged/);
        await fails(picture.decode(png(2000, 1, 2, [0])), /at most 1024/);
        await fails(picture.decode(Buffer.from([0xff, 0xd8, 0xff])), /JPEG/);
        await fails(picture.decode(Buffer.from('<html>')), /not a PNG/);
    },
    'picture: loaded over a connection and drawn': async () => {
        const src = new Canvas(8, 4).clear('#ff8000'), srv = http.createServer((q, r) => { if (q.url !== '/a.png') r.statusCode = 404; r.end(src.png()); });
        await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
        const base = 'https://127.0.0.1:' + srv.address().port, p = await picture.load(base + '/a.png', http.get);
        await fails(picture.load(base + '/b.png', http.get), /answer 404/);
        await new Promise((ok) => srv.close(ok));
        assert.deepStrictEqual([p.w, p.h, p.kb], [8, 4, 1]);
        rec.setImage(1, p.w, p.h, p.data);
        const r = new rec.Recorder(40, 40).clear('#000000'); r.image(1, 10, 10, 16, 8, 3);
        const cv = new Canvas(40, 40); rec.play(r.words(), cv);
        const at = (x, y) => Array.from(cv.d.slice((y * 40 + x) * 4, (y * 40 + x) * 4 + 3));
        assert.deepStrictEqual([at(18, 14), at(5, 5), at(30, 14)], [[255, 128, 0], [0, 0, 0], [0, 0, 0]]);
        // what mgu-render/1 gets: x y w h radius id
        const w = Array.from(r.words()).slice(-7), f = Array.from(new Float32Array(new Uint32Array(w).buffer));
        assert.deepStrictEqual([w[0], f[1], f[2], f[3], f[4], f[5], w[6]], [18, 10, 10, 16, 8, 3, 1]);
    },
    'jpeg: a small picture, restart markers, damaged files': () => {
        const Jpeg = require(path.join(A, 'jpeg')), f = fs.readFileSync(path.join(__dirname, 'colours.jpg')), j = new Jpeg(), p = j.decode(f);
        const at = (x, y) => Array.from(p.data.slice((y * p.w + x) * 4, (y * p.w + x) * 4 + 4));
        assert.deepStrictEqual([p.w, p.h], [50, 34]);
        [[8, 8, [255, 0, 0]], [40, 8, [0, 255, 0]], [8, 28, [0, 0, 255]], [40, 28, [255, 255, 255]]].forEach((c) => c[2].concat(255).forEach((v, i) => assert(Math.abs(at(c[0], c[1])[i] - v) < 8, c + ' got ' + at(c[0], c[1]))));
        assert.notStrictEqual(j.decode(f).data, p.data);
        const threw = (b) => { try { new Jpeg().decode(b); return false; } catch (e) { assert(/^JPEG/.test(e.message), e.stack); return true; } };
        assert(threw(Buffer.from('<html>'))); assert(threw(f.slice(0, 200))); assert(threw(f.slice(0, f.length - 300)));
        // any damage gives a picture or an error, never a hang or another kind of error
        for (let i = 2; i < f.length; i += 3) { const b = Buffer.from(f); b[i] ^= 0x5a; threw(b); }
    },
    'live camera: pictures, figures, a lost connection, stop': async () => {
        const { Live } = require(path.join(A, 'live')), jpg = fs.readFileSync(path.join(__dirname, 'colours.jpg')), socks = [];
        let open = 0;
        const srv = http.createServer((q, r) => {
            open++; r.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=xx' });
            const head = q.url === '/len' ? 'Content-Type: image/jpeg\r\nContent-Length: ' + jpg.length : 'Content-Type: image/jpeg';
            const all = Buffer.concat([].concat.apply([], [0, 1, 2].map(() => [Buffer.from('--xx\r\n' + head + '\r\n\r\n'), jpg, Buffer.from('\r\n')])).concat(Buffer.from('--xx\r\n')));
            for (let i = 0; i < all.length; i += 700) r.write(all.slice(i, i + 700));
            r.on('close', () => open--); socks.push(r);
        });
        await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
        const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
        for (const u of ['/len', '/none']) {
            const l = new Live({ address: async () => 'http://127.0.0.1:' + srv.address().port + u });
            l.start(); await wait(200);
            const p = l.picture(), s = l.stats();
            assert.deepStrictEqual([p.w, p.h, s.state, s.dropped, Math.round(s.received), Math.round(s.shown)], [50, 34, 'live', 2, 3, 1]);
            assert.strictEqual(l.picture(), null);
            socks[socks.length - 1].destroy(); await wait(100);
            assert(/connection lost|ECONNRESET|hang up/.test(l.stats().state), l.stats().state);
            l.stop('off'); assert.strictEqual(l.stats().state, 'off');
        }
        const l = new Live({ address: async () => 'http://127.0.0.1:' + srv.address().port + '/len' });
        l.start(); await wait(100); l.stop(); await wait(100); assert.strictEqual(open, 0);
        await new Promise((ok) => srv.close(ok));
    },
    'cluster: the messages the renderer gets': async () => {
        const Module = require('module'), was = Module._resolveFilename;      // ./kit is put beside the app by the build
        Module._resolveFilename = function (r) { arguments[0] = r.indexOf('./kit/') === 0 ? path.join(__dirname, '..', 'kit', 'runtime', r.slice(6)) : r; return was.apply(this, arguments); };
        const { Cluster, table, shrink, W, H, ROWS } = require(path.join(A, 'cluster')), { ClusterRender } = require(path.join(A, 'cluster_render_client'));
        Module._resolveFilename = was;
        const sock = process.platform === 'win32' ? '\\\\.\\pipe\\cm-test-' + process.pid : path.join(tmp, 'cr.sock'), got = [];
        let conn = null, gone = false;
        const srv = require('net').createServer((s) => {
            conn = s; let b = Buffer.alloc(0);
            const send = (o) => { const j = Buffer.from(JSON.stringify(o)), h = Buffer.alloc(5); h.writeUInt32LE(j.length + 1, 0); h[4] = 0x4a; s.write(Buffer.concat([h, j])); };
            conn.say = send;
            s.on('error', () => {}); s.on('close', () => { gone = true; });
            s.on('data', (d) => { b = Buffer.concat([b, d]);
                while (b.length > 4 && b.length >= 4 + b.readUInt32LE(0)) { const n = b.readUInt32LE(0), body = b.slice(5, 4 + n); got.push(b[4] === 0x4a ? JSON.parse(body) : { op: 'pixels', ref: body.readUInt32LE(0), bytes: body.length - 14 - 8 * body.readUInt16LE(12) }); b = b.slice(4 + n);
                    if (got[got.length - 1].op === 'hello') send({ ev: 'hello', proto: 1, backend: 'id7', targets: 'map:1088x480,panel:1920x720,hud:800x480' }); } });
        });
        await new Promise((ok) => srv.listen(sock, ok));
        const c = new Cluster({ info() {}, warn() {} }, () => new ClusterRender('t', sock)), wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
        const row = (price, moved) => ({ name: 'A', price, change: -1.5, moved }), rows = Array.from({ length: ROWS }, () => row('$ 1.00', 0)), status = { ok: true, beat: true, text: 'x' };
        const pixels = () => got.filter((m) => m.op === 'pixels'), layers = () => got.filter((m) => m.op === 'layer');
        c.start('table'); await wait(150); assert.strictEqual(c.kind, 'table');
        conn.say({ ev: 'target', target: 'map', state: 'shown' }); await wait(50); assert(c.shown);
        assert.deepStrictEqual(layers().map((m) => [m.target, m.kind, m.x, m.y, m.w, m.h, m.z, m.contend, m.guide_hold]), [[164, 90, 760, 300, 0], [354, 92, 360, 44, 1]]
            .concat(rows.map((r, i) => [164, 138 + 41 * i, 760, 41, 1])).map((v) => ['map', 'image'].concat(v, [1, 0])));
        layers().forEach((m) => { assert(m.x >= 0 && m.x + m.w <= 1088 && m.y + m.h <= 480); assert.strictEqual(pixels().find((x) => x.ref === m.ref).bytes, m.iw * m.ih * 4); });
        assert(138 + 41 * ROWS <= 90 + H);
        c.update({ status, rows }); await wait(80); let n = pixels().length;
        c.update({ status, rows }); await wait(80); assert.strictEqual(pixels().length, n);                             // nothing new, nothing sent
        rows[2] = row('$ 1.01', 1); c.update({ status, rows }); await wait(80);
        assert.deepStrictEqual(pixels().slice(n).map((m) => m.ref), [layers()[4].ref]);                                 // only the line that changed
        c.stop(); await wait(100); assert(gone); assert.deepStrictEqual([c.state, c.kind], ['off', null]);

        const J = require(path.join(A, 'jpeg')), p = new J().decode(require(path.join(A, 'horse')), 1088);
        assert.deepStrictEqual([p.w, p.h, shrink({ w: p.w, h: p.h, data: p.data }, 760, 335).length], [1088, 480, 760 * 335 * 4]);
        got.length = 0; c.start('picture', { w: p.w, h: p.h, data: Buffer.from(p.data) }); await wait(250); c.update(null);
        assert.deepStrictEqual(layers().map((m) => [m.x, m.y, m.w, m.h, m.iw, m.ih]), [[0, 0, 1088, 480, 1088, 480]]);
        assert.deepStrictEqual(pixels().map((m) => m.bytes), [1088 * 480 * 4]);
        const next = { w: p.w, h: p.h, data: Buffer.from(p.data) }; [[100, 50], [139, 69]].forEach((q) => { next.data[(q[1] * 1088 + q[0]) * 4] ^= 255; });
        c.replace(next); await wait(80); c.replace({ w: p.w, h: p.h, data: Buffer.from(next.data) }); await wait(80);         // only the part that differs, once
        assert.deepStrictEqual(pixels().map((m) => m.bytes), [1088 * 480 * 4, 40 * 20 * 4]); assert.strictEqual(layers().length, 1);
        c.stop(); await wait(50);
        await new Promise((ok) => srv.close(ok));
    },
    'addresses: the uplink names the servers; the car network stays closed to a web page': async () => {
        const N = require(path.join(A, 'net')), w = require(path.join(A, 'web')), f = path.join(tmp, 'lease.json');
        fs.writeFileSync(f, JSON.stringify({ dns: ['192.168.8.1', 'x', '1.1.1.1'] }));
        assert.deepStrictEqual([N.servers(f), N.servers(path.join(tmp, 'none'))], [['192.168.8.1', '1.1.1.1'], []]);
        assert.deepStrictEqual(await new Promise((ok) => N.lookup('10.1.2.3', { all: true }, (e, v) => ok(v))), [{ address: '10.1.2.3', family: 4 }]);
        assert.deepStrictEqual(['127.0.0.1', '10.0.0.1', '172.20.1.1', '192.168.1.1', '160.48.199.99', '169.254.1.1', '::1', '8.8.8.8', '172.32.0.1'].map(w.isPrivate), [true, true, true, true, true, true, true, false, false]);
        const tcp = path.join(tmp, 'tcp'), was = process.getuid;
        fs.writeFileSync(tcp, '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid\n   0: 0100007F:1F90 0100007F:0050 01 00000000:00000000 00:00000000 00000000 12345 0 1\n');
        process.getuid = () => 12345; assert.deepStrictEqual([w.ownConnection(8080, tcp), w.ownConnection(8081, tcp)], [true, false]);
        process.getuid = () => 1; assert.strictEqual(w.ownConnection(8080, tcp), false); process.getuid = was;

        const srv = http.createServer((q, r) => r.end('hi ' + q.url)); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
        const port = srv.address().port, proxy = await w.startProxy('home.test', (h, o, cb) => cb(null, '127.0.0.1', 4));
        const get = (u) => new Promise((ok, no) => http.get({ host: '127.0.0.1', port: proxy.port, path: u }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => ok(r.statusCode + ' ' + b)); }).on('error', no));
        const tunnel = (h) => new Promise((ok, no) => http.request({ host: '127.0.0.1', port: proxy.port, method: 'CONNECT', path: h + ':' + port }).on('connect', (r, s) => { s.destroy(); ok(r.statusCode); }).on('error', no).end());
        assert.deepStrictEqual([await get('http://home.test:' + port + '/a'), await get('http://car.test:' + port + '/a'), await tunnel('home.test'), await tunnel('car.test')], ['200 hi /a', '502 ', 200, 502]);
        proxy.close(); await new Promise((ok) => srv.close(ok));
    },
    'web page: drawn, changing, touched, closed (needs Chrome on this PC)': async () => {
        const w = require(path.join(A, 'web'));
        if (!w.findEngine()) { console.log('     skipped: no Chrome or Chromium here'); return; }
        await fails(new w.Web({ dir: tmp, engine: () => null }).start('http://a.test/'), /install Beem-Net/);
        await fails(new w.Web({ dir: tmp }).start('ftp://a.test/'), /start with http/);
        const html = '<body style="margin:0;background:#f00"><script>let n=0,on=0;ontouchstart=()=>{on=1};setInterval(()=>{n++;document.title=n;document.body.style.background=on?"#00f":n%2?"#f00":"#e00"},100)</script>';
        const srv = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(html); }); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
        const web = new w.Web({ dir: tmp, sharp: false }), seen = [], wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
        const loop = setInterval(() => { const p = web.picture(); if (p) seen.push([p.w, p.h, p.data[4 * 5000], p.data[4 * 5000 + 2]]); }, 20);
        try {
            await web.start('http://127.0.0.1:' + srv.address().port + '/'); await wait(1500);
            const n = seen.length, last = seen[n - 1];
            assert(n >= 4, 'only ' + n + ' pictures'); assert.deepStrictEqual(last.slice(0, 2), [w.W, w.H]); assert(last[2] > 200 && last[3] < 40, String(last));
            web.touch(1, 500, 100); web.touch(3); await wait(700);
            const now = seen[seen.length - 1]; assert(now[2] < 40 && now[3] > 200, 'not touched: ' + now);
            assert.strictEqual(web.stats().state, 'live');
            web.setSharp(true); await wait(1200);
            const big = seen[seen.length - 1]; assert(big[0] === 1722 && Math.abs(big[1] - 437) <= 1, 'sharp: ' + big);
        } finally { clearInterval(loop); web.stop('off'); }
        await web.closed; assert.strictEqual(web.child, null);
        for (let i = 0; i < 20 && fs.existsSync(path.join(tmp, 'chromium')); i++) await wait(100);
        await new Promise((ok) => srv.close(ok));
    },
    'web page: a wide picture in two parts': () => {
        const w = require(path.join(A, 'web')), W = 1722, H = 3, data = new Uint8ClampedArray(W * H * 4);
        for (let i = 0; i < W * H; i++) { data[i * 4] = i % W & 255; data[i * 4 + 1] = i % W >> 8; data[i * 4 + 2] = i / W | 0; }
        const p = w.tiles({ w: W, h: H, data }), at = (q, x, y) => Array.from(q.data.slice((y * q.w + x) * 4, (y * q.w + x) * 4 + 3));
        assert.deepStrictEqual(p.map((q) => [q.x, q.w, q.h, q.data.length]), [[0, 861, 3, 10332], [861, 861, 3, 10332]]);
        assert.deepStrictEqual([at(p[0], 860, 2), at(p[1], 0, 0), at(p[1], 860, 2)], [[92, 3, 2], [93, 3, 0], [185, 6, 2]]);
        assert.notStrictEqual(w.tiles({ w: W, h: H, data })[0].data, p[0].data);
        assert.strictEqual(w.tiles({ w: 1024, h: H, data }).length, 1);
    },
    'phone: only with the key, a picture arrives, errors, closed after stop': async () => {
        const { Phone, networks, PAGE } = require(path.join(A, 'phone')), got = [], lan = (a) => [{ family: 'IPv4', address: a }];
        const p = new Phone({ port: 0, onPicture: (b) => { if (b.length < 9) throw new Error('not a JPEG'); got.push(b); } });
        const ask = (u, method, body) => new Promise((ok) => { const m = /:(\d+)(.*)$/.exec(u); const q = http.request({ host: '127.0.0.1', port: m[1], path: m[2], method: method || 'GET' }, (r) => { let t = ''; r.on('data', (d) => { t += d; }); r.on('end', () => ok([r.statusCode, t])); }); q.on('error', (e) => ok([e.code])); q.end(body); });
        assert(await p.start('127.0.0.1')); const url = p.url, base = url.slice(0, url.lastIndexOf('/') + 1);
        assert(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}$/.test(url));
        assert.deepStrictEqual(await ask(url), [200, PAGE]);
        for (const bad of ['', 'x', 'f'.repeat(32), url.slice(-32) + '?a']) { assert.strictEqual((await ask(base + bad))[0], 404); assert.strictEqual((await ask(base + bad, 'POST', Buffer.alloc(99)))[0], 404); }
        assert.deepStrictEqual([await ask(url, 'POST', Buffer.alloc(300000, 7)), got.length, got[0].length], [[200, 'ok'], 1, 300000]);
        assert.deepStrictEqual([await ask(url, 'POST', 'x'), (await ask(url, 'PUT', 'x'))[0]], [[400, 'not a JPEG'], 405]);
        const big = (await ask(url, 'POST', Buffer.alloc(3 * 1048576)))[0]; assert(big === 413 || /ECONN|EPIPE/.test(big), String(big)); assert.strictEqual(got.length, 1);
        assert(await p.start('127.0.0.1')); assert.strictEqual(p.url.slice(-32), url.slice(-32));          // the same key: the phone's page goes on working
        const last = p.url; p.stop(); assert.deepStrictEqual([p.on, p.url, (await ask(last))[0]], [false, null, 'ECONNREFUSED']);
        const dir = path.join(tmp, 'uplink') + path.sep, put = (n, o) => fs.writeFileSync(dir + n, JSON.stringify(o)); fs.mkdirSync(dir);
        put('lease.json', { interface: 'wlan1', ip: '172.20.10.3', router: '172.20.10.1' }); put('status.json', { device: { kind: 'wifi' } });
        const both = { wlan_bridge: lan('192.168.10.1'), eth0: lan('160.48.199.99') };
        assert.deepStrictEqual(networks({ dir, interfaces: both }).map((n) => n.ip), ['172.20.10.3', '192.168.10.1']);
        put('status.json', { device: { kind: 'usb' } }); assert.deepStrictEqual(networks({ dir, interfaces: both }).map((n) => n.ip), ['192.168.10.1']);
        const script = /<script>([^]*)<\/script>/.exec(PAGE)[1]; new (require('vm').Script)(script);
    },
    'market: prices, history, errors, stop': async () => {
        const { Market, LIST, money } = require(path.join(A, 'market')), asked = [], wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
        assert.deepStrictEqual([money(1234567.891, 2), money(999, 0), money(0.5, 4)], ['1,234,567.89', '999', '0.5000']);
        let price = 100, bad = null;
        const m = new Market({ ask: async (url) => {
            asked.push(url); if (bad) return bad;
            const pairs = /pair=([^&]+)/.exec(url)[1].split(','), result = {}, t = Math.floor(Date.now() / 1000);
            pairs.forEach((p) => { result[p] = /OHLC/.test(url) ? [[t - 7200, '1', '1', '1', '90', '1', '1', 1], [t - 3600, '1', '1', '1', '95', '1', '1', 1]] : { a: [String(price + 0.5)], b: [String(price - 0.5)], c: ['7', '1'], o: '80' }; });
            return { status: 200, json: { error: [], result } };
        } });
        m.start(); await wait(1000);
        assert(asked.every((u) => (/AAPLx/.test(u)) === /asset_class=tokenized_asset/.test(u)));
        assert.deepStrictEqual(LIST.map((x, i) => m.price(i) && Math.round(m.price(i).change)), LIST.map(() => 25));
        assert.deepStrictEqual(m.points().map((p) => [Math.round(p[0]), p[1]]), [[-2, 90], [-1, 95], [0, 100]]);
        assert(asked.filter((u) => /Ticker/.test(u)).length >= 2 && asked.filter((u) => /Ticker/.test(u)).length <= 4);      // both groups, once a second
        price = 99; await m._prices(); assert.strictEqual(m.price(0).moved, -1);
        bad = { status: 200, json: { error: ['EGeneral:Too many requests'] } }; m.select(4); await wait(700);
        assert.strictEqual(m.error, 'EGeneral:Too many requests'); assert.strictEqual(m.points(), null); assert.strictEqual(m.price(0).last, 99);
        m.stop(); const n = asked.length; await wait(700); assert.strictEqual(asked.length, n);
    },
    'wheel and buttons': () => {
        const i = new Inputs();
        i.wheel({ menu: false, steps: 0, press: false }); i.wheel({ menu: true, steps: -1, press: false });
        i.pushButtons({ frontOperationButton1: 0 }); i.pushButtons({ frontOperationButton1: 1 });
        assert.deepStrictEqual(Object.keys(i.seen).sort(), ['buttons', 'roller', 'wheelMenu']);
    },
};
(async () => {
    let bad = 0;
    for (const n of Object.keys(tests)) {
        try { await tests[n](); console.log('ok   ' + n); } catch (e) { bad++; console.log('FAIL ' + n + '\n     ' + (e && e.stack)); }
    }
    const rm = (d) => { fs.readdirSync(d).forEach((n) => { const f = path.join(d, n); fs.lstatSync(f).isDirectory() ? rm(f) : fs.unlinkSync(f); }); fs.rmdirSync(d); };
    rm(tmp);
    console.log(process.version + ': ' + (Object.keys(tests).length - bad) + ' passed, ' + bad + ' failed');
    process.exit(bad ? 1 : 0);
})();
