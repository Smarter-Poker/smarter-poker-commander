# Room TVs are Fire Sticks: the Commander TV app or Silk

The owner's ruling: room TVs only ever run on a Fire Stick, in the Commander TV app or the Silk browser.

The self-reconnect added earlier the same day recognised a wall TV by the Commander TV app or by a Fire TV model in the browser's identification. Silk in its desktop mode reports no model, so a Silk screen carrying only an expired staff sign-in was treated as a staff browser and left on its error. Silk itself is now the marker. The heartbeat's own recovery was never tied to the browser and is unchanged.

`tests/unit/tv-reconnect-hook.test.js` covers the app, Silk and Silk in desktop mode, and that a staff desktop is not treated as a TV.
