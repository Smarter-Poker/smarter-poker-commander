/**
 * The club's current waiver, as the server enforces it (2026-12-24).
 *
 * The version a player signs is the club's own label plus a fingerprint of the
 * exact words: "v1-3fa9c21b". Staff type the label; nobody has to remember to
 * change it. Editing the waiver, or the house rules or minimum age that go into the
 * standard agreement of a club with none of its own, on any screen or straight in the database, makes a new
 * version, so a signature can never count for words the player did not see.
 *
 * Server only (node:crypto). Every route that shows, compares or stores a
 * waiver version reads it here: tests/unit/clubWaiver.law.test.js.
 */
import { createHash } from 'node:crypto';
import { normalizeIdSecurityConfig } from './idSecurityConfig';
import { resolveWaiverText } from './prefillWaiver';

const LABEL_MAX = 23; // label + "-" + 8 = the 32 characters a version may have

/** The same words are the same waiver however a browser sent its line breaks. */
function sameWords(text) {
  return String(text || '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();
}

export function waiverVersionFor(label, text) {
  const own = (String(label || '').trim() || 'v1').slice(0, LABEL_MAX);
  return `${own}-${createHash('sha256').update(sameWords(text)).digest('hex').slice(0, 8)}`;
}

/** The waiver a settings row ({ desk_customization, house_rules }) stands for. */
export function clubWaiver(settingsRow) {
  const idSecurity = normalizeIdSecurityConfig(settingsRow?.desk_customization?.id_security);
  const text = resolveWaiverText(idSecurity, settingsRow?.house_rules);
  return {
    required: idSecurity.require_waiver_on_enroll !== false,
    method: idSecurity.waiver_method,
    version: waiverVersionFor(idSecurity.waiver_version, text),
    text,
  };
}

/** The club's ID and waiver policy with the enforced waiver version in it. */
export function enforcedIdSecurity(settingsRow) {
  return {
    ...normalizeIdSecurityConfig(settingsRow?.desk_customization?.id_security),
    waiver_version: clubWaiver(settingsRow).version,
  };
}
