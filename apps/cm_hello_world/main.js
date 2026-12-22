'use strict';
// Hello World: a greeting with live car data, and a page of tests per capability of the head unit.
// Sends nothing to the car's control units. A test runs only when its button is pressed.
const fs = require('fs');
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
const { Live } = require('./live');
const { Web, tiles, W: WEB_W, H: WEB_H } = require('./web');
const { Market, LIST: MARKET, RANGES, money } = require('./market');
const cluster = require('./cluster');
const Jpeg = require('./jpeg');
const { Phone, networks, door, W: PHOTO_W, H: PHOTO_H } = require('./phone');
const { setImage, dropImage } = require('./kit/record');

const TABS = ['Home', 'Data', 'Inputs', 'Sound', 'Mic', 'System', 'Picture', 'Web', 'Markets', 'Cluster', 'Report'];
const TESTS = { tone: 'Test tone', sources: 'Sound sources', mic: 'Microphone', catalog: 'Audio services', gps: 'GPS services', storage: 'Storage', internet: 'Internet', get: 'API GET', post: 'API POST', picture: 'Picture', live: 'Live camera', web: 'Web page', market: 'Market prices', cluster: 'Cluster' };
const CLUSTER_ROWS = [0, 1, 2, 3, 4, 5];     // lines of market.js's list in the cluster's table
const PAD = { x: 1090, y: 120, w: 466, h: 340 };
const WEB_BOX = { x: 60, y: 130, w: 1480, h: 1480 * WEB_H / WEB_W };
const WEB = 'https://raw.githubusercontent.com/cmarian5/car/main/web/';
const PICTURE = 6, WEB_PAGE = 7, MARKETS = 8, CLUSTER = 9, QR_VERSION = 20, SHOWN = 17;     // report lines on the page; the code holds the rest too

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
        let page = 0, hellos = 0, busy = null, finger = null, names = [], mics = [], services = [], gpsNames = [], code = { text: null, q: null }, pic = null, frame = null, horse = null, view = null, photo = null, phoneCode = null;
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
        // which input is in use, looked at once a second while watched: also behind the car's own phone screen
        const WATCH_MS = 15 * 60000, seenMics = {};
        let micsNow = [], watchUntil = 0;
        const lookAtMics = () => {
            micsNow = probe.inputs();
            micsNow.forEach((d) => {
                const s = seenMics[d.dev] = seenMics[d.dev] || { active: null, uses: 0, format: null, at: 0 };
                if (d.active && !s.active) { s.uses++; log.info('input ' + d.dev + ' ' + d.name + ' in use: ' + d.format); } else if (s.active && !d.active) log.info('input ' + d.dev + ' free again');
                if (d.active) { s.format = d.format; s.at = Date.now(); }
                s.active = d.active;
            });
        };
        const watchMics = () => { watchUntil = watchUntil > Date.now() ? 0 : Date.now() + WATCH_MS; if (watchUntil) { Object.keys(seenMics).forEach((k) => delete seenMics[k]); lookAtMics(); } };
        setInterval(() => { if (watchUntil > Date.now()) lookAtMics(); }, 1000);
        const micLine = () => {
            const t = probe.soundTools();
            return 'Mics: ' + micsNow.map((d) => { const s = seenMics[d.dev]; return d.dev + ' ' + d.name + ' [' + d.access + '] ' + (d.active === null ? 'state unknown' : s.uses ? 'used ' + s.uses + 'x ' + s.format : 'not used'); }).join(', ') + '; alsa ' + (t.alsa ? 'yes' : 'no') + ', python ' + (t.python ? 'yes' : 'no');
        };
        const catalog = run('catalog', async () => {
            const c = probe.interfaces(path.join(ctx.dataDir, 'audio-interfaces.json'));
            services = c.names.map((n) => n.split('.').pop());
            c.names.forEach((n) => log.info('audio service ' + n));
            set('catalog', true, c.names.length + ' of ' + c.total + ' are about sound or speech');
        });
        const gps = run('gps', async () => {
            const c = probe.places(path.join(ctx.dataDir, 'gps-interfaces.json'));
            gpsNames = c.list.map((s) => s.name.replace(/^de\.bmw\./, '') + (s.members.length ? ' (' + s.members.join(', ') + ')' : ''));
            gpsNames.forEach((n) => log.info('gps service ' + n));
            const n = c.list.filter((s) => s.members.length).length;
            set('gps', n ? true : null, c.list.length + ' of ' + c.total + ' found, ' + n + ' name a position');
        });
        const storage = run('storage', async () => { probe.storage(ctx.dataDir); set('storage', true, 'saved and read back'); });
        const internet = run('internet', async () => { set('internet', true, 'online, ' + await probe.internet() + ' ms'); });
        const get = run('get', async () => { set('get', true, 'answer came back in ' + await probe.apiGet() + ' ms'); });
        const post = run('post', async () => { set('post', true, 'message sent and returned in ' + await probe.apiPost() + ' ms'); });

        const show = run('picture', async () => {
            const p = await picture.load(), old = pic;
            live.stop('off');
            pic = { id: old ? old.id + 1 : 1, w: p.w, h: p.h, data: p.data, t: Date.now() };
            setImage(pic.id, p.w, p.h, p.data);
            if (old) dropImage(old.id);
            set('picture', true, p.w + ' x ' + p.h + ', ' + p.kb + ' KB, loaded in ' + p.loadMs + ' ms, decoded in ' + p.decodeMs + ' ms');
        });

        // the live camera and the cluster example: only on their page, on screen, and while the car stands still
        const live = new Live({ log }), board = new cluster.Cluster(log);
        const LIVE_IDS = [900001, 900002], HORSE_ID = 900003, PHOTO_IDS = [900008, 900009];
        const toggleLive = () => {
            if (live.on) { live.stop('off'); return; }
            if (parked.moving()) { set('live', false, 'only while the car stands still'); return; }
            frame = null; delete results.live; live.start();
        };
        // the web page: Chromium runs only on this page, on screen and while the car stands still
        const web = new Web({ log, dir: ctx.dataDir, sharp: ctx.settings.get('webPicture') !== 'fast' });
        let shot = null, shotTurn = 0, webTouch = false;
        const webPicture = (v) => () => ctx.settings.set('webPicture', v);
        const openWeb = (address) => async () => {
            if (web.on) { web.stop('off'); return; }
            if (parked.moving()) { set('web', false, 'only while the car stands still'); return; }
            shot = null; delete results.web;
            const t0 = Date.now(), url = await address();
            if (page !== WEB_PAGE) return;
            web.start(url).then(() => set('web', true, 'first picture after ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s'), (e) => { if (e.message !== 'off') set('web', false, e.message); });
        };
        /** web/page.html from this repository; the copy from the last time without internet. */
        const myPage = run('web', openWeb(async () => {
            const f = path.join(ctx.dataDir, 'page.html');
            try { fs.writeFileSync(f, await picture.download(WEB + 'page.html')); } catch (e) { if (!fs.existsSync(f)) throw e; log.warn('web page: ' + e.message + ', using the saved copy'); }
            return require('url').format({ protocol: 'file', slashes: true, pathname: f.replace(/\\/g, '/').replace(/^([^/])/, '/$1') });
        }));
        const webAddress = run('web', openWeb(async () => (await picture.download(WEB + 'page.txt')).toString('utf8').trim().split(/\s/)[0]));
        // live prices: asked for only while their page is on the screen
        const market = new Market({ log });
        const cells = () => {
            const now = Date.now(), age = market.at ? Math.floor((now - market.at) / 1000) : null;
            return {
                status: { ok: age !== null && age < 5, beat: age < 5 && market.answers % 2 === 1, text: age === null ? (market.error ? 'no connection' : 'connecting...') : age < 5 ? 'every second' : 'no connection, ' + (age < 120 ? age + ' s' : Math.round(age / 60) + ' min') + ' old' },
                rows: CLUSTER_ROWS.map((i) => {
                    const m = MARKET[i], p = market.price(i);
                    return { name: m.name, price: p ? m.sign + ' ' + money(p.last, m.digits) : '--', change: p ? Math.round(p.change * 100) / 100 : null, moved: p && now - p.movedAt < 700 ? p.moved : 0 };
                }),
            };
        };
        /** A picture for the cluster, and its small copy for the page. */
        const photoJpeg = new Jpeg();
        const ready = (jpeg, id) => {
            const p = photoJpeg.decode(jpeg, PHOTO_W);
            if (p.w !== PHOTO_W || p.h !== PHOTO_H) throw new Error('The picture has the wrong size.');
            const h = Math.round(cluster.W * p.h / p.w), full = { id, w: p.w, h: p.h, data: Buffer.from(p.data) };
            setImage(id, cluster.W, h, cluster.shrink(full, cluster.W, h));
            return full;
        };
        const phone = new Phone({ log, onPicture: (jpeg) => {
            if (view !== 'mine' || parked.moving()) throw new Error('The car does not take a picture now.');
            const old = photo;
            photo = ready(jpeg, old && old.id === PHOTO_IDS[0] ? PHOTO_IDS[1] : PHOTO_IDS[0]);
            if (old) dropImage(old.id);
            if (board.on) board.replace(photo); else { delete results.cluster; board.start('picture', photo); }
        } });
        const phoneAt = (ip) => () => { phone.start(ip); };
        const showCluster = (what) => run('cluster', async () => {
            board.stop(); phone.stop(); delete results.cluster; view = null;
            if (!what) return;
            if (parked.moving()) { set('cluster', false, 'only while the car stands still'); return; }
            if (what === 'horse' && !horse) horse = ready(require('./horse'), HORSE_ID);
            view = what;
            if (what === 'table') board.start('table');
            else if (what === 'horse' || photo) board.start('picture', what === 'horse' ? horse : photo);
            if (what === 'mine') { const n = networks()[0]; if (n) await phone.start(n.ip); }
        });
        setInterval(() => {
            const why = (i) => (page !== i || ui.isVisible('MAIN') === false ? 'off' : parked.moving() ? 'stopped: the car moves' : null);
            web.setSharp(ctx.settings.get('webPicture') !== 'fast');
            if ((page === MARKETS || board.kind === 'table') && ui.isVisible('MAIN') !== false) market.start(); else market.stop();
            if (market.at && !results.market) set('market', true, 'received');
            if (live.on && why(PICTURE)) live.stop(why(PICTURE));
            if (web.on && why(WEB_PAGE)) web.stop(why(WEB_PAGE));
            if (view && why(CLUSTER)) { board.stop(why(CLUSTER)); phone.stop(); view = null; }
            if (board.on && board.shown && !results.cluster) set('cluster', null, 'sent and shown, says the cluster');
        }, 250);
        setInterval(() => { if (board.on) board.update(board.kind === 'table' ? cells() : null); }, 100);

        signals.watch('de.bmw.infotainment.controlelements.FrontCCU', '1', {
            statusRotaryEncoderState: (v) => inputs.knob(v), statusPushButtonsState: (v) => inputs.pushButtons(v),
        }, log).then((s) => { if (s.error) log.warn('controller: ' + s.error); });
        ctx.wheel.onInput((s) => inputs.wheel(s));
        ctx.onTouch((phase, x, y) => {
            const b = WEB_BOX, k = WEB_W / b.w;
            if (phase === 1) webTouch = page === WEB_PAGE && web.on && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
            if (webTouch) { web.touch(phase, (x - b.x) * k, (y - b.y) * k); return true; }
            if (phase === 1 && (page !== 2 || x < PAD.x || x > PAD.x + PAD.w || y < PAD.y || y > PAD.y + PAD.h)) return false;
            if (phase === 1) inputs.touch();
            finger = phase === 3 ? null : { x: Math.max(PAD.x, Math.min(PAD.x + PAD.w, x)), y: Math.max(PAD.y, Math.min(PAD.y + PAD.h, y)) };
            return true;
        });

        const open = (i) => { page = (i + TABS.length) % TABS.length; finger = null; };
        ctx.onTab(open);
        // the HMI's own buttons, for a unit without the GPU renderer: they run the page's first test
        const MAIN_ACTION = [() => { hellos++; }, () => {}, () => inputs.reset(), tone, mic, storage, show, myPage, () => market.select((market.selected + 1) % MARKET.length), () => showCluster({ table: 'horse', horse: 'mine', mine: null, off: 'table' }[view || 'off'])(), () => {}];
        ui.onClick('BTN_RUN', () => MAIN_ACTION[page]());
        ui.onClick('BTN_PAGE', () => open(page + 1));
        ctx.hideButton('BTN_RUN');

        const report = () => ['Hello World ' + VERSION].concat(
            Object.keys(TESTS).map((id) => { const r = results[id]; return TESTS[id] + ': ' + (r ? (r.ok === null ? '? ' : r.ok ? 'OK ' : 'NO ') + r.text : '-'); }),
            'Live data: ' + recorder.count + ' samples, ' + Math.ceil(recorder.bytes() / 1024) + ' KB' + (recorder.error ? ', ' + recorder.error : ''),
            'Inputs: ' + (Inputs.LIST.filter((i) => inputs.seen[i[0]]).map((i) => i[1]).join(', ') || '-'),
            (() => { const s = probe.system(); return 'System: node ' + s.node + ', user ' + s.user + ', groups ' + s.groups.join(' ') + ', memory ' + s.app + '/' + s.free + '/' + s.total + ' MB'; })(),
            micsNow.length ? micLine() : mics.length ? 'Mics: ' + mics.join(', ') : [],
            gpsNames.length ? 'GPS: ' + gpsNames.join('; ') : [], services.length ? 'Services: ' + services.join(' ') : []);

        /* ---------- drawing ---------- */
        const drawCode = (cv, q, x0, y0, m) => {
            const side = (q.size + 8) * m;
            cv.fillRect(x0, y0, side, side, '#ffffff');
            for (let y = 0; y < q.size; y++) {
                for (let x = 0; x < q.size;) {
                    let e = x;
                    while (e < q.size && q.get(e, y)) e++;
                    if (e > x) cv.fillRect(x0 + (x + 4) * m, y0 + (y + 4) * m, (e - x) * m, m, '#000000');
                    x = e + 1;
                }
            }
        };
        /** The code for the phone, left; which hotspot, right. */
        const phonePage = (cv, t) => {
            if (phone.url) {
                if (!phoneCode || phoneCode.url !== phone.url) phoneCode = { url: phone.url, q: qr.encode(Buffer.from(phone.url), { version: 5, ecl: 'M' }) };
                drawCode(cv, phoneCode.q, 60, 140, 7);
            } else {
                cv.roundRect(60, 140, 315, 315, 12, t.track);
                (phone.error ? ['Not possible now:', phone.error.slice(0, 28)] : ['No hotspot.', 'Connect the car', 'and the phone first.']).forEach((l, i) => cv.text(l, 84, 270 + i * 34, 24, t.text));
            }
            const list = networks();
            if (list.length > 1) G.segment(cv, t, 1204, 140, 346, 52, list.map((n) => ({ label: n.name, on: phone.ip === n.ip && phone.on, run: phoneAt(n.ip), key: 'net' + n.name })));
            else if (list.length) cv.text(list[0].name, 1210, 172, 24, t.text);
            if (!door()) ['Install "Phone door" from', 'the Store: without it the', 'phone cannot reach the car.'].forEach((l, i) => cv.text(l, 1210, 240 + i * 32, 24, t.warn));
        };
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
                const on = watchUntil > Date.now(), left = Math.ceil((watchUntil - Date.now()) / 60000);
                btn(cv, t, 700, 80, 300, on ? 'Stop watching' : 'Watch inputs', watchMics, 'watch', on);
                cv.text(on ? 'Now make a phone call through the car, then come back here. ' + left + ' min left.' : micsNow.length ? 'Results are on the Report page.' : 'Watch inputs shows which microphone the car uses. Nothing is recorded.', 60, 330, 26, on ? t.text : t.dim);
                micsNow.slice(0, 4).forEach((d, i) => {
                    const y = 382 + i * 38, s = seenMics[d.dev];
                    cv.circle(70, y - 8, 9, d.active ? '#3ecf6b' : s.uses ? t.warn : t.dim);
                    cv.text(d.name.slice(0, 34), 94, y, 24, t.text);
                    cv.text(d.dev, 620, y, 22, t.dim);
                    cv.text(d.active === null ? 'State not visible to the app' : d.active ? 'In use now, ' + s.format : s.uses ? 'Was in use ' + s.uses + (s.uses > 1 ? ' times, ' : ' time, ') + s.format : 'Not used', 800, y, 24, d.active ? '#3ecf6b' : t.dim);
                });
            },
            (cv, t) => {
                btn(cv, t, 60, 80, 300, 'Test storage', storage, 'storage');
                btn(cv, t, 380, 80, 300, 'Test internet', internet, 'internet');
                btn(cv, t, 700, 80, 260, 'API GET', get, 'get');
                btn(cv, t, 980, 80, 260, 'API POST', post, 'post');
                btn(cv, t, 1260, 80, 280, 'Find GPS', gps, 'gps');
                resultLine(cv, t, 'storage', 60, 210);
                resultLine(cv, t, 'internet', 60, 266);
                resultLine(cv, t, 'get', 800, 210);
                resultLine(cv, t, 'post', 800, 266);
                resultLine(cv, t, 'gps', 800, 322);
                const s = probe.system(), g = ctx.display && ctx.display.gpuStats;
                [['Node.js', s.node], ['App user', s.user === null ? '--' : s.user], ['App memory', s.app + ' MB'],
                    ['Free memory', s.free + ' of ' + s.total + ' MB'], ['Processor cores', s.cpus], ['Drawing', cv.own ? 'GPU' + (g && g.fps ? ', ' + Math.round(g.fps) + ' fps' : '') : 'software']]
                    .forEach((r, i) => {
                        const x = 60 + (i % 2) * 740, y = 390 + Math.floor(i / 2) * 44;
                        cv.text(r[0], x, y, 26, t.dim); cv.text(String(r[1]), x + 260, y, 26, t.text);
                    });
            },
            (cv, t) => {
                btn(cv, t, 60, 50, 300, pic ? 'Load again' : 'Load picture', show, 'picture', !live.on);
                G.button(cv, t, 380, 50, 300, 60, live.on ? 'Stop live camera' : 'Live camera', toggleLive, { key: 'live', primary: live.on });
                if (live.on) {
                    const p = live.picture();
                    if (p) {
                        // two ids in turn: a frame that shows a new picture is a new frame
                        const id = frame && frame.id === LIVE_IDS[0] ? LIVE_IDS[1] : LIVE_IDS[0];
                        setImage(id, p.w, p.h, p.data); frame = { id, w: p.w, h: p.h };
                        if (!results.live) set('live', true, p.w + ' x ' + p.h);
                    }
                    const s = live.stats(), ok = s.state === 'live', x = 60, w = 370;
                    cv.circle(720, 81, 9, ok ? '#ef2b2d' : t.warn);
                    cv.text(ok ? 'LIVE' : s.state === 'connecting' ? 'Connecting...' : s.state, 742, 90, 26, t.text, { font: 'bold' });
                    [['Shown', s.shown.toFixed(1) + ' fps'], ['From the camera', s.received.toFixed(1) + ' fps'], ['Skipped', String(s.dropped)], ['Size', s.w ? s.w + ' x ' + s.h : '--'],
                        ['Decoding', s.decodeMs ? Math.round(s.decodeMs) + ' ms' : '--'], ['Speed', Math.round(s.kbs) + ' KB/s'], ['Data used', s.mb.toFixed(1) + ' MB'],
                        ['Running', Math.floor(s.seconds / 60) + ':' + ('0' + s.seconds % 60).slice(-2)]].forEach((r, i) => {
                        const y = 172 + i * 44;
                        cv.text(r[0], x, y, 24, t.dim); cv.text(r[1], x + w, y, 26, t.text, { align: 'right', font: 'bold' });
                        if (i < 7) cv.fillRect(x, y + 14, w, 1, t.track);
                    });
                    const b = { x: 480, y: 130, w: 1060, h: 375 };
                    if (!frame) { cv.roundRect(b.x, b.y, b.w, b.h, 12, t.track); return; }
                    const k = Math.min(b.w / frame.w, b.h / frame.h), fw = frame.w * k, fh = frame.h * k;
                    cv.image(frame.id, b.x + (b.w - fw) / 2, b.y + (b.h - fh) / 2, fw, fh, 12);
                    return;
                }
                resultLine(cv, t, results.live && live.t0 > (pic ? pic.t : 0) ? 'live' : 'picture', 710, 89);
                const box = { x: 60, y: 140, w: 1480, h: 360 };
                if (!pic) { cv.roundRect(box.x, box.y, box.w, box.h, 12, t.track); return; }
                const k = Math.min(box.w / pic.w, box.h / pic.h), w = pic.w * k, h = pic.h * k;
                cv.image(pic.id, box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h, 12);
            },
            (cv, t) => {
                const b = WEB_BOX, s = web.on ? web.stats() : null, p = web.picture();
                if (p) {
                    // two sets of ids in turn: a frame that shows a new picture is a new frame
                    shotTurn ^= 1;
                    shot = tiles(p).map((q, i) => { const id = 900004 + shotTurn * 2 + i; setImage(id, q.w, q.h, q.data); return { id, x: q.x / p.w, w: q.w / p.w }; });
                }
                if (s) {
                    btn(cv, t, 60, 50, 200, 'Close page', myPage, 'web');
                    cv.circle(290, 81, 9, s.state === 'live' ? '#3ecf6b' : t.warn);
                    cv.text(s.state === 'live' ? 'Live' : s.state === 'starting' ? 'Starting the browser...' : 'Loading...', 310, 90, 26, t.text, { font: 'bold' });
                    if (s.state === 'live') {
                        [['Pictures', s.shown.toFixed(1) + ' /s'], ['Decoding', Math.round(s.decodeMs) + ' ms'], ['Picture', Math.round(s.kb) + ' KB'], ['Browser', s.memory === null ? '--' : s.memory + ' MB'], ['Memory free', s.free === null ? '--' : s.free + ' MB']]
                            .forEach((r, i) => { cv.text(r[0], 410 + i * 170, 72, 21, t.dim); cv.text(r[1], 410 + i * 170, 104, 26, t.text, { font: 'bold' }); });
                    }
                } else {
                    btn(cv, t, 60, 50, 200, 'My page', myPage, 'web', true);
                    btn(cv, t, 275, 50, 210, 'Web address', webAddress, 'webaddress');
                    resultLine(cv, t, 'web', 510, 89);
                }
                G.segment(cv, t, 1300, 52, 240, 56, [['Sharp', 'sharp'], ['Fast', 'fast']].map((q) => ({ label: q[0], on: web.sharp === (q[1] === 'sharp'), run: webPicture(q[1]) })));
                if (s && shot) shot.forEach((q) => cv.image(q.id, b.x + q.x * b.w, b.y, q.w * b.w, b.h, shot.length > 1 ? 0 : 12)); else cv.roundRect(b.x, b.y, b.w, b.h, 12, t.track);
            },
            (cv, t) => {
                const UP = '#3ecf6b', DOWN = '#ff5a5f', now = Date.now(), tone = (v) => (v > 0 ? UP : v < 0 ? DOWN : t.dim);
                const arrow = (x, y, v) => { if (v) cv.fill(v > 0 ? [[x, y], [x + 16, y], [x + 8, y - 14]] : [[x, y - 14], [x + 16, y - 14], [x + 8, y]], tone(v)); };
                const pct = (v) => (v > 0 ? '+' : '') + v.toFixed(2) + ' %';
                cv.text('Today', 676, 48, 20, t.dim, { align: 'right' });
                MARKET.forEach((m, i) => {
                    const y = 56 + i * 54, p = market.price(i), on = i === market.selected, fresh = p && now - p.movedAt < 700;
                    if (on) { cv.roundRect(50, y, 640, 50, 8, '#ffffff14'); cv.fillRect(50, y + 8, 4, 34, t.sel || t.accent); }
                    cv.text(m.name, 72, y + 34, 26, on ? t.text : t.dim);
                    cv.text(p ? m.sign + ' ' + money(p.last, m.digits) : '--', 500, y + 34, 28, fresh ? tone(p.moved) : t.text, { align: 'right', font: 'bold' });
                    if (p) { arrow(530, y + 32, p.change); cv.text(pct(p.change), 676, y + 34, 24, tone(p.change), { align: 'right' }); }
                    if (cv.target) cv.target(50, y, 640, 50, () => market.select(i), 'market' + i, 8);
                });
                const m = MARKET[market.selected], p = market.price(market.selected), g = RANGES[market.range], pts = market.points();
                cv.text(m.name, 740, 78, 24, t.dim);
                cv.text(p ? m.sign + ' ' + money(p.last, m.digits) : '--', 740, 132, 52, t.text, { font: 'bold' });
                G.segment(cv, t, 1220, 56, 320, 52, Object.keys(RANGES).map((k) => ({ label: k, on: k === market.range, run: () => market.setRange(k) })));
                const ys = (pts || []).map((q) => q[1]), chart = { xMin: -g.hours, xMax: 0, xStep: g.step, xFmt: (h) => (h ? g.label(h) : 'now'), padLeft: 90, padBottom: 30, empty: pts ? 'No prices' : market.error ? 'No connection' : 'Loading...' };
                let up = 0;
                if (ys.length > 1) {
                    const lo = Math.min.apply(null, ys), hi = Math.max.apply(null, ys), step = G.niceStep(Math.max(hi - lo, hi * 1e-4), 4), digits = Math.max(0, Math.min(4, Math.ceil(-Math.log10(step) + 0.3)));
                    up = ys[ys.length - 1] - ys[0];
                    Object.assign(chart, { yMin: Math.floor(lo / step) * step, yMax: Math.ceil(hi / step) * step, yStep: step, yFmt: (v) => money(v, digits), series: [{ pts, color: tone(up), width: 3, fill: 0.14 }] });
                    arrow(1050, 130, up); cv.text(pct((ys[ys.length - 1] / ys[0] - 1) * 100), 1074, 132, 26, tone(up), { font: 'bold' });
                    cv.text('Last ' + { '1D': '24 hours', '1W': '7 days', '1M': '30 days', '1Y': '12 months' }[market.range], 1050, 100, 20, t.dim);
                } else Object.assign(chart, { yMin: 0, yMax: 1, yFmt: () => '' });
                const c = G.chart(cv, t, 730, 150, 810, 320, chart);
                if (ys.length > 1) {
                    const y = c.Y(ys[ys.length - 1]), beat = (now % 2000) / 2000;
                    cv.circle(c.X(0), y, 6 + beat * 10, G.withAlpha(tone(up), 0.4 * (1 - beat))); cv.circle(c.X(0), y, 6, tone(up));
                }
                const age = market.at ? Math.round((now - market.at) / 1000) : null;
                cv.circle(746, 495, 6, market.error ? t.crit : age === null ? t.warn : UP);
                cv.text((market.error ? 'No connection: ' + market.error : age === null ? 'Connecting...' : 'Live') + (age > 5 ? ', prices ' + (age < 120 ? age + ' s' : Math.round(age / 60) + ' min') + ' old' : '') + '. Source: Kraken' + (m.token ? ', token that follows the share' : ''), 762, 502, 20, t.dim);
            },
            (cv, t) => {
                G.segment(cv, t, 60, 52, 640, 56, [['Off', null], ['Live table', 'table'], ['Black horse', 'horse'], ['From phone', 'mine']].map((q) => ({ label: q[0], on: view === q[1], run: showCluster(q[1]), key: 'cluster' + q[0] })));
                const said = !board.on && results.cluster && !results.cluster.ok ? results.cluster.text : board.state;
                if (board.on || (said !== 'off' && view !== 'mine')) {
                    cv.circle(740, 81, 9, board.shown ? '#3ecf6b' : t.warn);
                    cv.text(said.charAt(0).toUpperCase() + said.slice(1), 762, 90, 24, t.text);
                }
                if (board.shown && results.cluster && results.cluster.ok === null) {
                    cv.text('Do you see it?', 1110, 90, 26, t.dim);
                    btn(cv, t, 1270, 50, 130, 'Yes', () => set('cluster', true, 'seen in the car'), 'cyes');
                    btn(cv, t, 1415, 50, 130, 'No', () => set('cluster', false, 'accepted, but not seen'), 'cno');
                }
                const x = (1600 - cluster.W) / 2, y = 140;
                const still = view === 'horse' ? horse : view === 'mine' ? photo : null;
                if (view === 'mine') phonePage(cv, t);
                if (view === 'table') cluster.table(cv, x, y, cells());
                else if (still) cv.image(still.id, x, y, cluster.W, Math.round(cluster.W * still.h / still.w), 12);
                else if (view === 'mine') {
                    cv.roundRect(x, y, cluster.W, 335, 12, t.track);
                    ['1.  Put the phone and the car on the same hotspot', '2.  Scan the code with the phone', '3.  Choose a picture or write a text'].forEach((l, i) => cv.text(l, x + 60, y + 118 + i * 56, 26, t.text));
                }
                else {
                    cv.roundRect(x, y, cluster.W, cluster.H, 24, t.track);
                    cv.text('To see it in the car, choose there:', 800, y + 140, 26, t.text, { align: 'center' });
                    cv.text('Instrument cluster > Central display area > Map view', 800, y + 182, 24, t.dim, { align: 'center' });
                    return;
                }
                if (view !== 'mine') cv.text('Preview', x - 24, y + 30, 22, t.dim, { align: 'right' });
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
                drawCode(cv, code.q, 60, 80, 4);
                cv.text('Scan with your phone to copy the results', 540, 110, 28, t.text, { font: 'bold' });
                lines.slice(1, SHOWN).forEach((l, i) => cv.text(l.length > 78 ? l.slice(0, 75) + '...' : l, 540, 143 + i * 25, 20, t.dim));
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
