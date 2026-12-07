# QA sweep C: money and players (2026-12-07)

Found by running the cashier, time billing, comps, promotions, high hands,
members, close day and report screens end to end in test room 3708 and
checking the rows they wrote.

- Time billing: starting a session without a seat returned a 500 (seat_number is
  NOT NULL). The API now answers 400 and the screen asks for a table and seat.
- Time billing stop: seat-time auto-comps for members never accrued. They were
  written to commander_comp_balances, whose player_id is a profiles foreign key,
  and the error was swallowed. Member awards now go through
  commander_txn_award_comp (type auto_hourly, one idempotency key per session),
  which is the ledger the Comps screen, Close Day and the revenue report read.
- Promotions: saving a promotion with no start or end time returned a 500 ('' sent
  to a time column). Create and update now turn blank typed fields into null and
  answer 400 for malformed values.
- Promotions: award counters were kept in code and by the promotion_totals_trigger
  at once, so one $250 award recorded then paid read "2 Awarded, $500". Award
  routes now recount from the award rows after every write.
- Reports: voiding a comp redemption was subtracted from comps issued. Only a
  void of an award (negative amount) reduces issued comps now.
- Z-report on the Daily Summary counted a cashier void twice (the voided original
  and its audit row).
- Accounting journals booked chip liability on the whole cage total, including
  time and membership sales already booked as revenue. Chip buy-ins only now.
- Arena ledger, close-day reads and W-2G tax records were readable by dealer
  sessions. They now follow the cashier ledger's audience.
- Daily analytics rollup counted chip fills and table credits as cash out and in.
- Members: create, edit and import refuse a malformed email.
- Revenue report showed 0h billed for pay-as-you-go sessions; comp categories
  print as words; Close Day shows membership revenue; promotions "Select" reads
  "Select All"; player activity "Member Since" shows the year in full.
