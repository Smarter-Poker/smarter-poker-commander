# Commander Text Messaging

Commander sends notification texts through Prelude Notify. Sign-in codes continue to use the existing Prelude Verify integration.

Production configuration belongs to the existing Commander Vercel project. Required names are `PRELUDE_API_KEY`, `PRELUDE_NOTIFY_TEMPLATE_ID`, and `PRELUDE_WEBHOOK_PUBLIC_KEY`. The approved Notify template must accept exactly the `message` variable used by the sender and be approved for the destination market. Key presence alone does not prove sender readiness. Never put credentials in source, an environment export file, logs or chat.

Every outgoing notification uses the maintained delivery callback at `https://commander.smarter.poker/api/webhooks/prelude/notify`. Configure Prelude's subscription events to that callback too. It verifies the original request bytes with the account's RSA public key. The original provider message and attempt identifiers own delivery updates, permanent refusals and retries. An API acknowledgment means accepted, not delivered. Unknown acknowledgments remain unresolved and cannot be blindly resent.

Two-way SMS additionally requires a dedicated number enabled by Prelude and an explicit `PRELUDE_INBOUND_VENUE_MAP` mapping each receiving number to its venue ID. Register one command protocol per number:

- `/api/webhooks/prelude/inbound`: seat confirmation, pass, queue status, leave and game signup.
- `/api/webhooks/prelude/waitlist-reply`: remote check-in, one hold extension, queue status and cancellation.

Both callbacks require the same raw-byte signature verification. They share original inbound message ownership, bind all actions to the configured room and never infer a room from another player's phone. Unknown processing or reply outcomes retain their original receipt. A different later message can still request status or cancel. There is no repair worker or automatic replay.

Keep venue auto-text and room SMS consent settings intact. Automatic seat calls also require a configured Notify sender; missing readiness releases the physical chair and updates the floor without advancing the text queue. Seat release, queue ownership and SMS ownership use the maintained transactional functions. Refund and comp calculations remain in their existing owners.

Permanent provider refusals and STOP events enter the canonical suppression store using real Prelude reasons. Delivery events from an older provider cannot remove these refusals. Raw phone scrubbing uses the existing canonical function. The former provider callbacks return 410 and do not accept player or delivery mutations.

Qualify through the existing unit, PostgreSQL, browser and production publication routes in `PUBLISHING.md`. Provider setup is not verified until the actual account configuration and an authorized notification's acceptance and delivery are observed. Do not send synthetic texts to players to manufacture proof.
