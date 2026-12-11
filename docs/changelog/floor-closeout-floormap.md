# Floor Closeout: Floor Map, Assignments, Open Game

- Floor Map seats are drawn from one mapping (`src/lib/commander/floorLabels.js`): every state has its own shape and a one-letter mark (Seated filled circle S, Open ring O, Held square H, Break diamond B, Expired Or Alert triangle !, Unconfirmed dashed ring ?), an `aria-label` per seat, a seat summary on each table button, and a wrapping legend. Held and Break no longer depend on a hover tooltip.
- Table tool links add Dealer Rotation with the same `tableId`.
- Table Assignments bulk preview shows Title Case mode labels, leaves out tables that would not change and names them as No Change. When the floor transaction rejects with "Table N changed", the dialog reopens with the changed table named and the preview rebuilt from the reloaded room.
- Open Game lists unavailable tables with their reason beside each one, Title Case through a status mapping with a Title Case fallback.
- Tables uses a client-side link for Manage Must-Move; the Must-Move confirm falls back to "Player".
