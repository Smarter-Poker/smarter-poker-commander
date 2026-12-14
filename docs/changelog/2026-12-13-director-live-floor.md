# Tournament Director floor operations

The event list opens the Control Center directly. Directors can review unbalanced tables, move players, reprint verified receipts and announce the current blinds or break duration. The cashier handles registration. Table scans verify existing entries. The tournament display keeps its normal clock layout.

Mystery Bounty uses the recorded knockout and a winner at the same table. The director opens the draw and the tablet and clock show the same round. A transaction credits the selected prize and queues the claim slip together. The cashier settles earned mystery prizes with the finisher's payout. Fixed and progressive bounties continue to be paid at the table. Reconciliation follows the payment location, including a finisher with only a mystery prize.

Automatic consolidation locks the tournament, tables and entries, rechecks capacity and queues seat changes in the same transaction. A failed consolidation leaves the knockout intact.

Before deploying the consumer, install the director_live_floor migration and verify all three service-only functions. The PostgreSQL fixture exercises award, replays, rejected seats, inventory, rollback and consolidation. The browser suite covers the floor, audience and receipt workflows. Isolated print tests verify queued jobs and formatting without issuing live payments.

The Clock Controls vault switch pauses presentations while keeping the recorded knockout queue. The database refuses a lock during an active draw. Public clock telemetry contains counts only. The director sees the inventory, average remaining prize and verified queue. Milestone vouchers use the qualifying stack and target stored by the tournament. Paid target events require cage registration.

League qualifiers and alternates can take a seat automatically only before play starts in a final with zero buy-in and zero fee. A replacement and the no-show cancellation commit together. A failed replacement preserves the original seat.
