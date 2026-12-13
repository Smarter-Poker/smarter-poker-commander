# Prelude Notifications And Seat-Open Calls

Commander notification senders, settings and callbacks use Prelude Notify; verification codes retain their existing Prelude Verify owner. Retired provider endpoints reject mutations, and the old SDK dependency is removed. Notification and delivery attempts retain their original identity across unknown acknowledgments, concurrent callbacks and explicit retries.

Cash-game removal commits the physical/game seat release and eligible FIFO call together, then publishes the floor change before billing and external notification work. Missing Notify readiness releases the chair without advancing the automatic text queue. Existing refunds, comps, opt-ins, priority and tenant boundaries are preserved.

Signed inbound replies bind dedicated numbers to rooms, preserve existing commands and use durable message ownership. Signup admission checks capacity, duplicate active entries, deadlines and room state inside its transaction. Canonical refusal storage records actual Prelude reasons and scrubs phone targets without inventing legacy error codes.

Regression coverage exercises concurrency, rollback, reused chairs, disabled settings, unavailable sender/suppression checks, raw signatures, reversed delivery events, callback/acknowledgment races, replay, tenant isolation and unknown outcomes. New PostgreSQL proofs run in the existing required CI job. Installed migration source remains immutable; subsequent changes use forward migrations.
