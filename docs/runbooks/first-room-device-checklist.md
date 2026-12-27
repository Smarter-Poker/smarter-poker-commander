# First-room device checklist (15 minutes, on site)

Nothing here has been tried on physical hardware. Run it once, in the room,
before the first real night. Each line is pass/fail; note the device model
next to any fail.

## Before you start
- A staff login for the room, and one manager PIN.
- One phone (not the tablet), one table tablet, one TV or monitor, the receipt
  printer, and the ID/barcode scanner if the room has one.

## 1. Sign-in (2 min)
- [ ] Open commander.smarter.poker on the desk computer and sign in.
- [ ] Open it on the table tablet with the staff PIN.

## 1b. Station Check (1 min on each cage device)
- [ ] Cashier, More Cashier Tools, Station Check. Name the station and press
      Start. It tests fast PIN entry, the card scanner, the receipt printer, the
      cash drawer, the customer screen and the connection, and saves the result.
- [ ] Repeat on every device that takes money. The window lists each station's
      last check, so a device nobody has checked is the one not listed.

## 2. Printer & LAN Ethernet (:9100) Bridge Preflight (3 min)
- [ ] Print Station: connect the printer (USB, serial, or LAN Ethernet `:9100`), press Test Print.
- [ ] If the room uses Ethernet thermal printers (Star TSP143IIILAN, Epson TM-T88VI, Bixolon SRP-350plusIII):
  - Download `commander-lan-print-bridge.mjs` from **Commander > Downloads** onto the cage PC or dedicated Mac Mini (Node 20+).
  - Start the loopback daemon: `node commander-lan-print-bridge.mjs` (binds strictly to `127.0.0.1:18100`, never `0.0.0.0`).
  - Copy the generated `X-Bridge-Token` from `~/.commander-lan-bridge-token` into Print Station / Cashier LAN Bridge settings and verify `http://127.0.0.1:18100/health` reports `paired: true`.
  - Enter the printer's RFC1918 private LAN IP (`192.168.x.x` / `10.x.x.x` / `172.16-31.x.x` on TCP `:9100`), test direct ESC/POS receipt output, and verify RJ11 cash-drawer kick (`ESC p 0 25 250`) pops the drawer cleanly.
- [ ] Add a walk-in at the Waitlist Desk: a ticket prints without a browser print dialog.
- [ ] Complete the 15-minute physical hardware burn-in (10 rapid thermal receipts, 3 RJ11 drawer kicks, 5 member QR scans, and Floor Readiness Check green status) and save the result in **Cashier > Station Check**.

## 3. Scanner and cards (3 min)
- [ ] Scan a member card barcode from any screen: the member opens.
- [ ] Kiosk: scan the back of a driver's license: name fields fill in.
- [ ] Tap an NFC card on an Android tablet (iPads do not support this).

## 4. TV display (2 min)
- [ ] Open Displays, choose the waitlist board, put it full screen on the TV (press OK on the Fire TV remote or click once).
- [ ] Trigger a TV Takeover from the desk: it appears on the TV within about
      15 seconds (screens refresh on a timer, not instantly).
- [ ] On each Amazon Fire TV Stick (one-time per stick so Fire OS never sleeps):
  - Set `Settings > Display & Sounds > Screensaver > Start Time` to `Never` and turn `Ambient Experience` OFF.
  - Disable Fire TV `Still Watching` / `Sleep` power-saving prompts under `Settings > Preferences > Data Usage Monitoring` (OFF).
  - Install the first-party Commander TV APK with the maintained Mac procedure in [the Fire TV guide](../../apps/firetv-kiosk/README.md#preload-a-stick-for-a-new-club). The packaged APK can be installed without rebuilding. Use a supported Android/Fire OS stick, not Vega OS.
  - Open Commander TV, then pair its six-character code from the correct club's **Displays > Pair TV Device** on a staff phone/laptop. Assign Waitlist or the desired Clock/event once; do not leave a dedicated board on the default Auto-Rotate setting.
  - Reopen Commander TV after a Fire OS restart when automatic launch is blocked. Active fullscreen and wake locks do not guarantee unattended reboot recovery or override the TV's own power settings. Verify the full border and correct assignment after reopening.
  - Moving the stick to club Wi-Fi does not require reinstalling. Preserve app data and use a separate device pairing for each stick. Reset, revocation or credential expiry can require re-pairing. Never copy staff sessions or another TV's credential.

## 5. Player phone (3 min)
- [ ] Join the waitlist at the kiosk, scan the QR on the ticket with the phone.
- [ ] On the phone, allow notifications. Call that player from the desk: the
      phone gets a notification with the browser closed.
- [ ] On the phone, tap On My Way: the desk shows it.

## 6. Wi-Fi drop (2 min)
- [ ] Turn the tablet's Wi-Fi off, seat a player, turn Wi-Fi back on: the seat
      appears on the desk within a minute and nothing is duplicated.

## Known not working until keys are added
- Text messages (seat calls, replies) and card payments: the Commander
  project has no Twilio or Stripe keys in production.
