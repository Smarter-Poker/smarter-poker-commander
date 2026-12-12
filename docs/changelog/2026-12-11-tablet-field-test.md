# Floor actions on tablets over a slow, unreliable connection

2026-12-11. Promotions & Displays.

Every check before this ran on a fast desktop connection. The floor works on
Android and Apple tablets over weak venue internet, where a slow answer
invites a second tap and a dropped request can look like success.

`tests/e2e/field-tablet.spec.ts` drives the floor's money and broadcast
actions on an Android-tablet-sized and an iPad-sized touch screen, with every
write delayed 2.5 seconds and, where stated, the connection reset mid-request.
The mock counts every write the server receives.

| Action | Checked |
|---|---|
| High Hands: Verify | double tap reaches the server once; busy state until it lands |
| High Hands: Mark Paid | dropped connection says so, hand stays unpaid, retry pays once |
| Notifications: room-wide send | double tap on confirm sends once; dropped send is "Unconfirmed", never "Sent" |
| TV hub: Send To TV | second pick while sending is ignored; dropped send says "Not Sent"; retry lands once |
| TV hub: Reset All TVs | double tap on confirm resets once and lists each TV |

Results: 14 of 14 pass in Chromium and in WebKit (the iPad engine), run
locally one worker at a time. Added to the CI browser shard list
(`.github/workflows/ci.yml`), which runs Chromium.

No application code changed: every action already held up.

## TV Displays help
The hub's "?" help gains two steps and an extended Hands Free step for the TV
behaviours added the same day (#396): the quiet reload after an update, the
"Updated N Min Ago" note during outages, the rotation and break strip, dimming
under takeovers, and the Scan For Promotions code.
