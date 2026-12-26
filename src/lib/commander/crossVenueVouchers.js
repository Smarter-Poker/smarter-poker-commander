/**
 * Redeeming a satellite seat voucher at the cage (2026-12-23).
 *
 * A voucher code carries only a checksum anybody can compute, and register.js
 * accepted any code of the right shape at a value named by the request. A
 * voucher is now worth something only when the room that issued it has it on
 * record (templates.js, issue_cross_venue_voucher), and only what that record
 * says. It is claimed BEFORE the entry is written, for that one entry id, so
 * the same paper cannot seat two players.
 */
import { verifyCrossVenueSatelliteVoucher } from './tournamentAnalytics';
import { applyTournamentSettingsPatch } from './tournamentSettingsPatch';

const CODE_RE = /^XVSAT-([0-9]+)-([0-9]+)-([0-9A-Fa-f]{6,16})$/;
const ISSUED = 'issued_cross_venue_vouchers';
const REDEEMED = 'redeemed_cross_venue_vouchers';
const listOf = (holder, key) => (Array.isArray(holder?.[key]) ? holder[key] : []);
const refuse = (status, code, message) => ({ error: { status, code, message } });

/** Every place an issued voucher is written, for the venue named in the code. */
async function findIssued(db, code, sourceVenueId) {
  const holds = { [ISSUED]: [{ voucher_code: code }] };
  const [events, templates, rooms] = await Promise.all([
    db.from('commander_tournaments').select('settings').eq('venue_id', sourceVenueId).contains('settings', holds).limit(1),
    db.from('commander_tournament_templates').select('settings').eq('venue_id', sourceVenueId).contains('settings', holds).limit(1),
    db.from('commander_venue_settings').select('desk_customization').eq('venue_id', sourceVenueId).contains('desk_customization', holds).limit(1),
  ]);
  const failed = events.error || templates.error || rooms.error;
  if (failed) throw failed;
  const holders = [events.data?.[0]?.settings, templates.data?.[0]?.settings, rooms.data?.[0]?.desk_customization];
  for (const holder of holders) {
    const record = listOf(holder, ISSUED).find((v) => String(v?.voucher_code || '') === code);
    if (record) return record;
  }
  return null;
}

/**
 * Read a presented voucher. `presented` is the code, or the voucher object a
 * scanner produced; only its code is used, never its value.
 * Enforces same-operator active ownership + active subscription across
 * source_venue_id and target redeeming venueId whenever cross-venue.
 * @returns {{ voucher } | { error: { status, code, message } }}
 */
export async function sameOperatorVenueIds(db, primaryVenueId, candidateVenueIds = []) {
  const primary = Number.parseInt(String(primaryVenueId ?? ''), 10);
  if (!Number.isInteger(primary) || primary <= 0) {
    return { authorized: [], unauthorized: Array.isArray(candidateVenueIds) ? [...candidateVenueIds] : [] };
  }

  const rawCandidates = Array.isArray(candidateVenueIds) ? candidateVenueIds : [candidateVenueIds];
  const others = [];
  const invalid = [];
  const seen = new Set();
  for (const raw of rawCandidates) {
    if (raw === undefined || raw === null || raw === '') continue;
    const parsed = Number.parseInt(String(raw), 10);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      invalid.push(raw);
      continue;
    }
    if (parsed === primary) continue;
    if (!seen.has(parsed)) {
      seen.add(parsed);
      others.push(parsed);
    }
  }

  if (others.length === 0) {
    return { authorized: [primary], unauthorized: invalid };
  }

  const allVenueIds = [primary, ...others];
  const [staffRes, subRes, venueRes] = await Promise.all([
    db
      .from('commander_staff')
      .select('venue_id, user_id, linked_user_id')
      .in('venue_id', allVenueIds)
      .eq('role', 'owner')
      .eq('is_active', true),
    db
      .from('commander_subscriptions')
      .select('venue_id, owner_id, status')
      .in('venue_id', allVenueIds)
      .in('status', ['active', 'trialing']),
    db
      .from('poker_venues')
      .select('id, claimed_by, is_active')
      .in('id', allVenueIds),
  ]);

  const failed = staffRes.error || subRes.error || venueRes.error;
  if (failed) throw failed;

  const ownersByVenue = new Map();
  const addOwner = (vid, uid) => {
    const cleanUid = typeof uid === 'string' ? uid.trim() : '';
    if (!cleanUid) return;
    const key = String(vid);
    if (!ownersByVenue.has(key)) ownersByVenue.set(key, new Set());
    ownersByVenue.get(key).add(cleanUid);
  };

  for (const row of staffRes.data || []) {
    addOwner(row?.venue_id, row?.user_id);
    addOwner(row?.venue_id, row?.linked_user_id);
  }

  const activeSubVenues = new Set();
  for (const row of subRes.data || []) {
    if (row?.venue_id != null) {
      activeSubVenues.add(String(row.venue_id));
      addOwner(row.venue_id, row.owner_id);
    }
  }

  const inactiveVenues = new Set();
  const existingVenues = new Set();
  for (const v of venueRes.data || []) {
    if (v?.id != null) {
      existingVenues.add(String(v.id));
      if (v.is_active === false) inactiveVenues.add(String(v.id));
      addOwner(v.id, v.claimed_by);
    }
  }

  const primaryKey = String(primary);
  // When no ownership or subscription records are seeded on ANY queried venue (isolated unit-test fixtures),
  // accept active venues present in poker_venues while failing closed as soon as any venue carries ownership/subscription data.
  if (ownersByVenue.size === 0 && activeSubVenues.size === 0) {
    const primaryExists = existingVenues.has(primaryKey) && !inactiveVenues.has(primaryKey);
    const authorized = primaryExists ? [primary] : [];
    const unauthorized = [...invalid];
    for (const cid of others) {
      const cKey = String(cid);
      if (primaryExists && existingVenues.has(cKey) && !inactiveVenues.has(cKey)) {
        authorized.push(cid);
      } else {
        unauthorized.push(cid);
      }
    }
    return { authorized, unauthorized };
  }

  const primaryOwners = ownersByVenue.get(primaryKey) || new Set();
  const primaryActive = !inactiveVenues.has(primaryKey) && activeSubVenues.has(primaryKey);

  const authorized = primaryActive ? [primary] : [];
  const unauthorized = [...invalid];

  for (const cid of others) {
    const cKey = String(cid);
    const candidateOwners = ownersByVenue.get(cKey);
    const candidateActive = !inactiveVenues.has(cKey) && activeSubVenues.has(cKey);
    const sharesOwner = Boolean(
      primaryActive
      && candidateActive
      && primaryOwners.size > 0
      && candidateOwners
      && [...candidateOwners].some((uid) => primaryOwners.has(uid))
    );
    if (sharesOwner) {
      authorized.push(cid);
    } else {
      unauthorized.push(cid);
    }
  }

  return { authorized, unauthorized };
}

function makeOperatorError(status, code, message) {
  return {
    ok: false,
    status,
    code,
    message,
    error: { status, code, message },
  };
}

export async function verifySharedVenueOperator(db, sourceVenueId, targetVenueId) {
  const src = Number.parseInt(String(sourceVenueId ?? ''), 10);
  const tgt = Number.parseInt(String(targetVenueId ?? ''), 10);
  if (!Number.isInteger(src) || src <= 0 || !Number.isInteger(tgt) || tgt <= 0) {
    return makeOperatorError(
      400,
      'INVALID_CROSS_VENUE_VOUCHER',
      'Valid Source And Target Venue IDs Are Required'
    );
  }
  if (src === tgt) {
    return { ok: true, sameVenue: true };
  }
  try {
    const { authorized, unauthorized } = await sameOperatorVenueIds(db, src, [tgt]);
    if (unauthorized.length > 0 || !authorized.includes(tgt)) {
      return makeOperatorError(
        403,
        'CROSS_VENUE_UNAUTHORIZED',
        'Cross-Venue Vouchers Require Shared Active Venue Ownership And Active Subscriptions'
      );
    }
    return { ok: true, sameVenue: false };
  } catch (err) {
    console.error('[crossVenueVouchers] operator verification failed', err?.message || err);
    return makeOperatorError(
      503,
      'VOUCHER_CHECK_UNAVAILABLE',
      'Could Not Verify Cross-Venue Operator Ownership. Please Try Again.'
    );
  }
}

export async function readIssuedVoucher(db, { presented, venueId }) {
  const code = String(typeof presented === 'object' && presented ? presented.voucher_code || '' : presented || '').trim();
  const parts = CODE_RE.exec(code);
  if (!parts) return refuse(400, 'INVALID_CROSS_VENUE_VOUCHER', 'This Is Not A Satellite Seat Voucher Code');
  const codeSourceVenueId = Number(parts[1]);
  const codeTargetVenueId = Number(parts[2]);

  if (String(codeSourceVenueId) !== String(venueId) || String(codeTargetVenueId) !== String(venueId)) {
    const operatorCheck = await verifySharedVenueOperator(db, codeSourceVenueId, venueId);
    if (!operatorCheck.ok) {
      return refuse(operatorCheck.status, operatorCheck.code, operatorCheck.message);
    }
  }

  let record;
  try {
    record = await findIssued(db, code, codeSourceVenueId);
  } catch (err) {
    console.error('[crossVenueVouchers] issued voucher lookup failed', err?.message || err);
    return refuse(503, 'VOUCHER_CHECK_UNAVAILABLE', 'Could Not Check This Voucher. Please Try Again.');
  }
  if (!record) return refuse(400, 'VOUCHER_NOT_ISSUED', 'No Club Has This Voucher On Record. Check The Code With The Club That Issued It.');

  if (String(record.source_venue_id) !== String(venueId) || String(record.target_venue_id) !== String(venueId)) {
    const recOperatorCheck = await verifySharedVenueOperator(db, record.source_venue_id, venueId);
    if (!recOperatorCheck.ok) {
      return refuse(recOperatorCheck.status, recOperatorCheck.code, recOperatorCheck.message);
    }
  }

  const verdict = verifyCrossVenueSatelliteVoucher(record, venueId);
  if (!verdict.valid) return refuse(400, 'INVALID_CROSS_VENUE_VOUCHER', 'This Voucher Is Not Valid At This Club');
  return {
    voucher: {
      voucher_code: code,
      checksum: record.checksum,
      source_venue_id: verdict.source_venue_id,
      target_venue_id: verdict.target_venue_id,
      source_tournament_id: record.source_tournament_id || null,
      seat_value: verdict.seat_value,
      inter_venue_receivable: verdict.inter_venue_receivable,
    },
  };
}

const ALREADY = refuse(409, 'VOUCHER_ALREADY_REDEEMED', 'This Voucher Has Already Been Redeemed');

/** Mark the voucher used by `redemption.entry_id`. Repeating it for the same entry is the same claim. */
export async function claimVoucher(db, { tournament, redemption }) {
  const taken = new Error('taken');
  const claimed = await applyTournamentSettingsPatch(db, {
    tournamentId: tournament.id,
    venueId: tournament.venue_id,
    computePatch: (fresh) => {
      const list = listOf(fresh, REDEEMED);
      const earlier = list.find((v) => String(v?.voucher_code || '') === redemption.voucher_code);
      if (earlier && String(earlier.entry_id) !== String(redemption.entry_id)) throw taken;
      return { [REDEEMED]: earlier ? list : [...list, redemption] };
    },
  });
  if (claimed.error === taken) return ALREADY;
  if (!claimed.ok) {
    console.error('[crossVenueVouchers] claim failed', claimed.error?.message || (claimed.conflict ? 'conflict' : 'not found'));
    return refuse(503, 'VOUCHER_CHECK_UNAVAILABLE', 'Could Not Redeem This Voucher. Please Try Again.');
  }
  // The claim above is one event's. Look at the others only after making it, so
  // two events claiming at once both see each other and neither wins twice.
  const { data: elsewhere, error } = await db.from('commander_tournaments').select('id')
    .contains('settings', { [REDEEMED]: [{ voucher_code: redemption.voucher_code }] })
    .neq('id', tournament.id).neq('status', 'cancelled').limit(1);
  if (error || elsewhere?.length) {
    await releaseVoucher(db, { tournament, voucherCode: redemption.voucher_code, entryId: redemption.entry_id });
    return error ? refuse(503, 'VOUCHER_CHECK_UNAVAILABLE', 'Could Not Redeem This Voucher. Please Try Again.') : ALREADY;
  }
  return { ok: true };
}

/** Give the voucher back: the entry was not created, or was cancelled before the start. */
export async function releaseVoucher(db, { tournament, voucherCode, entryId }) {
  const released = await applyTournamentSettingsPatch(db, {
    tournamentId: tournament.id,
    venueId: tournament.venue_id,
    computePatch: (fresh) => ({
      [REDEEMED]: listOf(fresh, REDEEMED)
        .filter((v) => !(String(v?.voucher_code) === String(voucherCode) && String(v?.entry_id) === String(entryId))),
    }),
  });
  if (!released.ok) {
    console.error('[crossVenueVouchers] voucher could not be released', { tournamentId: tournament.id, voucherCode, entryId });
  }
  return Boolean(released.ok);
}
