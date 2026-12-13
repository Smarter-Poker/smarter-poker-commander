# Membership status and production database readiness

The directory and profile previously showed account standing beside No Plan. Active and Expiring Soon now use plan eligibility and expiry. Account controls, balances and legacy VIP access remain intact. CSV labels distinguish account standing.

A release reached production while the database schema freeze blocked installation of visit and history functions. Vercel now checks installed Commander RPC contracts through a read-only service-role catalog function before building. PostgreSQL tests cover missing, installed, ambiguous and revoked functions. Unit and browser tests cover the production gate and directory states.
