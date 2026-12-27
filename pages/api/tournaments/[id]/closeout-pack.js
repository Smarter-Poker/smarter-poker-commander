import { recordedRebuyFees } from '../../../../src/lib/commander/tournamentMoney';
/**
 * End-Of-Tournament Closeout Pack API
 * GET /api/commander/tournaments/[id]/closeout-pack
 *
 * Aggregates everything a room needs to close out a tournament in one payload:
 *   - hendon_mob_csv (standard Hendon Mob CSV including Game Variant, Currency, Flight, Table Max)
 *   - financial_summary (entries, rebuys, addons, gross buyins, fees, dealer bonus toke pool, guarantee, overlay, net prize pool, total paid)
 *   - w2g_log (entries with net profit > $5,000)
 *   - duration_calibration (projected_minutes vs actual_minutes & delta)
 *   - winner_recap (tournament name, date, total entries, prize pool, top 3 finishers)
 *
 * Auth: STAFF (venue-scoped, cashier/director money roles).
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { parseBlindStructure } from '../../../../src/lib/parseBlindStructure';
import { businessDateKey, venueTimeZone } from '../../../../src/lib/commander/businessDate';
import { buildHendonMobCSV } from '../../exports/hendon-mob';
import {
  collectedPrizePool,
  collectedBountyPool,
  effectivePrizePool,
  bountyPortionPerEntry,
} from './payout';
import { hasBounties } from '../../../../src/lib/commander/tournamentBounty';
import { entryTotalInvested } from '../../../../src/lib/commander/taxEvents';
import {
  simulateTournamentRun,
  buildAccountingGlJournalCsv,
  computePostEventStructureAutoTune,
  reconcilePhysicalBountyTokens,
  computeMultiDayEscrowLedger,
  buildTaxComplianceFormsSummary,
} from '../../../../src/lib/commander/tournamentAnalytics';
import {
  buildOfficialResultsExports,
  buildWinnerPressAndSocialPack,
  computeOwnerEventPnlScorecard,
} from '../../../../src/lib/commander/tournamentOperationsWave5';
import {
  buildFestivalAuditBinderManifest,
  detectTournamentIntegrityAnomalies,
  summarizePlayerSatisfactionPulse,
} from '../../../../src/lib/commander/tournamentOperationsWave6';
import {
  buildHendonMobResultsExport,
  computeForm5754StakingSplit,
  computeTournamentStaffTokePool,
  formatTournamentCurrencyAndFx,
} from '../../../../src/lib/commander/tournamentOperationsWave8';
import { isReportable } from '../../../../src/lib/commander/w2gRules';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/closeout-pack');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function buildCloseoutHendonCsv(tournament, entries) {
  const baseCsv = buildHendonMobCSV(tournament, entries);
  const tableMax = Number(tournament?.settings?.table_max) || 9;
  if (/^Table Max,/m.test(baseCsv)) return baseCsv;
  // Insert Table Max metadata line inside the [TOURNAMENT] section right before [RESULTS]
  const marker = '\n\n[RESULTS]';
  if (baseCsv.includes(marker)) {
    return baseCsv.replace(marker, `\nTable Max,${tableMax}${marker}`);
  }
  return `${baseCsv}\nTable Max,${tableMax}`;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Tournament Closeout Pack')) return;

    const { id: tournamentId } = req.query;
    if (!tournamentId || typeof tournamentId !== 'string') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' },
      });
    }

    const sb = getSupabase();

    const { data: tournament, error: tErr } = await sb
      .from('commander_tournaments')
      .select('*, poker_venues:venue_id (id, name, city, state, country, timezone)')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      console.error('[closeout-pack] tournament read failed', {
        tournamentId, code: tErr.code, message: tErr.message,
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Tournament' },
      });
    }
    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const { rows: allEntries } = await readAllPages(
      () => sb
        .from('commander_tournament_entries')
        .select('*, profiles:player_id (id, display_name, first_name, last_name, city, state, country)')
        .eq('tournament_id', tournamentId),
      { maxRows: 50000 }
    );

    const safeEntries = Array.isArray(allEntries) ? allEntries : [];
    const liveEntries = safeEntries.filter((e) => e && e.status !== 'cancelled' && e.status !== 'alternate');

    const totalEntries = liveEntries.length;
    const totalRebuys = liveEntries.reduce((sum, e) => sum + (Number(e.rebuy_count) || 0), 0);
    const totalAddons = liveEntries.filter((e) => e.addon_taken).length;

    const buyinAmount = Math.max(0, Number(tournament.buyin_amount) || 0);
    const buyinFee = Math.max(0, Number(tournament.buyin_fee) || 0);
    const rebuyAmount = Math.max(0, Number(tournament.rebuy_amount) || 0);
    const addonAmount = Math.max(0, Number(tournament.addon_amount) || 0);

    const grossBuyins = money(
      totalEntries * (buyinAmount + buyinFee)
      + totalRebuys * rebuyAmount + recordedRebuyFees(liveEntries)
      + totalAddons * addonAmount
    );
    const fees = money(totalEntries * buyinFee + recordedRebuyFees(liveEntries));

    const defaultDealerBonusCost = Math.max(
      0,
      Number(
        tournament.settings?.dealer_bonus?.cost
        ?? tournament.settings?.dealer_bonus?.price
        ?? tournament.settings?.dealer_bonus?.amount
      ) || 0
    );
    const dealerBonusEntries = liveEntries.filter((e) => e?.metadata?.dealer_bonus_paid === true);
    const dealerBonusCount = dealerBonusEntries.length;
    const dealerBonusTokePool = money(
      dealerBonusEntries.reduce(
        (sum, e) => sum + Math.max(0, Number(e?.metadata?.dealer_bonus_cost ?? defaultDealerBonusCost) || 0),
        0
      )
    );

    const counts = { entries: totalEntries, rebuys: totalRebuys, addons: totalAddons };
    const collectedPool = money(collectedPrizePool(tournament, counts));
    const bountyPool = money(collectedBountyPool(tournament, counts));
    const guarantee = money(Number(tournament.guaranteed_pool) || 0);
    const overlay = money(Math.max(0, guarantee - collectedPool));
    const netPrizePool = money(effectivePrizePool(tournament, collectedPool));
    const totalPaid = money(liveEntries.reduce((sum, e) => sum + (Number(e.payout_amount) || 0), 0));

    const nameOf = (e) => e?.profiles?.display_name
      || (e?.profiles?.first_name ? [e.profiles.first_name, e.profiles.last_name].filter(Boolean).join(' ') : '')
      || e?.player_name
      || 'Player';

    // W-2G Log: IRS net profit > $5,000 threshold
    const w2gLog = liveEntries
      .filter((e) => Number(e.payout_amount) > 0)
      .map((e) => {
        const grossPayout = money(e.payout_amount);
        const buyinCost = money(entryTotalInvested(tournament, e));
        const netProfit = money(grossPayout - buyinCost);
        return {
          entry_id: e.id,
          player_id: e.player_id || null,
          player_name: nameOf(e),
          finish_position: Number(e.finish_position) || null,
          gross_payout: grossPayout,
          buyin_cost: buyinCost,
          net_profit: netProfit,
          w2g_required: isReportable('tournament_win', netProfit),
          threshold: 5000,
        };
      })
      .filter((row) => row.w2g_required)
      .sort((a, b) => b.net_profit - a.net_profit);

    // Duration Calibration: projected_minutes vs actual_minutes & delta
    const blindStructure = parseBlindStructure(tournament.blind_structure);
    const sim = simulateTournamentRun({
      startingChips: Number(tournament.starting_chips) || 20000,
      expectedEntries: Math.max(2, totalEntries),
      blindStructure,
      lateRegLevels: Number(tournament.late_registration_levels) || 0,
      reentryRate: 0,
    });
    const projectedMinutes = Number(sim.projectedFinishMinutes) || 0;
    const startMs = tournament.actual_start ? Date.parse(tournament.actual_start) : NaN;
    const endMs = tournament.ended_at ? Date.parse(tournament.ended_at) : NaN;
    const actualMinutes = (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs)
      ? Math.round((endMs - startMs) / 60000)
      : null;
    const deltaMinutes = actualMinutes !== null ? actualMinutes - projectedMinutes : null;

    // Winner Recap: top 3 finishers
    const topFinishers = liveEntries
      .filter((e) => Number(e.finish_position) > 0)
      .sort((a, b) => Number(a.finish_position) - Number(b.finish_position))
      .slice(0, 3)
      .map((e) => ({
        position: Number(e.finish_position),
        entry_id: e.id,
        player_id: e.player_id || null,
        player_name: nameOf(e),
        payout_amount: money(e.payout_amount),
      }));

    const eventDateRaw = tournament.scheduled_start || tournament.actual_start || tournament.ended_at;
    const eventDate = eventDateRaw
      ? businessDateKey(new Date(eventDateRaw), venueTimeZone(tournament.poker_venues)) || String(eventDateRaw).slice(0, 10)
      : null;

    const hendonMobCsv = buildCloseoutHendonCsv(tournament, liveEntries);

    // Wave 3: QuickBooks / Xero balanced Accounting GL Journal CSV
    const accountingGl = buildAccountingGlJournalCsv(
      {
        id: tournament.id,
        name: tournament.name || 'Tournament',
        completed_at: tournament.ended_at || tournament.scheduled_start,
        scheduled_start: tournament.scheduled_start,
        prize_pool: netPrizePool,
      },
      {
        prize_pool_collected: collectedPool,
        house_fees_collected: fees,
        dealer_bonus_toke_pool: dealerBonusTokePool,
        overlay_amount: overlay,
      }
    );

    // Wave 3: Final Table Media Packet (active/final-9 player stacks, BB counts, % of chips, flight origin, bounties)
    const curLevelIdx = Math.max(0, Math.min(Math.max(0, blindStructure.length - 1), Number(tournament.current_level) || 0));
    const currentLevelRow = blindStructure[curLevelIdx] || null;
    const lastPlayLevel = [...blindStructure].reverse().find((r) => r && !r.is_break && Number(r.big_blind) > 0) || null;
    const currentBb = Math.max(0, Number(currentLevelRow?.big_blind || lastPlayLevel?.big_blind || 0));

    const activeChipHolders = liveEntries
      .filter((e) => ['seated', 'active', 'bagged'].includes(String(e.status || '').toLowerCase()) && Number(e.current_chips) > 0)
      .sort((a, b) => (Number(b.current_chips) || 0) - (Number(a.current_chips) || 0));

    const mediaCandidates = activeChipHolders.length > 0
      ? activeChipHolders.slice(0, 9)
      : liveEntries
          .filter((e) => Number(e.finish_position) > 0)
          .sort((a, b) => Number(a.finish_position) - Number(b.finish_position))
          .slice(0, 9);

    const mediaTotalChips = activeChipHolders.length > 0
      ? activeChipHolders.reduce((sum, e) => sum + Math.max(0, Number(e.current_chips) || 0), 0)
      : Math.max(0, Number(tournament.total_chips_in_play) || 0);

    const finalTableMediaPacket = {
      tournament_name: tournament.name || 'Tournament',
      current_big_blind: currentBb,
      total_chips: mediaTotalChips,
      player_count: mediaCandidates.length,
      players: mediaCandidates.map((e) => {
        const chips = Math.max(0, Math.round(Number(e.current_chips) || 0));
        const flightOrigin = e?.metadata?.flight_label
          || (Array.isArray(e?.metadata?.source_flight_names) && e.metadata.source_flight_names.length > 0
            ? e.metadata.source_flight_names.join(', ')
            : null)
          || tournament.flight_label
          || null;
        return {
          entry_id: e.id,
          player_id: e.player_id || null,
          player_name: nameOf(e),
          table_number: e.table_number ?? null,
          seat_number: e.seat_number ?? null,
          finish_position: Number(e.finish_position) || null,
          current_chips: chips,
          big_blinds: currentBb > 0 ? Math.round((chips / currentBb) * 10) / 10 : 0,
          chip_percentage: mediaTotalChips > 0 ? Math.round((chips / mediaTotalChips) * 1000) / 10 : 0,
          flight_origin: flightOrigin,
          bounties_collected: Number(e.bounties_collected) || 0,
          bounty_winnings: money(e.bounty_winnings),
          payout_amount: money(e.payout_amount),
        };
      }),
    };

    // Wave 3: Vault Bag Manifest (bagged entries with seal #, chip count, flight origin, verified status)
    const vaultBagManifest = safeEntries
      .filter((e) => e && e.status !== 'cancelled' && (
        String(e.status || '').toLowerCase() === 'bagged'
        || Boolean(e?.metadata?.bag_seal_number || e?.metadata?.seal_number || e?.metadata?.bagged_at)
      ))
      .map((e) => ({
        entry_id: e.id,
        player_id: e.player_id || null,
        player_name: nameOf(e),
        seal_number: e?.metadata?.bag_seal_number || e?.metadata?.seal_number || null,
        chip_count: Math.max(0, Math.round(Number(e.current_chips ?? e?.metadata?.bagged_chips ?? 0) || 0)),
        flight_origin: e?.metadata?.flight_label || tournament.flight_label || null,
        verified: Boolean(e?.metadata?.bag_verified || e?.metadata?.verified_by || e?.metadata?.verified_at),
        bagged_at: e?.metadata?.bagged_at || null,
      }))
      .sort((a, b) => b.chip_count - a.chip_count);

    // Wave 4.9: Post-Event Structure Debrief & Auto-Tune Recommendations
    const ftPlayersWithBb = finalTableMediaPacket.players.filter((p) => Number(p.big_blinds) > 0);
    const finalTableAvgBb = ftPlayersWithBb.length > 0
      ? Math.round((ftPlayersWithBb.reduce((s, p) => s + Number(p.big_blinds), 0) / ftPlayersWithBb.length) * 10) / 10
      : 25;
    const structureDebrief = computePostEventStructureAutoTune({
      plannedMinutes: projectedMinutes > 0 ? projectedMinutes : 360,
      actualMinutes: actualMinutes !== null ? actualMinutes : (projectedMinutes > 0 ? projectedMinutes : 360),
      finalTableAvgBb,
      targetFtAvgBb: Number(tournament.settings?.ft_target_avg_bb) || 25,
      blindStructure,
    });

    // Wave 4.8: Physical Bounty Token / Lammer Custody Reconciliation
    const bountyUnit = money(bountyPortionPerEntry(tournament));
    const isBountyEvent = Boolean(hasBounties(tournament) && bountyUnit > 0);
    const rebuyCarriesBounty = isBountyEvent && Math.min(bountyUnit, rebuyAmount) > 0;
    const issuedBountyTokens = isBountyEvent ? totalEntries + (rebuyCarriesBounty ? totalRebuys : 0) : 0;
    const totalBountiesCollected = liveEntries.reduce((s, e) => s + Math.max(0, Number(e.bounties_collected) || 0), 0);
    const activeSurvivingHolders = isBountyEvent
      ? liveEntries.filter((e) => !['eliminated', 'cashed'].includes(String(e.status || '').toLowerCase())).length
      : 0;
    const explicitCageRedeemed = tournament.settings?.bounty_tokens_redeemed_at_cage;
    const redeemedAtCage = explicitCageRedeemed !== undefined && explicitCageRedeemed !== null
      ? Math.max(0, Number(explicitCageRedeemed) || 0)
      : (isBountyEvent ? totalBountiesCollected : 0);
    const heldByPlayers = Math.max(0, Number(tournament.settings?.bounty_tokens_player_held ?? 0) || 0);
    const bountyTokenAudit = reconcilePhysicalBountyTokens({
      totalPaidBountyEntries: issuedBountyTokens,
      redeemedTokensAtCage: redeemedAtCage,
      activeSurvivingPlayers: activeSurvivingHolders,
      unredeemedPlayerHeldTokens: heldByPlayers,
      bountyPerToken: bountyUnit,
    });

    // Wave 4.5: Multi-Day Prize Pool Escrow Sub-Ledger
    const paidStatuses = new Set(['paid', 'settled', 'complete', 'completed']);
    const totalPhysicallyPaid = money(
      liveEntries
        .filter((e) => e?.paid_at || paidStatuses.has(String(e?.payout_status || '').toLowerCase()))
        .reduce((s, e) => s + (Number(e.payout_amount) || 0), 0)
    );
    let escrowFlights = [
      {
        id: tournament.id,
        flight_label: tournament.flight_label || tournament.name || 'Flight',
        entries: totalEntries,
        buyin_amount: buyinAmount,
        buyin_fee: buyinFee,
        prize_pool_collected: collectedPool,
        payouts_paid: Number(tournament.current_day) >= 2 ? 0 : totalPhysicallyPaid,
      },
    ];
    if (tournament.schedule_group_id || tournament.parent_tournament_id || tournament.is_multi_day) {
      try {
        let sibQuery = sb
          .from('commander_tournaments')
          .select('id, name, flight_label, current_entries, buyin_amount, buyin_fee, current_day, settings, status')
          .eq('venue_id', tournament.venue_id)
          .neq('status', 'cancelled');
        if (tournament.schedule_group_id) {
          sibQuery = sibQuery.eq('schedule_group_id', tournament.schedule_group_id);
        } else {
          const rootId = tournament.parent_tournament_id || tournament.id;
          sibQuery = sibQuery.or(`id.eq.${rootId},parent_tournament_id.eq.${rootId}`);
        }
        const { data: sibRows, error: sibErr } = await sibQuery.limit(50);
        if (sibErr) {
          console.warn('[closeout-pack] sibling flights escrow lookup warning:', sibErr.message || sibErr);
        } else if (Array.isArray(sibRows) && sibRows.length > 0) {
          escrowFlights = sibRows.map((f) => {
            if (String(f.id) === String(tournament.id)) {
              return {
                id: tournament.id,
                flight_label: tournament.flight_label || tournament.name || 'Flight',
                entries: totalEntries,
                buyin_amount: buyinAmount,
                buyin_fee: buyinFee,
                prize_pool_collected: collectedPool,
                payouts_paid: Number(tournament.current_day) >= 2 ? 0 : totalPhysicallyPaid,
              };
            }
            return {
              id: f.id,
              flight_label: f.flight_label || f.name || 'Flight',
              entries: Math.max(0, Number(f.current_entries) || 0),
              buyin_amount: Math.max(0, Number(f.buyin_amount) || 0),
              buyin_fee: Math.max(0, Number(f.buyin_fee) || 0),
              payouts_paid: Math.max(0, Number(f.settings?.day1_payouts_paid) || 0),
            };
          });
        }
      } catch (escrowErr) {
        console.warn('[closeout-pack] sibling flights escrow lookup skipped:', escrowErr?.message || escrowErr);
      }
    }
    const multiDayEscrow = computeMultiDayEscrowLedger({
      flights: escrowFlights,
      day2PayoutsPaid: Number(tournament.current_day) >= 2 ? totalPhysicallyPaid : 0,
      seriesGuarantee: guarantee,
    });

    // Wave 4.6: IRS W-2G / Foreign 1042-S / Form 5754 Multi-Recipient Tax Forms Register
    const domesticCountries = new Set(['', 'US', 'USA', 'UNITED STATES']);
    const taxFormsRegister = liveEntries
      .filter((e) => Number(e.payout_amount) > 0)
      .sort((a, b) => (Number(a.finish_position) || 9999) - (Number(b.finish_position) || 9999))
      .map((e) => {
        const grossPayout = money(e.payout_amount);
        const buyinCost = money(entryTotalInvested(tournament, e));
        const profileCountry = String(e?.profiles?.country || '').trim().toUpperCase();
        const isForeign = e?.metadata?.is_foreign_player !== undefined
          ? Boolean(e.metadata.is_foreign_player)
          : !domesticCountries.has(profileCountry);
        const summary = e?.metadata?.tax_forms_summary || buildTaxComplianceFormsSummary({
          playerName: nameOf(e),
          tinProvided: e?.metadata?.tin_provided !== false,
          isForeignPlayer: isForeign,
          foreignTreatyExempt: Boolean(e?.metadata?.foreign_treaty_exempt),
          grossPayout,
          buyinCost,
          splitRecipients: Array.isArray(e?.metadata?.tax_split_recipients) ? e.metadata.tax_split_recipients : [],
        });
        return {
          entry_id: e.id,
          player_id: e.player_id || null,
          player_name: nameOf(e),
          finish_position: Number(e.finish_position) || null,
          ...summary,
        };
      });

    // Wave 5: Official Results Exports (Hendon Mob / GPI), Winner Press & Social Pack, Owner Event P&L Scorecard
    const wave5OfficialResults = buildOfficialResultsExports(
      {
        name: tournament.name || 'Tournament',
        event_date: eventDate || '',
        currency: String(tournament.settings?.currency || 'USD').toUpperCase(),
        total_entries: totalEntries,
        prize_pool: netPrizePool,
      },
      liveEntries.map((e) => ({
        finish_position: Number(e.finish_position) || 0,
        player_name: nameOf(e),
        country: e?.profiles?.country || 'US',
        payout_amount: money(e.payout_amount),
        bounty_payout: money(e.bounty_winnings),
        privacy_opt_out: Boolean(e?.metadata?.privacy_opt_out || e?.metadata?.anonymous_results),
      }))
    );

    const wave5WinnerPressPack = buildWinnerPressAndSocialPack({
      tournamentName: tournament.name || 'Tournament',
      venueName: tournament.poker_venues?.name || 'Poker Room',
      totalEntries,
      prizePool: netPrizePool,
      durationMinutes: actualMinutes !== null ? actualMinutes : projectedMinutes,
      payouts: liveEntries
        .filter((e) => Number(e.finish_position) > 0)
        .map((e) => ({
          finish_position: Number(e.finish_position),
          player_name: nameOf(e),
          payout_amount: money(e.payout_amount),
        })),
      featureMoments: Array.isArray(tournament.settings?.feature_moments) && tournament.settings.feature_moments.length > 0
        ? tournament.settings.feature_moments
        : (Array.isArray(tournament.settings?.wave5_feature_moments) ? tournament.settings.wave5_feature_moments : []),
    });

    const pnlCfg = (tournament.settings?.wave5_owner_pnl && typeof tournament.settings.wave5_owner_pnl === 'object')
      ? tournament.settings.wave5_owner_pnl
      : {};
    const estDurationMin = (actualMinutes !== null ? actualMinutes : projectedMinutes) || 180;
    const estTableHours = Number(pnlCfg.total_table_hours)
      || Math.max(1, Math.round((estDurationMin / 60) * Math.max(1, Math.ceil(totalEntries / 9)) * 0.55 * 10) / 10);
    const wave5OwnerPnl = computeOwnerEventPnlScorecard({
      totalEntries,
      adminFeePerEntry: buyinFee,
      overlayAbsorbed: overlay,
      addedMoney: Number(pnlCfg.added_money ?? tournament.settings?.added_money ?? 0) || 0,
      dealerDownCost: Number(pnlCfg.dealer_down_cost ?? 0) || 0,
      floorCageLaborCost: Number(pnlCfg.floor_cage_labor_cost ?? 0) || 0,
      estimatedCashCrossoverRake: Number(pnlCfg.estimated_cash_crossover_rake ?? 0) || 0,
      totalTableHours: estTableHours,
    });

    // Wave 6: Festival Audit Binder, BSF Forfeitures, Integrity Anomalies & Satisfaction Pulse
    const tSettings = (tournament.settings && typeof tournament.settings === 'object') ? tournament.settings : {};
    const wave6BsfForfeitures = Array.isArray(tSettings.wave6_bsf_forfeitures) ? tSettings.wave6_bsf_forfeitures : [];
    const wave6IntegrityAnomalies = detectTournamentIntegrityAnomalies({
      entries: liveEntries,
      eliminations: Array.isArray(tSettings.wave6_eliminations) ? tSettings.wave6_eliminations : [],
      manualEdits: Array.isArray(tSettings.wave6_manual_chip_edits) ? tSettings.wave6_manual_chip_edits : [],
      bountyClaims: Array.isArray(tSettings.wave6_bounty_claims) ? tSettings.wave6_bounty_claims : [],
    });
    const wave6SatisfactionPulse = summarizePlayerSatisfactionPulse({
      responses: Array.isArray(tSettings.wave6_satisfaction_pulse) ? tSettings.wave6_satisfaction_pulse : [],
    });
    const wave8State = (tSettings.wave8_state && typeof tSettings.wave8_state === 'object' && !Array.isArray(tSettings.wave8_state))
      ? tSettings.wave8_state
      : {};
    const wave6AuditBinder = buildFestivalAuditBinderManifest({
      festivalName: tSettings.festival_name || tournament.name || 'Tournament Festival',
      venueName: tournament.poker_venues?.name || 'Poker Room',
      events: [
        {
          id: tournament.id,
          name: tournament.name || 'Tournament',
          total_entries: totalEntries,
          prize_pool: netPrizePool,
          tax_forms_count: w2gLog.length,
          tda_rulings_count: (Array.isArray(tSettings.wave5_floor_dispatch)
            ? tSettings.wave5_floor_dispatch.filter((t) => t?.ruling_code || t?.ruling_summary).length
            : 0)
            + (Array.isArray(tSettings.wave5_penalties) ? tSettings.wave5_penalties.length : 0)
            + (Array.isArray(wave8State.tda_penalties) ? wave8State.tda_penalties.length : 0),
          cage_handoffs_count: tSettings.wave5_cage_shift ? 1 : 0,
          closeout_verified: tournament.status === 'completed',
        },
      ],
    });

    // Wave 8: Hendon Mob Export, IRS Form 5754 Splits, Staff Toke Pool & FX Summary
    const wave8Currency = String(wave8State.currency_fx?.source_currency || tSettings.currency || 'USD').toUpperCase();
    const wave8TargetCurrency = String(wave8State.currency_fx?.target_currency || wave8Currency).toUpperCase();
    const wave8HendonMob = buildHendonMobResultsExport(
      {
        name: tournament.name || 'Tournament',
        scheduled_start: eventDate || tournament.scheduled_start || tournament.created_at,
        buyin_amount: buyinAmount,
        buyin_fee: buyinFee,
        total_entries: totalEntries,
        currency: wave8Currency,
        venue_name: tournament.poker_venues?.name || 'Poker Room',
      },
      liveEntries.map((e) => ({
        finish_position: Number(e.finish_position) || 0,
        player_name: (e?.metadata?.privacy_opt_out || e?.metadata?.anonymous_results) ? 'Anonymous Player' : nameOf(e),
        city: e?.profiles?.city || '',
        state: e?.profiles?.state || '',
        country: e?.profiles?.country || 'US',
        payout_amount: money(e.payout_amount),
        bounty_payout: money(e.bounty_winnings),
        deal_made: Boolean(e?.metadata?.deal_made || (Array.isArray(tournament.final_payouts) && tournament.final_payouts.length > 0)),
      })),
      { currency: wave8Currency, venue_name: tournament.poker_venues?.name || 'Poker Room' }
    );
    const wave8Form5754Splits = liveEntries
      .filter((e) => Number(e.payout_amount) > 0)
      .sort((a, b) => (Number(a.finish_position) || 9999) - (Number(b.finish_position) || 9999))
      .map((e) => {
        const grossPayout = money(e.payout_amount);
        const buyinBasis = money(entryTotalInvested(tournament, e));
        const recipients = Array.isArray(e?.metadata?.tax_split_recipients) && e.metadata.tax_split_recipients.length > 0
          ? e.metadata.tax_split_recipients
          : [{ name: nameOf(e), pct: 100, tin_provided: e?.metadata?.tin_provided !== false, role: 'player' }];
        return {
          entry_id: e.id,
          player_name: nameOf(e),
          finish_position: Number(e.finish_position) || null,
          ...computeForm5754StakingSplit(grossPayout, buyinBasis, recipients),
        };
      });
    const wave8StaffTokePool = computeTournamentStaffTokePool(
      dealerBonusTokePool,
      Array.isArray(wave8State.staff_toke_logs) ? wave8State.staff_toke_logs : [],
      { dealer_pool_pct: Number(wave8State.dealer_pool_pct ?? 0.75) }
    );
    const wave8FxSummary = formatTournamentCurrencyAndFx(
      netPrizePool,
      wave8Currency,
      wave8TargetCurrency,
      { fx_rate: Number(wave8State.currency_fx?.fx_rate) || 0 }
    );

    return res.status(200).json({
      success: true,
      data: {
        tournament_id: tournament.id,
        hendon_mob_csv: hendonMobCsv,
        accounting_gl: accountingGl,
        final_table_media_packet: finalTableMediaPacket,
        vault_bag_manifest: vaultBagManifest,
        structure_debrief: structureDebrief,
        bounty_token_audit: bountyTokenAudit,
        multi_day_escrow: multiDayEscrow,
        tax_forms_register: taxFormsRegister,
        wave5_official_results: wave5OfficialResults,
        wave5_winner_press_pack: wave5WinnerPressPack,
        wave5_owner_pnl: wave5OwnerPnl,
        wave6_audit_binder: wave6AuditBinder,
        wave6_bsf_forfeitures: wave6BsfForfeitures,
        wave6_integrity_anomalies: wave6IntegrityAnomalies,
        wave6_satisfaction_pulse: wave6SatisfactionPulse,
        wave8_hendon_mob: wave8HendonMob,
        wave8_form_5754_splits: wave8Form5754Splits,
        wave8_staff_toke_pool: wave8StaffTokePool,
        wave8_fx_summary: wave8FxSummary,
        financial_summary: {
          total_entries: totalEntries,
          rebuys: totalRebuys,
          addons: totalAddons,
          gross_buyins: grossBuyins,
          fees,
          dealer_bonus_count: dealerBonusCount,
          dealer_bonus_toke_pool: dealerBonusTokePool,
          guarantee,
          overlay,
          net_prize_pool: netPrizePool,
          bounty_pool: bountyPool,
          total_paid: totalPaid,
          currency: String(tournament.settings?.currency || 'USD').toUpperCase(),
        },
        w2g_log: w2gLog,
        duration_calibration: {
          projected_minutes: projectedMinutes,
          actual_minutes: actualMinutes,
          delta_minutes: deltaMinutes,
          actual_start: tournament.actual_start || null,
          ended_at: tournament.ended_at || null,
        },
        winner_recap: {
          tournament_name: tournament.name || 'Tournament',
          date: eventDate,
          total_entries: totalEntries,
          prize_pool: netPrizePool,
          currency: String(tournament.settings?.currency || 'USD').toUpperCase(),
          top_finishers: topFinishers,
        },
        generated_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[closeout-pack] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
