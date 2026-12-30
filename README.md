# TouchDrop for the browser

The iPhone side of TouchDrop as a web page: pick files and press Send, or touch the tops of an iPhone and an Android phone together. It needs a browser that gives pages Bluetooth, such as Bluefy on iPhone, and TouchDrop 1.8 or later on the Android phone.

Live at https://plumewoven.github.io/touchdrop-web/

- `core.js` key exchange and sealing, `link.js` Bluetooth, `transfer.js` files over WebRTC on a shared Wi-Fi or either phone's hotspot, and over Bluetooth when there's no network between them (up to 20 MB), `liquid.js` the liquid glass between the phones, `glass.js` the sliding glass (after [Vue Web Liquid Glass](https://github.com/mkj0kjay/vue-web-liquid-glass) by mkj0kjay, MIT), `app.js` the screen. Licences are in `licenses/`.
- `npm test` checks the encryption against the phones' test vector. `test/e2e.js` runs the page against an Android emulator.

Files go straight from phone to phone. Based on [Flying Carpet](https://github.com/spieglt/FlyingCarpet) by Theron Spiegl, GPL-3.0.
