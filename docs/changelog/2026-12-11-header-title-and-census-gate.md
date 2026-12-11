# 2026-12-11 Masthead title suffix and census admin-gate detection

Follow-up to #356 (Commander raised controls and full-artwork headers), found
while reviewing the 82 live production masthead captures from verification
run 48848628687 at 390px and 1440px.

## Tournament Templates masthead showed the venue name

`/commander/tournament-settings` uses its layout title for the masthead. The
layout title is `Tournament Templates | <venue>` for the browser tab, and
`cleanLayoutTitle` removed only a `| Commander` suffix, so the live masthead
read "Tournament Templates | Club JAQK". On a phone it wrapped to three lines
and touched the top rim. `cleanLayoutTitle` now drops any spaced ` | ` tail.
Pinned by `tests/unit/headerLayoutTitle.law.test.js`.

## Live staff census failed on Settings

#353 turned `/commander/settings` into the Room settings page. That page has
its own `<h1>` and the Kiosk Exit PIN password field, which matched the
census selector for the admin PIN gate (`main:has(h1):has(input[type=password])`),
so the census asserted a redirect that never happens and Login Bridge Probe
run 48860786166 failed. The admin-gate branch now also requires the page to
be at `/commander/admin/pin-entry`; any other page falls through to the
unlocked-header assertions.

## Header review result

All other 81 mastheads show the complete scene inside a single satin bezel.
The Staff masthead edge profile is pixel-identical to the Members reference.
