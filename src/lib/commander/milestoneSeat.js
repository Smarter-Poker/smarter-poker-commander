/**
 * What the Director does next after a milestone satellite seat is awarded
 * (2026-12-24). The server says whether the player was entered in the target
 * event; both screens used to say only "Awarded", so a seat with no target
 * event set up looked finished while nobody was entered anywhere.
 */
export function milestoneSeatNextStep(result) {
  if (result?.auto_registered) return 'Entered In The Target Event';
  if (result?.already_registered) return 'Already Entered In The Target Event';
  return 'Not Entered Yet. Register Them With This Voucher';
}
