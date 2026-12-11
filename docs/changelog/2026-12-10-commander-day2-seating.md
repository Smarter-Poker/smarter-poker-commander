# Day 2 seating and room ownership

Day 2 flight merges previously adjusted existing stacks before checking whether new players fit. The route then claimed each table separately before inserting the new tickets. A full room, a competing assignment, or an occupied seat could leave stacks changed or tables claimed with no corresponding tickets. Online qualifier imports shared the split table and ticket writes.

Both import paths now commit table claims, existing stack updates, and new tickets together. The database locks the related events and physical tables in a consistent order, checks the surviving source field and current table ownership, and lets the occupied-seat constraint reject a conflicting batch. The automatic draw skips source tables still holding players, and the database checks again at commit. The API verifies the receipt by ticket ID and chair. Reload the event before retrying after an unconfirmed receipt. Existing ticket identities and stack receipts let the retry distinguish previously saved work.

Closing a cash game now clears physical chairs and sessions only while the closed game still owns that table. Cleanup errors remain visible and the close can be retried with the original close time. A stale close cannot clear a table assigned to Day 2 or to a newer game.

The prize-pool formula is unchanged. Pool pinning still follows the seating transaction and remains retryable. It now verifies all flight and entry data before replacing the saved pool. If a later page fails, the seated tickets remain saved, the prior pool is preserved, and the response asks staff to retry the merge.

The maintained PostgreSQL checks cover rollback after a later table conflict, rollback after an occupied chair rejects insertion, live source chairs, stale event or field state, scope and grants, concurrent table claims, and stale cash cleanup. Handler tests cover physical and online imports, acknowledgment, capped financial reads, and cash-close retry behavior. Production acceptance requires applying the migration, confirming both service-only RPCs in the catalog, and verifying the application and a controlled rehearsal venue.
