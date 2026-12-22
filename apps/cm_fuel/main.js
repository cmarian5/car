'use strict';
// Fuel: litres in the tank, each refill as the car measured it, and the pump's litres next to it. Only reads the car's
// published values. Runs from the car's start (app.json autostart), so a refill is seen without opening the app.
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { ScaledCanvas } = require('./kit/canvas');
const { Tracker, compare, stations } = require('./tracker');
const STATIONS = require('./stations');

const TABS = ['Tank', 'Refills', 'Compare'];
const GO = '#3ecf6b', FUEL = ['#ffc45c', '#f08a24', '#b4530f'], DAY = 86400000;
const isNum = (x) => typeof x === 'number' && isFinite(x);
const two = (n) => ('0' + n).slice(-2);
const day = (t) => { const d = new Date(t); return two(d.getDate()) + '.' + two(d.getMonth() + 1) + '.' + d.getFullYear(); };
const clock = (t) => { const d = new Date(t); return two(d.getHours()) + ':' + two(d.getMinutes()); };
const signed = (x, n) => (x > 0 ? '+' : x < 0 ? '-' : '') + Math.abs(x).toFixed(n);

/* With or without the screen. */
async function background(bg) {
    const { signals, log } = bg, file = path.join(bg.dataDir, 'fuel.json');
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') { log.warn('fuel.json: ' + e.message); try { fs.renameSync(file, file + '.bad'); } catch (x) { /* stays */ } } }
    const tracker = new Tracker(saved), v = { tank: null, range: null, odo: null, speed: null, at: 0 }, state = { tracker, v, error: null };
    state.save = () => {
        if (!tracker.changed) return;
        tracker.changed = false;
        try { fs.writeFileSync(file + '.tmp', JSON.stringify(tracker)); fs.renameSync(file + '.tmp', file); state.error = null; } catch (e) { state.error = e.message; log.warn('save: ' + e.message); }
    };
    const watch = (iface, h, o) => Promise.resolve(signals.watch(iface, '1', h, log, o)).catch((e) => log.warn(iface + ': ' + ((e && e.message) || e)));
    watch('de.bmw.infotainment.KombiIF', { statusRangeTankStatus: (x) => {
        if (!x) return;
        const l = x.fluidLevelFuelTank;
        if (isNum(l) && l > 0 && l < 255) { if (!v.at) log.info('tank ' + l + ' l (halves ' + x.fluidLevelFuelTankLeftHand + ', ' + x.fluidLevelFuelTankRightHand + ')'); v.tank = l; v.at = Date.now(); }
        if (isNum(x.range) && x.range < 4095) v.range = x.range;
        if (isNum(x.mileageKilometre) && x.mileageKilometre < 16777215) v.odo = x.mileageKilometre;
    } }, { pollMs: 5000 });
    watch('de.bmw.infotainment.vehicle.Vehicle2', { statusCarSpeed2: (x) => { const k = x && x.speedVehicleCentreOfGravity; if (isNum(k) && k !== 65535) v.speed = k * 0.015625; } }, { pollMs: 5000 });
    setInterval(() => {
        // a level not heard for half a minute is not fed: the car sleeps
        if (v.at && Date.now() - v.at < 30000) { const n = tracker.refills.length; tracker.feed(v, Date.now()); if (tracker.refills.length > n) { const r = tracker.refills[n]; log.info('refill ' + r.before + ' -> ' + r.after + ' l'); } }
        state.save();
    }, 1000);
    return state;
}

/** Demo: made-up refills, and a button that fills 5 l through the same detection. Never saved. */
function makeDemo() {
    const now = Date.now(), rows = [[41, 9, 44, 43.6, 'OMV', 24], [30, 14, 45, 31.2, 'MOL', 17], [38, 11, 49, 38.4, 'OMV', 10], [28, 20, 48, 29.5, 'MOL', 4]];
    const refills = rows.map((r, i) => ({ id: i + 1, at: now - r[5] * DAY, km: 84210 + i * 560, before: r[1], after: r[1] + r[0], litres: r[0], pump: r[3], station: r[4] }));
    const history = [];
    refills.forEach((r, i) => {
        const end = i + 1 < refills.length ? refills[i + 1] : { at: now, before: 33 };
        history.push({ t: r.at - 60000, l: r.before });
        for (let k = 0; k <= 10; k++) history.push({ t: r.at + (end.at - 120000 - r.at) * k / 10, l: Math.round(r.after + (end.before - r.after) * k / 10) });
    });
    const tracker = new Tracker({ level: 33, refills, history }), v = { tank: 33, range: 455, odo: 86402, speed: 0 };
    return { tracker, v, demo: true, save() { tracker.changed = false; }, fill() {
        if (v.tank >= 55) return;
        const t = Date.now();
        for (let s = 0; s <= 25; s++) tracker.feed(v, t - 60000 + s * 1000);
        v.tank += 5; v.range += 68;
        for (let s = 26; s <= 60; s++) tracker.feed(v, t - 60000 + s * 1000);
    } };
}

mgu.run({
    background,
    async start(ctx) {
        const { ui, settings } = ctx, own = ctx.background || await background(ctx), demo = makeDemo(), t0 = Date.now();
        let page = 0, picked = null;
        /** What is shown: the car's, or the demo while no car answers (setting Demo data). */
        const cur = () => {
            const m = settings.get('demo');
            return m === 'on' || (m !== 'off' && !own.v.at && own.tracker.level === null && Date.now() - t0 > 4000) ? demo : own;
        };
        const size = () => Number(settings.get('tankSize')) || 59;
        const level = (s) => (isNum(s.v.tank) ? s.v.tank : s.tracker.level);
        const lastOf = (s) => s.tracker.refills[s.tracker.refills.length - 1] || null;
        const chosen = (s) => s.tracker.refills.find((r) => r.id === picked) || lastOf(s);
        const open = (i) => { page = (i + TABS.length) % TABS.length; picked = null; };
        ctx.onTab(open);
        ui.onClick('BTN_PAGE', () => open(page + 1));

        /* ---------- drawing ---------- */
        /** The tank: a glass with the fuel in it, its surface moving a little. */
        const drawTank = (cv, t, x, y, w, h, share) => {
            cv.roundRect(x, y, w, h, 34, '#ffffff14');
            const ix = x + 10, iy = y + 10, iw = w - 20, ih = h - 20, r = 26;
            cv.roundRect(ix, iy, iw, ih, r, '#0b0e14');
            if (share > 0) {
                const top = iy + ih * (1 - Math.min(1, share)), a = share > 0.97 ? 0 : 5, ph = Math.floor(Date.now() / 60) * 0.12, n = 24;
                const low = share < 0.12, cols = low ? ['#ff6a5c', '#d42b2d', '#7d1012'] : FUEL;
                // the body with round corners at the bottom, then the waves on it
                const bodyY = Math.min(top + a, iy + ih - 2 * r);
                cv.roundRect(ix, bodyY, iw, iy + ih - bodyY, r, cols[2]);
                if (iy + ih - r > bodyY + r) cv.gradientRect(ix, bodyY + r, iw, iy + ih - r - bodyY - r, cols.map((c, i) => [i / 2, c]));
                if (bodyY < top) cv.fillRect(ix, bodyY - 1, iw, top - bodyY + 1, '#0b0e14');
                if (a && top < iy + ih - r && top > iy + r) {
                    cv.fillRect(ix, bodyY, iw, r + 2, cols[0]);
                    cv.fillRect(ix, bodyY - 12, iw, 13, '#0b0e14');
                    const wave = (off, amp) => { const p = []; for (let i = 0; i <= n; i++) p.push([ix + iw * i / n, top + Math.sin(ph + off + i * 0.55) * amp]); return p; };
                    const pts = wave(0, a);
                    for (let i = 0; i < n; i++) { const e = i + 1 < n ? 1.5 : 0; cv.quad([pts[i], [pts[i + 1][0] + e, pts[i + 1][1]], [pts[i + 1][0] + e, bodyY + 3], [pts[i][0], bodyY + 3]], cols[0]); }
                    cv.polyline(pts, 3, '#ffe9bf');
                }
            }
            for (let k = 1; k < 4; k++) cv.fillRect(ix + iw - 30, iy + ih * k / 4 - 1, 22, 2, '#ffffff66');
            cv.strokeRoundRect(x, y, w, h, 34, 2, '#ffffff33');
        };
        const label = (cv, t, s, x, y, o) => cv.text(s, x, y, 22, t.dim, Object.assign({ font: 'bold', spacing: 0.5 }, o));
        const verdict = (cv, t, r, x, y) => {
            const c = compare(r);
            if (!c) return;
            cv.circle(x + 9, y - 8, 9, c.ok ? GO : t.warn);
            cv.text(c.ok ? 'Pump and car agree (within 1 L)' : 'The car measured ' + Math.abs(c.diff).toFixed(1) + ' L ' + (c.diff < 0 ? 'less' : 'more') + ' than the pump', x + 30, y, 25, t.text, { font: 'bold' });
        };
        /** Before and after on one bar, the refill lit. */
        const fillBar = (cv, t, r, x, y, w) => {
            const k = w / size(), a = Math.min(w, r.before * k), b = Math.min(w, r.after * k);
            cv.roundRect(x, y, w, 26, 13, t.track);
            cv.roundRect(x, y, Math.max(26, b), 26, 13, GO);
            cv.roundRect(x, y, Math.max(26, a), 26, 13, '#8a5a1c');
            cv.text(r.before + ' L before', x, y + 58, 23, t.dim);
            cv.text(r.after + ' L after', x + w, y + 58, 23, t.dim, { align: 'right' });
        };
        const PAGES = [
            (cv, t, s) => {
                const l = level(s), share = isNum(l) ? l / size() : 0, r = lastOf(s);
                drawTank(cv, t, 60, 50, 270, 430, share);
                label(cv, t, 'In the tank', 390, 90);
                const w = cv.text(isNum(l) ? String(l) : '--', 384, 250, 170, isNum(l) ? (share < 0.12 ? t.crit : t.text) : t.dim, { font: 'num' });
                cv.text('L', 400 + w, 250, 64, t.dim, { font: 'bold' });
                cv.text(isNum(l) ? Math.min(100, Math.round(share * 100)) + ' % of ' + size() + ' L' : 'Waiting for the car', 390, 310, 28, t.dim);
                label(cv, t, 'Range', 390, 392);
                cv.text(isNum(s.v.range) ? s.v.range + ' km' : '--', 390, 440, 42, t.text, { font: 'bold' });

                G.panel(cv, t, 830, 50, 710, 430);
                label(cv, t, 'Last refill', 866, 100);
                if (!r) {
                    cv.text('None seen yet', 866, 190, 44, t.text, { font: 'bold' });
                    cv.text('Fill up 3 L or more. It appears here by itself', 866, 246, 25, t.dim);
                    cv.text('about 20 seconds after the car is switched on again.', 866, 282, 25, t.dim);
                } else {
                    const x = cv.text('+' + r.litres, 860, 222, 110, GO, { font: 'num' });
                    cv.text('L', 876 + x, 222, 48, t.dim, { font: 'bold' });
                    cv.text(day(r.at) + '  ' + clock(r.at), 1504, 150, 26, t.text, { align: 'right' });
                    cv.text([r.station, isNum(r.km) ? r.km + ' km' : null].filter(Boolean).join(', '), 1504, 186, 24, t.dim, { align: 'right' });
                    cv.text('measured by the car, ±1 L', 1504, 222, 22, t.dim, { align: 'right' });
                    fillBar(cv, t, r, 866, 256, 638);
                    if (r.pump === null) G.button(cv, t, 866, 382, 330, 64, 'Enter pump litres', () => { open(1); picked = r.id; }, { key: 'enter', primary: true });
                    else { cv.text('Pump: ' + r.pump.toFixed(1) + ' L', 866, 384, 27, t.text); verdict(cv, t, r, 866, 432); }
                }
                if (s.demo) G.button(cv, t, 620, 394, 180, 60, 'Fill 5 L', () => s.fill(), { key: 'fill' });
            },
            (cv, t, s) => {
                const list = s.tracker.refills.slice(-6).reverse(), r = chosen(s);
                if (!r) { cv.text('No refills yet', 800, 250, 44, t.text, { align: 'center', font: 'bold' }); cv.text('Each refill of 3 L or more is added by itself.', 800, 300, 26, t.dim, { align: 'center' }); return; }
                list.forEach((q, i) => {
                    const y = 50 + i * 73, on = q === r, c = compare(q);
                    cv.roundRect(60, y, 560, 64, 10, on ? '#ffffff26' : '#ffffff0d');
                    if (on) cv.fillRect(60, y + 10, 4, 44, GO);
                    cv.text('+' + q.litres + ' L', 86, y + 43, 32, t.text, { font: 'bold' });
                    cv.text(day(q.at), 230, y + 41, 24, t.dim);
                    cv.text(q.station || '', 390, y + 41, 24, t.dim);
                    cv.circle(592, y + 32, 8, c ? (c.ok ? GO : t.warn) : t.track);
                    cv.target(60, y, 560, 64, () => { picked = q.id; }, 'r' + q.id, 10);
                });
                G.panel(cv, t, 650, 50, 890, 430);
                label(cv, t, 'Measured by the car', 686, 96);
                cv.text(r.litres + ' L', 686, 152, 50, GO, { font: 'bold' });
                cv.text('from ' + r.before + ' to ' + r.after + ' L, ±1 L', 686, 190, 23, t.dim);
                label(cv, t, 'Litres on the pump', 1100, 96);
                cv.text(r.pump === null ? '--' : r.pump.toFixed(1) + ' L', 1100, 152, 50, r.pump === null ? t.dim : t.text, { font: 'bold' });
                cv.text(day(r.at) + '  ' + clock(r.at), 1100, 190, 23, t.dim);
                [-10, -1, -0.1, 0.1, 1, 10].forEach((d, i) => G.button(cv, t, 686 + i * 138, 220, 126, 64, signed(d, d % 1 ? 1 : 0), () => { picked = r.id; s.tracker.pump(r, d); s.save(); }, { key: 'd' + i }));
                G.button(cv, t, 686, 304, 402, 60, 'Station: ' + (r.station || 'not named'), () => { picked = r.id; s.tracker.station(r, STATIONS[(STATIONS.indexOf(r.station) + 1) % STATIONS.length]); s.save(); }, { key: 'station' });
                G.button(cv, t, 1100, 304, 402, 60, 'Delete refill', () => { s.tracker.remove(r.id); picked = null; s.save(); }, { key: 'delete', confirm: true });
                if (r.pump === null) cv.text('Set the litres the pump showed to compare.', 686, 424, 25, t.dim);
                else verdict(cv, t, r, 686, 424);
            },
            (cv, t, s) => {
                const now = Date.now(), h = s.tracker.history.filter((p) => p.t > now - 30 * DAY).map((p) => [(p.t - now) / DAY, p.l]), l = level(s);
                if (h.length && isNum(l)) h.push([0, l]);
                label(cv, t, 'Tank, last 30 days', 60, 72);
                G.chart(cv, t, 60, 84, 700, 400, { xMin: -30, xMax: 0, xStep: 10, xFmt: (v) => (v ? -v + ' days ago' : 'now'), yMin: 0, yMax: Math.ceil(size() / 20) * 20, padLeft: 50,
                    series: [{ pts: h, color: FUEL[1], width: 3 }], empty: 'No data yet' });
                label(cv, t, 'Car against pump, by station', 820, 72);
                const all = stations(s.tracker.refills);
                if (!all.length) { cv.text('Enter the pump litres of your refills to compare stations.', 820, 130, 25, t.dim); return; }
                all.slice(0, 5).forEach((q, i) => {
                    const y = 92 + i * 66, mid = 1280, k = 14, c = Math.abs(q.percent) <= q.margin ? GO : t.warn, end = mid + G.clamp(q.percent, -10, 10) * k;
                    cv.text(q.name, 820, y + 30, 27, t.text, { font: 'bold' });
                    cv.text(q.n + (q.n === 1 ? ' refill, ' : ' refills, ') + q.pump.toFixed(0) + ' L', 820, y + 56, 20, t.dim);
                    cv.fillRect(mid - 10 * k, y + 26, 20 * k, 4, t.track);
                    cv.fillRect(Math.min(mid, end), y + 20, Math.max(3, Math.abs(end - mid)), 16, c);
                    cv.fillRect(mid - 1, y + 12, 2, 32, t.dim);
                    cv.text(signed(q.percent, 1) + ' %', 1540, y + 32, 27, t.text, { align: 'right', font: 'bold' });
                    cv.text('±' + q.margin.toFixed(1), 1540, y + 56, 20, t.dim, { align: 'right' });
                });
                cv.text('The car counts whole litres, so trust many full refills, not one', 820, 452, 23, t.dim);
                cv.text('small one. Compare stations with each other.', 820, 482, 23, t.dim);
            },
        ];
        ctx.loop('MAIN', 5, () => {
            const t = ctx.theme(), cv = ctx.canvas(1600, 520).clear(t.bg), s = cur();
            G.frame(cv, t, TABS, page, [s.demo && { text: 'DEMO' }, own.error && { text: 'NOT SAVED' }]);
            PAGES[page](cv, t, s);
            return ui.image('MAIN_GFX', cv);
        });

        /* ---------- home screen widget: a picture when big, text lines and a bar when small ---------- */
        const written = {}, canvases = {};
        const cells = (inst, s) => {
            const on = !inst.big, l = level(s), r = lastOf(s);
            const c = { Title: [on ? 'Fuel' : '', 'Text'], TextRecordings: [on ? (isNum(l) ? l + ' L' : '--') : '', 'Text'], TextCam: [on && isNum(s.v.range) ? s.v.range + ' km' : '', 'Text'],
                ProgressbarVisible: [on, 'Bool'], Progress: [on && isNum(l) ? Math.min(1, Math.round(l / size() * 100) / 100) : 0, 'Float'],
                TimeElapsed: [on && r ? 'Last +' + r.litres + ' L' : '', 'Text'], TimeRemaining: [on && r ? day(r.at).slice(0, 5) : '', 'Text'] };
            const was = written[inst.spawnId] || (written[inst.spawnId] = {});
            Object.keys(c).forEach((k) => { if (was[k] !== c[k][0]) { was[k] = c[k][0]; ctx.widget.set(inst.spawnId, k, c[k][0], c[k][1]); } });
        };
        const drawWidget = (inst) => {
            const s = cur(), t = ctx.theme(), W = ctx.spec.startWidget, w = W.size[0], h = W.size[1], l = level(s), r = lastOf(s), share = isNum(l) ? Math.min(1, l / size()) : 0;
            cells(inst, s);
            const cv = (canvases[inst.spawnId] = canvases[inst.spawnId] || new ScaledCanvas(w, h, W.scale)).clear([0, 0, 0, 0]);
            const x0 = Math.round(w * W.safe[0]) + 4, x1 = w - x0, y0 = Math.round(h * W.safe[1]), low = share < 0.12;
            cv.text('Fuel' + (s.demo ? '  DEMO' : ''), x0, y0 + 18, 18, t.dim, { font: 'bold' });
            const n = cv.text(isNum(l) ? String(l) : '--', x0, y0 + 88, 70, isNum(l) ? (low ? t.crit : t.text) : t.dim, { font: 'num' });
            cv.text('L', x0 + n + 8, y0 + 88, 26, t.dim, { font: 'bold' });
            if (isNum(s.v.range)) cv.text(s.v.range + ' km', x1, y0 + 88, 24, t.text, { font: 'bold', align: 'right' });
            cv.roundRect(x0, y0 + 102, x1 - x0, 12, 6, t.track);
            if (share) cv.roundRect(x0, y0 + 102, Math.max(12, (x1 - x0) * share), 12, 6, low ? t.crit : FUEL[1]);
            cv.text('Last refill', x0, y0 + 142, 16, t.dim, { font: 'bold' });
            cv.text(r ? '+' + r.litres + ' L' : '--', x0, y0 + 166, 24, r ? GO : t.dim, { font: 'bold' });
            if (r) cv.text(day(r.at), x1, y0 + 166, 18, t.dim, { align: 'right' });
            return cv.canvas;
        };
        if (ctx.widget) {
            ctx.widget.loop(1, drawWidget);
            ctx.widget.onChange((why) => { if (why === 'resized' || why === 'placed') Object.keys(written).forEach((k) => delete written[k]); });
        }
    },
});
