'use strict';
/** probe.js - what this unit lets the app use. Looks only: opens no microphone and records nothing. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');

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

/** The unit's audio, media player and speech interfaces with their methods; saved to `out` in full. */
function interfaces(out, file) {
    const text = read(file || CATALOG);
    if (text === null) throw new Error('the catalog is not readable for apps');
    const all = JSON.parse(text).interfaces || {}, found = {};
    Object.keys(all).filter((n) => /mediaplayer|audio|speech|voice|microphone|\.am\./i.test(n)).sort().forEach((n) => { found[n] = all[n]; });
    if (out) fs.writeFileSync(out, JSON.stringify(found, null, 1));
    return { total: Object.keys(all).length, names: Object.keys(found) };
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
        const req = (get || https.get)('https://raw.githubusercontent.com/cmarian5/car/main/mgu-repo.json', (res) => {
            res.resume();
            if (res.statusCode === 200) resolve(Date.now() - t0); else reject(new Error('answer ' + res.statusCode));
        });
        const timer = setTimeout(() => req.destroy ? req.destroy(new Error('no answer in 8 s')) : req.abort(), 8000);
        req.on('error', (e) => { clearTimeout(timer); reject(e); });
        req.on('close', () => clearTimeout(timer));
    });
}

function system() {
    const mb = (b) => Math.round(b / 1048576);
    return {
        node: process.version, user: process.getuid ? process.getuid() : null, groups: process.getgroups ? process.getgroups() : [],
        app: mb(process.memoryUsage().rss), free: mb(os.freemem()), total: mb(os.totalmem()), cpus: os.cpus().length,
    };
}

module.exports = { microphones, interfaces, storage, internet, system };
