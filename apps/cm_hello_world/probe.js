'use strict';
/** probe.js - what this unit lets the app use. Looks only: opens no microphone and records nothing. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { URL } = require('url');      // (no global in Node 8)
const { lookup } = require('./net');

const CATALOG = '/etc/oap/someip/someip-interfaces.json';
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } };

/** Recording devices: [{ dev, name, open }]; open = this app may read it. list null: no sound system visible. */
function microphones(root) {
    const base = root || '/', text = read(path.join(base, 'proc/asound/pcm'));
    const tool = ['/usr/bin/arecord', '/bin/arecord'].some((f) => fs.existsSync(path.join(base, f)));
    if (text === null) return { list: null, tool };
    const list = text.split('\n').map((l) => {
        const m = /^(\d+)-(\d+):\s*(.*)$/.exec(l);
        if (!m || !/capture\s+\d+/.test(m[3])) return null;
        const dev = 'pcmC' + Number(m[1]) + 'D' + Number(m[2]) + 'c';
        let open = false;
        try { fs.accessSync(path.join(base, 'dev/snd', dev), fs.constants.R_OK); open = true; } catch (e) { /* not for this app */ }
        return { dev, name: m[3].split(':')[0].trim(), open };
    }).filter(Boolean);
    return { list, tool };
}

/**
 * What each recording device does now, from the sound system's own status files: [{ dev, name, active, format, access }].
 * active: a program has it open; format as set by that program; access: the device file's owner, group and mode.
 */
function inputs(root) {
    const base = root || '/';
    return (microphones(root).list || []).map((d) => {
        const m = /C(\d+)D(\d+)c/.exec(d.dev), dir = path.join(base, 'proc/asound/card' + m[1], 'pcm' + m[2] + 'c');
        let subs = [], access = '?';
        try { subs = fs.readdirSync(dir).filter((n) => /^sub\d+$/.test(n)).sort(); } catch (e) { /* not visible */ }
        try { const s = fs.statSync(path.join(base, 'dev/snd', d.dev)); access = s.uid + ':' + s.gid + ' ' + (s.mode & 0o777).toString(8); } catch (e) { /* not visible */ }
        const texts = subs.map((s) => ({ status: read(path.join(dir, s, 'status')), hw: read(path.join(dir, s, 'hw_params')) })), known = texts.filter((t) => t.status !== null);
        const used = known.find((t) => !/^closed/.test(t.status)), get = (k) => { const r = new RegExp('^' + k + ':\\s*(\\S+)', 'm').exec((used && used.hw) || ''); return r ? r[1] : '?'; };
        return { dev: d.dev, name: d.name, access, active: known.length ? !!used : null, format: used ? get('format') + ' ' + get('channels') + ' ch ' + get('rate') + ' Hz' : null };
    });
}

/** What a small recording service could use on this unit. */
function soundTools(root) {
    const base = root || '/', has = (f) => fs.existsSync(path.join(base, f));
    return { alsa: ['usr/lib/libasound.so.2', 'usr/lib64/libasound.so.2', 'lib/libasound.so.2', 'usr/lib/x86_64-linux-gnu/libasound.so.2'].some(has), python: has('var/opt/mgu-python/current') };
}

/** The unit's audio, media player and speech interfaces with their methods; saved to `out` in full. */
function interfaces(out, file) {
    const text = read(file || CATALOG);
    if (text === null) throw new Error('the catalog is not readable for apps');
    const all = JSON.parse(text).interfaces || {}, found = {};
    Object.keys(all).filter((n) => /mediaplayer|audio|speech|voice|microphone|\.am\./i.test(n)).sort().forEach((n) => { found[n] = all[n]; });
    if (out) fs.writeFileSync(out, JSON.stringify(found, null, 1));
    return { total: Object.keys(all).length, names: Object.keys(found) };
}

/**
 * The unit's interfaces that may know where the car is, with the fields, methods and events that name a position;
 * saved to `out` in full. Reads names only, never a position.
 */
const PLACE = /gnss|gps|navigation|geoposition|geolocation|(vehicle|car|current|map)_?(position|location)|positioning/i;
const PLACE_MEMBER = /gnss|gps|latitude|coordinate|geo_?(pos|loc)|(vehicle|car|own|matched)_?(position|location)/i;
function places(out, file) {
    const text = read(file || CATALOG);
    if (text === null) throw new Error('the catalog is not readable for apps');
    const all = JSON.parse(text).interfaces || {}, found = {}, list = [];
    Object.keys(all).sort().forEach((n) => {
        const d = all[n] || {}, members = [].concat.apply([], ['fields', 'methods', 'events'].map((k) => (Array.isArray(d[k]) ? d[k].map((m) => String(m && m.name)) : Object.keys(d[k] || {})))).filter((m) => PLACE_MEMBER.test(m));
        if (!members.length && !PLACE.test(n)) return;
        found[n] = d; list.push({ name: n, members });
    });
    if (out) fs.writeFileSync(out, JSON.stringify(found, null, 1));
    list.sort((a, b) => (b.members.length > 0) - (a.members.length > 0) || (a.name < b.name ? -1 : 1));
    return { total: Object.keys(all).length, list };
}

function storage(dir) {
    const f = path.join(dir, 'storage-test.txt'), want = 'test ' + Date.now();
    try {
        fs.writeFileSync(f, want);
        if (fs.readFileSync(f, 'utf8') !== want) throw new Error('read back something else');
    } finally { try { fs.unlinkSync(f); } catch (e) { /* not written */ } }
}

/** One small download from this app's own public repository. Resolves with the time it took, ms. */
function internet(get) {
    return new Promise((resolve, reject) => {
        const t0 = Date.now();
        const req = (get || https.get)({ hostname: 'raw.githubusercontent.com', path: '/cmarian5/car/main/mgu-repo.json', lookup }, (res) => {
            res.resume();
            if (res.statusCode === 200) resolve(Date.now() - t0); else reject(new Error('answer ' + res.statusCode));
        });
        const timer = setTimeout(() => req.destroy ? req.destroy(new Error('no answer in 8 s')) : req.abort(), 8000);
        req.on('error', (e) => { clearTimeout(timer); reject(e); });
        req.on('close', () => clearTimeout(timer));
    });
}

/** One JSON request over https: { status, json, ms }. body (an object) makes it a POST. */
function api(url, body, request, agent) {
    return new Promise((resolve, reject) => {
        const u = new URL(url), data = body ? Buffer.from(JSON.stringify(body)) : null, t0 = Date.now();
        const headers = data ? { Accept: 'application/json', 'Content-Type': 'application/json', 'Content-Length': data.length } : { Accept: 'application/json' };
        let timer = null;
        const end = (e, v) => { clearTimeout(timer); if (e) reject(e); else resolve(v); };
        const req = (request || https.request)({ hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method: data ? 'POST' : 'GET', headers, lookup, agent }, (res) => {
            const parts = [];
            let size = 0;
            res.on('data', (c) => { size += c.length; if (size > 65536) { req.abort(); end(new Error('answer too large')); } else parts.push(c); });
            res.on('error', end);
            res.on('aborted', () => end(new Error('connection lost')));
            res.on('end', () => {
                let json;
                try { json = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch (e) { end(new Error('answer ' + res.statusCode + ' is not JSON')); return; }
                end(null, { status: res.statusCode, json, ms: Date.now() - t0 });
            });
        });
        timer = setTimeout(() => { req.abort(); end(new Error('no answer in 8 s')); }, 8000);
        req.on('error', end);
        req.end(data || undefined);
    });
}

/** GET and POST against a public echo service: a fixed message goes out and has to come back. No car data. */
const ECHO = 'https://postman-echo.com';
async function apiGet(call) {
    const r = await (call || api)(ECHO + '/get?test=hello');
    if (r.status !== 200 || !r.json.args || r.json.args.test !== 'hello') throw new Error('wrong answer, status ' + r.status);
    return r.ms;
}
async function apiPost(call) {
    const r = await (call || api)(ECHO + '/post', { message: 'hello' });
    if (r.status !== 200 || !r.json.json || r.json.json.message !== 'hello') throw new Error('wrong answer, status ' + r.status);
    return r.ms;
}

function system() {
    const mb = (b) => Math.round(b / 1048576);
    return {
        node: process.version, user: process.getuid ? process.getuid() : null, groups: process.getgroups ? process.getgroups() : [],
        app: mb(process.memoryUsage().rss), free: mb(os.freemem()), total: mb(os.totalmem()), cpus: os.cpus().length,
    };
}

module.exports = { microphones, inputs, soundTools, interfaces, places, storage, internet, api, apiGet, apiPost, system };
