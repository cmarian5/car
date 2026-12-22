'use strict';
// Hello World: a greeting with live car data, and a page of tests per capability of the head unit.
// Sends nothing to the car's control units. A test runs only when its button is pressed.
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const Car = require('./kit/car');
const qr = require('./kit/qr');
const Inputs = require('./inputs');
const sound = require('./sound');
const probe = require('./probe');
const Recorder = require('./recorder');
const picture = require('./picture');
const { setImage, dropImage } = require('./kit/record');

const TABS = ['Home', 'Data', 'Inputs', 'Sound', 'Microphone', 'System', 'Picture', 'Report'];
const TESTS = { tone: 'Test tone', sources: 'Sound sources', mic: 'Microphone', catalog: 'Audio services', storage: 'Storage', internet: 'Internet', get: 'API GET', post: 'API POST', picture: 'Picture' };
const PAD = { x: 1090, y: 120, w: 466, h: 340 };
const QR_VERSION = 20, SHOWN = 12;     // report lines on the page; the code holds the rest too

mgu.run({
    async start(ctx) {
        const { ui, log, signals } = ctx, VERSION = ctx.spec.version;
        const car = new Car(ctx, ['rpm', 'speed', 'temps', 'gear']);
        const parked = require('./kit/parked').watch(ctx, log);
        const inputs = new Inputs();
        const recorder = new Recorder(ctx.dataDir);
        const recording = () => ctx.settings.get('record') !== false;
        // live values once a second while the app runs, its screen shown or not
        setInterval(() => { if (recording()) recorder.add(car.data(), Date.now()); else recorder.flush(); }, 1000);
        let page = 0, hellos = 0, busy = null, finger = null, names = [], mics = [], services = [], code = { text: null, q: null }, pic = null;
        const results = {};     // test -> { ok: true | false | null (unsure), text }

        const set = (id, ok, text) => {
            results[id] = { ok, text: String(text) };
            log.info('test ' + id + ': ' + (ok === null ? 'unsure' : ok ? 'ok' : 'no') + ' - ' + text);
        };
        /** Runs one test at a time; an error is the test's result, never the app's end. */
        const run = (id, fn) => async () => {
            if (busy) return;
            busy = id;
            try { await fn(); } catch (e) { set(id, false, (e && e.message) || e); } finally { busy = null; }
        };

        const tone = run('tone', async () => {
            if (parked.moving()) { set('tone', false, 'only while the car stands still'); return; }
            await sound.playTone(signals, { allowed: () => page === 3 && !parked.moving() && ui.isVisible('MAIN') !== false });
            set('tone', null, 'sent to the speakers. Did you hear it?');
        });
        const sources = run('sources', async () => {
            names = await sound.sources(signals);
            set('sources', true, names.length + ' found' + (names.indexOf('OAPGenericMedia') >= 0 ? ', with one for apps' : ''));
        });
        const mic = run('mic', async () => {
            const m = probe.microphones();
            if (!m.list) { set('mic', false, 'no sound devices visible to the app'); return; }
            mics = m.list.map((d) => d.dev + ' ' + d.name + (d.open ? ' (open)' : ''));
            m.list.forEach((d) => log.info('capture ' + d.dev + ' ' + d.name + (d.open ? ' readable' : ' blocked')));
            const open = m.list.filter((d) => d.open).length;
            set('mic', open ? null : false, m.list.length + ' inputs, ' + open + ' open to the app, recorder ' + (m.tool ? 'yes' : 'no'));
        });
        const catalog = run('catalog', async () => {
            const c = probe.interfaces(path.join(ctx.dataDir, 'audio-interfaces.json'));
            services = c.names.map((n) => n.split('.').pop());
            c.names.forEach((n) => log.info('audio service ' + n));
            set('catalog', true, c.names.length + ' of ' + c.total + ' are about sound or speech');
        });
        const storage = run('storage', async () => { probe.storage(ctx.dataDir); set('storage', true, 'saved and read back'); });
        const internet = run('internet', async () => { set('internet', true, 'online, ' + await probe.internet() + ' ms'); });
        const get = run('get', async () => { set('get', true, 'answer came back in ' + await probe.apiGet() + ' ms'); });
        const post = run('post', async () => { set('post', true, 'message sent and returned in ' + await probe.apiPost() + ' ms'); });

        const show = run('picture', async () => {
            const p = await picture.load(), old = pic;
            pic = { id: old ? old.id + 1 : 1, w: p.w, h: p.h };
            setImage(pic.id, p.w, p.h, p.data);
            if (old) dropImage(old.id);
            set('picture', true, p.w + ' x ' + p.h + ', ' + p.kb + ' KB, loaded in ' + p.loadMs + ' ms, decoded in ' + p.decodeMs + ' ms');
        });

        signals.watch('de.bmw.infotainment.controlelements.FrontCCU', '1', {
            statusRotaryEncoderState: (v) => inputs.knob(v), statusPushButtonsState: (v) => inputs.pushButtons(v),
        }, log).then((s) => { if (s.error) log.warn('controller: ' + s.error); });
        ctx.wheel.onInput((s) => inputs.wheel(s));
        ctx.onTouch((phase, x, y) => {
            if (phase === 1 && (page !== 2 || x < PAD.x || x > PAD.x + PAD.w || y < PAD.y || y > PAD.y + PAD.h)) return false;
            if (phase === 1) inputs.touch();
            finger = phase === 3 ? null : { x: Math.max(PAD.x, Math.min(PAD.x + PAD.w, x)), y: Math.max(PAD.y, Math.min(PAD.y + PAD.h, y)) };
            return true;
        });

        const open = (i) => { page = (i + TABS.length) % TABS.length; finger = null; };
        ctx.onTab(open);
        // the HMI's own buttons, for a unit without the GPU renderer: they run the page's first test
        const MAIN_ACTION = [() => { hellos++; }, () => {}, () => inputs.reset(), tone, mic, storage, show, () => {}];
        ui.onClick('BTN_RUN', () => MAIN_ACTION[page]());
        ui.onClick('BTN_PAGE', () => open(page + 1));
        ctx.hideButton('BTN_RUN');

        const report = () => ['Hello World ' + VERSION].concat(
            Object.keys(TESTS).map((id) => { const r = results[id]; return TESTS[id] + ': ' + (r ? (r.ok === null ? '? ' : r.ok ? 'OK ' : 'NO ') + r.text : '-'); }),
            'Live data: ' + recorder.count + ' samples, ' + Math.ceil(recorder.bytes() / 1024) + ' KB' + (recorder.error ? ', ' + recorder.error : ''),
            'Inputs: ' + (Inputs.LIST.filter((i) => inputs.seen[i[0]]).map((i) => i[1]).join(', ') || '-'),
            (() => { const s = probe.system(); return 'System: node ' + s.node + ', user ' + s.user + ', groups ' + s.groups.join(' ') + ', memory ' + s.app + '/' + s.free + '/' + s.total + ' MB'; })(),
            mics.length ? 'Mics: ' + mics.join(', ') : [], services.length ? 'Services: ' + services.join(' ') : []);

        /* ---------- drawing ---------- */
        const resultLine = (cv, t, id, x, y) => {
            const r = results[id], c = !r || busy === id ? t.dim : r.ok === null ? t.warn : r.ok ? '#3ecf6b' : t.crit;
            cv.circle(x + 10, y - 8, 9, c);
            cv.text(TESTS[id] + ': ' + (busy === id ? 'working...' : r ? r.text : 'not tested yet'), x + 34, y, 26, r ? t.text : t.dim);
        };
        const btn = (cv, t, x, y, w, label, fn, key, primary) => G.button(cv, t, x, y, w, 60, label, fn, { key, primary, busy: !!busy });
        const PAGES = [
            (cv, t) => {
                const d = car.data();
                cv.text('Hello World!', 800, 150, 88, t.text, { align: 'center', font: 'bold' });
                cv.text('Hellos: ' + hellos, 700, 222, 32, t.dim, { align: 'right' });
                btn(cv, t, 740, 182, 220, 'Say hello', MAIN_ACTION[0], 'hello', true);
                const gear = d.stage && d.stage !== 'D' ? d.stage : d.gear > 0 ? String(d.gear) : null;
                [['Speed', d.speed, 'km/h'], ['Engine', d.rpm, 'rpm'], ['Coolant', d.coolant, '°C'], ['Oil', d.oil, '°C']]
                    .forEach((s, i) => G.stat(cv, t, 60 + i * 375, 280, 355, 190, { label: s[0], value: s[1], decimals: 0, unit: s[2] }));
                cv.text('Gear ' + (gear || '--'), 1540, 222, 32, t.dim, { align: 'right' });
            },
            (cv, t) => {
                const now = Date.now(), r = recorder, pts = (k) => r.recent.filter((p) => G.isNum(p[k])).map((p) => [(p.t - now) / 1000, p[k]]);
                const state = r.error ? 'Cannot save: ' + r.error : !recording() ? 'Off. Turn it on in Settings.' : car.data().demo ? 'Waiting for the car (demo is not recorded)'
                    : r.recent.length && now - r.recent[r.recent.length - 1].t < 3000 ? 'Recording' : 'Waiting for the engine';
                cv.circle(70, 92, 9, r.error ? t.crit : state === 'Recording' ? '#3ecf6b' : t.dim);
                cv.text(state, 94, 101, 28, t.text, { font: 'bold' });
                cv.text(r.count + ' samples since start, ' + Math.ceil(r.bytes() / 1024) + ' KB saved', 640, 101, 24, t.dim);
                G.button(cv, t, 1340, 62, 200, 56, 'Delete', () => r.clear(), { key: 'delete', confirm: true });
                [['speed', 'Speed, km/h', 60, 20], ['rpm', 'Engine, rpm', 820, 1000]].forEach((c) => {
                    const p = pts(c[0]), top = Math.max.apply(null, p.map((q) => q[1]).concat(c[3] * 3));
                    cv.text(c[1] + (G.isNum(r.top[c[0]]) ? '   highest ' + Math.round(r.top[c[0]]) : ''), c[2], 164, 24, t.dim);
                    G.chart(cv, t, c[2], 178, 720, 310, { xMin: -300, xMax: 0, xStep: 60, xFmt: (v) => (v ? v / 60 + ' min' : 'now'), yMin: 0, yMax: Math.ceil(top / c[3]) * c[3],
                        padLeft: 64, series: [{ pts: p, color: t.accent2, width: 3 }], empty: 'No data yet' });
                });
            },
            (cv, t) => {
                cv.text('Try each control. It lights up when the app receives it.', 60, 92, 26, t.dim);
                Inputs.LIST.forEach((it, i) => {
                    const x = 60 + Math.floor(i / 6) * 260, y = 150 + (i % 6) * 48, on = inputs.seen[it[0]];
                    cv.circle(x + 10, y - 8, 9, on ? '#3ecf6b' : t.track);
                    cv.text(it[1], x + 34, y, 24, on ? t.text : t.dim);
                });
                btn(cv, t, 60, 440, 200, 'Clear', () => inputs.reset(), 'clear');
                cv.text('Knob: ' + inputs.turned, 300, 480, 26, t.dim);
                cv.text('Latest', 640, 150, 24, t.dim, { font: 'bold' });
                inputs.log.forEach((l, i) => cv.text(l, 640, 194 + i * 42, 24, i ? t.dim : t.text));
                cv.roundRect(PAD.x, PAD.y, PAD.w, PAD.h, 12, t.track);
                if (finger) {
                    cv.circle(finger.x, finger.y, 26, t.accent2);
                    cv.text(Math.round(finger.x - PAD.x) + ', ' + Math.round(finger.y - PAD.y), PAD.x + 20, PAD.y + 40, 24, t.text);
                } else cv.text('Draw here with a finger', PAD.x + PAD.w / 2, PAD.y + PAD.h / 2, 26, t.dim, { align: 'center' });
            },
            (cv, t) => {
                btn(cv, t, 60, 80, 300, 'Play test tone', tone, 'tone', true);
                btn(cv, t, 380, 80, 300, 'List sound sources', sources, 'sources');
                cv.text('A quiet tone for 1.5 s. Your music may pause for a moment.', 710, 118, 24, t.dim);
                resultLine(cv, t, 'tone', 60, 200);
                if (results.tone && results.tone.ok === null && !busy) {
                    btn(cv, t, 860, 162, 160, 'Yes', () => set('tone', true, 'heard in the car'), 'yes');
                    btn(cv, t, 1040, 162, 160, 'No', () => set('tone', false, 'accepted, but not heard'), 'no');
                }
                resultLine(cv, t, 'sources', 60, 256);
                names.slice(0, 24).forEach((n, i) => cv.text(n.slice(0, 26), 60 + Math.floor(i / 6) * 380, 316 + (i % 6) * 32, 21, t.dim));
            },
            (cv, t) => {
                btn(cv, t, 60, 80, 300, 'Find microphones', mic, 'mic', true);
                btn(cv, t, 380, 80, 300, 'Find audio services', catalog, 'catalog');
                resultLine(cv, t, 'mic', 60, 210);
                resultLine(cv, t, 'catalog', 60, 266);
                cv.text('This only looks at what the car offers. Nothing is recorded.', 60, 350, 26, t.dim);
                cv.text('Live sound comes once we know which microphone an app may use.', 60, 390, 26, t.dim);
            },
            (cv, t) => {
                btn(cv, t, 60, 80, 300, 'Test storage', storage, 'storage');
                btn(cv, t, 380, 80, 300, 'Test internet', internet, 'internet');
                btn(cv, t, 800, 80, 300, 'API GET', get, 'get');
                btn(cv, t, 1120, 80, 300, 'API POST', post, 'post');
                resultLine(cv, t, 'storage', 60, 210);
                resultLine(cv, t, 'internet', 60, 266);
                resultLine(cv, t, 'get', 800, 210);
                resultLine(cv, t, 'post', 800, 266);
                const s = probe.system(), g = ctx.display && ctx.display.gpuStats;
                [['Node.js', s.node], ['App user', s.user === null ? '--' : s.user], ['App memory', s.app + ' MB'],
                    ['Free memory', s.free + ' of ' + s.total + ' MB'], ['Processor cores', s.cpus], ['Drawing', cv.own ? 'GPU' + (g && g.fps ? ', ' + Math.round(g.fps) + ' fps' : '') : 'software']]
                    .forEach((r, i) => {
                        const x = 60 + (i % 2) * 740, y = 350 + Math.floor(i / 2) * 48;
                        cv.text(r[0], x, y, 26, t.dim); cv.text(String(r[1]), x + 260, y, 26, t.text);
                    });
            },
            (cv, t) => {
                btn(cv, t, 60, 60, 300, pic ? 'Load again' : 'Load picture', show, 'picture', true);
                resultLine(cv, t, 'picture', 390, 99);
                const box = { x: 60, y: 140, w: 1480, h: 360 };
                if (!pic) { cv.roundRect(box.x, box.y, box.w, box.h, 12, t.track); return; }
                const k = Math.min(box.w / pic.w, box.h / pic.h), w = pic.w * k, h = pic.h * k;
                cv.image(pic.id, box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h, 12);
            },
            (cv, t) => {
                const lines = report(), text = lines.filter((l) => !/^(System|Live data):/.test(l)).join('\n');
                if (code.text !== text) {
                    // the system line changes all the time: taken as it is when another result comes in
                    let b = Buffer.from(lines.join('\n'));
                    const room = qr.capacity(QR_VERSION, 'L');
                    if (b.length > room) b = b.slice(0, room);
                    code = { text, q: qr.encode(b, { version: QR_VERSION, ecl: 'L' }) };
                }
                const q = code.q, m = 4, side = (q.size + 8) * m;
                cv.fillRect(60, 80, side, side, '#ffffff');
                for (let y = 0; y < q.size; y++) {
                    for (let x = 0; x < q.size;) {
                        let e = x;
                        while (e < q.size && q.get(e, y)) e++;
                        if (e > x) cv.fillRect(60 + (x + 4) * m, 80 + (y + 4) * m, (e - x) * m, m, '#000000');
                        x = e + 1;
                    }
                }
                cv.text('Scan with your phone to copy the results', 540, 110, 28, t.text, { font: 'bold' });
                lines.slice(1, SHOWN).forEach((l, i) => cv.text(l.length > 78 ? l.slice(0, 75) + '...' : l, 540, 156 + i * 35, 22, t.dim));
            },
        ];
        ctx.loop('MAIN', 10, () => {
            const t = ctx.theme(), cv = ctx.canvas(1600, 520).clear(t.bg);
            G.frame(cv, t, TABS, page, [car.data().demo && { text: 'DEMO' }]);
            PAGES[page](cv, t);
            return ui.image('MAIN_GFX', cv);
        });
    },
});
