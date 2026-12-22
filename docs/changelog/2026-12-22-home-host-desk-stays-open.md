# 2026-12-22: the host desk survives a failed refresh

**What was wrong.** Focus, reconnecting and every seat change re-read the host
dashboard, and one failed read replaced it with an error mid-game. Blind Clocks
led to an address that redirects to TV Displays, which the Home Game plan locks,
and Settings listed six more locked pages. Co-hosts were not offered Stream The
Room although the camera admits them.

**Fix.** A failed background read keeps the desk with "These Details May Have
Changed"; only 401, 403, 404 or a sign-out closes it. Blind Clocks opens Clock
Setup. Related Pages uses `homeHostCanOpen`. Everybody who can open the desk is
offered the stream.

**Guard.** `tests/unit/homeHost.test.js` and `homeHostScope.law.test.js`, which
follows redirects.
