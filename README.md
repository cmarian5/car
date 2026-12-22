# iDrive apps

Unofficial apps for BMW iDrive 7 head units (MGU), installed with the
[MGU Store](https://github.com/robertnisipeanu/mgu-store). Not affiliated with BMW. Use at your own risk.

| App | What it does |
|---|---|
| Hello World (`cm_hello_world`) | Test app: live car data, and tests for the controller, touch, sound, microphone access, storage and internet, with the results as a QR code. Sends nothing to the car's control units; plays a test tone and goes online only when you press the button. |

## Install

In the Store: **Sources > Add source**, enter `cmarian5/car`, choose **Branch** and `main`, then install the app.
The head unit builds it with the BMW SDK already on it. This repository contains no BMW SDK files.

## Credits

`kit/` comes from [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) by cauliflowermossgrape
(MIT, see `kit/LICENSE`). The test tone follows the player calls of
[Beem-Net](https://github.com/waliworld/Beem-Net) (MIT, Leon Pllana). Fonts keep their own licenses.

## Tests

`node tests/test_hello_world.js`
