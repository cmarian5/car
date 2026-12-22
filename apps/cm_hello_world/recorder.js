'use strict';
/**
 * recorder.js - keeps the car's live values, once a second, in a CSV file in the app's own folder.
 * Rows are written ten at a time (less wear on the storage). A full file replaces the older one, so at most two exist.
 */
const fs = require('fs');
const path = require('path');

const FIELDS = ['speed', 'rpm', 'coolant', 'oil', 'gear'];
const HEADER = 'time,' + FIELDS.join(',') + '\n';
const num = (v) => typeof v === 'number' && isFinite(v);

class Recorder {
    constructor(dir, opts) {
        const o = opts || {};
        this.file = path.join(dir, 'live-data.csv');
        this.old = path.join(dir, 'live-data-old.csv');
        this.max = o.maxBytes || 1048576; this.batch = o.batch || 10;
        this.rows = []; this.recent = []; this.count = 0; this.top = {}; this.error = null;
    }
    /** One sample. Demo values and a car that is switched off are not recorded. Returns true when it was. */
    add(d, now) {
        if (!d || d.demo || !(d.rpm > 0 || d.speed > 0)) { this.flush(); return false; }
        this.rows.push(new Date(now).toISOString() + ',' + FIELDS.map((f) => (num(d[f]) ? Math.round(d[f] * 10) / 10 : '')).join(','));
        this.recent.push({ t: now, speed: d.speed, rpm: d.rpm });
        while (this.recent.length > 300) this.recent.shift();
        this.count++;
        FIELDS.forEach((f) => { if (num(d[f])) this.top[f] = Math.max(this.top[f] === undefined ? -Infinity : this.top[f], d[f]); });
        if (this.rows.length >= this.batch) this.flush();
        return true;
    }
    size(f) { try { return fs.statSync(f || this.file).size; } catch (e) { return 0; } }
    bytes() { return this.size() + this.size(this.old); }
    flush() {
        if (!this.rows.length) return;
        const text = this.rows.join('\n') + '\n';
        this.rows = [];
        try {
            if (this.size() + text.length > this.max) fs.renameSync(this.file, this.old);
            fs.appendFileSync(this.file, (this.size() ? '' : HEADER) + text);
            this.error = null;
        } catch (e) { this.error = e.message; }
    }
    clear() {
        this.rows = []; this.recent = []; this.count = 0; this.top = {};
        [this.file, this.old].forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* none */ } });
    }
}
module.exports = Recorder;
