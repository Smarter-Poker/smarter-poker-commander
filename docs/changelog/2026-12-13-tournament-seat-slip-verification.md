# Tournament seat slip verification

- Manual tournament table breaks, the tournament auto-break action, and confirmed staff moves can print a signed QR reference. A scan opens the existing receipt verifier in seat-slip mode.
- Table staff check the printed and current seat after signing in to the club. The check returns current, superseded, or no active assignment by comparing the recorded destination and move timestamp with the saved entry. It does not check a player in or change the seat.
- The reference contains opaque tournament and entry identifiers and no player name or contact details. It is in the URL fragment and posted to the read-only verifier after the page loads. The verifier returns only the printed and current table and seat.
- Older queued slips, preview-only data, and producers without a confirmed move reference continue printing their original details.
