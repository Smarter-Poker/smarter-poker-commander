# A room TV recovers without anyone holding a remote

Follow-up to the Club JAQK reconnect repair of the same day (#808, #812, #815, #820). Every path from "this TV lost something" back to "this TV is showing its board" was walked, and each place that waited for a person was removed.

## What still waited for a person

| Where the TV stopped | Why | Now |
| --- | --- | --- |
| On the release it had loaded | Since 2026-12-12 a Silk page never reloads by itself, to protect the fullscreen a person allowed with the remote. The rule also covered pages that were failing or were not in fullscreen, so both room TVs could not receive the repair written for them. | Silk keeps its page only while that protects something. A board that is failing at two looks a minute or more apart, or a TV ten minutes out of fullscreen with no sound allowed, takes the release at a quiet moment. |
| "Pairing Code Expired" | The code lasts 15 minutes and the screen asked for OK on New Code. At 1:12 PM a real Fire Stick showed a code that lapsed at 1:27 PM. | A new code replaces it on screen. Saved pairings are not touched. |
| "Unable To Open Your Screen" | One failed request at start-up, such as a stick starting before the Wi-Fi, ended the attempt. Only a browser "online" event or the remote restarted it. | Tried again after 5 seconds, then at growing gaps up to once a minute. |
| "Unable To Register This Code" | One failed registration ended the attempt. | The same code is registered again on the same schedule. |
| The pairing screen on an old release | It counted as a board to protect. | It always takes a release unless it is in browser fullscreen. |

## A window, not full screen

The Club JAQK clock TV reported 3 frames a second in a Silk window (980x490). At 7:09 PM the same page, on the same release and never reloaded, reported 60 after someone pressed OK for full screen. The tournament had also been paused by then, so the two are not separated. TV Displays called it "Live" throughout. A live Fire TV that is not full screen now says so on its card, with the one step that fixes it.

## Unchanged

A healthy TV in fullscreen still keeps its page across releases. Staff reload it from TV Displays when they want the new version. A stick waking from sleep is not treated as failing: its next refresh clears the first look.

## Removed

Wireless Cast. Room TVs are Fire Sticks (owner's ruling, 2026-12-22) and a Fire Stick is not a Cast receiver, so the button could never reach one. Pairing by code, by search and by one-time QR stay.

## Checks

- `tests/unit/tvFullscreenPolicy.test.js`: the refresh rule, including the stick waking from sleep.
- `tests/e2e/tv-screens.spec.ts`: Silk in fullscreen keeps its page; Silk out of fullscreen, and Silk failing in fullscreen, take the release.
- `tests/e2e/tv-pair-device.spec.ts`: a TV that starts with no connection reaches its code and renews it at 15 minutes, with no key pressed; no casting option is offered.
- `tests/e2e/live-tvs-home.spec.ts`: the full-screen note appears and clears.
- `tests/e2e/firetv-pro-wall.spec.ts`: the button-position check allows floating-point rounding; it had failed at 0.99999994 on some machines and been set aside.

Fire OS behavior on the physical sticks is release evidence, separate from these.
