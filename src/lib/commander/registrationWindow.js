/**
 * May a player still buy in to this tournament? One answer for the cage, the
 * online sign-up, the kiosk and the Director's screens (2026-12-24). Each had
 * its own copy: the cage refused a paused event, the kiosk hid it and the online
 * route took it.
 *
 * Late registration is decided by the playing level (breaks do not count).
 * `late_reg_open` is only a decision by hand: false closes it early, blank
 * leaves it to the level. It used to default to false with nothing ever setting
 * it, so every buy-in at the cage was refused once an event was running.
 */
import { displayPlayLevelNumber } from '../parseBlindStructure';

// Statuses the database can hold (commander_tournaments_status_check).
const BEFORE_PLAY = ['scheduled', 'registration'];
const IN_PROGRESS = ['running', 'paused'];
export const REGISTRATION_STATUSES = [...BEFORE_PLAY, ...IN_PROGRESS];
export const isInProgress = (tournament) => IN_PROGRESS.includes(tournament?.status);

/** Null when registration is open, else `{ code, message }`. */
export function registrationRefusal(tournament) {
  if (!REGISTRATION_STATUSES.includes(tournament?.status)) {
    return { code: 'REGISTRATION_CLOSED', message: 'Registration Is Closed' };
  }
  if (!isInProgress(tournament)) return null;
  const lastLevel = tournament.late_registration_levels;
  const closed = tournament.late_reg_open === false || (lastLevel != null
    && displayPlayLevelNumber(tournament.blind_structure, tournament.current_level) > Number(lastLevel));
  return closed ? { code: 'LATE_REG_CLOSED', message: 'Late Registration Is Closed' } : null;
}

/** Play has started and a player can still buy in. */
export const lateRegistrationIsOpen = (tournament) => isInProgress(tournament) && !registrationRefusal(tournament);

/** The day's stacks are bagged: a new entry waits for the next day's draw. */
export const dayIsBagged = (tournament) => tournament?.status === 'paused'
  && Object.keys(tournament.day_end_chip_counts || {}).length > 0;
