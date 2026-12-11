# Report windows on business days, and W-2G rules checked for 2026

Two of the four limits left open by #353.

## Report windows start on a business day

The 7, 30 and 90 day presets were rolling windows (now minus seven days, minus a calendar month, minus three), so a report opened at 3 PM began at 3 PM days earlier and "30 Days" was 28 to 31 days long. They are now exactly 7, 30 and 90 business days, today included, starting at the venue's business-day boundary. The helper changed upstream (commander-shared #131) and is synced here. Waitlist Metrics, Table Utilization and Anomaly Radar now read the venue's rollover hour with its time zone, as Summary and Revenue already did.

## W-2G thresholds and withholding checked for 2026

Checked against the IRS Instructions for Forms W-2G and 5754 (Rev. January 2026) and Treasury REG-113229-25. The rules live in `src/lib/commander/w2gRules.js`.

- Poker tournaments stay at $5,000 net of the entry's buy-in. Three modules disagreed on the boundary ("more than" vs "at least"); all now follow the 2026 text, "meeting or exceeding".
- Backup withholding (24%, winner furnishes no TIN) on a poker tournament is taken on the full winnings, not the net. Commander took it on the net, under-withholding by 24% of the buy-in. Fixed in the W-2G route (record, generate, toggle), the tournament assessment and the compliance evaluator.
- Room promotions (high hand, bad beat, cash jackpots) use the general minimum for the year paid: $600 through 2025, $2,000 for 2026. High Hands hard-coded $600 and the tax packet tested promotions against $5,000; both now use the year's figure, and a year with no published inflation adjustment yet says so.
- Commander still prepares forms for review; the Tax Compliance page keeps its instruction to confirm with the room's tax adviser before filing.
