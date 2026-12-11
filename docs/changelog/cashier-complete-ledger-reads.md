# Cashier reads complete ledger totals

Cashier day and Title 31 reports requested 5,000 rows at once, but the database API could return only the first 1,000. Session and table totals imposed separate limits of 200 and 500 transactions. A successful response could understate totals and miss a compliance threshold.

All four reads now use the same paged ledger reader as Close Day, with ID as the stable tie-breaker. The displayed Cashier transaction limit still applies after totals are calculated. The API tests pin a cash compliance threshold reached past the gateway cap and cash session totals past the old per-query limits.

Daily Summary requests the whole business day for its shift filtering and export. Its full-day drawer uses the recorded opening bank and the Close Day formula. Without a documented opening bank it labels the figure Net Cash Movement. The dashboard and Activity Feed use the server's current business day. Both cage routes reject impossible calendar dates.
