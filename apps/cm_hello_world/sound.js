'use strict';
/**
 * sound.js - a test tone through BMW's DynamicMediaPlayer, and the audio manager's list of sources (read only).
 * The call sequence follows Beem-Net's src/id8_vehicle_audio.js (MIT, Leon Pllana), used on iDrive 8 cars.
 * Whether an iDrive 7 unit offers this player is what the test finds out.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const PLAYER = 'de.bmw.infotainment.entertainment.dynamicmediaplayer.DynamicMediaPlayer';
const PLAYER_INSTANCE = 'DynamicMediaPlayerTempMedia';
const MANAGER = 'org.genivi.am.commandinterface.CommandControl';
const RATE = 48000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const good = (r) => !!r && (r.dynMediaPlayerError === 'OK' || r.dynMediaPlayerError === 0);

/** A quiet 440 Hz tone, faded in and out: 16-bit stereo WAV. */
function makeWav(seconds) {
    const n = Math.round(RATE * seconds), fade = RATE * 0.05, b = Buffer.alloc(44 + n * 4);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 4, 28);
    b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 4, 40);
    for (let i = 0; i < n; i++) {
        const gain = 0.12 * Math.min(1, i / fade, (n - 1 - i) / fade);
        const v = Math.round(32767 * gain * Math.sin(2 * Math.PI * 440 * i / RATE));
        b.writeInt16LE(v, 44 + i * 4); b.writeInt16LE(v, 46 + i * 4);
    }
    return b;
}

/** A proxy whose service answers, or an error that says it is not there. */
async function connect(signals, iface, instance, waitMs) {
    let proxy;
    try { proxy = await signals.proxy(iface, instance); } catch (e) { throw new Error('not offered to apps on this unit'); }
    let up = false;
    await signals.onAvailable(proxy, (v) => { up = !!v; });
    for (const end = Date.now() + waitMs; !up;) {
        if (Date.now() > end) throw new Error('the service does not answer');
        await sleep(50);
    }
    return proxy;
}
const close = (p) => Promise.resolve().then(() => p && p.shutdown && p.shutdown()).catch(() => {});

/** Plays the tone; resolves when it was handed over and the sound was given back. o.allowed(): false stops it. */
async function playTone(signals, o) {
    o = Object.assign({ waitMs: 3500, playMs: 2000, dir: fs.existsSync('/dev/shm') ? '/dev/shm' : os.tmpdir(), allowed: () => true }, o);
    const check = () => { if (!o.allowed()) throw new Error('stopped: page left or car moving'); };
    let proxy = null, token = null, dir = null, beat = null, listed = false;
    const call = (m, a) => signals.call(proxy, m, a, 2000);
    const retry = async (m, a) => {
        for (const end = Date.now() + o.waitMs; ;) {
            check();
            const r = await call(m, a);
            if (good(r)) return;
            const why = r && r.dynMediaPlayerError;
            if (why !== 'CONNECTION_STATE_NOT_VALID' || Date.now() > end) throw new Error(m + ' refused: ' + why);
            await sleep(150);
        }
    };
    try {
        check();
        proxy = await connect(signals, PLAYER, PLAYER_INSTANCE, o.waitMs);
        // the player runs as another user: the file has to be readable for it
        dir = fs.mkdtempSync(path.join(o.dir, 'cm-tone-'));
        fs.chmodSync(dir, 0o755);
        const file = path.join(dir, 'tone.wav'), wav = makeWav(1.5);
        fs.writeFileSync(file, wav); fs.chmodSync(file, 0o644);
        check();
        const f = await call('getAudioFocus', { clientId: 'cm_hello_world', clientName: 'Hello World', timeOutHeartBeatTimer: 0 });
        if (f && f.token) token = f.token;
        if (!good(f) || !token) throw new Error('sound refused: ' + (f && f.dynMediaPlayerError));
        beat = setInterval(() => { call('heartBeat', { token }).catch(() => {}); }, 1500);
        const id = Buffer.from([3, 0xa1, 0, 1]);
        listed = true;
        await retry('createPlaylist', { token, newPlaylist: [{ id, pos: 1, metadata: [
            { key: 'FILE_SIZE', value: { numeric: wav.length } }, { key: 'ITEM_ID', value: { id: Buffer.from(id) } },
            { key: 'FILE_NAME', value: { stringValue: file } }] }] });
        await retry('setCurrentItemPositionAndTime', { token, newPosition: 1, newTimeElapsed: 0 });
        for (const end = Date.now() + o.playMs; Date.now() < end;) { check(); await sleep(50); }
    } finally {
        clearInterval(beat);
        if (token) {
            if (listed) await call('createPlaylist', { token, newPlaylist: [] }).catch(() => {});
            await call('releaseAudioFocus', { token }).catch(() => {});
        }
        await close(proxy);
        if (dir) {
            try { fs.unlinkSync(path.join(dir, 'tone.wav')); } catch (e) { /* not written */ }
            try { fs.rmdirSync(dir); } catch (e) { /* in use */ }
        }
    }
}

/** The names of the car's sound sources. Asks only, changes nothing. */
async function sources(signals, waitMs) {
    const proxy = await connect(signals, MANAGER, '1', waitMs || 3500);
    try {
        const r = await signals.call(proxy, 'getListMainSources', {}, 3000);
        const list = Array.isArray(r) ? r : Object.keys(r || {}).map((k) => r[k]).find(Array.isArray);
        if (!list) throw new Error('unexpected answer');
        return list.map((s) => String((s && s.name) || '')).filter(Boolean).sort();
    } finally { await close(proxy); }
}

module.exports = { makeWav, playTone, sources };
