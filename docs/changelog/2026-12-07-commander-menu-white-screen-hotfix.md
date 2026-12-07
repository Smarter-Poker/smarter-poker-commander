# Hotfix: opening the menu white-screened every staff page

**What happened.** The "Show Essentials Only" menu row (2026-12-06) was written
as `<ClubNavItem>` in Commander's vendored layout. Upstream's layout builds its
menu from that component; the vendored copy builds it from plain buttons and
never imported it. Opening the menu threw `ClubNavItem is not defined` and
replaced the page with the error screen. Live from the deploy of #247 until
this fix, about fifty minutes. Found by the button-by-button click-through.

**Why nothing caught it.** The blocking lint rule `no-undef` does not look
inside JSX tags; the unit test only checked for text; the build does not
resolve JSX identifiers; the page checks never open the menu.

**Fix.** The row is a plain menu button like its neighbours.

**So it cannot recur.** `react/jsx-no-undef` joins the blocking lint gate (zero
other hits across pages, src, vendor and scripts). `menuOpens.law.test.js`
checks every JSX tag in the layout is imported or declared there.
