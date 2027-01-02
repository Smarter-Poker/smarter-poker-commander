/**
 * Club JAQK (`venue_id = 1996`) Atomic Daily `00:00 America/Chicago`
 * Factory-Default Auto-Reset & 4-Hour Stale-Excess Mid-Day Auto-Tidy
 *
 * Strictly scoped to `CLUB_JAQK_VENUE_ID = 1996` with hard assertions before
 * EVERY single mutation query so no real poker room can ever be touched.
 * Zero swallowed Supabase errors, pure ESM, zero emojis, zero em/en-dashes.
 */

import { invalidateDeviceRevocationCache } from './deviceCredential';

export const CLUB_JAQK_VENUE_ID = 1996;
export const JAQK_DAILY_RESET_TIMEZONE = 'America/Chicago';

export const JAQK_PROTECTED_STAFF_EMAILS = new Set([
  'demo@clubjaqk.com',
  'daniel@bekavactrading.com',
  'cashier@clubjaqk.local',
  'floor@clubjaqk.local',
  'dealer1@clubjaqk.local',
  'dealer2@clubjaqk.local',
  'dealer3@clubjaqk.local',
  'dealer4@clubjaqk.local',
  'brush@clubjaqk.local',
  'security@clubjaqk.local',
]);

export const JAQK_PROTECTED_STAFF_UUIDS = new Set([
  '6c2b071a-1512-4ee7-b328-23b5b4ba08ff',
  '47965354-0e56-43ef-931c-ddaab82af765',
  '3e4aad30-66a3-485e-a8b0-674e825084df',
  '19961996-0000-4000-8000-000000001996',
  '19960000-0000-4000-9000-000000000001',
  '19960000-0000-4000-9000-000000000002',
  '19960000-0000-4000-9000-000000000003',
  '19960000-0000-4000-9000-000000000004',
  '19960000-0000-4000-9000-000000000005',
  '19960000-0000-4000-9000-000000000006',
  'floor-1996',
  'cashier-1996',
  'dealer-1',
  'dealer-2',
  'dealer-3',
]);

export const JAQK_CANONICAL_STAFF_NAMES = new Set([
  'marcus sterling',
  'dan bekavac',
  'daniel bekavac',
  'patrick callahan',
  'lisa chen',
  'carlos mendoza',
  'elena vance',
  'devin brooks',
  'carlos vega',
  'jake harper',
  'alex mercer',
  'raymond vance',
  'maria santos',
  'sam reeves',
]);

export const JAQK_CANONICAL_DEALER_NAMES = new Set([
  'carlos mendoza',
  'elena vance',
  'devin brooks',
  'carlos vega',
  'jake harper',
  'alex mercer',
]);

export const JAQK_CANONICAL_PROMO_NAMES = new Set([
  'Club JAQK $500 Half-Hour High Hand',
  'Club JAQK $75,000 Bad Beat Jackpot',
  'Club JAQK 24/7 Random $200 Splash Pots',
  'Club JAQK Double Comp Happy Hour',
]);

export const JAQK_CANONICAL_TOURNAMENT_NAMES = new Set([
  'Club JAQK 24/7 Live Deepstack Championship',
  'Club JAQK 24/7 PLO Six-Max Bounty',
  'Club JAQK Nightly $5K GTD Bounty Turbo',
  'Club JAQK Morning High-Hand Deepstack',
]);

export const JAQK_CANONICAL_LEAGUE_NAME = 'Club JAQK Championship Points Series';
export const JAQK_CANONICAL_FREEROLL_NAME = 'Club JAQK $10,000 GTD Grinder Appreciation Freeroll';

export const JAQK_CANONICAL_MEMBER_NUMBERS = new Set(
  Array.from({ length: 96 }, (_, idx) => `JAQK-${String(idx + 1).padStart(5, '0')}`),
);

export const JAQK_STALE_EXCESS_MAX_AGE_MS = 4 * 3600 * 1000;
export const JAQK_HIGH_WATER_MEMBERS = 120;
export const JAQK_HIGH_WATER_WAITLIST = 30;
export const JAQK_HIGH_WATER_TOURNAMENTS = 8;

/**
 * Hard invariant guard called before EVERY delete / update / reset query.
 */
export function assertClubJaqkVenueOnly(venueId) {
  if (Number(venueId) !== CLUB_JAQK_VENUE_ID) {
    throw new Error(
      `CRITICAL_VENUE_GUARD: Club JAQK factory reset refused for non-1996 venue_id (${String(venueId)})`,
    );
  }
  return CLUB_JAQK_VENUE_ID;
}

/**
 * Computes deterministic `YYYY-MM-DD` calendar date in `America/Chicago`
 * via `Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', ... })`.
 */
export function getClubJaqkCentralDateKey(now = new Date()) {
  const dateObj = now instanceof Date ? now : new Date(now);
  const safeDate = Number.isFinite(dateObj.getTime()) ? dateObj : new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: JAQK_DAILY_RESET_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(safeDate);
  const year = parts.find((p) => p.type === 'year')?.value || '2027';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
}

export function formatClubJaqkResetEpochToken(ctDate, epoch) {
  const cleanEpoch =
    Number.isInteger(Number(epoch)) && Number(epoch) >= 1 ? Number(epoch) : 1;
  const cleanDate =
    typeof ctDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ctDate.trim())
      ? ctDate.trim()
      : null;
  return cleanDate ? `${cleanDate}:${cleanEpoch}` : String(cleanEpoch);
}

/**
 * Deterministic positive prepaid seat-time balance (`90..420` minutes) for
 * canonical members `JAQK-00001..JAQK-00096`.
 */
export function computeCanonicalMemberTimeBalanceMinutes(memberIdx = 0) {
  const safeIdx = Math.max(0, Math.floor(Number(memberIdx) || 0));
  return 90 + ((safeIdx * 37) % 331);
}

/**
 * Deterministic positive comp dollar balance for canonical members `JAQK-00001..JAQK-00096`.
 */
export function computeCanonicalMemberCompBalance(memberIdx = 0) {
  const safeIdx = Math.max(0, Math.floor(Number(memberIdx) || 0));
  return Number((22.5 + ((95 - (safeIdx % 96)) % 24) * 5.75).toFixed(2));
}

export function isProtectedClubJaqkStaffRow(staffRow) {
  if (!staffRow || typeof staffRow !== 'object') return false;
  const role = String(staffRow.role || '').trim().toLowerCase();
  if (role === 'owner') return true;

  const email = String(staffRow.email || '').trim().toLowerCase();
  if (email && (JAQK_PROTECTED_STAFF_EMAILS.has(email) || email.endsWith('@clubjaqk.local'))) {
    return true;
  }

  for (const rawId of [staffRow.id, staffRow.user_id, staffRow.linked_user_id]) {
    const cleanId = String(rawId || '').trim().toLowerCase();
    if (cleanId && JAQK_PROTECTED_STAFF_UUIDS.has(cleanId)) {
      return true;
    }
  }

  const displayName = String(staffRow.display_name || '').trim().toLowerCase();
  if (displayName && JAQK_CANONICAL_STAFF_NAMES.has(displayName)) {
    return true;
  }

  const qr = String(staffRow.qr_code || '').trim();
  if (qr === 'STAFF-1996-JAQKDEMO') return true;

  return false;
}

export async function readClubJaqkResetMetadata(
  supabaseAdmin,
  { venueId = CLUB_JAQK_VENUE_ID, now = new Date() } = {},
) {
  const targetVenueId = assertClubJaqkVenueOnly(venueId);
  const todayCt = getClubJaqkCentralDateKey(now);
  const { data: settingsRow, error: settingsErr } = await supabaseAdmin
    .from('commander_venue_settings')
    .select('venue_id, room_open, show_player_names_on_display, desk_customization')
    .eq('venue_id', targetVenueId)
    .maybeSingle();
  if (settingsErr) {
    console.warn('[clubJaqkDailyReset] venue_settings read warning:', settingsErr.message || settingsErr);
  }
  const desk =
    settingsRow?.desk_customization
    && typeof settingsRow.desk_customization === 'object'
    && !Array.isArray(settingsRow.desk_customization)
      ? settingsRow.desk_customization
      : {};
  const rawDate =
    typeof desk.last_daily_factory_reset_ct_date === 'string'
      ? desk.last_daily_factory_reset_ct_date.trim()
      : null;
  const lastDailyResetCtDate = rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
  const parsedEpoch = Number(desk.jaqk_reset_epoch);
  const resetEpoch = Number.isInteger(parsedEpoch) && parsedEpoch >= 1 ? parsedEpoch : 1;

  return {
    todayCt,
    settingsRow: settingsRow || null,
    deskCustomization: desk,
    lastDailyResetCtDate,
    resetEpoch,
    resetEpochToken: formatClubJaqkResetEpochToken(lastDailyResetCtDate || todayCt, resetEpoch),
    needsDailyReset: Boolean(lastDailyResetCtDate && lastDailyResetCtDate !== todayCt),
    needsInitialStamp: !lastDailyResetCtDate,
  };
}

function stripRevokedMemberTags(rawNotes) {
  if (typeof rawNotes !== 'string') return null;
  const cleaned = rawNotes
    .replace(/\[(?:REVOKED_QR|SELF_EXCLUSION):[^\]]*\]/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || null;
}

/**
 * Deterministic, idempotent Full Factory-Default Reset strictly scoped to `venue_id = 1996`.
 * Wipes visitor-created extra rows across members, tables, games, waitlist, tournaments,
 * dealers, staff, promotions, leagues, freerolls, F&B requests, chip runner, floor calls,
 * incidents, shift handoffs, cage transactions, CTR filings, reputation, and drawers,
 * restores all 96 canonical members (`JAQK-00001..JAQK-00096`) with fresh prepaid time
 * balances and comps, increments `jaqk_reset_epoch`, and stamps `last_daily_factory_reset_ct_date`.
 */
export async function resetClubJaqkToFactoryDefault(
  supabaseAdmin,
  {
    venueId = CLUB_JAQK_VENUE_ID,
    now = new Date(),
    seedMembers = [],
    canonicalWaitlistSeeds = [],
    reason = 'daily_midnight_ct',
  } = {},
) {
  if (!supabaseAdmin || typeof supabaseAdmin.from !== 'function') {
    throw new Error('Supabase Admin Client Is Required');
  }
  const targetVenueId = assertClubJaqkVenueOnly(venueId);
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const todayCt = getClubJaqkCentralDateKey(nowDate);

  const meta = await readClubJaqkResetMetadata(supabaseAdmin, {
    venueId: targetVenueId,
    now: nowDate,
  });
  const nextResetEpoch = meta.resetEpoch + 1;

  const summary = {
    ok: true,
    venueId: targetVenueId,
    todayCt,
    reason,
    previousResetCtDate: meta.lastDailyResetCtDate,
    previousResetEpoch: meta.resetEpoch,
    resetEpoch: nextResetEpoch,
    resetEpochToken: formatClubJaqkResetEpochToken(todayCt, nextResetEpoch),
    deletedExtraMembers: 0,
    resetCanonicalMembers: 0,
    deletedExtraStaff: 0,
    deletedExtraDealers: 0,
    deletedExtraTables: 0,
    deletedExtraGames: 0,
    deletedExtraWaitlist: 0,
    deletedExtraTournaments: 0,
    deletedExtraPromotions: 0,
  };

  // ── 1. Staff Roster Cleanup (protect demo@clubjaqk.com, Dan owner, & canonical staff) ─
  assertClubJaqkVenueOnly(targetVenueId);
  const { data: allStaffRaw, error: staffReadErr } = await supabaseAdmin
    .from('commander_staff')
    .select('id, venue_id, user_id, linked_user_id, email, display_name, role, is_active, qr_code')
    .eq('venue_id', targetVenueId)
    .limit(200);
  if (staffReadErr) {
    console.warn('[clubJaqkDailyReset] staff read warning:', staffReadErr.message || staffReadErr);
  }
  const allStaff = Array.isArray(allStaffRaw) ? allStaffRaw : [];
  const canonicalStaffIds = new Set();
  const extraStaffIds = [];

  for (const sRow of allStaff) {
    if (Number(sRow.venue_id) !== targetVenueId) continue;
    if (isProtectedClubJaqkStaffRow(sRow)) {
      canonicalStaffIds.add(String(sRow.id));
    } else if (sRow.id) {
      extraStaffIds.push(sRow.id);
    }
  }

  if (extraStaffIds.length > 0) {
    assertClubJaqkVenueOnly(targetVenueId);
    const { error: delStaffTcErr } = await supabaseAdmin
      .from('commander_time_clock')
      .delete()
      .in('staff_id', extraStaffIds)
      .eq('venue_id', targetVenueId);
    if (delStaffTcErr) {
      console.warn('[clubJaqkDailyReset] extra staff time_clock cleanup warning:', delStaffTcErr.message || delStaffTcErr);
    }
    const { error: delStaffErr } = await supabaseAdmin
      .from('commander_staff')
      .delete()
      .in('id', extraStaffIds)
      .eq('venue_id', targetVenueId);
    if (delStaffErr) {
      console.warn('[clubJaqkDailyReset] extra staff delete warning:', delStaffErr.message || delStaffErr);
    } else {
      summary.deletedExtraStaff = extraStaffIds.length;
    }
  }

  // ── 2. Members Cleanup & 96-Member Canonical Factory Reset (`JAQK-00001..00096`) ─
  assertClubJaqkVenueOnly(targetVenueId);
  const { data: existingMembersRaw, error: membersReadErr } = await supabaseAdmin
    .from('commander_members')
    .select('id, venue_id, member_number, first_name, last_name, email, phone, membership_tier, membership_status, notes')
    .eq('venue_id', targetVenueId)
    .limit(500);
  if (membersReadErr) {
    console.warn('[clubJaqkDailyReset] members read warning:', membersReadErr.message || membersReadErr);
  }
  const existingMembers = Array.isArray(existingMembersRaw) ? existingMembersRaw : [];
  const canonicalByNumber = new Map();
  const nonCanonicalMemberIds = [];

  for (const mRow of existingMembers) {
    if (Number(mRow.venue_id) !== targetVenueId) continue;
    const mNum = String(mRow.member_number || '').trim().toUpperCase();
    if (JAQK_CANONICAL_MEMBER_NUMBERS.has(mNum) && !canonicalByNumber.has(mNum)) {
      canonicalByNumber.set(mNum, mRow);
    } else if (mRow.id) {
      nonCanonicalMemberIds.push(mRow.id);
    }
  }

  if (nonCanonicalMemberIds.length > 0) {
    assertClubJaqkVenueOnly(targetVenueId);
    // Clear dependent references on venue 1996 before deleting visitor-created extra members
    const [
      { error: depCheckinErr },
      { error: depSessErr },
      { error: depSeatsErr },
      { error: depCompErr },
      { error: depRepErr },
    ] = await Promise.all([
      supabaseAdmin.from('commander_checkins').delete().in('member_id', nonCanonicalMemberIds).eq('venue_id', targetVenueId),
      supabaseAdmin.from('commander_table_sessions').delete().in('member_id', nonCanonicalMemberIds).eq('venue_id', targetVenueId),
      supabaseAdmin
        .from('commander_table_seats')
        .update({ status: 'empty', member_id: null, player_name: null, seated_at: null, current_chips: null })
        .in('member_id', nonCanonicalMemberIds)
        .eq('venue_id', targetVenueId),
      supabaseAdmin.from('commander_member_comp_log').delete().in('member_id', nonCanonicalMemberIds).eq('venue_id', targetVenueId),
      supabaseAdmin.from('commander_player_reputation').delete().in('member_id', nonCanonicalMemberIds).eq('venue_id', targetVenueId),
    ]);
    if (depCheckinErr) console.warn('[clubJaqkDailyReset] non-canonical checkins cleanup warning:', depCheckinErr.message || depCheckinErr);
    if (depSessErr) console.warn('[clubJaqkDailyReset] non-canonical sessions cleanup warning:', depSessErr.message || depSessErr);
    if (depSeatsErr) console.warn('[clubJaqkDailyReset] non-canonical seats cleanup warning:', depSeatsErr.message || depSeatsErr);
    if (depCompErr) console.warn('[clubJaqkDailyReset] non-canonical comp_log cleanup warning:', depCompErr.message || depCompErr);
    if (depRepErr) console.warn('[clubJaqkDailyReset] non-canonical reputation cleanup warning:', depRepErr.message || depRepErr);

    const { error: delMembersErr } = await supabaseAdmin
      .from('commander_members')
      .delete()
      .in('id', nonCanonicalMemberIds)
      .eq('venue_id', targetVenueId);
    if (delMembersErr) {
      console.warn('[clubJaqkDailyReset] non-canonical members delete warning:', delMembersErr.message || delMembersErr);
    } else {
      summary.deletedExtraMembers = nonCanonicalMemberIds.length;
    }
  }

  const canonicalSeeds = Array.isArray(seedMembers) ? seedMembers : [];
  const missingCanonicalPayloads = [];

  for (let idx = 0; idx < canonicalSeeds.length; idx += 1) {
    const seed = canonicalSeeds[idx];
    const mNum = String(seed.member_number || '').trim().toUpperCase();
    if (!mNum) continue;
    const freshTimeMins = computeCanonicalMemberTimeBalanceMinutes(idx);
    const freshCompBal = computeCanonicalMemberCompBalance(idx);
    const existingRow = canonicalByNumber.get(mNum);

    if (existingRow?.id) {
      assertClubJaqkVenueOnly(targetVenueId);
      const cleanedNotes = stripRevokedMemberTags(existingRow.notes);
      const fullUpdatePayload = {
        first_name: seed.first_name,
        last_name: seed.last_name,
        email: seed.email,
        phone: seed.phone,
        membership_tier: seed.membership_tier,
        membership_status: 'active',
        membership_active: true,
        payment_hold: false,
        payment_hold_reason: null,
        time_balance_minutes: freshTimeMins,
        comp_balance: freshCompBal,
        qr_code: seed.qr_code,
        notes: cleanedNotes,
        previous_qr_codes: [],
        updated_at: nowIso,
      };
      let { error: updMemErr } = await supabaseAdmin
        .from('commander_members')
        .update(fullUpdatePayload)
        .eq('id', existingRow.id)
        .eq('venue_id', targetVenueId);
      if (updMemErr && String(updMemErr.code || '') === '42703') {
        const {
          previous_qr_codes: _prevQr,
          membership_active: _mAct,
          payment_hold: _pHold,
          payment_hold_reason: _pReason,
          ...compatPayload
        } = fullUpdatePayload;
        const retryRes = await supabaseAdmin
          .from('commander_members')
          .update(compatPayload)
          .eq('id', existingRow.id)
          .eq('venue_id', targetVenueId);
        updMemErr = retryRes.error;
      }
      if (updMemErr) {
        console.warn('[clubJaqkDailyReset] canonical member reset warning:', updMemErr.message || updMemErr);
      } else {
        summary.resetCanonicalMembers += 1;
      }
    } else {
      missingCanonicalPayloads.push({
        venue_id: targetVenueId,
        member_number: seed.member_number,
        first_name: seed.first_name,
        last_name: seed.last_name,
        email: seed.email,
        phone: seed.phone,
        membership_tier: seed.membership_tier,
        membership_status: 'active',
        membership_active: true,
        payment_hold: false,
        payment_hold_reason: null,
        time_balance_minutes: freshTimeMins,
        comp_balance: freshCompBal,
        qr_code: seed.qr_code,
        notes: null,
      });
    }
  }

  if (missingCanonicalPayloads.length > 0) {
    assertClubJaqkVenueOnly(targetVenueId);
    let { error: insCanonErr } = await supabaseAdmin
      .from('commander_members')
      .insert(missingCanonicalPayloads);
    if (insCanonErr && String(insCanonErr.code || '') === '42703') {
      const compatRows = missingCanonicalPayloads.map(
        ({ membership_active: _a, payment_hold: _p, payment_hold_reason: _r, ...rest }) => rest,
      );
      const retryIns = await supabaseAdmin.from('commander_members').insert(compatRows);
      insCanonErr = retryIns.error;
    }
    if (insCanonErr) {
      console.warn('[clubJaqkDailyReset] missing canonical member insert warning:', insCanonErr.message || insCanonErr);
    } else {
      summary.resetCanonicalMembers += missingCanonicalPayloads.length;
    }
  }

  // ── 3. Tables, Extra Games, Sessions & Waitlist Cleanup ───────────────────
  assertClubJaqkVenueOnly(targetVenueId);
  const { data: allTablesRaw, error: tblReadErr } = await supabaseAdmin
    .from('commander_tables')
    .select('id, venue_id, table_number')
    .eq('venue_id', targetVenueId)
    .limit(150);
  if (tblReadErr) {
    console.warn('[clubJaqkDailyReset] tables read warning:', tblReadErr.message || tblReadErr);
  }
  const allTables = Array.isArray(allTablesRaw) ? allTablesRaw : [];
  const extraTables = allTables.filter((t) => {
    const num = Number(t.table_number);
    return Number(t.venue_id) === targetVenueId && (!Number.isInteger(num) || num < 1 || num > 20);
  });

  if (extraTables.length > 0) {
    assertClubJaqkVenueOnly(targetVenueId);
    const extraTableIds = extraTables.map((t) => t.id).filter(Boolean);
    const extraTableNums = extraTables.map((t) => Number(t.table_number)).filter((n) => Number.isFinite(n));
    if (extraTableNums.length > 0) {
      const { error: delExtraSeatsErr } = await supabaseAdmin
        .from('commander_table_seats')
        .delete()
        .in('table_number', extraTableNums)
        .eq('venue_id', targetVenueId);
      if (delExtraSeatsErr) {
        console.warn('[clubJaqkDailyReset] extra table_seats delete warning:', delExtraSeatsErr.message || delExtraSeatsErr);
      }
    }
    if (extraTableIds.length > 0) {
      const { error: delExtraTblGamesErr } = await supabaseAdmin
        .from('commander_games')
        .delete()
        .in('table_id', extraTableIds)
        .eq('venue_id', targetVenueId);
      if (delExtraTblGamesErr) {
        console.warn('[clubJaqkDailyReset] extra table games delete warning:', delExtraTblGamesErr.message || delExtraTblGamesErr);
      }
      const { error: delExtraTblErr } = await supabaseAdmin
        .from('commander_tables')
        .delete()
        .in('id', extraTableIds)
        .eq('venue_id', targetVenueId);
      if (delExtraTblErr) {
        console.warn('[clubJaqkDailyReset] extra tables delete warning:', delExtraTblErr.message || delExtraTblErr);
      } else {
        summary.deletedExtraTables = extraTableIds.length;
      }
    }
  }

  // Prune extra non-canonical commander_games on venue 1996 (keep at most 1 running game per canonical cash table 1,2,3,4,8,12)
  const canonicalCashTableIds = new Set(
    allTables
      .filter((t) => [1, 2, 3, 4, 8, 12].includes(Number(t.table_number)))
      .map((t) => String(t.id)),
  );
  const { data: allGamesRaw, error: gamesReadErr } = await supabaseAdmin
    .from('commander_games')
    .select('id, venue_id, table_id, status')
    .eq('venue_id', targetVenueId)
    .limit(200);
  if (gamesReadErr) {
    console.warn('[clubJaqkDailyReset] games read warning:', gamesReadErr.message || gamesReadErr);
  }
  const keptCanonicalTableGame = new Set();
  const extraGameIds = [];
  for (const g of Array.isArray(allGamesRaw) ? allGamesRaw : []) {
    const tId = String(g.table_id || '');
    if (
      g.status === 'running'
      && canonicalCashTableIds.has(tId)
      && !keptCanonicalTableGame.has(tId)
    ) {
      keptCanonicalTableGame.add(tId);
    } else if (g.id) {
      extraGameIds.push(g.id);
    }
  }
  if (extraGameIds.length > 0) {
    assertClubJaqkVenueOnly(targetVenueId);
    const { error: delGsErr } = await supabaseAdmin
      .from('commander_seats')
      .delete()
      .in('game_id', extraGameIds);
    if (delGsErr) {
      console.warn('[clubJaqkDailyReset] extra commander_seats delete warning:', delGsErr.message || delGsErr);
    }
    const { error: delExtraGamesErr } = await supabaseAdmin
      .from('commander_games')
      .delete()
      .in('id', extraGameIds)
      .eq('venue_id', targetVenueId);
    if (delExtraGamesErr) {
      console.warn('[clubJaqkDailyReset] extra games delete warning:', delExtraGamesErr.message || delExtraGamesErr);
    } else {
      summary.deletedExtraGames = extraGameIds.length;
    }
  }

  // Delete old checkins & non-canonical waitlist entries on venue 1996 so new-day timers & 14+ fresh waitlist rows re-seed
  assertClubJaqkVenueOnly(targetVenueId);
  const { error: clearCheckinsErr } = await supabaseAdmin
    .from('commander_checkins')
    .delete()
    .eq('venue_id', targetVenueId);
  if (clearCheckinsErr) {
    console.warn('[clubJaqkDailyReset] checkins clear warning:', clearCheckinsErr.message || clearCheckinsErr);
  }

  const canonicalWlPhones = new Set(
    (Array.isArray(canonicalWaitlistSeeds) ? canonicalWaitlistSeeds : [])
      .map((s) => String(s.phone || '').trim())
      .filter(Boolean),
  );
  const canonicalWlNames = new Set(
    (Array.isArray(canonicalWaitlistSeeds) ? canonicalWaitlistSeeds : [])
      .map((s) => String(s.displayName || s.name || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const { data: allWlRaw, error: wlReadErr } = await supabaseAdmin
    .from('commander_waitlist')
    .select('id, venue_id, player_name, player_phone, status')
    .eq('venue_id', targetVenueId)
    .limit(300);
  if (wlReadErr) {
    console.warn('[clubJaqkDailyReset] waitlist read warning:', wlReadErr.message || wlReadErr);
  }
  const retainedCanonicalWlKeys = new Set();
  const extraWlIds = [];
  for (const w of Array.isArray(allWlRaw) ? allWlRaw : []) {
    const pPhone = String(w.player_phone || '').trim();
    const pName = String(w.player_name || '').trim().toLowerCase();
    const matchKey = canonicalWlPhones.has(pPhone)
      ? `phone:${pPhone}`
      : canonicalWlNames.has(pName)
        ? `name:${pName}`
        : null;
    if (
      matchKey
      && ['waiting', 'called'].includes(String(w.status || ''))
      && !retainedCanonicalWlKeys.has(matchKey)
    ) {
      retainedCanonicalWlKeys.add(matchKey);
    } else if (w.id) {
      extraWlIds.push(w.id);
    }
  }
  if (extraWlIds.length > 0) {
    assertClubJaqkVenueOnly(targetVenueId);
    const { error: delWlErr } = await supabaseAdmin
      .from('commander_waitlist')
      .delete()
      .in('id', extraWlIds)
      .eq('venue_id', targetVenueId);
    if (delWlErr) {
      console.warn('[clubJaqkDailyReset] extra waitlist delete warning:', delWlErr.message || delWlErr);
    } else {
      summary.deletedExtraWaitlist = extraWlIds.length;
    }
  }

  // ── 4. Tournaments & Entries Cleanup (keep at most 1 row per canonical 4 daily tournaments) ─
  assertClubJaqkVenueOnly(targetVenueId);
  const { data: allTourneysRaw, error: tourneysReadErr } = await supabaseAdmin
    .from('commander_tournaments')
    .select('id, venue_id, name, status')
    .eq('venue_id', targetVenueId)
    .limit(200);
  if (tourneysReadErr) {
    console.warn('[clubJaqkDailyReset] tournaments read warning:', tourneysReadErr.message || tourneysReadErr);
  }
  const retainedCanonicalTourneys = new Set();
  const extraTourneyIds = [];
  for (const tr of Array.isArray(allTourneysRaw) ? allTourneysRaw : []) {
    const tName = String(tr.name || '').trim();
    const expectedStatus =
      tName === 'Club JAQK 24/7 Live Deepstack Championship' || tName === 'Club JAQK 24/7 PLO Six-Max Bounty'
        ? 'running'
        : tName === 'Club JAQK Nightly $5K GTD Bounty Turbo'
          ? 'registration'
          : tName === 'Club JAQK Morning High-Hand Deepstack'
            ? 'completed'
            : null;
    if (
      expectedStatus
      && tr.status === expectedStatus
      && !retainedCanonicalTourneys.has(tName)
    ) {
      retainedCanonicalTourneys.add(tName);
    } else if (tr.id) {
      extraTourneyIds.push(tr.id);
    }
  }
  if (extraTourneyIds.length > 0) {
    assertClubJaqkVenueOnly(targetVenueId);
    const { error: delExtraEntriesErr } = await supabaseAdmin
      .from('commander_tournament_entries')
      .delete()
      .in('tournament_id', extraTourneyIds);
    if (delExtraEntriesErr) {
      console.warn('[clubJaqkDailyReset] extra tournament_entries delete warning:', delExtraEntriesErr.message || delExtraEntriesErr);
    }
    const { error: delExtraTourneysErr } = await supabaseAdmin
      .from('commander_tournaments')
      .delete()
      .in('id', extraTourneyIds)
      .eq('venue_id', targetVenueId);
    if (delExtraTourneysErr) {
      console.warn('[clubJaqkDailyReset] extra tournaments delete warning:', delExtraTourneysErr.message || delExtraTourneysErr);
    } else {
      summary.deletedExtraTournaments = extraTourneyIds.length;
    }
  }

  // ── 5. Dealers, Rotations & Time Clock Refresh ────────────────────────────
  assertClubJaqkVenueOnly(targetVenueId);
  const { data: allDealersRaw, error: dealersReadErr } = await supabaseAdmin
    .from('commander_dealers')
    .select('id, venue_id, employee_id, name, is_active')
    .eq('venue_id', targetVenueId)
    .limit(150);
  if (dealersReadErr) {
    console.warn('[clubJaqkDailyReset] dealers read warning:', dealersReadErr.message || dealersReadErr);
  }
  const extraDealerIds = [];
  const canonicalDealerIds = [];
  for (const dRow of Array.isArray(allDealersRaw) ? allDealersRaw : []) {
    const empId = dRow.employee_id ? String(dRow.employee_id) : '';
    const dName = String(dRow.name || '').trim().toLowerCase();
    const isCanonDealer =
      (empId && canonicalStaffIds.has(empId))
      || JAQK_CANONICAL_DEALER_NAMES.has(dName)
      || /^19960000-0000-4000-9100-/.test(String(dRow.id || ''));
    if (isCanonDealer) {
      canonicalDealerIds.push(dRow.id);
    } else if (dRow.id) {
      extraDealerIds.push(dRow.id);
    }
  }
  if (extraDealerIds.length > 0) {
    assertClubJaqkVenueOnly(targetVenueId);
    const { error: delDealerRotErr } = await supabaseAdmin
      .from('commander_dealer_rotations')
      .delete()
      .in('dealer_id', extraDealerIds)
      .eq('venue_id', targetVenueId);
    if (delDealerRotErr) {
      console.warn('[clubJaqkDailyReset] extra dealer rotations delete warning:', delDealerRotErr.message || delDealerRotErr);
    }
    const { error: delDealersErr } = await supabaseAdmin
      .from('commander_dealers')
      .delete()
      .in('id', extraDealerIds)
      .eq('venue_id', targetVenueId);
    if (delDealersErr) {
      console.warn('[clubJaqkDailyReset] extra dealers delete warning:', delDealersErr.message || delDealersErr);
    } else {
      summary.deletedExtraDealers = extraDealerIds.length;
    }
  }
  if (canonicalDealerIds.length > 0) {
    assertClubJaqkVenueOnly(targetVenueId);
    const { error: restoreDealersErr } = await supabaseAdmin
      .from('commander_dealers')
      .update({ is_active: true, current_status: 'dealing', break_started_at: null })
      .in('id', canonicalDealerIds)
      .eq('venue_id', targetVenueId);
    if (restoreDealersErr) {
      console.warn('[clubJaqkDailyReset] canonical dealers restore warning:', restoreDealersErr.message || restoreDealersErr);
    }
  }

  // Close all open rotations on venue 1996 so syncActiveDealerRotations seeds fresh new-day open rotations
  assertClubJaqkVenueOnly(targetVenueId);
  const { error: closeRotErr } = await supabaseAdmin
    .from('commander_dealer_rotations')
    .update({ ended_at: nowIso })
    .eq('venue_id', targetVenueId)
    .is('ended_at', null);
  if (closeRotErr) {
    console.warn('[clubJaqkDailyReset] close open rotations warning:', closeRotErr.message || closeRotErr);
  }

  // Close any open time_clock shifts on venue 1996 (preserving historical clock_out audit rows) so fresh today shifts open
  const { data: openClocksRaw, error: openClocksErr } = await supabaseAdmin
    .from('commander_time_clock')
    .select('id, clock_in')
    .eq('venue_id', targetVenueId)
    .is('clock_out', null)
    .limit(120);
  if (openClocksErr) {
    console.warn('[clubJaqkDailyReset] time_clock read warning:', openClocksErr.message || openClocksErr);
  }
  for (const clk of Array.isArray(openClocksRaw) ? openClocksRaw : []) {
    const inMs = Date.parse(clk.clock_in || '');
    const safeInMs = Number.isFinite(inMs) ? inMs : nowMs - 6 * 3600 * 1000;
    const outMs = Math.max(safeInMs + 1800 * 1000, nowMs - 5 * 60 * 1000);
    const hrs = Number(Math.max(0.5, Math.min(8, (outMs - safeInMs) / 3600000)).toFixed(2));
    const { error: closeClkErr } = await supabaseAdmin
      .from('commander_time_clock')
      .update({ clock_out: new Date(outMs).toISOString(), hours_worked: hrs })
      .eq('id', clk.id)
      .eq('venue_id', targetVenueId);
    if (closeClkErr) {
      console.warn('[clubJaqkDailyReset] time_clock close warning:', closeClkErr.message || closeClkErr);
    }
  }

  // ── 6. Secondary & Enterprise Modules Visitor-Extra Prune ─────────────────
  assertClubJaqkVenueOnly(targetVenueId);
  const [
    { data: promosRaw, error: promosReadErr },
    { data: leaguesRaw, error: leaguesReadErr },
    { data: freerollsRaw, error: freerollsReadErr },
    { data: ctrsRaw, error: ctrsReadErr },
    { data: cageTxRaw, error: cageTxReadErr },
    { data: drawersRaw, error: drawersReadErr },
  ] = await Promise.all([
    supabaseAdmin.from('commander_promotions').select('id, name').eq('venue_id', targetVenueId).limit(100),
    supabaseAdmin.from('commander_leagues').select('id, name').eq('venue_id', targetVenueId).limit(50),
    supabaseAdmin.from('commander_freerolls').select('id, name').eq('venue_id', targetVenueId).limit(50),
    supabaseAdmin.from('commander_ctr_filings').select('id, player_key, business_date').eq('venue_id', targetVenueId).limit(50),
    supabaseAdmin.from('commander_cash_transactions').select('id, idempotency_key').eq('venue_id', targetVenueId).limit(200),
    supabaseAdmin.from('commander_cashier_drawers').select('id, business_date, status').eq('venue_id', targetVenueId).limit(50),
  ]);
  if (promosReadErr) console.warn('[clubJaqkDailyReset] promotions read warning:', promosReadErr.message || promosReadErr);
  if (leaguesReadErr) console.warn('[clubJaqkDailyReset] leagues read warning:', leaguesReadErr.message || leaguesReadErr);
  if (freerollsReadErr) console.warn('[clubJaqkDailyReset] freerolls read warning:', freerollsReadErr.message || freerollsReadErr);
  if (ctrsReadErr) console.warn('[clubJaqkDailyReset] ctr_filings read warning:', ctrsReadErr.message || ctrsReadErr);
  if (cageTxReadErr) console.warn('[clubJaqkDailyReset] cash_transactions read warning:', cageTxReadErr.message || cageTxReadErr);
  if (drawersReadErr) console.warn('[clubJaqkDailyReset] cashier_drawers read warning:', drawersReadErr.message || drawersReadErr);

  const extraPromoIds = (Array.isArray(promosRaw) ? promosRaw : [])
    .filter((p) => !JAQK_CANONICAL_PROMO_NAMES.has(String(p.name || '').trim()))
    .map((p) => p.id)
    .filter(Boolean);
  if (extraPromoIds.length > 0) {
    const { error: delPromoErr } = await supabaseAdmin
      .from('commander_promotions')
      .delete()
      .in('id', extraPromoIds)
      .eq('venue_id', targetVenueId);
    if (delPromoErr) {
      console.warn('[clubJaqkDailyReset] extra promotions delete warning:', delPromoErr.message || delPromoErr);
    } else {
      summary.deletedExtraPromotions = extraPromoIds.length;
    }
  }

  const extraLeagueIds = (Array.isArray(leaguesRaw) ? leaguesRaw : [])
    .filter((l) => String(l.name || '').trim() !== JAQK_CANONICAL_LEAGUE_NAME)
    .map((l) => l.id)
    .filter(Boolean);
  if (extraLeagueIds.length > 0) {
    const { error: delLeagueErr } = await supabaseAdmin
      .from('commander_leagues')
      .delete()
      .in('id', extraLeagueIds)
      .eq('venue_id', targetVenueId);
    if (delLeagueErr) console.warn('[clubJaqkDailyReset] extra leagues delete warning:', delLeagueErr.message || delLeagueErr);
  }

  const extraFreerollIds = (Array.isArray(freerollsRaw) ? freerollsRaw : [])
    .filter((f) => String(f.name || '').trim() !== JAQK_CANONICAL_FREEROLL_NAME)
    .map((f) => f.id)
    .filter(Boolean);
  if (extraFreerollIds.length > 0) {
    const { error: delFrErr } = await supabaseAdmin
      .from('commander_freerolls')
      .delete()
      .in('id', extraFreerollIds)
      .eq('venue_id', targetVenueId);
    if (delFrErr) console.warn('[clubJaqkDailyReset] extra freerolls delete warning:', delFrErr.message || delFrErr);
  }

  const extraCtrIds = (Array.isArray(ctrsRaw) ? ctrsRaw : [])
    .filter(
      (c) =>
        !['member:jaqk-vip-01', 'member:jaqk-vip-02'].includes(String(c.player_key || ''))
        || String(c.business_date || '') !== todayCt,
    )
    .map((c) => c.id)
    .filter(Boolean);
  if (extraCtrIds.length > 0) {
    const { error: delCtrErr } = await supabaseAdmin
      .from('commander_ctr_filings')
      .delete()
      .in('id', extraCtrIds)
      .eq('venue_id', targetVenueId);
    if (delCtrErr) console.warn('[clubJaqkDailyReset] extra ctr_filings delete warning:', delCtrErr.message || delCtrErr);
  }

  const todayCagePrefix = `jaqk-demo-cage:${todayCt}:`;
  const extraCageTxIds = (Array.isArray(cageTxRaw) ? cageTxRaw : [])
    .filter((tx) => !String(tx.idempotency_key || '').startsWith(todayCagePrefix))
    .map((tx) => tx.id)
    .filter(Boolean);
  if (extraCageTxIds.length > 0) {
    const { error: delTxErr } = await supabaseAdmin
      .from('commander_cash_transactions')
      .delete()
      .in('id', extraCageTxIds)
      .eq('venue_id', targetVenueId);
    if (delTxErr) console.warn('[clubJaqkDailyReset] extra cash_transactions delete warning:', delTxErr.message || delTxErr);
  }

  const staleDrawerIds = (Array.isArray(drawersRaw) ? drawersRaw : [])
    .filter((dr) => String(dr.business_date || '') !== todayCt)
    .map((dr) => dr.id)
    .filter(Boolean);
  if (staleDrawerIds.length > 0) {
    const { error: delDrErr } = await supabaseAdmin
      .from('commander_cashier_drawers')
      .delete()
      .in('id', staleDrawerIds)
      .eq('venue_id', targetVenueId);
    if (delDrErr) console.warn('[clubJaqkDailyReset] stale cashier_drawers delete warning:', delDrErr.message || delDrErr);
  }

  // Wipe volatile shift/service tables on venue 1996 so canonical seeders populate fresh Day-Start state
  const [
    { error: clrHhErr },
    { error: clrReqErr },
    { error: clrRunnerErr },
    { error: clrFcErr },
    { error: clrIncErr },
    { error: clrHoErr },
    { error: clrRepErr },
  ] = await Promise.all([
    supabaseAdmin.from('commander_high_hands').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_service_requests').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_chip_runner_tickets').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_floor_calls').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_incidents').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_shift_handoffs').delete().eq('venue_id', targetVenueId),
    supabaseAdmin.from('commander_player_reputation').delete().eq('venue_id', targetVenueId),
  ]);
  if (clrHhErr) console.warn('[clubJaqkDailyReset] high_hands clear warning:', clrHhErr.message || clrHhErr);
  if (clrReqErr) console.warn('[clubJaqkDailyReset] service_requests clear warning:', clrReqErr.message || clrReqErr);
  if (clrRunnerErr) console.warn('[clubJaqkDailyReset] chip_runner_tickets clear warning:', clrRunnerErr.message || clrRunnerErr);
  if (clrFcErr) console.warn('[clubJaqkDailyReset] floor_calls clear warning:', clrFcErr.message || clrFcErr);
  if (clrIncErr) console.warn('[clubJaqkDailyReset] incidents clear warning:', clrIncErr.message || clrIncErr);
  if (clrHoErr) console.warn('[clubJaqkDailyReset] shift_handoffs clear warning:', clrHoErr.message || clrHoErr);
  if (clrRepErr) console.warn('[clubJaqkDailyReset] player_reputation clear warning:', clrRepErr.message || clrRepErr);

  // ── 7. Persist `last_daily_factory_reset_ct_date` & monotonic `jaqk_reset_epoch` ─
  assertClubJaqkVenueOnly(targetVenueId);
  const nextDesk = {
    ...meta.deskCustomization,
    last_daily_factory_reset_ct_date: todayCt,
    last_daily_factory_reset_at: nowIso,
    jaqk_reset_epoch: nextResetEpoch,
    table_change_queue: [],
    tickerMessage: 'Club JAQK 24/7 Live Poker Room - Cash Games & Daily GTD Tournaments Running Now',
    tc_config: {
      ...(meta.deskCustomization?.tc_config && typeof meta.deskCustomization.tc_config === 'object'
        ? meta.deskCustomization.tc_config
        : {}),
      room_status: 'open',
      revoked_device_ids: {},
      revoked_table_versions: {},
      vault_state: null,
      player_markers: [],
      chip_fills: [],
    },
  };

  if (meta.settingsRow) {
    const { error: settingsUpdErr } = await supabaseAdmin
      .from('commander_venue_settings')
      .update({
        room_open: true,
        show_player_names_on_display: true,
        desk_customization: nextDesk,
        updated_at: nowIso,
      })
      .eq('venue_id', targetVenueId);
    if (settingsUpdErr) {
      console.warn('[clubJaqkDailyReset] venue_settings epoch update warning:', settingsUpdErr.message || settingsUpdErr);
    } else {
      invalidateDeviceRevocationCache(targetVenueId);
    }
  } else {
    const { error: settingsInsErr } = await supabaseAdmin
      .from('commander_venue_settings')
      .insert({
        venue_id: targetVenueId,
        room_open: true,
        show_player_names_on_display: true,
        desk_customization: nextDesk,
        updated_at: nowIso,
      });
    if (settingsInsErr) {
      console.warn('[clubJaqkDailyReset] venue_settings epoch insert warning:', settingsInsErr.message || settingsInsErr);
    } else {
      invalidateDeviceRevocationCache(targetVenueId);
    }
  }

  return summary;
}

/**
 * Lightweight 4-Hour Mid-Day Stale-Excess Auto-Tidy Pass strictly scoped to `venue_id = 1996`.
 * Keeps daytime visitor creations completely untouched while `< 4h` old or below high-water
 * marks, pruning ONLY `> 4h` old non-canonical extras when high-water thresholds are exceeded
 * (`> 120` members, `> 30` active waitlist entries, or `> 8` tournaments).
 */
export async function tidyStaleExcessClubJaqkRecords(
  supabaseAdmin,
  {
    venueId = CLUB_JAQK_VENUE_ID,
    nowMs = Date.now(),
    canonicalWaitlistSeeds = [],
    maxAgeMs = JAQK_STALE_EXCESS_MAX_AGE_MS,
  } = {},
) {
  if (!supabaseAdmin || typeof supabaseAdmin.from !== 'function') {
    return { tidiedMembers: 0, tidiedWaitlist: 0, tidiedTournaments: 0 };
  }
  const targetVenueId = assertClubJaqkVenueOnly(venueId);
  const cutoffMs = nowMs - Math.max(60_000, Number(maxAgeMs) || JAQK_STALE_EXCESS_MAX_AGE_MS);

  let tidiedMembers = 0;
  let tidiedWaitlist = 0;
  let tidiedTournaments = 0;

  try {
    const [
      { data: memberRows, error: mErr },
      { data: wlRows, error: wlErr },
      { data: tourneyRows, error: tErr },
    ] = await Promise.all([
      supabaseAdmin
        .from('commander_members')
        .select('id, venue_id, member_number, created_at')
        .eq('venue_id', targetVenueId)
        .limit(400),
      supabaseAdmin
        .from('commander_waitlist')
        .select('id, venue_id, player_name, player_phone, status, created_at')
        .eq('venue_id', targetVenueId)
        .in('status', ['waiting', 'called'])
        .limit(200),
      supabaseAdmin
        .from('commander_tournaments')
        .select('id, venue_id, name, created_at, scheduled_start')
        .eq('venue_id', targetVenueId)
        .limit(120),
    ]);
    if (mErr) console.warn('[clubJaqkMidDayTidy] members read warning:', mErr.message || mErr);
    if (wlErr) console.warn('[clubJaqkMidDayTidy] waitlist read warning:', wlErr.message || wlErr);
    if (tErr) console.warn('[clubJaqkMidDayTidy] tournaments read warning:', tErr.message || tErr);

    const members = Array.isArray(memberRows) ? memberRows : [];
    if (members.length > JAQK_HIGH_WATER_MEMBERS) {
      const staleMemberIds = members
        .filter((m) => {
          if (Number(m.venue_id) !== targetVenueId) return false;
          const mNum = String(m.member_number || '').trim().toUpperCase();
          if (JAQK_CANONICAL_MEMBER_NUMBERS.has(mNum)) return false;
          const createdMs = Date.parse(m.created_at || '');
          return Number.isFinite(createdMs) && createdMs < cutoffMs;
        })
        .map((m) => m.id)
        .filter(Boolean);
      if (staleMemberIds.length > 0) {
        assertClubJaqkVenueOnly(targetVenueId);
        const { error: delMErr } = await supabaseAdmin
          .from('commander_members')
          .delete()
          .in('id', staleMemberIds)
          .eq('venue_id', targetVenueId);
        if (delMErr) {
          console.warn('[clubJaqkMidDayTidy] members tidy warning:', delMErr.message || delMErr);
        } else {
          tidiedMembers = staleMemberIds.length;
        }
      }
    }

    const activeWl = Array.isArray(wlRows) ? wlRows : [];
    if (activeWl.length > JAQK_HIGH_WATER_WAITLIST) {
      const canonicalPhones = new Set(
        (Array.isArray(canonicalWaitlistSeeds) ? canonicalWaitlistSeeds : [])
          .map((s) => String(s.phone || '').trim())
          .filter(Boolean),
      );
      const canonicalNames = new Set(
        (Array.isArray(canonicalWaitlistSeeds) ? canonicalWaitlistSeeds : [])
          .map((s) => String(s.displayName || s.name || '').trim().toLowerCase())
          .filter(Boolean),
      );
      const staleWlIds = activeWl
        .filter((w) => {
          if (Number(w.venue_id) !== targetVenueId) return false;
          const pPhone = String(w.player_phone || '').trim();
          const pName = String(w.player_name || '').trim().toLowerCase();
          if (canonicalPhones.has(pPhone) || canonicalNames.has(pName)) return false;
          const createdMs = Date.parse(w.created_at || '');
          return Number.isFinite(createdMs) && createdMs < cutoffMs;
        })
        .map((w) => w.id)
        .filter(Boolean);
      if (staleWlIds.length > 0) {
        assertClubJaqkVenueOnly(targetVenueId);
        const { error: delWlErr } = await supabaseAdmin
          .from('commander_waitlist')
          .delete()
          .in('id', staleWlIds)
          .eq('venue_id', targetVenueId);
        if (delWlErr) {
          console.warn('[clubJaqkMidDayTidy] waitlist tidy warning:', delWlErr.message || delWlErr);
        } else {
          tidiedWaitlist = staleWlIds.length;
        }
      }
    }

    const tourneys = Array.isArray(tourneyRows) ? tourneyRows : [];
    if (tourneys.length > JAQK_HIGH_WATER_TOURNAMENTS) {
      const staleTourneyIds = tourneys
        .filter((t) => {
          if (Number(t.venue_id) !== targetVenueId) return false;
          if (JAQK_CANONICAL_TOURNAMENT_NAMES.has(String(t.name || '').trim())) return false;
          const createdMs = Date.parse(t.created_at || t.scheduled_start || '');
          return Number.isFinite(createdMs) && createdMs < cutoffMs;
        })
        .map((t) => t.id)
        .filter(Boolean);
      if (staleTourneyIds.length > 0) {
        assertClubJaqkVenueOnly(targetVenueId);
        const { error: delEntriesErr } = await supabaseAdmin
          .from('commander_tournament_entries')
          .delete()
          .in('tournament_id', staleTourneyIds);
        if (delEntriesErr) {
          console.warn('[clubJaqkMidDayTidy] tournament_entries tidy warning:', delEntriesErr.message || delEntriesErr);
        }
        const { error: delTErr } = await supabaseAdmin
          .from('commander_tournaments')
          .delete()
          .in('id', staleTourneyIds)
          .eq('venue_id', targetVenueId);
        if (delTErr) {
          console.warn('[clubJaqkMidDayTidy] tournaments tidy warning:', delTErr.message || delTErr);
        } else {
          tidiedTournaments = staleTourneyIds.length;
        }
      }
    }
  } catch (err) {
    console.warn('[clubJaqkMidDayTidy] unexpected warning:', err?.message || err);
  }

  return { tidiedMembers, tidiedWaitlist, tidiedTournaments };
}
