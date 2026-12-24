# A Host Can See Everyone Who Was Sent The Address

Before: "Who Has Seen The Address" reads `hg_address_views`. The database's
planner wrote to it, but Commander's routes read games with the service role
and sent the address, location notes or notes for attendees without recording
it, so those players were missing from the host's list.

After: `src/lib/commander/homeGameAddressViews.js` records each view through
`hg_note_address_view`, once the location is actually in what the account is
sent. Used by the events list, event page, event create and host actions
(source `event`), and by `approve-rsvp`, `rsvps/[id]` and the approval message
that carries the address to the guest (source `route`).

- The viewer is the account that receives it: `approve-rsvp` answers the
  manager, so the manager is recorded; the approval message goes to the guest,
  so the guest is, and only if the message was saved.
- Hosts and co-hosts are recorded too, as the planner records staff.
- A record that fails or takes longer than 2.5 seconds is logged without the
  address and changes nothing in the answer.

Pinned by `tests/unit/homeGameAddressViews.law.test.js`, which reads the syntax
tree of every route and library and refuses a location sent without a record,
and by `tests/unit/homeGameAddressViews.test.js`. The production build checks
the database function exists before releasing (`commander-schema-manifest.json`).
