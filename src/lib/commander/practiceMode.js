/**
 * Practice mode (2026-12-18): is this browser tab showing the practice cashier?
 *
 * The practice page (/commander/cashier/practice) installs
 * window.__cashierPractice (practiceWall.js) before it renders the Cashier and
 * removes it when it unmounts. Everything that would touch the real room asks
 * here first: commanderFetch (inline, for first-load size), the offline write
 * queue, printing, the cash drawer and the customer display.
 */
export const PRACTICE_VENUE_ID = 'practice';
export const PRACTICE_ROOM_NAME = 'Practice Room';
export const PRACTICE_PRINT_OFF = 'Printing Is Off In Practice';

export const practiceOn = () => typeof window !== 'undefined' && Boolean(window.__cashierPractice);

/** True in practice, after telling the trainee that nothing was printed. */
export function practicePrintOff() {
  if (!practiceOn()) return false;
  window.__cashierPractice.note?.(PRACTICE_PRINT_OFF);
  return true;
}
