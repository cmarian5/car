'use strict';
// Hello World: a greeting, a button that counts taps, and live speed and rpm. Read-only: sends nothing to the car.
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const Car = require('./kit/car');

mgu.run({
    async start(ctx) {
        const car = new Car(ctx, ['rpm', 'speed']);
        let hellos = 0;
        ctx.ui.onClick('BTN_HELLO', () => { hellos++; ctx.log.info('hello ' + hellos); });

        ctx.loop('MAIN', 10, () => {
            const t = ctx.theme(), d = car.data();
            const cv = ctx.canvas(1600, 520).clear(t.bg);
            G.frame(cv, t, ['Hello World'], 0, [d.demo && { text: 'DEMO' }]);
            cv.text('Hello World!', 800, 170, 88, t.text, { align: 'center', font: 'bold' });
            cv.text('Hellos: ' + hellos, 800, 240, 36, t.dim, { align: 'center', font: 'label' });
            G.stat(cv, t, 380, 290, 400, 190, { label: 'Speed', value: d.speed, decimals: 0, unit: 'km/h' });
            G.stat(cv, t, 820, 290, 400, 190, { label: 'Engine', value: d.rpm, decimals: 0, unit: 'rpm' });
            return ctx.ui.image('MAIN_GFX', cv);
        });
    },
});
