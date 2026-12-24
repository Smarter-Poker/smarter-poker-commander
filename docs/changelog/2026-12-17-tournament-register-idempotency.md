# Tournament registration: one attempt is one entry and one buy-in (2026-12-17)

Route: `POST /api/commander/tournaments/[id]/register`
(`pages/api/tournaments/[id]/register.js`).

## What was wrong

The route had duplicate CHECKS, not operation identity. Read against the live
catalog on 2026-12-17: `commander_tournament_entries` has unique indexes on
`id`, the live seat and the finish position only. Nothing in the database
stops two live entries for one player in one tournament.

| Case | Sent twice one after the other | Sent twice at the same moment |
| --- | --- | --- |
| Linked player (`player_id`) | No second entry, but answered `400 ALREADY_REGISTERED`, which reads as a failure for a registration that went through | Both passed the look-then-insert check: two entries, two buy-ins |
| Member card only (`member_id`) | Same, through the `metadata->>member_id` check | Two entries, two buy-ins |
| Name-only walk-up | No check exists: two entries, two buy-ins | Two entries, two buy-ins |
| Re-entry (`reentry_of`) | Linked or member: `ALREADY_REGISTERED`. Name-only: two new entries, two buy-ins | Two entries, two buy-ins |
| Two cashiers, same player | Second answers `ALREADY_REGISTERED` (correct) | Two entries, two buy-ins |

`registration_id` (the Tournament Director screens send it) already made the
entry's primary key the ticket, so a repeat could not insert twice, but it
answered `409 TICKET_ALREADY_SUBMITTED`, and when the entry committed and the
buy-in write then failed, the retry got that 409 with no buy-in row at all.
The cashier dialog sends neither field.

## What changed

The body accepts an optional `idempotency_key` (the name rebuy and add-on use).

- The key becomes the entry's primary key: a deterministic UUID from
  `(tournament id, key)`, or `registration_id` when both are sent. The
  database refuses the second row. No schema change.
- The key and a fingerprint of who it was for are stored in the entry's
  `metadata` (`idempotency_key`, `idempotency_fingerprint`).
- The buy-in row carries `tournament_register:<entry id>` in
  `commander_cash_transactions.idempotency_key`, whose partial unique index is
  already live, so one entry can hold only one buy-in row.
- A repeat is answered before any gate with the original entry:
  `200`, `data.replayed: true`, `data.entry`, and `data.seat_assignment`,
  `data.is_alternate`, `data.is_reentry`, `data.reentry_of` when they apply.
  The same answer is given when the repeat loses the race at the duplicate
  check, at the insert, or in the pre-registration conversion.
- If the first attempt committed the entry and failed before the buy-in row,
  the repeat writes that one row, then answers. If it still cannot, it answers
  500 and does not claim success.
- The same key for a different player is `409 IDEMPOTENCY_KEY_REUSED`; a key
  whose registration was since cancelled is `409 REGISTRATION_CANCELLED`; an
  unusable key is `400 INVALID_IDEMPOTENCY_KEY`.
- A first-time success is unchanged (201, same fields). A request with no key
  behaves exactly as before, including `TICKET_ALREADY_SUBMITTED`.

The key is read from the body only. The waitlist conversion registers several
players in one request through the same function, so a request header could
not name one registration.

## What is still open

Two cashiers registering the same player at the same moment use two different
keys, and a request with no key has no operation identity. Both still depend
on look-then-insert. Closing that needs a schema change, which this change
does not make:

```sql
CREATE UNIQUE INDEX CONCURRENTLY uq_commander_entries_live_player
  ON public.commander_tournament_entries (tournament_id, player_id)
  WHERE player_id IS NOT NULL AND status NOT IN ('eliminated','cancelled');
CREATE UNIQUE INDEX CONCURRENTLY uq_commander_entries_live_member
  ON public.commander_tournament_entries (tournament_id, (metadata->>'member_id'))
  WHERE metadata->>'member_id' IS NOT NULL AND status NOT IN ('eliminated','cancelled');
```

Existing duplicates would have to be resolved first, and the flight merge and
pre-registration conversion paths checked against the new indexes. Name-only
walk-ups have no identity a constraint could use; the key is their protection.

A replay does not re-run auto-seating, the comp award, the push notification
or the audit entry. If the first attempt died between the buy-in and the seat
claim, the entry stays registered and unseated, the same outcome as the
route's existing "auto-seat failed" path.

## Tests

`tests/unit/tournamentRegisterIdempotency.test.js` (12). With the route
reverted, 10 fail; the two that pass are the no-key controls.
