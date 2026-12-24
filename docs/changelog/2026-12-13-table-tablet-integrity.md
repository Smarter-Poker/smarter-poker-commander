# Table tablet integrity

## Club settings

Two editors could read the same tablet preferences and replace each other's changes. Single changes now write one nested key. Multi-field saves use a version check and return a conflict if another write won. Settings sends only edits, rejects fractional minutes and checks the saved values. The background picker listens for settings changes, offers a retry on load failure and reads back uncertain saves before offering another write. Both screens identify the intended club. Black Diamond remains the default.

## Pairing and fleet

Malformed targets could fall through to a wider operation. Validate the target and club before unpairing, pinging or reassigning. Keep new pairings created after a revocation cutoff, resolve reassignment notices by pairing or table, and order active heartbeats ahead of pending codes. A late automatic pairing cannot restore a removed credential. Room-wide unpair confirmation covers tablets, TVs and kiosks.

Dim Idle now intersects the selected tables with live occupancy. An empty list has no targets. A failed write stops the command. Large target sets are delivered in batches within the broadcast limit.

## Live displays

Seat numbers were treated as player identities. Order roster reads, separate tournaments using the same table number, discard stale occupants and close player details on replacement. Preserve untimed seat portraits without creating timed sessions. Distinguish a roster read failure from an empty table. A failed refresh cannot restart the countdown. A revoked tablet discards late responses. A locked table stays locked when its number is reused, with a manager PIN recovery path.

The dealer's individual chip editor now sends the original count for conflict detection, requires a matching receipt and blocks duplicate or malformed submissions. Exercise edits on isolated fixtures only.

## Regression checks

Run the Commander unit suite and the table tablet QR, workflow, field and soak browser suites. The tests include interleaved setting writes, delayed responses, lost confirmations, mixed room and table identities, storage failures, partial roster reads and removal during pairing. Physical tablet checks still require a paired device.
