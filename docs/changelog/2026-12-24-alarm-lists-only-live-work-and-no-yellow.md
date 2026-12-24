# The orphan alarm lists only live work, and no yellow (2026-12-24)

**Alarm.** `orphan-work-watchdog.sh` reported branches whose pull request had
been merged (a squash leaves them ahead of main for good), and added a comment
each run instead of rewriting the report: 703 comments under a list from
September. It now skips a tip that a merged pull request ended on and replaces
the report's text. The 30 older branches it still named were compared with main
one by one; each is in `.github/retired-branches.txt` with where its work went.
A new commit on any of them is reported again.

**Yellow.** Eleven warning labels and dots on the Cashier, Member, Bulk Time,
Dashboard and tablet alert surfaces were yellow. They are white on blue now.
`noYellow.law.test.js` refuses yellow in any staff style, page or component; the
mystery chests and tablet theme metals are pictures and are listed there.
