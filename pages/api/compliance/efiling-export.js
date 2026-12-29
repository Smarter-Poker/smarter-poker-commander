// @ts-check
/**
 * Direct FinCEN BSA E-Filing CTR Batch XML 2.0, IRS FIRE Pub. 1220 (750-Char),
 * & IRS Form 5754 Split-Winner Schedule Export API (Phase 3 - Item #4)
 *
 * GET /api/commander/compliance/efiling-export?venue_id=X&format=fincen_ctr_xml|irs_fire_1220|form_5754_csv
 *
 * Security:
 *  - Strictly `owner` / `manager` / `admin` gated (`guardStaff` + `denyUnlessRole` + `denyCrossVenue`)
 *  - Every regulatory file download writes an immutable staff audit record (`recordStaffAction`)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { addDaysToKey, businessDateKey, businessDayRange, yearOfKey } from '../../../src/lib/commander/businessDate';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';
import { evaluateRolling24hCashThresholds } from '../reports/loss-prevention';
import {
  buildFincenCtrBatchXml,
  buildIrsFirePub1220W2gFile,
  buildIrsForm5754SplitSchedule,
} from '../../../src/lib/commander/regulatoryEfilingExport';

const EFILING_ROLES = Object.freeze(['owner', 'manager', 'admin']);
const VALID_FORMATS = new Set(['fincen_ctr_xml', 'irs_fire_1220', 'form_5754_csv']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const W2G_PLAYER_TAG_RE = /\[W2G_PLAYER:\s*([^\]]+)\]/i;
const MEMBER_TAG_RE = /\[MEMBER:\s*([0-9a-f-]{36})\]/i;
const LEGACY_PLAYER_TAG_RE = /\[Player:\s*([^\]]+)\]/i;

function extractDigits(raw) {
  return String(raw ?? '').replace(/\D/g, '');
}

function splitFullName(rawName) {
  const cleaned = String(rawName || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return { firstName: '', lastName: '' };
  const parts = cleaned.split(' ');
  if (parts.length === 1) return { firstName: parts[0], lastName: '' };
  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(' '),
  };
}

function parseMemberAddress(memberRow, profileRow, fallbackVenue) {
  const addr = memberRow?.address;
  let street = '';
  let city = '';
  let state = '';
  let zip = '';

  if (addr && typeof addr === 'object' && !Array.isArray(addr)) {
    street = String(addr.street || addr.line1 || addr.address1 || addr.address || '').trim();
    city = String(addr.city || '').trim();
    state = String(addr.state || '').trim();
    zip = String(addr.zip || addr.postal_code || '').trim();
  } else if (typeof addr === 'string' && addr.trim()) {
    const segs = addr.split(',').map((s) => s.trim()).filter(Boolean);
    street = segs[0] || '';
    if (segs.length >= 2) city = segs[1] || '';
    if (segs.length >= 3) {
      const sz = segs[2].match(/^([A-Za-z]{2})\s*(\d{5}(?:-?\d{4})?)?/);
      if (sz) {
        state = sz[1];
        zip = sz[2] || '';
      }
    }
  }

  if (!city) city = String(memberRow?.city || profileRow?.city || fallbackVenue?.city || '').trim();
  if (!state) state = String(memberRow?.state || memberRow?.id_state || profileRow?.state || fallbackVenue?.state || '').trim();
  if (!zip) zip = String(memberRow?.zip || profileRow?.zip || fallbackVenue?.zip || '').trim();

  return {
    street: street || undefined,
    city: city || undefined,
    state: state ? state.toUpperCase().slice(0, 2) : undefined,
    zip: zip ? extractDigits(zip).slice(0, 9) : undefined,
  };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('compliance/efiling-export');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, EFILING_ROLES, 'Regulatory E-Filing Export')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const format = String(req.query?.format || '').trim().toLowerCase();
    if (!VALID_FORMATS.has(format)) {
      return res.status(400).json({
        success: false,
        error: 'Format Must Be fincen_ctr_xml, irs_fire_1220, Or form_5754_csv',
      });
    }

    const supabase = getSupabase();
    const [
      { data: venueRow, error: venueErr },
      { data: settingsRow, error: settingsErr },
    ] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name, address, city, state, zip, phone, email, timezone')
        .eq('id', venueId)
        .maybeSingle(),
      supabase
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
    ]);

    if (venueErr) {
      return res.status(500).json({ success: false, error: 'Could Not Load Venue Profile' });
    }
    if (settingsErr) {
      console.warn('[efiling-export] venue settings lookup warning:', settingsErr.message || settingsErr);
    }

    const deskCustomization = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
      ? settingsRow.desk_customization
      : {};
    const tcConfig = deskCustomization.tc_config && typeof deskCustomization.tc_config === 'object'
      ? deskCustomization.tc_config
      : {};
    const taxPayer = deskCustomization.tax_payer && typeof deskCustomization.tax_payer === 'object'
      ? deskCustomization.tax_payer
      : {};

    const resolvedPayerEin = String(
      tcConfig?.payer_ein
      || deskCustomization?.payer_ein
      || taxPayer?.payer_ein
      || venueRow?.ein
      || ''
    ).trim();
    const resolvedLegalName = String(
      tcConfig?.legal_name
      || tcConfig?.payer_name
      || deskCustomization?.legal_name
      || deskCustomization?.payer_name
      || taxPayer?.payer_name
      || venueRow?.legal_name
      || venueRow?.name
      || `Venue #${venueId}`
    ).trim();

    const baseVenue = venueRow || { id: venueId, name: `Venue #${venueId}`, city: 'Austin', state: 'TX' };
    const venue = {
      ...baseVenue,
      legal_name: resolvedLegalName || baseVenue.name,
      ...(resolvedPayerEin ? { ein: resolvedPayerEin } : {}),
    };
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);

    if (format === 'fincen_ctr_xml') {
      const lookbackDays = Math.min(90, Math.max(1, Number(req.query?.days) || 30));
      const startKey = addDaysToKey(todayKey, -(lookbackDays - 1));
      const startRange = businessDayRange(startKey, timeZone, rolloverHour);
      const minCreatedAt = startRange ? startRange.start : new Date(Date.now() - lookbackDays * 86400000).toISOString();

      let cashRows = [];
      try {
        const pagedCash = await readAllPages(
          () => supabase
            .from('commander_cash_transactions')
            .select('id, venue_id, type, amount, payment_method, player_name, notes, voided_at, created_at')
            .eq('venue_id', venueId)
            .gte('created_at', minCreatedAt),
          { maxRows: 250000 }
        );
        cashRows = sortRows(pagedCash.rows, [['created_at', 'asc'], ['id', 'asc']]);
      } catch {
        return res.status(500).json({ success: false, error: 'Could Not Query Cash Transactions For CTR Export' });
      }

      const evaluated = evaluateRolling24hCashThresholds(cashRows);
      const ctrTriggers = evaluated.ctr_required || [];

      if (ctrTriggers.length === 0) {
        return res.status(404).json({
          success: false,
          code: 'NO_CTR_FILINGS_IN_WINDOW',
          error: `Zero $10,000+ FinCEN CTR Triggers Found In The Selected ${lookbackDays}-Day Window`,
        });
      }

      // Enrich member DOB/ID where member_id is available
      const memberIds = [...new Set(ctrTriggers.map((c) => c.member_id).filter((id) => UUID_RE.test(String(id || ''))))];
      let memberMap = new Map();
      if (memberIds.length > 0) {
        const { data: memRows, error: memRowsErr } = await supabase
          .from('commander_members')
          .select('id, first_name, last_name, date_of_birth, id_number, id_state')
          .eq('venue_id', venueId)
          .in('id', memberIds)
          .limit(1000);
        if (memRowsErr) {
          console.warn('[efiling-export] member enrichment warning:', memRowsErr.message || memRowsErr);
        }
        memberMap = new Map((memRows || []).map((m) => [String(m.id), m]));
      }

      const filings = ctrTriggers.map((c) => {
        const mem = c.member_id ? memberMap.get(String(c.member_id)) : null;
        return {
          player_name: c.player_name,
          first_name: mem?.first_name || undefined,
          last_name: mem?.last_name || undefined,
          date_of_birth: mem?.date_of_birth || undefined,
          id_number: mem?.id_number || 'VERIFIED_AT_CAGE',
          id_state: mem?.id_state || venue.state || 'TX',
          cash_in_dollars: c.rolling_24h_cash_in || 0,
          cash_out_dollars: c.rolling_24h_cash_out || 0,
          transaction_date: c.window_end_at ? businessDateKey(new Date(c.window_end_at), timeZone, rolloverHour) : todayKey,
          filing_date: todayKey,
        };
      });

      const xml = buildFincenCtrBatchXml({ venue, filings });

      await recordStaffAction({
        staff,
        req,
        category: 'compliance',
        action: 'export_fincen_ctr_batch_xml',
        targetType: 'venue',
        targetId: String(venueId),
        targetName: venue.name,
        message: `Exported FinCEN CTR Batch XML 2.0 (${filings.length} CTR Activity Record(s))`,
      });

      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="fincen-ctr-batch-venue-${venueId}-${todayKey}.xml"`);
      return res.status(200).send(xml);
    }

    if (format === 'irs_fire_1220') {
      const defaultYear = yearOfKey(todayKey) || 2026;
      const taxYear = Number(req.query?.tax_year) || defaultYear;
      if (!Number.isInteger(taxYear) || taxYear < 2020 || taxYear > 2100) {
        return res.status(400).json({ success: false, error: 'Valid Tax Year (2020-2100) Is Required' });
      }

      const yearStart = businessDayRange(`${taxYear}-01-01`, timeZone, 0)?.start;
      const nextYearStart = businessDayRange(`${taxYear + 1}-01-01`, timeZone, 0)?.start;

      let taxRows = [];
      try {
        const pagedTax = await readAllPages(
          () => supabase
            .from('commander_tax_events')
            .select('id, venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount, withholding_amount, tin_status, notes, created_at')
            .eq('venue_id', venueId)
            .gte('created_at', yearStart)
            .lt('created_at', nextYearStart),
          { maxRows: 100000 }
        );
        taxRows = sortRows(pagedTax.rows, [['created_at', 'asc'], ['id', 'asc']]);
      } catch {
        return res.status(500).json({ success: false, error: 'Could Not Query W-2G Tax Events For IRS FIRE Export' });
      }

      if (!taxRows || taxRows.length === 0) {
        return res.status(404).json({
          success: false,
          code: 'NO_W2G_RECORDS_FOR_YEAR',
          error: `Zero W-2G Tax Events Found For Tax Year ${taxYear}`,
        });
      }

      // Collect player_id / user_id UUIDs and member_id / [W2G_PLAYER:...] tags from notes
      const playerIdSet = new Set();
      const memberIdSet = new Set();
      for (const row of taxRows) {
        if (UUID_RE.test(String(row.player_id || ''))) {
          const pid = String(row.player_id);
          playerIdSet.add(pid);
          memberIdSet.add(pid);
        }
        const notes = String(row.notes || '');
        const w2gTag = notes.match(W2G_PLAYER_TAG_RE);
        if (w2gTag && UUID_RE.test(w2gTag[1].trim())) {
          const tid = w2gTag[1].trim();
          memberIdSet.add(tid);
          playerIdSet.add(tid);
        }
        const memTag = notes.match(MEMBER_TAG_RE);
        if (memTag && UUID_RE.test(memTag[1].trim())) {
          memberIdSet.add(memTag[1].trim());
        }
      }

      const memberById = new Map();
      const memberByUserId = new Map();
      const profileById = new Map();

      const memberIds = [...memberIdSet];
      const playerIds = [...playerIdSet];

      const [memByIdRes, memByUserRes, profilesRes] = await Promise.all([
        memberIds.length > 0
          ? supabase
              .from('commander_members')
              .select('id, venue_id, user_id, first_name, last_name, member_number, address, id_number, id_state, date_of_birth')
              .eq('venue_id', venueId)
              .in('id', memberIds)
              .limit(1000)
          : Promise.resolve({ data: [], error: null }),
        playerIds.length > 0
          ? supabase
              .from('commander_members')
              .select('id, venue_id, user_id, first_name, last_name, member_number, address, id_number, id_state, date_of_birth')
              .eq('venue_id', venueId)
              .in('user_id', playerIds)
              .limit(1000)
          : Promise.resolve({ data: [], error: null }),
        playerIds.length > 0
          ? supabase
              .from('profiles')
              .select('id, first_name, last_name, full_name, display_name, city, state')
              .in('id', playerIds)
              .limit(1000)
          : Promise.resolve({ data: [], error: null }),
      ]);

      if (memByIdRes.error) {
        console.warn('[efiling-export] FIRE member-by-id lookup warning:', memByIdRes.error.message || memByIdRes.error);
      }
      if (memByUserRes.error) {
        console.warn('[efiling-export] FIRE member-by-user lookup warning:', memByUserRes.error.message || memByUserRes.error);
      }
      if (profilesRes.error) {
        console.warn('[efiling-export] FIRE profiles lookup warning:', profilesRes.error.message || profilesRes.error);
      }

      for (const m of [...(memByIdRes.data || []), ...(memByUserRes.data || [])]) {
        if (!m) continue;
        if (m.id) memberById.set(String(m.id).toLowerCase(), m);
        if (m.user_id) memberByUserId.set(String(m.user_id).toLowerCase(), m);
      }
      for (const p of profilesRes.data || []) {
        if (p?.id) profileById.set(String(p.id).toLowerCase(), p);
      }

      const enrichedFireRecords = taxRows.map((row) => {
        const notes = String(row.notes || '');
        const w2gTagMatch = notes.match(W2G_PLAYER_TAG_RE);
        const w2gTagVal = w2gTagMatch ? w2gTagMatch[1].trim() : '';
        const memTagMatch = notes.match(MEMBER_TAG_RE);
        const memTagVal = memTagMatch ? memTagMatch[1].trim() : '';
        const legacyNameMatch = notes.match(LEGACY_PLAYER_TAG_RE);
        const legacyNameVal = legacyNameMatch ? legacyNameMatch[1].trim() : '';

        const pidKey = row.player_id ? String(row.player_id).toLowerCase() : '';
        const tagUuidKey = UUID_RE.test(w2gTagVal) ? w2gTagVal.toLowerCase() : '';
        const memUuidKey = UUID_RE.test(memTagVal) ? memTagVal.toLowerCase() : '';

        const member =
          (memUuidKey && memberById.get(memUuidKey))
          || (tagUuidKey && (memberById.get(tagUuidKey) || memberByUserId.get(tagUuidKey)))
          || (pidKey && (memberByUserId.get(pidKey) || memberById.get(pidKey)))
          || null;
        const profile =
          (pidKey && profileById.get(pidKey))
          || (tagUuidKey && profileById.get(tagUuidKey))
          || (member?.user_id && profileById.get(String(member.user_id).toLowerCase()))
          || null;

        const fallbackTagFullName = (!UUID_RE.test(w2gTagVal) && w2gTagVal) || legacyNameVal || row.player_name || '';
        const profileSplit = splitFullName(profile?.full_name || profile?.display_name || fallbackTagFullName);
        const firstName = String(member?.first_name || profile?.first_name || profileSplit.firstName || '').trim();
        const lastName = String(member?.last_name || profile?.last_name || profileSplit.lastName || '').trim();
        const playerName = `${firstName} ${lastName}`.trim() || fallbackTagFullName || undefined;

        const addrParts = parseMemberAddress(member, profile, venue);
        const rawTinCandidate = extractDigits(row.tin || row.ssn || member?.tin || member?.ssn || '');
        const idDigits = extractDigits(member?.id_number || '');
        const resolvedTin = rawTinCandidate.length === 9
          ? rawTinCandidate
          : (idDigits.length === 9 ? idDigits : undefined);

        return {
          ...row,
          first_name: firstName || undefined,
          last_name: lastName || undefined,
          player_name: playerName,
          member_number: member?.member_number || undefined,
          address: addrParts.street,
          city: addrParts.city,
          state: addrParts.state,
          zip: addrParts.zip,
          ...(resolvedTin ? { tin: resolvedTin } : {}),
        };
      });

      const fireFile = buildIrsFirePub1220W2gFile({
        venue,
        taxYear,
        records: enrichedFireRecords,
      });

      await recordStaffAction({
        staff,
        req,
        category: 'compliance',
        action: 'export_irs_fire_1220',
        targetType: 'venue',
        targetId: String(venueId),
        targetName: venue.name,
        message: `Exported IRS FIRE Pub. 1220 W-2G File For TY${taxYear} (${enrichedFireRecords.length} Payee Record(s))`,
      });

      res.setHeader('Content-Type', 'text/plain; charset=us-ascii');
      res.setHeader('Content-Disposition', `attachment; filename="irs-fire-1220-w2g-venue-${venueId}-${taxYear}.txt"`);
      return res.status(200).send(fireFile);
    }

    // format === 'form_5754_csv'
    const tournamentId = req.query?.tournament_id ? String(req.query.tournament_id).trim() : '';
    const entryId = req.query?.entry_id ? String(req.query.entry_id).trim() : '';

    let splitQuery = supabase
      .from('commander_tournament_staking_splits')
      .select('id, venue_id, tournament_id, entry_id, seller_member_id, seller_player_id, seller_name, backer_member_id, backer_player_id, backer_name, backer_tin_last4, share_bps, status, payout_share_cents, withholding_cents, created_at')
      .eq('venue_id', venueId)
      .in('status', ['active', 'locked', 'settled'])
      .order('created_at', { ascending: true })
      .limit(1000);

    if (tournamentId && UUID_RE.test(tournamentId)) {
      splitQuery = splitQuery.eq('tournament_id', tournamentId);
    }
    if (entryId && UUID_RE.test(entryId)) {
      splitQuery = splitQuery.eq('entry_id', entryId);
    }

    const { data: splitRows, error: splitErr } = await splitQuery;
    if (splitErr) {
      return res.status(500).json({ success: false, error: 'Could Not Query Tournament Staking Split Ledger' });
    }

    if (!splitRows || splitRows.length === 0) {
      return res.status(404).json({
        success: false,
        code: 'NO_FORM_5754_SPLITS_FOUND',
        error: 'No Active Or Settled Tournament Split-Payout Schedules Found For Form 5754 Export',
      });
    }

    // Group splits across ALL distinct entry_ids instead of dropping entries after splitRows[0]
    const splitsByEntry = new Map();
    for (const sr of splitRows) {
      const key = String(sr.entry_id || `unlinked_${sr.id}`);
      if (!splitsByEntry.has(key)) splitsByEntry.set(key, []);
      splitsByEntry.get(key).push(sr);
    }

    const distinctEntryUuids = [...new Set(
      splitRows.map((r) => String(r.entry_id || '')).filter((id) => UUID_RE.test(id))
    )];
    const distinctTournamentUuids = [...new Set(
      splitRows.map((r) => String(r.tournament_id || '')).filter((id) => UUID_RE.test(id))
    )];

    const [entriesLookupRes, tournamentsLookupRes] = await Promise.all([
      distinctEntryUuids.length > 0
        ? supabase
            .from('commander_tournament_entries')
            .select('id, tournament_id, player_id, player_name, payout_amount, bounty_winnings, total_invested, rebuy_count, rebuy_fees, addon_taken')
            .in('id', distinctEntryUuids)
            .limit(1000)
        : Promise.resolve({ data: [], error: null }),
      distinctTournamentUuids.length > 0
        ? supabase
            .from('commander_tournaments')
            .select('id, venue_id, name, buyin_amount, buyin_fee, rebuy_amount, addon_amount, scheduled_start, actual_start')
            .eq('venue_id', venueId)
            .in('id', distinctTournamentUuids)
            .limit(500)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (entriesLookupRes.error) {
      console.warn('[efiling-export] Form 5754 entries lookup warning:', entriesLookupRes.error.message || entriesLookupRes.error);
    }
    if (tournamentsLookupRes.error) {
      console.warn('[efiling-export] Form 5754 tournaments lookup warning:', tournamentsLookupRes.error.message || tournamentsLookupRes.error);
    }

    const entryMap = new Map((entriesLookupRes.data || []).map((e) => [String(e.id), e]));
    const tournamentMap = new Map((tournamentsLookupRes.data || []).map((t) => [String(t.id), t]));

    const explicitGrossCents = Number(req.query?.gross_payout_cents) > 0
      ? Math.round(Number(req.query.gross_payout_cents))
      : 0;
    const explicitBuyInCents = req.query?.buy_in_cents !== undefined
      ? Math.max(0, Math.round(Number(req.query.buy_in_cents) || 0))
      : null;
    const explicitWithholdingCents = req.query?.withholding_cents !== undefined
      ? Math.max(0, Math.round(Number(req.query.withholding_cents) || 0))
      : null;

    const schedules = [];
    for (const [grpEntryKey, entrySplits] of splitsByEntry.entries()) {
      const firstSplit = entrySplits[0];
      const entryRow = entryMap.get(grpEntryKey) || null;
      const tourneyRow = tournamentMap.get(String(firstSplit.tournament_id || entryRow?.tournament_id || '')) || null;

      const entryPayoutUsd = (Number(entryRow?.payout_amount) || 0) + (Number(entryRow?.bounty_winnings) || 0);
      const entryPayoutCents = entryPayoutUsd > 0 ? Math.round(entryPayoutUsd * 100) : 0;
      const splitShareSumCents = entrySplits.reduce((s, r) => s + (Number(r.payout_share_cents) || 0), 0);
      const splitShareBpsSum = entrySplits.reduce((s, r) => s + (Number(r.share_bps) || 0), 0);

      // Reconstruct gross payout when only backer payout_share_cents are recorded and entry payout_amount is absent
      let derivedFromSplitShares = 0;
      if (splitShareSumCents > 0) {
        derivedFromSplitShares = splitShareBpsSum > 0 && splitShareBpsSum < 10000 && entryRow
          ? Math.round((splitShareSumCents * 10000) / splitShareBpsSum)
          : splitShareSumCents;
      }

      const grossPayoutCents = (splitsByEntry.size === 1 && explicitGrossCents > 0)
        ? explicitGrossCents
        : (entryPayoutCents || derivedFromSplitShares || explicitGrossCents);

      if (grossPayoutCents <= 0) {
        continue;
      }

      let buyInCents = 0;
      if (splitsByEntry.size === 1 && explicitBuyInCents !== null) {
        buyInCents = explicitBuyInCents;
      } else if (entryRow?.total_invested != null && Number(entryRow.total_invested) > 0) {
        buyInCents = Math.round(Number(entryRow.total_invested) * 100);
      } else if (tourneyRow) {
        const baseBuyIn = (Number(tourneyRow.buyin_amount) || 0) + (Number(tourneyRow.buyin_fee) || 0);
        const rebuys = Math.max(0, Number(entryRow?.rebuy_count) || 0) * (Number(tourneyRow.rebuy_amount) || Number(tourneyRow.buyin_amount) || 0);
        const rebuyFees = Number(entryRow?.rebuy_fees) || 0;
        const addon = entryRow?.addon_taken ? (Number(tourneyRow.addon_amount) || Number(tourneyRow.buyin_amount) || 0) : 0;
        buyInCents = Math.max(0, Math.round((baseBuyIn + rebuys + rebuyFees + addon) * 100));
      }

      const withholdingCents = (splitsByEntry.size === 1 && explicitWithholdingCents !== null)
        ? explicitWithholdingCents
        : Math.max(0, entrySplits.reduce((s, r) => s + (Number(r.withholding_cents) || 0), 0));

      const rawStart = tourneyRow?.actual_start || tourneyRow?.scheduled_start || null;
      const eventDate = rawStart && Number.isFinite(Date.parse(rawStart))
        ? businessDateKey(new Date(rawStart), timeZone, rolloverHour)
        : todayKey;

      const schedule = buildIrsForm5754SplitSchedule({
        tournament: {
          id: firstSplit.tournament_id || entryRow?.tournament_id || null,
          name: req.query?.tournament_name || tourneyRow?.name || 'Tournament Split Payout',
          event_date: eventDate,
        },
        primaryWinner: {
          name: firstSplit.seller_name || entryRow?.player_name || 'Primary Winner',
          member_id: firstSplit.seller_member_id,
          player_id: firstSplit.seller_player_id || entryRow?.player_id || null,
          gross_payout_cents: grossPayoutCents,
          buy_in_cents: buyInCents,
          withholding_cents: withholdingCents,
        },
        splits: entrySplits,
      });
      schedules.push(schedule);
    }

    if (schedules.length === 0) {
      return res.status(409).json({
        success: false,
        code: 'FORM_5754_PAYOUT_NOT_SETTLED',
        error: 'Settled Tournament Entry Payout Amount Is Required For Form 5754 Export',
      });
    }

    const headerLine = schedules[0].csv.split('\r\n')[0];
    const allDataLines = schedules.flatMap((sch) => sch.csv.split('\r\n').slice(1));
    const combinedCsv = [headerLine, ...allDataLines].join('\r\n');
    const totalRecipients = schedules.reduce((sum, sch) => sum + sch.allocations.length, 0);

    await recordStaffAction({
      staff,
      req,
      category: 'compliance',
      action: 'export_irs_form_5754_csv',
      targetType: schedules.length === 1 ? 'tournament_entry' : 'venue',
      targetId: schedules.length === 1 ? String(splitRows[0].entry_id) : String(venueId),
      targetName: schedules.length === 1 ? (splitRows[0].seller_name || venue.name) : venue.name,
      message: `Exported IRS Form 5754 Multi-Winner Split Schedule (${schedules.length} Entry Group(s), ${totalRecipients} Recipient(s))`,
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="irs-form-5754-venue-${venueId}-${todayKey}.csv"`);
    return res.status(200).send(`\uFEFF${combinedCsv}`);
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
