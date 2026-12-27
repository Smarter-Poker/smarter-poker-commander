# Home Games settings, schedule and admission

- Settings writes match the stored owner and revision and report a conflict on stale edits. The existing group trigger keeps Social visibility in the same transaction. A delayed second update could previously overwrite a newer privacy choice.
- The group timezone flows through scheduling. Validate the effective schedule, including omitted defaults and partial edits, before storage. This prevents impossible local times, contradictory buy-ins, and a four-player minimum on two-seat games.
- Upcoming group games filter dates and publication state before limiting the query. Common street addresses and map links in public listing fields prompt private contact with the host.
- A created game returns the actual host reservation result. Host approval and waitlist changes check registration status and reply revisions. Cancellations rely on the database withdrawal trigger for promotion and notification. The API cannot issue another offer after the transaction or expose another player's reply.
- The group owner can see up to ten recent settings changes. Only known field names, switch states and player limits leave the audit log. The host's free-form game settings stay private.
- Regression coverage includes settings races, private and archived groups, host defaults, guest capacity, deadlines and closed-game actions. The shared contract covers the existing World Hub Commander settings and host setup paths.
- The matchmaker now requires an active, explicitly public group and open registration before including an event in suggestions. Its contract covers the World Hub matchmaker and RSVP tools and checks the signed join relay.
