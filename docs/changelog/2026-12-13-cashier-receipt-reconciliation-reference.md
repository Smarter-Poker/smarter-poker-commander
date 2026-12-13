# Cashier receipt reconciliation references

Cashier receipts, receipt previews and the daily shift report now use the full cashier transaction ID. The ID also appears in the report's CSV and print exports.

Paid membership enrollment receipts display the recorded amount tendered and change due. Historical reprints and daily reconciliation recover those amounts only from a matching venue-scoped enrollment audit event. Older receipts with no matching tender record leave the fields absent. This change adds no ledger writes and leaves accounting totals based on the posted amount.
