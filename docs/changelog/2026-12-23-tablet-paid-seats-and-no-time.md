# Table tablets: paid players only, and no Add Time

Owner rulings, 2026-12-22.

## Tournament tables

- **Paid players only.** A tablet shows a player once the entry is paid: money taken at the cage, a seat won or vouchered, or a stack carried from another flight. Everyone holds a seat in a free event. `isTableSeatPaid` is the one definition, and the tablet feed, the floor view (`seat_paid`), the scan and both verify routes use it.
- **A dealer never adds a player.** Scanning a card that was not in the event created an unpaid entry, seated it and marked it verified. That path is gone, with its free-event setting. The answer is now that the player buys in at the cage.
- **The dealer verifies.** Open seats have no + and say Sold At The Cage. Verify Player scans a receipt or card and names no seat, because the entry already has one. By eye, the button is Receipt Or ID Checked. Seating an alternate or pulling a player into an open seat is no longer offered on the dealer tablet; the floor does it from Tournament Director.

## Time

Time is sold at the front desk. Add Time is gone from every table tablet. The two routes behind it refuse a dealer, and refuse any request a paired tablet sends, whoever is signed in. The cage, Time Billing and the floor's seat window are unchanged.
