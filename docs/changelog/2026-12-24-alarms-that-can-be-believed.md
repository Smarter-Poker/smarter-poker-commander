# 2026-12-24: Two alarms that can be believed

**Sign-in check.** The half-hourly GitHub check asked each address once. Two of
its last five failures were a single dropped connection and the edge firewall
refusing that one GitHub machine, while the site was up. Both filed "sign-in may
be broken". A dropped or firewall-refused read is now asked once more after 30
seconds (`steadyRead.mjs`). What the app itself answers, a second failure and
every write are unchanged, so a real outage still fails the same run. The hourly
check from Open Claw is unchanged.

**Orphan work report.** It said "or state that it is abandoned" and gave no
place to do so. Fourteen July branches whose work has long been on main were
listed on every run and hid the unfinished ones. `.github/retired-branches.txt`
is that place. A line names the exact commit, so a later push is reported again.
Each of the 22 branches listed was compared with main first.

Tests: `steadyRead`, `orphanWatchdogRetired`, `domainHealth`.
