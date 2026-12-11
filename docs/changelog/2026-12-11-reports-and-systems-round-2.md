# Reports & Systems, round 2

The four limits left open by #353, closed.

## Report windows start on a business day

The 7, 30 and 90 day presets were rolling windows (now minus seven days, minus a calendar month, minus three), so a report opened at 3 PM began at 3 PM days earlier and "30 Days" was 28 to 31 days long. They are now exactly 7, 30 and 90 business days, today included, starting at the venue's business-day boundary. The helper changed upstream (commander-shared #131) and is synced here. Waitlist Metrics, Table Utilization and Anomaly Radar now read the venue's rollover hour with its time zone, as Summary and Revenue already did.

## Expired export files are removed

Exports promised "Kept For 7 Days" but the file (a base64 payload holding player names and cash figures) stayed in `commander_export_jobs` for good. An hourly job (`commander-purge-expired-exports`) clears the payload of every job past its expiry; the row stays, so Recent Exports still lists it as Expired with Export Again. Jobs written without an expiry got the standard 7 days. Migration `20261211203049_commander_purge_expired_exports.sql`.

## The audit chain is stored when each row is written

The Regulatory Audit Pack built its SHA-256 chain at export time over whatever it read, which proved only that the export agreed with itself. Every new `commander_audit_logs` row carries `chain_seq`, `prev_hash` and `entry_hash`, set by the database on insert, per venue, after the actor is filled in. No existing audit row was changed: the table stays append-only throughout. Each venue with history instead got one new first link (`audit_chain_genesis`) that seals that history with its row count, newest timestamp and a SHA-256 digest over every row. `commander_verify_audit_chain(venue)` recomputes the seal and re-walks the chain, and names altered history, an altered row, a missing link or a row written outside the chain. `staff_id` and `user_id` are left out of the hash because their foreign keys legitimately clear or remove them; the recorded actor name is hashed. The pack exports the stored links, the database's verdict, the window's first and last link and its anchor, and refuses to issue a pack it could not verify. Migration `20261211203040_commander_audit_hash_chain.sql`; Postgres proof in `scripts/ci/test-audit-chain-and-export-purge.sh` (no audit row changed, sealed history, inserts, tampering of history and of linked rows, gaps, rows outside the chain, foreign-key housekeeping, session time zones, grants, 40 concurrent writers).

## W-2G thresholds and withholding checked for 2026

Checked against the IRS Instructions for Forms W-2G and 5754 (Rev. January 2026) and Treasury REG-113229-25. The rules live in `src/lib/commander/w2gRules.js`.

- Poker tournaments stay at $5,000 net of the entry's buy-in. Three modules disagreed on the boundary ("more than" vs "at least"); all now follow the 2026 text, "meeting or exceeding".
- Backup withholding (24%, winner furnishes no TIN) on a poker tournament is taken on the full winnings, not the net. Commander took it on the net, under-withholding by 24% of the buy-in. Fixed in the W-2G route (record, generate, toggle), the tournament assessment and the compliance evaluator.
- Room promotions (high hand, bad beat, cash jackpots) use the general minimum for the year paid: $600 through 2025, $2,000 for 2026. High Hands hard-coded $600 and the tax packet tested promotions against $5,000; both now use the year's figure, and a year with no published inflation adjustment yet says so.
- Commander still prepares forms for review; the Tax Compliance page keeps its instruction to confirm with the room's tax adviser before filing.
