'use strict';
/**
 * tracker.js - refills from the car's own tank level, and what the pumps said against it.
 *
 * The car gives the level in whole litres. A refill: the level is REFILL_L or more above the last one known and steady,
 * while the car stands (usually as it wakes up again, being switched off at the pump). Filling on at the same stop
 * adds to the same refill. Driven off before the level was steady: the first minute of driving counts, from DROVE_L
 * more (on the road the level moves about). The level before is each time the last steady one, kept over a restart.
 *
 *   t.feed({ tank, odo, speed }, now)     once a second; t.changed is true when there is something to save
 *   t.level, t.refills [{ id, at, km, before, after, litres, pump, station }], t.history [{ t, l }]
 */
const REFILL_L = 3, DROVE_L = 5, STEADY_MS = 20000, GAP_MS = 120000, DRIVE_MS = 60000, MOVING_KMH = 3;
const MAX_REFILLS = 200, MAX_HISTORY = 500;
const num = (x) => typeof x === 'number' && isFinite(x);
const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

class Tracker {
    constructor(saved) {
        const o = saved || {};
        this.level = num(o.level) ? o.level : null;
        this.refills = Array.isArray(o.refills) ? o.refills.slice(-MAX_REFILLS) : [];
        this.history = Array.isArray(o.history) ? o.history.slice(-MAX_HISTORY) : [];
        this.now = null; this.odo = null; this.samples = []; this.last = null; this.open = null; this.drove = 0; this.changed = false;
    }
    toJSON() { return { level: this.level, refills: this.refills, history: this.history }; }

    feed(v, now) {
        if (num(v.odo) && v.odo > 0) this.odo = Math.round(v.odo);
        if (!num(v.tank) || v.tank <= 0 || v.tank >= 255) return;
        if (this.last === null || now - this.last > GAP_MS || now < this.last) { this.samples = []; this.open = null; this.drove = 0; this.fresh = true; }
        const moving = num(v.speed) && v.speed > MOVING_KMH;
        this.drove = moving ? this.drove + Math.min(5000, now - this.last) : 0;
        this.last = now; this.now = v.tank;
        this.samples.push({ t: now, l: v.tank });
        while (now - this.samples[0].t > DRIVE_MS) this.samples.shift();
        if (this.drove > 30000) this.open = null;

        const late = this.samples.filter((s) => now - s.t <= STEADY_MS).map((s) => s.l);
        const steady = now - this.samples[0].t >= STEADY_MS && Math.max.apply(null, late) - Math.min.apply(null, late) <= 1;
        if (steady) {
            const l = median(late);
            if (this.level === null) this._set(l, now);
            else if (this.open && l > this.open.after) { this.open.after = l; this.open.litres = l - this.open.before; this.open.at = now; this._set(l, now); }
            else if (!this.open && l - this.level >= REFILL_L && !moving) this._refill(l, now);
            else if (!moving && l < this.level) this._set(l, now);
        }
        // on the road the fuel moves about: the middle of a minute's readings
        if (this.drove >= DRIVE_MS) {
            const l = median(this.samples.map((s) => s.l));
            if (this.fresh && this.level !== null && l - this.level >= DROVE_L) this._refill(l, now); else if (l !== this.level) this._set(l, now);
            this.fresh = false;
        }
    }
    _refill(l, now) {
        const id = this.refills.reduce((m, r) => Math.max(m, r.id), 0) + 1;
        this.open = { id, at: now, km: this.odo, before: this.level, after: l, litres: l - this.level, pump: null, station: null };
        this.refills.push(this.open);
        if (this.refills.length > MAX_REFILLS) this.refills.shift();
        this._set(l, now);
    }
    _set(l, now) {
        this.level = l; this.changed = true;
        const h = this.history[this.history.length - 1];
        if (!h || h.l !== l) this.history.push({ t: now, l });
        if (this.history.length > MAX_HISTORY) this.history.shift();
    }

    remove(id) { this.refills = this.refills.filter((r) => r.id !== id); if (this.open && this.open.id === id) this.open = null; this.changed = true; }
    /** The litres on the pump, changed by d; the first press starts from what the car measured. */
    pump(r, d) { r.pump = Math.max(0.1, Math.round(((r.pump === null ? r.litres : r.pump) + d) * 10) / 10); this.changed = true; }
    station(r, name) { r.station = name; this.changed = true; }
}

/** The car's figure can be this far off by its whole litres alone: half a litre before and half after. */
const ROUNDING_L = 1;
/** One refill against its pump: null without the pump's litres. */
function compare(r) {
    if (!r || r.pump === null) return null;
    const diff = r.litres - r.pump;
    return { diff, ok: Math.abs(diff) <= ROUNDING_L + 1e-9 };
}
/**
 * Stations side by side: { name, n, pump, car, percent, margin } (car against pump, %). margin is what whole litres can
 * do to the sum (two standard deviations); it shrinks with more litres. The gauge's own error is the same at each
 * station, so the difference between stations says more than one station's figure.
 */
function stations(refills) {
    const by = new Map();
    refills.filter((r) => r.pump !== null).forEach((r) => {
        const k = r.station || 'Not named', s = by.get(k) || { name: k, n: 0, pump: 0, car: 0 };
        s.n++; s.pump += r.pump; s.car += r.litres; by.set(k, s);
    });
    return Array.from(by.values()).map((s) => Object.assign(s, { percent: (s.car / s.pump - 1) * 100, margin: 0.82 * Math.sqrt(s.n) / s.pump * 100 })).sort((a, b) => b.pump - a.pump);
}
module.exports = { Tracker, compare, stations, REFILL_L };
