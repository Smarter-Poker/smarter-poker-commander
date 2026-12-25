# A chip count that cannot be true asks why

Club JAQK's Noon Turbo showed 539,400 chips for 211,400 issued, after seven stacks were typed in within a minute. Commander saved each one and at most warned afterwards.

The database now refuses a count when the players counted in the last 30 minutes hold more chips than were issued, or when every player is counted and the total is short (Club Arena migration `a_chip_count_fits_the_chips_the_room_issued`). A count half done still goes through, biggest stack first.

- The four routes that type a stack answer the refusal with the database's sentence and both totals (409, `CHIP_TOTAL_MISMATCH`), through `src/lib/commander/chipCountRefusal.js`.
- The director's Chip Counts and Players screens open a window: Recount, or Save With Reason. Save All stops at the first refused count instead of failing every row after it. The reason is kept on the entry, in its correction history and in the audit log.
- A dealer's tablet and a player's phone are told to ask the floor. They cannot give a reason.
- Bag And Tag marks its verified stack as a count, so it joins the round.

Works before and after the migration is installed: without it, no count is refused.

Pinned by `tests/unit/chipCountCannotBeTrue.law.test.js`.
