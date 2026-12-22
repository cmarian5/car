# iDrive apps

Unofficial apps for BMW iDrive 7 head units (MGU), installed with the
[MGU Store](https://github.com/robertnisipeanu/mgu-store). Not affiliated with BMW. Use at your own risk.

| App | What it does |
|---|---|
| Hello World (`cm_hello_world`) | Test app: live car data, and tests for the controller, touch, sound, microphone access, storage, internet, API GET / POST and a picture from the web, with the results as a QR code. Sends nothing to the car's control units; plays a test tone and goes online only when you press the button. |

## Install

In the Store: **Sources > Add source**, enter `cmarian5/car`, choose **Branch** and `main`, then install the app.
The head unit builds it with the BMW SDK already on it. This repository contains no BMW SDK files.

## Data

While Hello World runs with the engine on, it records speed, rpm, coolant, oil and gear once a second in its own folder
on the head unit (`live-data.csv`, at most two files of 1 MB). Nothing of it is sent anywhere. Turn it off with
**Settings > Record live data**, or press **Delete** on the Data page. The API tests send a fixed message to
`postman-echo.com`.

## Picture from the web

The Picture page loads [web/picture.png](web/picture.png) from this repository. Replace that file with your own PNG
(8 bit, not interlaced, at most 1024 pixels a side) and press **Load again**; the app needs no update. GitHub may
serve the old file for about 5 minutes.

## Credits

`kit/` comes from [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) by cauliflowermossgrape
(MIT, see `kit/LICENSE`). The test tone follows the player calls of
[Beem-Net](https://github.com/waliworld/Beem-Net) (MIT, Leon Pllana). Fonts keep their own licenses.

## Tests

`node tests/test_hello_world.js`
