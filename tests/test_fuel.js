'use strict';
// node tests/test_fuel.js   (also on Node 8, the head unit's version)
const assert = require('assert');
const { Tracker, compare, stations } = require('../apps/cm_fuel/tracker');
const run = (t, from, s, f) => { for (let i = 0; i < s; i++) t.feed(typeof f === 'function' ? f(i) : f, from + i * 1000); return from + s * 1000; };
const at = (tank, speed, odo) => ({ tank, speed: speed || 0, odo: odo || 1000 });
const HOUR = 3600000, T = 1e12;
const tests = {
    'refilled with the car off: 5 l seen after it wakes, across a restart of the app': () => {
        let t = new Tracker(); run(t, T, 30, at(12));
        t = new Tracker(JSON.parse(JSON.stringify(t)));
        run(t, T + HOUR, 19, at(17)); assert.strictEqual(t.refills.length, 0);
        run(t, T + HOUR + 19000, 10, at(17));
        assert.deepStrictEqual(t.refills.map((r) => [r.before, r.after, r.litres, r.km, r.pump]), [[12, 17, 5, 1000, null]]);
        assert.strictEqual(t.level, 17);
    },
    'refilled with the ignition on, in two goes: one refill': () => {
        const t = new Tracker(); let n = run(t, T, 30, at(10));
        n = run(t, n, 60, (i) => at(10 + Math.floor(i / 3))); n = run(t, n, 60, at(30)); n = run(t, n, 40, at(33));
        assert.deepStrictEqual(t.refills.map((r) => [r.before, r.after, r.litres]), [[10, 33, 23]]);
        n = run(t, n, 120, at(33, 50)); run(t, n, 60, at(38));     // after a drive: a new one
        assert.strictEqual(t.refills.length, 2);
    },
    'driven off at once: still seen': () => {
        const t = new Tracker({ level: 10 });
        run(t, T, 70, (i) => at(29 + (i * 7) % 5, 50));
        assert.strictEqual(t.refills.length, 1); assert(Math.abs(t.refills[0].litres - 21) <= 1);
    },
    'fuel moving about on the road is no refill': () => {
        const t = new Tracker({ level: 30 });
        run(t, T, 3600, (i) => at(Math.round(30 - i / 600 + 4 * Math.sin(i / 40)), 80));
        assert.strictEqual(t.refills.length, 0); assert(t.level >= 20 && t.level <= 29);
    },
    'one litre up and down, no level, a clock set back': () => {
        const t = new Tracker({ level: 30 });
        let n = run(t, T, 200, (i) => at(30 + (Math.floor(i / 30) % 3)));
        n = run(t, n, 30, { tank: null, speed: 0 }); n = run(t, n, 30, at(255)); run(t, n, 30, at(0)); run(t, T - HOUR, 60, at(31));
        assert.strictEqual(t.refills.length, 0); assert.strictEqual(t.level, 30);
    },
    'pump litres, stations, delete': () => {
        const t = new Tracker({ level: 20, refills: [{ id: 4, litres: 40, before: 5, after: 45, pump: null, station: null }] }), r = t.refills[0];
        assert.strictEqual(compare(r), null);
        t.pump(r, 0.1); t.pump(r, 1); assert.strictEqual(r.pump, 41.1); assert(!compare(r).ok);
        t.pump(r, -0.1); assert(compare(r).ok);
        t.station(r, 'OMV');
        const s = stations([r, { litres: 42, pump: 41, station: 'OMV' }, { litres: 30, pump: 32, station: null }, { litres: 9, pump: null }]);
        assert.deepStrictEqual(s.map((x) => [x.name, x.n, Math.round(x.percent)]), [['OMV', 2, 0], ['Not named', 1, -6]]);
        assert(s[0].margin < s[1].margin);
        t.remove(4); assert.strictEqual(t.refills.length, 0);
    },
    'lists stay limited': () => {
        const t = new Tracker({ level: 10 });
        for (let k = 0; k < 230; k++) { run(t, T + k * 2 * HOUR, 25, at(10)); run(t, T + (k * 2 + 1) * HOUR, 25, at(40)); }
        assert.strictEqual(t.refills.length, 200); assert(t.history.length <= 500); assert.strictEqual(t.refills[199].id, 230);
    },
};
let bad = 0;
Object.keys(tests).forEach((n) => { try { tests[n](); console.log('ok   ' + n); } catch (e) { bad++; console.log('FAIL ' + n + '\n     ' + (e && e.stack)); } });
console.log(process.version + ': ' + (Object.keys(tests).length - bad) + ' passed, ' + bad + ' failed');
process.exit(bad ? 1 : 0);
