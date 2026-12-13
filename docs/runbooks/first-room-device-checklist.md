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

## 2. Printer (3 min)
- [ ] Print Station: connect the printer (USB or serial), press Test Print.
- [ ] Add a walk-in at the Waitlist Desk: a ticket prints without a browser
      print dialog.
- [ ] If the printer is network-only (Ethernet): expected to FAIL today.
      Browsers cannot reach it directly; note the model.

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

## Verify provider readiness before testing
- Transactional SMS uses Prelude Notify; OTP verification uses Prelude Verify.
  Verify the configured API access, approved transactional template and its
  variables, US delivery approval, and webhook verification public key before
  claiming SMS readiness. Configuration alone does not prove carrier delivery.
  Never enable room SMS or send a test to a player without the required consent.
- Verify card-payment readiness independently through the existing Stripe
  configuration and read-only status checks; do not infer it from SMS status.

### Inbound Prelude SMS
- Register the room's dedicated receiving number and callback with Prelude.
  `PRELUDE_INBOUND_VENUE_MAP` is a JSON object mapping each exact receiving
  E.164 number (or provisioned short-code digits) to its authoritative numeric
  venue ID. An unmapped number fails closed; the sender never selects a venue.
- `/api/commander/webhooks/prelude/inbound` supports seat confirm, pass, status,
  leave and JOIN. `/api/commander/webhooks/prelude/waitlist-reply` preserves
  online check-in, one 15-minute extension, status and cancellation. Configure
  only the appropriate callback for each dedicated number. Both share message
  ownership, so redelivery to another callback cannot repeat an action or reply.
- Prelude owns SMS STOP/START/HELP before forwarding. Use LEAVE or CANCEL for
  application waitlist removal; do not promise the application sees STOP.
- Receipts distinguish actions from reply acknowledgments. A processing or
  unknown action requires explicit investigation. Never blindly replay it or
  resend a reply after a timeout. No background repair or cleanup owns this.
- Both retired Twilio callbacks return 410 and perform no business operation.
