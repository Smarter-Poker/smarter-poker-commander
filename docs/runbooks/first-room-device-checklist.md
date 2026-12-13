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
  - For guaranteed 24/7 zero-sleep operation without ever needing a remote press after reboot, either run **Fully Kiosk Browser** (Start URL = your display URL, Kiosk Mode ON, Keep Screen On ON, Launch on Boot ON) or disable the Fire OS 20-minute deep-sleep timer once over ADB:
    ```bash
    adb connect <FIRE_STICK_IP>:5555
    adb shell settings put secure sleep_timeout 0
    adb shell settings put system screen_off_timeout 2147460000
    ```
    Commander's display pages also automatically hold both the W3C Screen Wake Lock and a silent looping media wake-lock in the browser so Amazon Silk stays awake continuously.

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
