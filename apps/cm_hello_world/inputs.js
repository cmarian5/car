'use strict';
/** inputs.js - turns the raw controller, touch and steering-wheel messages into "seen" ticks and a log. */
const PUSH = { DREHGEBER_KURZ_GEDRUECKT: 1, DREHGEBER_LANG_GEDRUECKT: 2 };
const TILT = { NORD: 'up', OST: 'right', SUED: 'down', WEST: 'left' };
const TILT_NUM = { 1: 'up', 2: 'up', 4: 'right', 5: 'right', 7: 'down', 8: 'down', 10: 'left', 11: 'left' };

class Inputs {
    constructor() { this.last = null; this.buttons = null; this.wheelLast = {}; this.reset(); }
    reset() { this.seen = {}; this.log = []; this.turned = 0; }
    add(key, text) {
        this.seen[key] = true;
        this.log.unshift(text);
        if (this.log.length > 6) this.log.pop();
    }
    /** FrontCCU.statusRotaryEncoderState */
    knob(v) {
        if (!v) return;
        const pos = v.frontRotaryEncoderOperation, pb = v.frontRotaryEncoderPushButton, df = v.frontRotaryEncoderDeflection;
        const press = typeof pb === 'number' ? (pb === 1 || pb === 2 ? pb : 0) : PUSH[pb] || 0;
        const m = /^(NORD|OST|SUED|WEST)_(KURZ|LANG)/.exec(df);
        const tilt = typeof df === 'number' ? TILT_NUM[df] || null : m ? TILT[m[1]] : null;
        const was = this.last;
        this.last = { pos, press, tilt };
        // the first message is only where the knob is now
        if (!was) return;
        if (typeof pos === 'number' && typeof was.pos === 'number' && pos !== 65535 && was.pos !== 65535) {
            const d = ((pos - was.pos + 32768) & 0xffff) - 32768;
            if (d && Math.abs(d) <= 24) { this.turned += d; this.add('turn', 'Knob turned ' + (d > 0 ? 'right ' : 'left ') + Math.abs(d)); }
        }
        if (press && !was.press) this.add('press', 'Knob pressed');
        if (press === 2 && was.press !== 2) this.add('long', 'Knob held');
        if (tilt && tilt !== was.tilt) this.add(tilt, 'Knob pushed ' + tilt);
    }
    /** FrontCCU.statusPushButtonsState: the buttons round the knob, logged as the car names them */
    pushButtons(v) {
        if (!v) return;
        const was = this.buttons;
        this.buttons = Object.assign({}, v);
        if (was) Object.keys(v).filter((k) => /Button/.test(k) && String(v[k]) !== String(was[k]))
            .forEach((k) => this.add('buttons', k.replace(/^frontOperation/, '') + ': ' + v[k]));
    }
    wheel(s) {
        const was = this.wheelLast;
        this.wheelLast = Object.assign({}, s);
        if (s.steps && s.steps !== was.steps) this.add('roller', 'Wheel roller ' + (s.steps > 0 ? '+' : '') + s.steps);
        if (s.press && !was.press) this.add('roller', 'Wheel roller pressed');
        if (s.menu && !was.menu) this.add('wheelMenu', 'Wheel menu button');
    }
    touch() { this.add('touch', 'Screen touched'); }
}
Inputs.LIST = [['turn', 'Knob turn'], ['press', 'Knob press'], ['long', 'Knob hold'], ['up', 'Push up'], ['down', 'Push down'], ['left', 'Push left'],
    ['right', 'Push right'], ['buttons', 'Buttons by the knob'], ['touch', 'Touch'], ['roller', 'Wheel roller'], ['wheelMenu', 'Wheel menu button']];

module.exports = Inputs;
