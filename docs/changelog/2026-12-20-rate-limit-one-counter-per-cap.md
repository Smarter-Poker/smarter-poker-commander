# One rate-limit counter per cap

**What staff saw.** "Too Many Requests" on a first save: a floor call, a print job, a setting, a clock punch.

**Cause.** `src/lib/apiRateLimit.js` named a counter by caller and address only. 165 routes read at 120 a minute and save at 30 a minute on one address, so both caps shared a single count, and a save was refused once reads plus saves in the minute passed 30. Screens poll those addresses:

| Address | Timer reads per device per minute | Read cap | Save cap |
| --- | --- | --- | --- |
| `/api/commander/floor-calls` | up to 10.7 (overlay every 10 s = 6, power host every 45 s = 1.3, floor attention every 30 s = 2, dashboard pulse every 45 s = 1.3); 2 on the board page | 120 | 30 |
| `/api/commander/print-jobs` | 12 on the print station (3 reads every 15 s) | 120 | 30 |
| `/api/commander/settings` | none on a timer; 1 to 5 per page opened | 120 | 30 |
| `/api/commander/time-clock` | none on a timer | 120 | 30 |

On top of the timers every change at the venue makes each mounted screen refetch. A staff row is one caller on every device it is signed in on, so three devices were past 30 on floor-call polling alone (32), and one device ran out after about four floor-call changes in a minute. Counted apart, none of these cadences is near its own cap, so no client timer was changed.

**How it got in.** The save cap was there first. The read cap was added to the GET branch of the same files on 2026-12-10, and nothing in the limiter told two caps on one address apart. The test added that day proved the 121st read is refused, not that a save still works after reads.

**Fix.**
- The cap is part of the counter's name, in memory and in the distributed store.
- The caller's address is `x-real-ip`, else the last `X-Forwarded-For` value, else the socket. The first `X-Forwarded-For` value is whatever the client typed; a new one per request used to get a new counter per request.
- `src/lib/commander/rateLimit.js` was a one-line re-export of the shared file, which imports the shared limiter by relative path. 16 routes (leads, subscription, kiosk, self check-in, exports, notifications) were therefore counted outside this limiter. It is now a listed local file on this limiter. `src/lib/home-games/rpcBridge.js` counts on this limiter itself and never hands a limit to the shared bridge.
- The shared limiter is fixed at its source in `commander-shared` (same change, four faults); syncing `src/lib/apiRateLimit.js` into `vendor/` follows that merge.

**Guard.** `tests/unit/rateLimitOneCounterPerCap.law.test.js` (drives the real floor-calls route: 120 reads, then 30 saves allowed, the 31st refused). `scripts/check-vendor-drift.mjs` CHECK E fails on any `pages/` or `src/` import that leads into the vendor limiter.

**Not changed.** `pages/api/staff/verify-pin.js` has its own address reader that still takes the first `X-Forwarded-For` value for its database-backed PIN limiter; it is a separate limiter with its own tests and was left for its own change.
