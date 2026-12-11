# Waitlist room scope, staff feedback, and mobile admission

- The public waiting list and mobile join guard now share the same paginated read. Expired holds stay out, floor ordering stays intact, and larger queues and rooms keep every offered game. Public responses still send aliases and opaque keys.
- Concurrent web signups could both pass the separate duplicate and capacity reads. A database guard serializes web admission within each room, rechecks room state and live capacity, and returns specific outcomes to the phone. Existing entries stay in place.
- The TV clears the previous room during navigation. A settings event masks names until the current room's naming setting is confirmed. Automatic refresh and the dedicated QR space remain.
- Desk writes now preserve forms and show actionable errors when settings or game changes fail. Waitlist History reads the list API's actual shape. Staff actions observed before a seat or call transition cannot replace the newer status.
- Phone status applies action results only to the entry that started them. It uses confirmed receipts and shows desk instructions if location cannot be verified. A phone pass applies only to its current seat call and preserves the actual count of staff calls.
- CSV and print use the result for the selected date range. The report counts each saved signup and its current outcome once, so repeated and restored removals stay out of the signup totals. Older entries physically deleted from storage are outside this report.
