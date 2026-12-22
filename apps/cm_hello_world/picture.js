'use strict';
/** picture.js - a PNG from the web as pixels. The head unit's Node has no image library, so it is decoded here. */
const https = require('https');
const zlib = require('zlib');
const { URL } = require('url');      // (no global in Node 8)
const { lookup } = require('./net');

const PICTURE = 'https://raw.githubusercontent.com/cmarian5/car/main/web/picture.png';
const MAX_SIDE = 1024, MAX_BYTES = 4 * 1048576;     // the renderer takes at most 1024 px a side
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function download(url, get) {
    return new Promise((resolve, reject) => {
        const u = new URL(url);
        let timer = null;
        const end = (e, v) => { clearTimeout(timer); if (e) reject(e); else resolve(v); };
        const req = (get || https.get)({ hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, lookup }, (res) => {
            if (res.statusCode !== 200) { res.resume(); end(new Error('answer ' + res.statusCode)); return; }
            const parts = [];
            let size = 0;
            res.on('data', (c) => { size += c.length; if (size > MAX_BYTES) { req.abort(); end(new Error('file over 4 MB')); } else parts.push(c); });
            res.on('error', end);
            res.on('aborted', () => end(new Error('connection lost')));
            res.on('end', () => end(null, Buffer.concat(parts)));
        });
        timer = setTimeout(() => { req.abort(); end(new Error('no answer in 15 s')); }, 15000);
        req.on('error', end);
    });
}

/** Inflates to exactly `size` bytes; stops as soon as there are more, so a bad file cannot fill the memory. */
function inflate(z, size) {
    return new Promise((resolve, reject) => {
        const s = zlib.createInflate(), parts = [];
        let n = 0, done = false;
        const end = (e, v) => { if (done) return; done = true; if (e) { s.pause(); reject(e); } else resolve(v); };   // (close() in here crashes Node 8)
        s.on('data', (c) => { n += c.length; if (n > size) end(new Error('damaged PNG')); else if (!done) parts.push(c); });
        s.on('error', () => end(new Error('damaged PNG')));
        s.on('end', () => (n === size ? end(null, Buffer.concat(parts)) : end(new Error('damaged PNG'))));
        s.end(z);
    });
}

/** PNG file -> { w, h, data }: RGBA over black, rows top-down. 8 bits a channel, not interlaced. */
async function decode(buf) {
    if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) throw new Error('this is a JPEG, a PNG is needed');
    if (buf.length < 45 || buf.toString('latin1', 1, 4) !== 'PNG' || buf.toString('latin1', 12, 16) !== 'IHDR') throw new Error('not a PNG file');
    const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20), type = buf[25], ch = CHANNELS[type];
    if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) throw new Error(w + ' x ' + h + ' pixels, at most ' + MAX_SIDE + ' a side');
    if (buf[24] !== 8 || !ch || buf[28]) throw new Error('PNG type not supported (8 bit, not interlaced)');
    const idat = [];
    let plte = null, trns = null;
    for (let o = 8; o + 12 <= buf.length;) {
        const len = buf.readUInt32BE(o), name = buf.toString('latin1', o + 4, o + 8), body = buf.slice(o + 8, o + 8 + len);
        if (body.length !== len) throw new Error('damaged PNG');
        if (name === 'IDAT') idat.push(body); else if (name === 'PLTE') plte = body; else if (name === 'tRNS') trns = body;
        o += len + 12;
    }
    if (type === 3 && !plte) throw new Error('damaged PNG');
    const row = w * ch, raw = await inflate(Buffer.concat(idat), h * (row + 1)), data = Buffer.alloc(w * h * 4);
    let prev = Buffer.alloc(row);
    for (let y = 0, d = 0; y < h; y++) {
        const at = y * (row + 1), f = raw[at], cur = raw.slice(at + 1, at + 1 + row);
        if (f > 4) throw new Error('damaged PNG');
        for (let i = 0; f && i < row; i++) {
            const a = i >= ch ? cur[i - ch] : 0, b = prev[i];
            let add = f === 1 ? a : f === 2 ? b : (a + b) >> 1;
            if (f === 4) {
                const c = i >= ch ? prev[i - ch] : 0, pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
                add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
            }
            cur[i] += add;
        }
        for (let x = 0; x < w; x++, d += 4) {
            const i = x * ch;
            let r = cur[i], g = r, b = r, a = 255;
            if (type === 3) { a = trns && r < trns.length ? trns[r] : 255; b = plte[r * 3 + 2]; g = plte[r * 3 + 1]; r = plte[r * 3]; }
            else if (ch > 2) { g = cur[i + 1]; b = cur[i + 2]; if (ch === 4) a = cur[i + 3]; }
            else if (ch === 2) a = cur[i + 1];
            data[d] = r * a / 255; data[d + 1] = g * a / 255; data[d + 2] = b * a / 255; data[d + 3] = 255;
        }
        prev = cur;
    }
    return { w, h, data };
}

async function load(url, get) {
    const t0 = Date.now(), file = await download(url || PICTURE, get), t1 = Date.now(), p = await decode(file);
    return Object.assign(p, { kb: Math.ceil(file.length / 1024), loadMs: t1 - t0, decodeMs: Date.now() - t1 });
}

module.exports = { PICTURE, load, decode, download };
