# The desk keeps working when the internet drops, and the cage says it cannot

Started 2026-12-13 (#629), finished 2026-12-24 on top of the cashier retry work (#855). No database change.

## What staff see

- A banner while the device is offline or anything still waits: the number queued, Sync Now, and a reminder to stay
  signed in (signing out clears the device, on purpose).
- These wait on the device and send themselves, oldest first: waitlist adds, waitlist arrivals (with the time the player
  really arrived), member check-ins, and the floor and service calls that already did.
- What the server refuses stays under Needs Attention with the server's reason until staff dismiss it. An entry that
  waited over 24 hours is listed there too. An expired sign-in keeps everything and asks for a new one.
- At the cage and in New Member, every write is refused before it leaves the device: "Offline: The Cashier Needs The
  Internet. Nothing Was Recorded."

## Cash enrollment and cash renewal are blocked offline

The first version queued them. That cannot be made safe under today's rules, so it was removed with its encrypted store
and PIN memory:

- Enrollment needs an ID number and expiry, or a supervisor's PIN. Those must not be stored on the device, so every queued
  enrollment would have been refused after the cash was taken.
- A renewal is sold only at a price the server quoted for that member. There is no quote offline.
- The PIN, the expired-ID stop, self-exclusion and the open drawer are all checked by the server, and must be checked
  before money changes hands, not hours later.

## One owner per action

| Action | Owner |
| --- | --- |
| Waitlist add, arrival, check-in, floor and service calls | `offlineQueue.js`, sends itself |
| Comps, high hands, tablet seat scans | `offlineActionQueue.js`, staff press Retry Now |
| Cage money | the key on the press and Retry Same Attempt; never stored to send later |
| Tablet seat verification; freeroll check-in | their own queues, unchanged |

## What was wrong, why, and what holds it now

1. **A buy-in had two owners.** With no answer it went into the offline queue, which sent it later by itself, with the
   PIN approval saved on the device. It now has one: its key and Retry Same Attempt.
2. **An offline check-in could count twice.** The server remembered IDs in one instance's memory for ten minutes, and the
   scanner made one ID per minute. The ID is now claimed in `commander_floor_operation_receipts`, after the door rules, and
   a member with a check-in waiting is not queued again.
3. **The scanner said "Queued" even when nothing was saved**, and its entry had no name (it passed field names the queue
   does not read). All check-ins now go through `queueOfflineCheckin`, which answers whether it saved.
4. **Check In could not be reached offline on Members.** A card found offline opened the member's profile, which needs the
   server. It now stays in the scan window.
5. **Entries vanished.** Expired ones were skipped silently, a 51st pushed the oldest out of sight, a refusal kept no
   reason, an expired sign-in counted as a refusal, and an entry IndexedDB would not take was never read back. Expired
   entries are listed, a full queue refuses the new entry on screen, and both stores are read.
6. **A reconnect could be missed.** With Wi-Fi up and the internet down the browser reports no change. Waiting entries are
   tried every 30 seconds.
7. **Two tabs could replay together.** A browser lock lets one replay run at a time.
8. **A comp saved by one person could be sent by the next.** It carries who saved it and is refused for anyone else.
9. **Staff sessions and PIN approvals were stored with queued writes.** Sessions are dropped (the replay uses the live
   session of the same person and room, asked again before each send); a write approved by a PIN is not queued.

Tests: `offline-desk.test.js`, `offline-desk-checkin-idempotency.test.js`, `tests/e2e/offline-desk.spec.ts`.

A check-in sent late is recorded at the time it reaches the server, not the time of the scan.
