# Tap a TV to change it, and choose what it rotates

Requested by the owner after using Live TVs in Club JAQK.

- **The whole frame opens the channels.** A tap anywhere in a live TV's frame opens its channels. The Change Channel button stays for keyboards and screen readers. A disconnected TV keeps its code box and a locked TV stays closed.
- **Rotate Some.** Tap the displays in the order they should show, then Start Rotating. It opens with what the TV rotates now. A screen that Settings added to the rotation stays listed. It is offered when adding a TV too.

## Found on the way

- **Rotate All did not rotate all.** It switched the TV to rotation and replayed whatever short list was saved, by default Waiting List, High Hand and Promotions. It now sends every display.
- **The current channel was not lit** on a clock TV that follows the room, because no event is pinned to it.
- **A rotation could stop on the tournament clock.** The live clock is two pages. When its event could not load, the TV moved between them every 15 seconds and each move restarted the rotation wait, so it never reached the next display. Each display's time now runs from when it came up.

## Checks

- `tests/e2e/live-tvs-home.spec.ts`: frame taps, the lit channel, locked and disconnected TVs, both rotations, adding a TV.
- `tests/e2e/tv-screens.spec.ts`: a TV page rotates the picked displays twice round, past a live clock and past one that cannot load.
- `tests/unit/tv-rotation-time.test.js`.
