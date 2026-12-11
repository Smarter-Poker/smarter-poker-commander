# The Staff Census Recognises The Admin PIN Screen By Its Own Marker

The signed-in production census (`login-bridge-probe.yml`, staff header pass) failed every scheduled run from 12:56 PM Central on December 11.

**Cause.** The census decided a page was the admin PIN screen when its `main` element held a heading and a password input. The Settings rebuild in #353 gave Settings a panel heading and an always-mounted kiosk exit PIN field, so the unlocked Settings page matched and was then failed for not being at `/commander/admin/pin-entry`.

**Fix.** The admin PIN screen sets `data-admin-pin-gate` on its `main` element and the census locates the gate only by that marker.

**Guard.** `tests/unit/staffCensusAdminGateMarker.law.test.js` fails if the marker is removed or the census goes back to guessing from page shape. It failed on the old code and passes now.

The earlier failures that day (a 20 second fill timeout on the Add Custom Membership Plan dialog) came from the retired "VIP Founders Club" placeholder and were already fixed on main before this change.
