'use strict';
/**
 * jpeg.js - baseline JPEG -> opaque RGBA, for camera pictures (the head unit's Node has no image library).
 * 8 bit, grey or YCbCr, any sampling, restart markers. Not progressive. Buffers are kept between frames of one size.
 */
const ZZ = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56,
    57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const AAN = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.541196100, 0.275899379];
const CLAMP = new Uint8Array(4096);                  // [(v + 1024) & 4095], v from -2048 to 2047
for (let i = 0; i < 4096; i++) CLAMP[i] = i >= 3072 ? 0 : Math.max(0, Math.min(255, i - 1024));
const RV = new Int16Array(256), GU = new Int32Array(256), GV = new Int32Array(256), BU = new Int16Array(256);
for (let i = 0; i < 256; i++) {
    const c = i - 128;
    RV[i] = Math.round(1.402 * c); BU[i] = Math.round(1.772 * c); GU[i] = Math.round(-0.344136 * 65536 * c); GV[i] = Math.round(-0.714136 * 65536 * c) + 32768;
}
const bad = (why) => new Error('JPEG: ' + (why || 'damaged'));

/** Codes up to 9 bits in one look (length << 8 | value), longer ones by their limits. */
function huffman(counts, values) {
    const fast = new Uint16Array(512), max = new Int32Array(18), delta = new Int32Array(17);
    let code = 0, k = 0;
    for (let len = 1; len <= 16; len++) {
        delta[len] = k - code;
        for (let i = 0; i < counts[len - 1]; i++, code++, k++) {
            if (len <= 9) { const from = code << (9 - len), n = 1 << (9 - len); for (let j = 0; j < n; j++) fast[from + j] = (len << 8) | values[k]; }
        }
        if (code > (1 << len)) throw bad();
        max[len] = code - 1;
        code <<= 1;
    }
    return { fast, max, delta, values };
}

class Jpeg {
    constructor() { this.key = ''; this.next = 0; this.out = []; this.block = new Float32Array(64); }

    /** { w, h, data }: data is one of two buffers used in turn, so the picture before this one stays whole. */
    decode(buf, maxSide) {
        if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw bad('not a JPEG');
        const quant = [], dc = [], ac = [];
        let frame = null, restart = 0, p = 2;
        for (;;) {
            while (p < buf.length && buf[p] !== 0xff) p++;
            while (p < buf.length && buf[p] === 0xff) p++;
            const m = buf[p++];
            if (p + 2 > buf.length || m === 0xd9) throw bad();
            if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) continue;
            const len = buf.readUInt16BE(p), s = buf.slice(p + 2, p + len);
            if (len < 2 || s.length !== len - 2) throw bad();
            p += len;
            if (m === 0xdb) {
                for (let o = 0; o < s.length;) {
                    const wide = s[o] >> 4, q = new Float32Array(64), id = s[o++] & 15;
                    if (o + (wide ? 128 : 64) > s.length) throw bad();
                    for (let i = 0; i < 64; i++) { const z = ZZ[i]; q[z] = (wide ? s.readUInt16BE(o + i * 2) : s[o + i]) * AAN[z >> 3] * AAN[z & 7] / 8; }
                    quant[id] = q; o += wide ? 128 : 64;
                }
            } else if (m === 0xc4) {
                for (let o = 0; o + 17 <= s.length;) {
                    const c = s[o], counts = s.slice(o + 1, o + 17);
                    let n = 0;
                    for (let i = 0; i < 16; i++) n += counts[i];
                    if (n > 256 || o + 17 + n > s.length) throw bad();
                    (c >> 4 ? ac : dc)[c & 15] = huffman(counts, Buffer.from(s.slice(o + 17, o + 17 + n)));
                    o += 17 + n;
                }
            } else if (m === 0xdd) restart = s.readUInt16BE(0);
            else if (m === 0xc0 || m === 0xc1) frame = this._frame(s, maxSide || 1024);
            else if (m > 0xc1 && m < 0xd0 && m !== 0xc8 && m !== 0xcc) throw bad(m === 0xc2 ? 'progressive is not supported' : 'type not supported');
            else if (m === 0xda) {
                if (!frame) throw bad();
                if (s[0] !== frame.comps.length || s.length < 1 + s[0] * 2) throw bad('type not supported');
                frame.comps.forEach((c, i) => {
                    if (s[1 + i * 2] !== c.id) throw bad();
                    c.dc = dc[s[2 + i * 2] >> 4]; c.ac = ac[s[2 + i * 2] & 15]; c.q = quant[c.tq]; c.pred = 0;
                    if (!c.dc || !c.ac || !c.q) throw bad('a table is missing');
                });
                this._scan(buf, p, frame, restart);
                return this._pixels(frame);
            }
        }
    }

    _frame(s, maxSide) {
        const h = s.readUInt16BE(1), w = s.readUInt16BE(3), n = s[5];
        if (s[0] !== 8 || (n !== 1 && n !== 3) || s.length < 6 + n * 3) throw bad('type not supported');
        if (!w || !h || w > maxSide || h > maxSide) throw bad(w + ' x ' + h + ' pixels, at most ' + maxSide + ' a side');
        const key = w + 'x' + h + ':' + s.toString('hex', 5, 6 + n * 3);
        if (this.key === key) return this.frame;
        const comps = [];
        for (let i = 0; i < n; i++) comps.push({ id: s[6 + i * 3], h: s[7 + i * 3] >> 4, v: s[7 + i * 3] & 15, tq: s[8 + i * 3] });
        if (n === 1) comps[0].h = comps[0].v = 1;
        const H = Math.max.apply(null, comps.map((c) => c.h)), V = Math.max.apply(null, comps.map((c) => c.v));
        if (comps.some((c) => !c.h || !c.v || c.h > 4 || c.v > 4)) throw bad();
        const mx = Math.ceil(w / (8 * H)), my = Math.ceil(h / (8 * V));
        comps.forEach((c) => { c.stride = mx * c.h * 8; c.px = new Uint8Array(c.stride * my * c.v * 8); });
        this.key = key; this.out = [Buffer.alloc(w * h * 4, 255), Buffer.alloc(w * h * 4, 255)];
        return (this.frame = { w, h, comps, H, V, mx, my });
    }

    _scan(buf, p, frame, restart) {
        const block = this.block, end = buf.length;
        let bits = 0, n = 0, eob = 0, spare = 0;                      // n valid bits at the low end of `bits`
        const fill = () => {
            while (n <= 16) {
                let b = 0;
                if (p < end) {
                    b = buf[p];
                    if (b === 0xff) { if (buf[p + 1] === 0) p += 2; else { b = 0; spare++; } } else p++;     // a marker: zeros from here
                } else spare++;
                if (spare > 8) throw bad();
                bits = ((bits & 0xffff) << 8) | b; n += 8;
            }
        };
        const symbol = (t) => {
            if (n < 16) fill();
            const f = t.fast[(bits >> (n - 9)) & 511];
            if (f) { n -= f >> 8; return f & 255; }
            for (let len = 10; len <= 16; len++) {
                const c = (bits >> (n - len)) & ((1 << len) - 1);
                if (c <= t.max[len]) { n -= len; return t.values[c + t.delta[len]]; }
            }
            throw bad();
        };
        const value = (len) => {
            if (!len) return 0;
            if (n < len) fill();
            n -= len;
            const v = (bits >> n) & ((1 << len) - 1);
            return v < (1 << (len - 1)) ? v - (1 << len) + 1 : v;
        };
        const comps = frame.comps, total = frame.mx * frame.my;
        for (let mcu = 0; mcu < total; mcu++) {
            if (restart && mcu && mcu % restart === 0) {
                bits = n = spare = 0;
                while (p + 1 < end && !(buf[p] === 0xff && buf[p + 1] >= 0xd0 && buf[p + 1] <= 0xd9)) p++;
                if (p + 1 >= end || buf[p + 1] > 0xd7) throw bad();
                p += 2;
                for (let i = 0; i < comps.length; i++) comps[i].pred = 0;
            }
            const col = mcu % frame.mx, row = (mcu / frame.mx) | 0;
            for (let i = 0; i < comps.length; i++) {
                const c = comps[i], q = c.q;
                for (let v = 0; v < c.v; v++) for (let h = 0; h < c.h; h++) {
                    const size = symbol(c.dc);
                    if (size > 11) throw bad();
                    c.pred += value(size);
                    block.fill(0); block[0] = c.pred * q[0]; eob = 0;
                    for (let k = 1; k < 64; k++) {
                        const rs = symbol(c.ac), r = rs >> 4, s = rs & 15;
                        if (!s) { if (r < 15) break; k += 15; continue; }
                        k += r;
                        if (k > 63) throw bad();
                        const z = ZZ[k]; block[z] = value(s) * q[z]; eob = k;
                    }
                    idct(block, eob, c.px, ((row * c.v + v) * c.stride + col * c.h + h) * 8, c.stride);
                }
            }
        }
    }

    _pixels(frame) {
        const { w, h, comps, H, V } = frame, out = this.out[this.next];
        this.next ^= 1;
        const Y = comps[0];
        if (comps.length === 1) {
            for (let y = 0, d = 0; y < h; y++) for (let x = 0, i = y * Y.stride; x < w; x++, d += 4) out[d] = out[d + 1] = out[d + 2] = Y.px[i++];
            return { w, h, data: out };
        }
        const U = comps[1], W = comps[2], full = Y.h === H && Y.v === V;
        const half = full && U.h * 2 === H && W.h * 2 === H, same = full && U.h === H && W.h === H;
        for (let y = 0, d = 0; y < h; y++) {
            const yi = ((y * Y.v / V) | 0) * Y.stride, ui = ((y * U.v / V) | 0) * U.stride, vi = ((y * W.v / V) | 0) * W.stride;
            for (let x = 0; x < w; x++, d += 4) {
                const l = Y.px[yi + (full ? x : (x * Y.h / H) | 0)] + 1024;
                const u = U.px[ui + (half ? x >> 1 : same ? x : (x * U.h / H) | 0)], v = W.px[vi + (half ? x >> 1 : same ? x : (x * W.h / H) | 0)];
                out[d] = CLAMP[l + RV[v]]; out[d + 1] = CLAMP[l + ((GU[u] + GV[v]) >> 16)]; out[d + 2] = CLAMP[l + BU[u]];
            }
        }
        return { w, h, data: out };
    }
}

/** Inverse DCT (Arai, Agui, Nakajima; the scale factors are in the quantiser tables) of b into 8 x 8 bytes of px. */
function idct(b, eob, px, at, stride) {
    if (!eob) {
        const v = CLAMP[(b[0] + 1152.5) & 4095];
        for (let y = 0; y < 8; y++, at += stride) for (let x = 0; x < 8; x++) px[at + x] = v;
        return;
    }
    for (let pass = 0; pass < 2; pass++) {
        const s = pass ? 1 : 8, step = pass ? 8 : 1;
        for (let i = 0, o = 0; i < 8; i++, o += step) {
            const b0 = b[o], b1 = b[o + s], b2 = b[o + 2 * s], b3 = b[o + 3 * s], b4 = b[o + 4 * s], b5 = b[o + 5 * s], b6 = b[o + 6 * s], b7 = b[o + 7 * s];
            const e0 = b0 + b4, e1 = b0 - b4, e3 = b2 + b6, e2 = (b2 - b6) * 1.414213562 - e3;
            const t0 = e0 + e3, t3 = e0 - e3, t1 = e1 + e2, t2 = e1 - e2;
            const z13 = b5 + b3, z10 = b5 - b3, z11 = b1 + b7, z12 = b1 - b7;
            const t7 = z11 + z13, z5 = (z10 + z12) * 1.847759065;
            const t6 = z5 - z10 * 2.613125930 - t7, t5 = (z11 - z13) * 1.414213562 - t6, t4 = z5 - z12 * 1.082392200 - t5;
            const r = pass ? 1152.5 : 0;                              // 1024 for CLAMP, 128 for the level, 0.5 to round
            if (!pass) {
                b[o] = t0 + t7; b[o + 7 * s] = t0 - t7; b[o + s] = t1 + t6; b[o + 6 * s] = t1 - t6;
                b[o + 2 * s] = t2 + t5; b[o + 5 * s] = t2 - t5; b[o + 3 * s] = t3 + t4; b[o + 4 * s] = t3 - t4;
            } else {
                const a = at + i * stride;
                px[a] = CLAMP[(t0 + t7 + r) & 4095]; px[a + 7] = CLAMP[(t0 - t7 + r) & 4095];
                px[a + 1] = CLAMP[(t1 + t6 + r) & 4095]; px[a + 6] = CLAMP[(t1 - t6 + r) & 4095];
                px[a + 2] = CLAMP[(t2 + t5 + r) & 4095]; px[a + 5] = CLAMP[(t2 - t5 + r) & 4095];
                px[a + 3] = CLAMP[(t3 + t4 + r) & 4095]; px[a + 4] = CLAMP[(t3 - t4 + r) & 4095];
            }
        }
    }
}

module.exports = Jpeg;
