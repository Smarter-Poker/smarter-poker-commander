/**
 * THE ONE PATH FOR THE CAGE LEDGER MEMBER TAG (2026-12-18)
 *
 * A row in commander_cash_transactions is tied to a venue member by the note
 * tag [MEMBER:<uuid>]. Title 31 by-member totals, Player History and member
 * merge all read it. Each writer used to decide and place the tag on its own
 * (the cashier POST, tournament register, tournament pay, league dues), and
 * the writers that forgot (four database functions, league season prizes)
 * left a member's money out of that member's history.
 *
 * Every app writer now goes through this module:
 *
 *  - resolveMemberCashTag() asks the database's one rule,
 *    commander_member_cash_tag(p_venue_id, p_member_id, p_player_id): this
 *    venue's member when a member id is given, else the single member of this
 *    venue linked to the player account, else ''. A tag is never built here
 *    from an id that the database did not confirm for the row's venue.
 *  - placeMemberTag() puts a confirmed tag in a note: FIRST for normal notes
 *    (tournament readers anchor on the closing "(ID: <entry>)"), LAST for a
 *    note that starts with a kind prefix that readers classify by
 *    ("[PROMO PAYOUT]", "[CHIP FILL]", "[TABLE CREDIT]"). A tag typed into the
 *    note is always removed first, and a length cap trims the text, never the
 *    tag.
 *
 * tests/unit/cashMemberTag.law.test.js fails when a file inserts into
 * commander_cash_transactions without importing this module (or being on its
 * reviewed no-player list), and when any other file builds a '[MEMBER:' tag.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A well-formed member tag anywhere in a note; group 1 is the member id. */
export const MEMBER_TAG_PATTERN = /\[MEMBER:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i;

/** Exactly one well-formed tag and nothing else. */
const WHOLE_TAG_RE = /^\[MEMBER:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\]$/i;

/** Any [MEMBER:...] text, well formed or not, with the space before it. */
const ANY_MEMBER_TAG_RE = /\s*\[MEMBER:[^\]]*\]/gi;

/**
 * Note prefixes that readers classify a row by (cashierUtils.classifyCashTxType,
 * cageTags.isPromoPayout). A note that starts with one keeps it first, so the
 * member tag goes last.
 */
export const CLASSIFYING_NOTE_PREFIXES = Object.freeze(['[PROMO PAYOUT]', '[CHIP FILL]', '[TABLE CREDIT]']);

/** The RPC that decides the tag (scripts/ci/commander-schema-manifest.json). */
export const MEMBER_CASH_TAG_RPC = 'commander_member_cash_tag';

/** A member id as the ledger stores it (lower case), or null when it is not one. */
export function normalizeMemberId(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim()) ? value.trim().toLowerCase() : null;
}

/**
 * The tag text for a member id, for READING the ledger (a LIKE filter on a
 * member's own history). Writers never call this: they use
 * resolveMemberCashTag(), which only returns a tag the database confirmed.
 * Throws on anything that is not a member id, so a bad id can never become
 * an empty LIKE pattern that matches every row.
 */
export function memberTagFor(memberId) {
  const id = normalizeMemberId(memberId == null ? '' : String(memberId));
  if (!id) throw new TypeError('memberTagFor needs a member id');
  return ['[MEMBER:', id, ']'].join('');
}

/** True for one well-formed member tag and nothing else. */
export function isMemberTag(value) {
  return typeof value === 'string' && WHOLE_TAG_RE.test(value.trim());
}

/** The member a ledger note is tagged with (lower case), or null. */
export function memberTagOf(notes) {
  const match = String(notes || '').match(MEMBER_TAG_PATTERN);
  return match ? match[1].toLowerCase() : null;
}

/** The note with every [MEMBER:...] tag removed, trimmed. */
export function stripMemberTags(notes) {
  return String(notes || '').replace(ANY_MEMBER_TAG_RE, '').trim();
}

/**
 * The note as written, with any member tag removed: the text a reader that
 * looks at how a note BEGINS must test (2026-12-18). Writers put the tag first
 * on most notes, so "/^Tournament Rebuy:/" tested on the raw note misses every
 * tagged row. tests/unit/cashMemberTag.law.test.js requires it.
 */
export function noteBody(notes) {
  return stripMemberTags(notes);
}

/** True when the note must keep its first characters (a classifying prefix). */
export function tagGoesLast(text) {
  const s = String(text || '');
  return CLASSIFYING_NOTE_PREFIXES.some((prefix) => s.startsWith(prefix));
}

/**
 * The longest note text that still fits beside `tag` under `maxLength`.
 * With no tag the whole cap is available.
 */
export function noteRoomBesideTag(tag, maxLength) {
  if (!Number.isFinite(maxLength)) return Infinity;
  return Math.max(0, maxLength - (tag ? tag.length + 1 : 0));
}

/**
 * Put a CONFIRMED tag (from resolveMemberCashTag) in a note.
 *
 *  - Any tag already in the text is removed first: the tag is an identity
 *    claim and only the database's answer may make it.
 *  - The tag leads, unless the text starts with a classifying prefix, where it
 *    trails.
 *  - `maxLength` (optional) trims the TEXT so the tag is never cut.
 *
 * An empty tag returns the cleaned text (and '' for no text). Anything else
 * that is not exactly one well-formed tag throws.
 */
export function placeMemberTag(notes, tag, { maxLength = null } = {}) {
  const cleanTag = tag == null ? '' : String(tag).trim();
  if (cleanTag && !isMemberTag(cleanTag)) throw new TypeError('placeMemberTag needs a confirmed member tag');
  const normalizedTag = cleanTag ? memberTagFor(memberTagOf(cleanTag)) : '';
  const cap = maxLength == null ? Infinity : Number(maxLength);
  let text = stripMemberTags(notes);
  const room = noteRoomBesideTag(normalizedTag, cap);
  if (text.length > room) text = text.slice(0, room).trim();
  if (!normalizedTag) return text;
  if (!text) return normalizedTag;
  return tagGoesLast(text) ? `${text} ${normalizedTag}` : `${normalizedTag} ${text}`;
}

/**
 * The verified ledger tag for a row of `venueId`, decided by the database's
 * one rule (commander_member_cash_tag). Returns '[MEMBER:<uuid>]' or ''.
 *
 *  - `memberId`: a member id the caller holds (request, entry metadata, league
 *    key). It is checked against THIS venue; a member of another venue, or
 *    text that is not a member id, resolves to ''.
 *  - `playerId`: the player's account id, used only when no member id is
 *    given: the single member of this venue on that account.
 *
 * With neither id there is nothing to resolve and no call is made. A failed
 * call THROWS (the RPC error): the caller stops before writing money, never
 * writes the row untagged on a guess.
 */
export async function resolveMemberCashTag(supabase, venueId, { memberId = null, playerId = null } = {}) {
  const member = memberId == null ? '' : String(memberId).trim();
  const player = normalizeMemberId(playerId == null ? '' : String(playerId));
  if (!member && !player) return '';
  const venue = Number(venueId);
  if (!Number.isInteger(venue) || venue <= 0) throw new TypeError('resolveMemberCashTag needs the row venue id');
  const { data, error } = await supabase.rpc(MEMBER_CASH_TAG_RPC, {
    p_venue_id: venue,
    p_member_id: member || null,
    p_player_id: player,
  });
  if (error) throw error;
  if (!isMemberTag(data)) return '';
  return memberTagFor(memberTagOf(data));
}
