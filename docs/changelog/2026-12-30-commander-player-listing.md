# Commander player listings

Venue fixtures, retired accounts and stale display names could survive in searches and standings because each reader checked different fields, sometimes after pagination. League snapshots also outlived changes to account status.

Apply service-only identity predicates at read time, including venue membership, linked platform identities, fixture events and archived names. Recompute visible leaderboard ranks and bypass stale identity snapshots. Keep real finish positions and financial calculations intact. Platform profile discovery depends on the shared service-only hub_listed_profiles view. Run the PostgreSQL player listing proof plus the member search and paired TV tests.
