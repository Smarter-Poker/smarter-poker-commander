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
 * @returns {{ voucher } | { error: { status, code, message } }}
 */
export async function readIssuedVoucher(db, { presented, venueId }) {
  const code = String(typeof presented === 'object' && presented ? presented.voucher_code || '' : presented || '').trim();
  const parts = CODE_RE.exec(code);
  if (!parts) return refuse(400, 'INVALID_CROSS_VENUE_VOUCHER', 'This Is Not A Satellite Seat Voucher Code');
  let record;
  try {
    record = await findIssued(db, code, Number(parts[1]));
  } catch (err) {
    console.error('[crossVenueVouchers] issued voucher lookup failed', err?.message || err);
    return refuse(503, 'VOUCHER_CHECK_UNAVAILABLE', 'Could Not Check This Voucher. Please Try Again.');
  }
  if (!record) return refuse(400, 'VOUCHER_NOT_ISSUED', 'No Club Has This Voucher On Record. Check The Code With The Club That Issued It.');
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
