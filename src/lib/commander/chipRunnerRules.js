/**
 * Pure 4-State Chip-Runner Custody Transition Rules (P5-11)
 *
 * State Machine:
 *   requested   -> picked_up | cancelled
 *   picked_up   -> cage_filled | cancelled
 *   cage_filled -> delivered
 *   delivered   -> (terminal)
 *   cancelled   -> (terminal)
 */

export const ALLOWED_CHIP_RUNNER_TRANSITIONS = Object.freeze({
  requested: Object.freeze(['picked_up', 'cancelled']),
  picked_up: Object.freeze(['cage_filled', 'cancelled']),
  cage_filled: Object.freeze(['delivered']),
  delivered: Object.freeze([]),
  cancelled: Object.freeze([]),
});

export function isValidChipRunnerTransition(fromStatus, toStatus) {
  const allowed = ALLOWED_CHIP_RUNNER_TRANSITIONS[String(fromStatus || '').toLowerCase()];
  if (!allowed) return false;
  return allowed.includes(String(toStatus || '').toLowerCase());
}
