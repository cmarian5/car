'use strict';
/**
 * phone.js - takes a picture, or a text while it is typed, straight from a phone on the hotspot: a small page behind a QR
 * code. The phone draws the text, in its own fonts, and sends it as a picture too. The picture goes from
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
                'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob:; connect-src 'self'", Connection: code === 200 ? 'keep-alive' : 'close' });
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

// the phone draws the picture in the cluster's size itself, so little is sent and the head unit has little to do. A text
// stays within the middle 760 px: BMW's gauges cover the sides.
const PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>For the cluster</title><style>
*{box-sizing:border-box}body{margin:0 auto;max-width:640px;padding:16px;background:#0b0e13;color:#f4f7fb;font:17px/1.4 system-ui,sans-serif}
[hidden]{display:none!important}canvas{width:100%;display:block;border-radius:12px;background:#000;touch-action:none}
label.b,button{display:block;width:100%;padding:16px;margin:16px 0;border:0;border-radius:12px;font:600 17px system-ui,sans-serif;text-align:center;color:#fff;background:#232b38}
#b{background:#1c69d4}button:disabled{opacity:.5}input[type=file]{position:absolute;opacity:0;width:1px;height:1px}input[type=file]:focus+label,button:focus-visible,textarea:focus{outline:3px solid #81c4ff}
.r{display:flex;gap:8px;margin:0 0 16px}.r button{margin:0;padding:12px 4px;flex:1}.r button[aria-pressed=true]{background:#1c69d4}
#fonts{flex-wrap:wrap}#fonts button{flex:1 0 30%}#cols button,#cols input{flex:1;height:44px;min-width:0;padding:0;margin:0;border:2px solid #3a4557;border-radius:10px}#cols input{background:none}#cols button[aria-pressed=true]{border-color:#81c4ff;outline:2px solid #81c4ff}
textarea{width:100%;height:96px;padding:12px;margin:16px 0 8px;border:1px solid #3a4557;border-radius:12px;background:#151b25;color:#fff;font:20px system-ui,sans-serif;resize:vertical}
input[type=range]{width:100%;margin:12px 0 16px}.h{color:#a9b4c4;margin:0 0 4px;font-size:15px}#s{min-height:24px;color:#a9b4c4}</style></head><body>
<div class="r"><button id="mt" aria-pressed="true">Text</button><button id="mp" aria-pressed="false">Picture</button></div>
<canvas id="c" width="${W}" height="${H}"></canvas>
<div id="t"><textarea id="x" maxlength="300" placeholder="Write here" aria-label="Text"></textarea>
<label class="h" for="n">Size</label><input id="n" type="range" min="28" max="240" value="96">
<div class="h">Colour</div><div class="r" id="cols"></div><div class="h">Style</div><div class="r" id="fonts"></div></div>
<div id="p" hidden><input id="z" type="range" min="0" max="1000" aria-label="Size" hidden>
<input id="f" type="file" accept="image/*"><label class="b" for="f" id="l">Choose a picture</label><button id="b" hidden>Show in the car</button></div><div id="s" role="status"></div><script>
var W=${W},H=${H},SAFE=760,$=function(i){return document.getElementById(i)},c=$('c'),g=c.getContext('2d'),im=null,k=1,lo=1,hi=1,x=0,y=0,p=null,text=true,busy=false,next=false,timer=0;
var COLS=[['White','#ffffff'],['Yellow','#ffd400'],['Orange','#ff8a1e'],['Red','#ff3b3b'],['Green','#3ecf6b'],['Blue','#4aa3ff'],['Pink','#ff6bd5']],col=COLS[0][1];
var FONTS=[['Normal','400','system-ui,sans-serif'],['Bold','800','system-ui,sans-serif'],['Italic','italic 600','system-ui,sans-serif'],['Serif','600','Georgia,serif'],['Typewriter','600','Courier New,monospace'],['Handwriting','600','Snell Roundhand,Dancing Script,cursive']],font=FONTS[1];
function say(t){$('s').textContent=t}
function post(){return new Promise(function(ok){c.toBlob(ok,'image/jpeg',.92)}).then(function(d){return fetch(location.pathname,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:d})}).then(function(r){return r.text().then(function(t){if(!r.ok)throw{say:t}})})}
function lost(e){return e&&e.say||'The car does not answer. Is Cluster > From phone still open there?'}
// one picture on its way at a time, then the newest: typing fast skips steps, never the last one
function live(){clearTimeout(timer);if(busy){next=true;return}busy=true;next=false;post().then(function(){busy=false;say('Live: the car has your text');if(next&&text)live()},function(e){busy=false;say(lost(e));if(text)timer=setTimeout(live,2000)})}
function lines(s){var out=[];g.font=font[1]+' '+s+'px '+font[2];$('x').value.split('\\n').forEach(function(q){var l='';q.split(' ').forEach(function(w){var v=l?l+' '+w:w;if(g.measureText(v).width<=SAFE){l=v;return}if(l)out.push(l);l='';Array.from(w).forEach(function(h){if(l&&g.measureText(l+h).width>SAFE){out.push(l);l=''}l+=h})});out.push(l)});return out}
function write(){var s=+$('n').value,l=lines(s);while(l.length*s*1.2>H-24&&s>16){s=Math.floor(s*.94);l=lines(s)}g.fillStyle='#000';g.fillRect(0,0,W,H);g.fillStyle=col;g.textAlign='center';g.textBaseline='middle';l.forEach(function(q,i){g.fillText(q,W/2,H/2+(i-(l.length-1)/2)*s*1.2)})}
function typed(){write();live()}
function pick(box,list,make,use){list.forEach(function(q,i){var b=document.createElement('button');make(b,q);b.onclick=function(){use(q);[].forEach.call(box.querySelectorAll('button'),function(o){o.setAttribute('aria-pressed',o===b)});typed()};b.setAttribute('aria-pressed',(box===$('cols')?i===0:i===1));box.appendChild(b)})}
pick($('cols'),COLS,function(b,q){b.style.background=q[1];b.setAttribute('aria-label',q[0])},function(q){col=q[1]});
var own=document.createElement('input');own.type='color';own.value='#ffffff';own.setAttribute('aria-label','Own colour');own.oninput=function(){col=own.value;[].forEach.call($('cols').querySelectorAll('button'),function(o){o.setAttribute('aria-pressed',false)});typed()};$('cols').appendChild(own);
pick($('fonts'),FONTS,function(b,q){b.textContent=q[0];b.style.font=q[1]+' 16px '+q[2]},function(q){font=q});
$('x').oninput=$('n').oninput=typed;
function mode(t){text=t;next=false;clearTimeout(timer);$('t').hidden=!t;$('p').hidden=t;$('mt').setAttribute('aria-pressed',t);$('mp').setAttribute('aria-pressed',!t);say('');if(t){write();if($('x').value)live()}else if(im)draw();else{g.fillStyle='#000';g.fillRect(0,0,W,H)}}
$('mt').onclick=function(){mode(true)};$('mp').onclick=function(){mode(false)};write();
function draw(){var w=im.naturalWidth*k,h=im.naturalHeight*k;x=w>W?Math.min(0,Math.max(W-w,x)):(W-w)/2;y=h>H?Math.min(0,Math.max(H-h,y)):(H-h)/2;g.fillStyle='#000';g.fillRect(0,0,W,H);g.imageSmoothingQuality='high';g.drawImage(im,x,y,w,h)}
function size(n){var cx=(W/2-x)/k,cy=(H/2-y)/k;k=n;x=W/2-cx*k;y=H/2-cy*k;draw()}
$('f').onchange=function(){var f=this.files[0];if(!f)return;var n=new Image(),u=URL.createObjectURL(f);n.onload=function(){im=n;var a=W/n.naturalWidth,b=H/n.naturalHeight;lo=Math.min(a,b);k=Math.max(a,b);hi=k*4;x=(W-n.naturalWidth*k)/2;y=(H-n.naturalHeight*k)/2;$('z').value=1000*Math.log(k/lo)/Math.log(hi/lo);if(!text)draw();$('z').hidden=$('b').hidden=false;$('l').textContent='Choose another picture';say('Drag to move it, slide to change its size.')};n.onerror=function(){say('This phone cannot open that file as a picture.')};n.src=u};
$('z').oninput=function(){size(lo*Math.pow(hi/lo,this.value/1000))};
c.onpointerdown=function(e){if(text||!im)return;p=[e.clientX,e.clientY];c.setPointerCapture(e.pointerId)};
c.onpointermove=function(e){if(!p||text)return;var s=W/c.clientWidth;x+=(e.clientX-p[0])*s;y+=(e.clientY-p[1])*s;p=[e.clientX,e.clientY];draw()};
c.onpointerup=c.onpointercancel=function(){p=null};
$('b').onclick=function(){var b=this;b.disabled=true;say('Sending...');post().then(function(){say('Sent to the car.')},function(e){say(lost(e))}).then(function(){b.disabled=false})};
</script></body></html>`;

module.exports = { Phone, networks, door, PORT, W, H, PAGE };
