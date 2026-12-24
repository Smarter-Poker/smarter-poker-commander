# TV Displays: the daily view is the whole first screen

## What was reported

The TV Displays page was too confusing to use. Every TV appeared twice: once as a short card and again as a full card with more than twenty controls, under fleet banners, a readiness strip, filters and a wall-zones panel that were always open.

## What changed

- The short card is the daily view: name, connected or not, what it shows, change screen, and either Reload Screen and Identify (connected) or the Reconnect box (not connected).
- Everything else for a TV, with the floor map, wall tools, version and readiness banners, filters, the full per-TV cards and recent activity, is one folded section, "Advanced TV Settings". It opens from a card's Settings button, the Settings tab, a `focus_device` link, an undo-remove notice, or `?advanced=1`, and stays open for the visit.
- "Multi-TV Wall Zones" is folded the same way.
- No control was removed. Nothing about pairing, assignments or saved settings changes.

## Checks

The browser specs that operate the full cards open the page with `?advanced=1`. Unit and browser suites for the hub run unchanged otherwise.
