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
- [ ] Open Displays, choose the waitlist board, put it full screen on the TV.
- [ ] Trigger a TV Takeover from the desk: it appears on the TV within about
      15 seconds (screens refresh on a timer, not instantly).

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
