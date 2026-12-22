# iDrive apps

Unofficial apps for BMW iDrive 7 head units (MGU), installed with the
[MGU Store](https://github.com/robertnisipeanu/mgu-store). Not affiliated with BMW. Use at your own risk.

| App | What it does |
|---|---|
| Hello World (`cm_hello_world`) | Test app: live car data, and tests for the controller, touch, sound, microphone access, storage, internet, API GET / POST, a picture, a live camera and a web page, live market prices, and the instrument cluster, with the results as a QR code. Sends nothing to the car's control units; plays a test tone and goes online only when you press the button. |
| Fuel (`cm_fuel`) | Litres in the tank, on its page and as a home screen widget. Each refill of 3 L or more is noted by itself; enter the pump's litres to compare it with what the car measured, per petrol station. Starts with the car. Only reads values the car publishes. |

## Install

In the Store: **Sources > Add source**, enter `cmarian5/car`, choose **Branch** and `main`, then install the app.
The head unit builds it with the BMW SDK already on it. This repository contains no BMW SDK files.

## Data

While Hello World runs with the engine on, it records speed, rpm, coolant, oil and gear once a second in its own folder
on the head unit (`live-data.csv`, at most two files of 1 MB). Nothing of it is sent anywhere. Turn it off with
**Settings > Record live data**, or press **Delete** on the Data page. The API tests send a fixed message to
`postman-echo.com`.

## GPS

**System > Find GPS** lists the services on the head unit that may know where the car is. It reads service names only,
never the position, and adds them to the report.

## Picture from the web

The Picture page loads [web/picture.png](web/picture.png) from this repository. Replace that file with your own PNG
(8 bit, not interlaced, at most 1024 pixels a side) and press **Load again**; the app needs no update. GitHub may
serve the old file for about 5 minutes.

## Live camera

The Picture page's **Live camera** plays the MJPEG stream whose address is in [web/camera.txt](web/camera.txt), now the
public webcam of the town of Schwäbisch Hall. Put another MJPEG address there (http or https, at most 1024 pixels a
side); no app update needed. This repository is public: no address with a password in it. The camera stops when you
leave the page or drive off.

## Web page

The Web page shows real web pages (HTML, CSS, JavaScript), live and with touch. It needs the *Beem-Net engine* on the
head unit: install [Beem-Net](https://github.com/waliworld/Beem-Net) from the Store (about 192 MB).

- **My page** opens [web/page.html](web/page.html) from this repository. Edit that file (CSS and JavaScript inside it) and
  open it again; no app update needed. The last copy is kept for when there is no internet.
- **Web address** opens the address in [web/page.txt](web/page.txt), now
  [Listen to Wikipedia](https://listen.hatnote.com/). This repository is public: no address with a password or key in it.

How it works: the app starts Chromium without a window, Chromium draws the page and sends a JPEG
whenever something on it changes, and the app shows the newest one and sends touches back. There is no sound and no
keyboard. Chromium runs only while the page is open and the car stands still. It needs about 250 to 350 MB of memory
(measured on a PC); the app closes it when the head unit has less than 200 MB left. A web page cannot reach the car's own
network through it.

**Sharp** shows the page in the screen's own resolution (1722 x 438). **Fast** shows it 1024 pixels wide and more
compressed, for more pictures a second. The page's layout is 1024 x 260 pixels in both.

## Markets

Live prices of stocks, crypto, gold and the euro, drawn by the app itself as text and lines, not as a picture. They come
from [Kraken's public market data](https://docs.kraken.com/api/), without an account or key, every second and only
while the page is open. The price is the middle of the buy and sell price. The stocks are Kraken's tokens that follow the share; their price can differ from the stock
exchange's. The day's change counts from 0:00 UTC. The list is at the top of `apps/cm_hello_world/market.js`.

## Cluster

The Cluster page shows one of three things in the map area of the instrument cluster, only while the car stands still and
the page is open:

- **Live table**: prices of four stocks, Bitcoin and Ethereum, asked for every second (see Markets). A line flashes green
  or red when its price changes. Which lines: `CLUSTER_ROWS` in `apps/cm_hello_world/main.js`.
- **Black horse**: a photo over the whole area. It is part of the app (`horse.js`) and needs no internet.
- **From phone**: a picture from your phone, or a text that appears while you type it. Scan the code; see below.

It needs the *Cluster renderer* from the Store (it comes with *Maps on cluster*) and, in the car, **Instrument cluster >
Central display area > Map view**.

### From phone

The text is white on black and centred; the phone's page has its size, colour and style. It wraps within the middle of the
cluster, which BMW's gauges leave free, and gets smaller by itself when it would not fit.

The phone and the car must be on the same hotspot: the phone's (the car joined it for its internet) or the car's own. The
picture or text goes from the phone to the app over that Wi-Fi, not over the internet. The app keeps it in memory only, until the
app ends. The Wi-Fi's own password protects it on the way; the page itself is plain http. The code holds a random key,
new at each start of the app, and the page is there only while **From phone** is open and the car stands still.

It needs the tool **Phone door** (`cm-phone-door`) from this repository, because the head unit's firewall refuses
connections from outside. It is [one short script](native/cm_phone_door/cm-phone-door) that runs as root: it opens TCP
port 39471 while the app listens there, and closes it after that. On the phone's hotspot only that phone gets in; on the
car's hotspot, the devices on it. Remove it in the Store at any time.

## How exact is Fuel?

The car gives its tank level in whole litres, so one refill can be 1 L off by rounding alone, and the gauge has an error
of its own. That is a lot on 5 L and little on 50 L. Many full refills, and one station against another, say much more
than a single small one. It cannot prove that a pump is wrong. The refills are kept on the head unit (`fuel.json`).
The station names are in `apps/cm_fuel/stations.js`.

## Credits

`kit/` comes from [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) by cauliflowermossgrape
(MIT, see `kit/LICENSE`). The test tone follows the player calls of
[Beem-Net](https://github.com/waliworld/Beem-Net) (MIT, Leon Pllana), and so does the way the Web page runs Chromium. `cluster_render_client.js` is from
[idrive-apps](https://github.com/robertnisipeanu/idrive-apps) by Robert Nisipeanu (MPL-2.0, see `LICENSES/MPL-2.0.txt`). Fonts keep their own licenses.
The horse is [a photo from rawpixel](https://www.rawpixel.com/image/5903906/photo-image-public-domain-nature-forest) (CC0), cropped and darkened.

## Tests

`node tests/test_hello_world.js` and `node tests/test_fuel.js`
