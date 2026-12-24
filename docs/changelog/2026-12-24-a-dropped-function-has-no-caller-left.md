# A dropped function has no caller left (2026-12-24)

Checkouts work again since `20261224033943` and `20261224054006` (#855, #860). This is the guard
against the cause. On 2026-05-13 a World Hub cleanup dropped `calculate_session_comps(uuid)` as
unused while a trigger function here still called it. PostgreSQL records no dependency for a call
made inside a function body, so the drop succeeded and every checkout was rolled back for seven months.

SQL law 6 (`dropped-function-callers-unchecked`, `check-sql-migration-laws.mjs`): a migration that
drops a function must search `pg_proc.prosrc` for its name in a `DO` block and raise if any body
still calls it. A function recreated in the same file is a replacement and passes. World Hub has the
same rule since #4669, and Club Arena's rehearsal re-checks the callers themselves (#14158).

This pull request first carried a second checkout fix. It was never installed and is removed: the
fix that is live does that job.
