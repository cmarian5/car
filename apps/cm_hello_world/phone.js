'use strict';
/**
 * phone.js - takes a picture straight from a phone on the hotspot: a small page behind a QR code. The picture goes from
 * the phone to this app over the Wi-Fi, not over the internet, and is kept in memory only. The page is there only while
 * it is started, and only for who has the code (a random key in the address). The head unit's firewall lets a phone in
 * with the tool cm-phone-door (native/cm_phone_door).
 */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');

const PORT = 39471, W = 1088, H = 480, MAX_BYTES = 2 * 1048576, DOOR = '/var/opt/cm-phone-door/current';
const PRIVATE = /^(::ffff:)?(10\.|192\.168\.|169\.254\.|127\.|172\.(1[6-9]|2\d|3[01])\.)/;
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return {}; } };

/** Where a phone can reach the head unit: [{ name, ip }], the phone's own hotspot first. */
function networks(opts) {
    const o = opts || {}, dir = o.dir || '/run/mgu-uplink/', list = o.interfaces || os.networkInterfaces(), out = [];
    const ipOf = (n) => ((list[n] || []).find((a) => a.family === 'IPv4' && PRIVATE.test(a.address)) || {}).address;
    const lease = json(dir + 'lease.json'), device = json(dir + 'status.json').device, cable = device && /^(usb|usbecm|netdev)$/.test(device.kind);
    if (!cable && /^(wlan\d|vethuplink)$/.test(lease.interface) && PRIVATE.test(lease.ip)) out.push({ name: "Phone's hotspot", ip: lease.ip });
    if (ipOf('wlan_bridge')) out.push({ name: "Car's hotspot", ip: ipOf('wlan_bridge') });
    if (!out.length && process.platform !== 'linux') {                  // a PC with the emulator
        const n = Object.keys(list).find((k) => ipOf(k) && !list[k][0].internal);
        out.push({ name: 'This PC', ip: n ? ipOf(n) : '127.0.0.1' });
    }
    return out;
}
/** False when the tool that opens the firewall is not installed. */
const door = () => process.platform !== 'linux' || fs.existsSync(DOOR);

class Phone {
    /** onPicture(jpeg) shows it, or throws with a text for the phone */
    constructor(opts) {
        this.log = opts.log || { info() {}, warn() {} }; this.onPicture = opts.onPicture; this.port = opts.port === undefined ? PORT : opts.port;
        this.key = crypto.randomBytes(16).toString('hex'); this.server = null; this.url = null; this.error = null; this.sockets = new Set();
    }
    get on() { return !!this.server; }
    start(ip) {
        this.stop();
        const server = this.server = http.createServer((q, r) => this._answer(q, r));
        server.maxConnections = 8; server.setTimeout(20000);
        server.on('connection', (s) => { this.sockets.add(s); s.on('close', () => this.sockets.delete(s)); });
        return new Promise((resolve) => {
            server.on('error', (e) => { this.log.warn('phone page: ' + e.message); if (this.server === server) { this.stop(); this.error = e.message; } resolve(false); });
            server.listen(this.port, ip, () => { if (this.server === server) { this.ip = ip; this.url = 'http://' + ip + ':' + server.address().port + '/' + this.key; } resolve(true); });
        });
    }
    stop() {
        const s = this.server;
        this.server = null; this.url = null; this.error = null;
        if (!s) return;
        try { s.close(); } catch (e) { /* not listening yet */ }
        this.sockets.forEach((c) => c.destroy());
    }
    _answer(q, r) {
        const end = (code, type, text) => {
            r.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
                'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob:; connect-src 'self'", Connection: 'close' });
            r.end(text);
        };
        const key = Buffer.from(String(q.url).slice(1)), mine = Buffer.from(this.key);
        if (!PRIVATE.test(q.socket.remoteAddress || '') || key.length !== mine.length || !crypto.timingSafeEqual(key, mine)) { end(404, 'text/plain', 'Scan the code in the car again.'); q.resume(); return; }
        if (q.method === 'GET') { end(200, 'text/html', PAGE); return; }
        if (q.method !== 'POST') { end(405, 'text/plain', 'not possible'); q.resume(); return; }
        const parts = [];
        let size = 0;
        q.on('data', (c) => { size += c.length; if (size <= MAX_BYTES) parts.push(c); else if (parts.length) { parts.length = 0; end(413, 'text/plain', 'The picture is too large.'); } });
        q.on('end', () => {
            if (size > MAX_BYTES || !this.server) return;
            try { this.onPicture(Buffer.concat(parts)); } catch (e) { end(400, 'text/plain', e.message); return; }
            end(200, 'text/plain', 'ok');
        });
        q.on('error', () => {});
    }
}

// the phone crops the picture to the cluster's size itself, so little is sent and the head unit has little to do
const PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Picture for the cluster</title><style>
*{box-sizing:border-box}body{margin:0 auto;max-width:640px;padding:24px 16px;background:#0b0e13;color:#f4f7fb;font:17px/1.4 system-ui,sans-serif}
h1{font-size:22px;margin:0 0 16px}canvas{width:100%;display:block;border-radius:12px;background:#000;touch-action:none}
label.b,button{display:block;width:100%;padding:16px;margin:16px 0;border:0;border-radius:12px;font:600 17px system-ui,sans-serif;text-align:center;color:#fff;background:#232b38}
button{background:#1c69d4}button:disabled{opacity:.5}input[type=file]{position:absolute;opacity:0;width:1px;height:1px}input[type=file]:focus+label{outline:3px solid #81c4ff}
input[type=range]{width:100%;margin:20px 0 4px}#s{min-height:24px;color:#a9b4c4}.e [hidden]{display:none}[hidden]{display:none!important}</style></head><body>
<h1>Picture for the cluster</h1><div id="v" hidden><canvas id="c" width="${W}" height="${H}"></canvas><input id="z" type="range" min="0" max="1000" aria-label="Size"></div>
<input id="f" type="file" accept="image/*"><label class="b" for="f" id="l">Choose a picture</label><button id="b" hidden>Show in the car</button><div id="s" role="status"></div><script>
var W=${W},H=${H},$=function(i){return document.getElementById(i)},c=$('c'),g=c.getContext('2d'),im=null,k=1,lo=1,hi=1,x=0,y=0,p=null;
function say(t){$('s').textContent=t}
function draw(){var w=im.naturalWidth*k,h=im.naturalHeight*k;x=w>W?Math.min(0,Math.max(W-w,x)):(W-w)/2;y=h>H?Math.min(0,Math.max(H-h,y)):(H-h)/2;g.fillStyle='#000';g.fillRect(0,0,W,H);g.imageSmoothingQuality='high';g.drawImage(im,x,y,w,h)}
function size(n){var cx=(W/2-x)/k,cy=(H/2-y)/k;k=n;x=W/2-cx*k;y=H/2-cy*k;draw()}
$('f').onchange=function(){var f=this.files[0];if(!f)return;var n=new Image(),u=URL.createObjectURL(f);n.onload=function(){im=n;var a=W/n.naturalWidth,b=H/n.naturalHeight;lo=Math.min(a,b);k=Math.max(a,b);hi=k*4;x=(W-n.naturalWidth*k)/2;y=(H-n.naturalHeight*k)/2;$('z').value=1000*Math.log(k/lo)/Math.log(hi/lo);draw();$('v').hidden=$('b').hidden=false;$('l').textContent='Choose another picture';say('Drag to move it, slide to change its size.')};n.onerror=function(){say('This phone cannot open that file as a picture.')};n.src=u};
$('z').oninput=function(){size(lo*Math.pow(hi/lo,this.value/1000))};
c.onpointerdown=function(e){p=[e.clientX,e.clientY];c.setPointerCapture(e.pointerId)};
c.onpointermove=function(e){if(!p)return;var s=W/c.clientWidth;x+=(e.clientX-p[0])*s;y+=(e.clientY-p[1])*s;p=[e.clientX,e.clientY];draw()};
c.onpointerup=c.onpointercancel=function(){p=null};
$('b').onclick=function(){var b=this;b.disabled=true;say('Sending...');c.toBlob(function(d){fetch(location.pathname,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:d}).then(function(r){return r.text().then(function(t){say(r.ok?'Sent to the car.':t)})}).catch(function(){say('The car does not answer. Is Cluster > My picture still open there?')}).then(function(){b.disabled=false})},'image/jpeg',.9)};
</script></body></html>`;

module.exports = { Phone, networks, door, PORT, W, H, PAGE };
