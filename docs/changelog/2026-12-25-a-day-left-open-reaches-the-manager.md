# A day left open reaches the manager

2026-12-25. The owner's summary said "1 event needs result review; 1 room open
over 20 hours" two mornings running.

**Cause.** Club JAQK opened December 22 at 11:33 AM Eastern and never ran Close
Day; its Noon Turbo was left paused with all 14 players in. Only the owner's
morning email knew. Needs Attention, the screen a manager looks at, had no such
alert, so a day could stay open for as long as nobody remembered it.

**Fix.** Manager, GM, owner and admin sessions now see "Close Day Was Never Run"
after 20 hours and "Event Was Never Finished" after 12 still hours, the two limits
the email uses. Each leads to its page and returns the next day if dismissed.

**Deliberately not done.** Nothing is closed or settled automatically. Close Day
needs a counted bank and an event needs its real result.

**Guard.** `tests/unit/a-day-left-open-reaches-the-manager.law.test.js`.
