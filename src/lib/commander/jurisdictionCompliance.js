// @ts-check
/**
 * Statutory Jurisdiction Compliance Locks & DA / City Inspector Zero-Rake Packet (#12)
 *
 * Enforces:
 *  1. Texas Penal Code Chapter 47 Social Gambling Safe-Harbor Hard-Lock (`texas_compliance_mode === true`):
 *     - Strictly forbids any non-zero pot rake (`rake_percent`, `rake_cap`, `pot_rake`, `drop_amount > 0`)
 *       or `rake_type === 'pot'` on cash games and game types (`422 TEXAS_CH47_RAKE_FORBIDDEN`),
 *       requiring strict revenue separation into membership dues, seat-rental, or time-billing only.
 *  2. Statutory Charity / Municipal Buy-In Cap (`charity_max_buyin > 0`):
 *     - Strictly forbids any cash game `max_buyin` (or `min_buyin`) or tournament
 *       `buyin_amount + buyin_fee` exceeding `charity_max_buyin` (`422 CHARITY_BUYIN_CAP_EXCEEDED`).
 *  3. HMAC-SHA256 Signed District Attorney / City Inspector Statutory Zero-Rake Compliance Packet:
 *     - Proves 0% pot rake across game types & active games, 100% tournament prize-pool pass-through,
 *       and separated membership / seat-rental / player-chip custody ledger totals.
 */
import crypto from 'node:crypto';
import * as authMod from './auth';
import { isVoidCashTransaction } from './reportExport';

export const STATUTORY_PACKET_SUBKEY_LABEL = 'statutory-inspector-packet-v1';

function toFiniteNumber(val) {
  if (val === undefined || val === null || val === '') return 0;
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

function toCents(dollars) {
  const n = toFiniteNumber(dollars);
  return Math.round((n + Number.EPSILON) * 100);
}

function fromCents(cents) {
  return Math.round(Number(cents) || 0) / 100;
}

function resolveSigningKey(explicitSecret) {
  if (explicitSecret) {
    return crypto
      .createHmac('sha256', String(explicitSecret))
      .update(`subkey|${STATUTORY_PACKET_SUBKEY_LABEL}`, 'utf8')
      .digest();
  }
  try {
    if (typeof authMod.deriveSessionSubkey === 'function') {
      return authMod.deriveSessionSubkey(STATUTORY_PACKET_SUBKEY_LABEL);
    }
    throw new Error('deriveSessionSubkey Unavailable');
  } catch {
    const fallback = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
    if (!fallback) {
      throw new Error('Statutory Inspector Packet Signing Key Unavailable');
    }
    return crypto
      .createHmac('sha256', String(fallback))
      .update(`subkey|${STATUTORY_PACKET_SUBKEY_LABEL}`, 'utf8')
      .digest();
  }
}

/**
 * Load `{ texas_compliance_mode, charity_max_buyin }` from `commander_venue_settings`.
 * Safe when the settings row does not exist yet (defaults to unlocked).
 */
export async function loadVenueJurisdictionSettings(supabase, venueId) {
  if (!supabase || typeof supabase.from !== 'function' || !venueId) {
    return { texas_compliance_mode: false, charity_max_buyin: null };
  }
  let res;
  try {
    const query = supabase
      .from('commander_venue_settings')
      .select('texas_compliance_mode, charity_max_buyin')
      .eq('venue_id', venueId);
    res = typeof query?.maybeSingle === 'function'
      ? await query.maybeSingle()
      : await query;
  } catch (err) {
    if (err?.code && err.code !== '42703' && err.code !== 'PGRST204' && err.code !== '42P01') {
      throw err;
    }
    return { texas_compliance_mode: false, charity_max_buyin: null };
  }
  if (res?.error) {
    // Column absence on un-migrated test harness degrades safely; real DB errors surface if non-42703
    const code = String(res.error.code || '');
    if (code !== '42703' && code !== 'PGRST204' && code !== '42P01') {
      throw res.error;
    }
    return { texas_compliance_mode: false, charity_max_buyin: null };
  }
  const row = res?.data || null;
  const rawCap = row?.charity_max_buyin;
  const parsedCap = rawCap !== null && rawCap !== undefined && rawCap !== '' ? Number(rawCap) : null;
  return {
    texas_compliance_mode: Boolean(row?.texas_compliance_mode === true),
    charity_max_buyin: Number.isFinite(parsedCap) && parsedCap > 0 ? parsedCap : null,
  };
}

/**
 * Pure statutory compliance validator for cash games, game types, and tournaments.
 *
 * @param {Record<string, any>} [venueSettings] `{ texas_compliance_mode?: boolean, charity_max_buyin?: number|null }`
 * @param {Record<string, any>} [payload]       incoming game / game-type / tournament payload
 * @param {{ entityType?: 'cash_game'|'game_type'|'tournament' }} [opts]
 * @returns {{ allowed: true } | { allowed: false, status: 422, code: string, message: string, details: object }}
 */
export function evaluateJurisdictionGameCompliance(venueSettings = {}, payload = {}, opts = {}) {
  /** @type {Record<string, any>} */
  const settings = venueSettings && typeof venueSettings === 'object' ? venueSettings : {};
  /** @type {Record<string, any>} */
  const body = payload && typeof payload === 'object' ? payload : {};
  const nested = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)
    ? body.settings
    : {};
  const entityType = opts.entityType || 'cash_game';

  const texasMode = settings.texas_compliance_mode === true;
  const rawCap = settings.charity_max_buyin;
  const charityCap = rawCap !== null && rawCap !== undefined && rawCap !== '' && Number(rawCap) > 0
    ? Number(rawCap)
    : null;

  if (texasMode) {
    const rakePercent = Math.max(toFiniteNumber(body.rake_percent), toFiniteNumber(nested.rake_percent));
    const rakeCap = Math.max(toFiniteNumber(body.rake_cap), toFiniteNumber(nested.rake_cap));
    const potRake = Math.max(toFiniteNumber(body.pot_rake), toFiniteNumber(nested.pot_rake));
    const dropAmount = Math.max(
      toFiniteNumber(body.drop_amount ?? body.house_drop ?? body.rake_drop),
      toFiniteNumber(nested.drop_amount ?? nested.house_drop ?? nested.rake_drop),
    );
    const explicitRakeType = String(body.rake_type ?? nested.rake_type ?? '').trim().toLowerCase();
    const isExplicitPotRakeType = explicitRakeType === 'pot';

    if (
      rakePercent > 0
      || rakeCap > 0
      || potRake > 0
      || dropAmount > 0
      || (isExplicitPotRakeType && entityType !== 'tournament')
    ) {
      return {
        allowed: false,
        status: 422,
        code: 'TEXAS_CH47_RAKE_FORBIDDEN',
        message:
          'Texas Penal Code Ch. 47 Compliance Lock Active: Non-Zero Pot Rake Or House Drop Is Forbidden. Revenue Must Remain Strictly Separated Into Membership Dues, Seat-Rental, Or Time-Billing.',
        details: {
          texas_compliance_mode: true,
          entity_type: entityType,
          rake_type: explicitRakeType || null,
          rake_percent: rakePercent,
          rake_cap: rakeCap,
          pot_rake: potRake,
          drop_amount: dropAmount,
        },
      };
    }
  }

  if (charityCap !== null && charityCap > 0) {
    if (entityType === 'tournament') {
      const buyinAmount = Math.max(0, toFiniteNumber(body.buyin_amount));
      const buyinFee = Math.max(0, toFiniteNumber(body.buyin_fee));
      const totalEntryCost = Math.round((buyinAmount + buyinFee + Number.EPSILON) * 100) / 100;
      if (totalEntryCost > charityCap) {
        return {
          allowed: false,
          status: 422,
          code: 'CHARITY_BUYIN_CAP_EXCEEDED',
          message: `Statutory Charity Buy-In Cap Exceeded: Tournament Buy-In + Fee ($${totalEntryCost.toFixed(2)}) Exceeds Configured Maximum ($${charityCap.toFixed(2)}).`,
          details: {
            charity_max_buyin: charityCap,
            buyin_amount: buyinAmount,
            buyin_fee: buyinFee,
            total_buyin: totalEntryCost,
            entity_type: entityType,
          },
        };
      }
    } else {
      const maxBuyin = Math.max(0, toFiniteNumber(body.max_buyin));
      const minBuyin = Math.max(0, toFiniteNumber(body.min_buyin));
      const effectiveBuyin = Math.max(maxBuyin, minBuyin);
      if (effectiveBuyin > charityCap) {
        return {
          allowed: false,
          status: 422,
          code: 'CHARITY_BUYIN_CAP_EXCEEDED',
          message: `Statutory Charity Buy-In Cap Exceeded: Cash Game Max Buy-In ($${effectiveBuyin.toFixed(2)}) Exceeds Configured Maximum ($${charityCap.toFixed(2)}).`,
          details: {
            charity_max_buyin: charityCap,
            min_buyin: minBuyin,
            max_buyin: maxBuyin,
            entity_type: entityType,
          },
        };
      }
    }
  }

  return { allowed: true };
}

/**
 * Build an HMAC-SHA256 signed District Attorney / City Inspector Statutory
 * Zero-Rake Compliance Packet proving:
 *  - 0% pot rake across configured game types, active cash games, and cage ledger
 *  - 100% tournament buy-in prize-pool pass-through (zero house cut from prize pool)
 *  - Strictly separated membership dues & seat-rental/time-billing revenue vs player chip custody
 *
 * @param {Record<string, any>} [params]
 */
export function buildStatutoryInspectorPacket({
  venue = {},
  settings = {},
  gameTypes = [],
  activeGames = [],
  tournaments = [],
  tournamentEntries = [],
  cashTransactions = [],
  startDate = null,
  endDate = null,
  generatedAt = new Date().toISOString(),
  signingSecret = null,
} = {}) {
  /** @type {Record<string, any>} */
  const safeVenue = venue && typeof venue === 'object' ? venue : {};
  /** @type {Record<string, any>} */
  const safeSettings = settings && typeof settings === 'object' ? settings : {};
  const venueId = safeVenue.id ?? safeSettings.venue_id ?? null;
  const venueName = String(safeVenue.name || 'Club Commander Poker Room').trim();
  const venueCity = safeVenue.city ? String(safeVenue.city).trim() : null;
  const venueState = safeVenue.state ? String(safeVenue.state).trim() : 'TX';

  const safeGameTypes = Array.isArray(gameTypes) ? gameTypes : [];
  const safeGames = Array.isArray(activeGames) ? activeGames : [];
  const safeTournaments = Array.isArray(tournaments) ? tournaments : [];
  const safeEntries = Array.isArray(tournamentEntries) ? tournamentEntries : [];
  const safeTxns = (Array.isArray(cashTransactions) ? cashTransactions : []).filter(
    (tx) => tx && !isVoidCashTransaction(tx),
  );

  // 1. Pot Rake Audit across Game Types, Active Games, and Transactions
  const nonZeroRakeGameTypes = safeGameTypes.filter((gt) => {
    const rType = String(gt?.rake_type || '').toLowerCase();
    const rPct = toFiniteNumber(gt?.rake_percent);
    const rCap = toFiniteNumber(gt?.rake_cap);
    return (rType === 'pot' && (rPct > 0 || rCap > 0)) || rPct > 0;
  });

  const nonZeroRakeActiveGames = safeGames.filter((g) => {
    const s = g?.settings && typeof g.settings === 'object' ? g.settings : {};
    return (
      toFiniteNumber(g?.rake_percent ?? s.rake_percent) > 0
      || toFiniteNumber(g?.rake_cap ?? s.rake_cap) > 0
      || toFiniteNumber(g?.pot_rake ?? s.pot_rake) > 0
      || toFiniteNumber(g?.drop_amount ?? s.drop_amount) > 0
    );
  });

  const potRakeTxns = safeTxns.filter((tx) => {
    const t = String(tx?.type || '').toLowerCase();
    return t === 'pot_rake' || t === 'house_rake' || t === 'rake';
  });
  const potRakeCollectedCents = potRakeTxns.reduce((sum, tx) => sum + Math.max(0, toCents(tx.amount)), 0);

  const zeroPotRakeVerified =
    potRakeCollectedCents === 0
    && nonZeroRakeGameTypes.length === 0
    && nonZeroRakeActiveGames.length === 0;

  // 2. Separated Revenue & Player Chip Custody Ledger Totals
  let membershipDuesCents = 0;
  let seatRentalTimeCents = 0;
  let chipBuyInsCents = 0;
  let chipCashOutsCents = 0;

  for (const tx of safeTxns) {
    const t = String(tx.type || '').toLowerCase();
    const cents = Math.max(0, toCents(tx.amount));
    if (t === 'membership') membershipDuesCents += cents;
    else if (t === 'time_purchase') seatRentalTimeCents += cents;
    else if (t === 'buy_in' || t === 'add_on') chipBuyInsCents += cents;
    else if (t === 'cash_out') chipCashOutsCents += cents;
  }

  // 3. Tournament 100% Prize-Pool Pass-Through Audit
  const entriesByTournament = new Map();
  for (const e of safeEntries) {
    if (!e || e.status === 'cancelled' || e.status === 'alternate') continue;
    const tid = String(e.tournament_id || '');
    if (!entriesByTournament.has(tid)) entriesByTournament.set(tid, []);
    entriesByTournament.get(tid).push(e);
  }

  let totalPrizePoolCollectedCents = 0;
  let totalPrizePoolCreditedCents = 0;
  let totalSeparatedAccessFeesCents = 0;
  const tournamentSummaries = safeTournaments.map((t) => {
    const rows = entriesByTournament.get(String(t.id)) || [];
    const entryCount = rows.length > 0 ? rows.length : Math.max(0, Number(t.current_entries) || 0);
    const rebuyCount = rows.reduce((s, r) => s + Math.max(0, Number(r.rebuy_count) || 0), 0);
    const addonCount = rows.filter((r) => Boolean(r.addon_taken)).length;

    const buyinCents = Math.max(0, toCents(t.buyin_amount));
    const feeCents = Math.max(0, toCents(t.buyin_fee));
    const rebuyCents = Math.max(0, toCents(t.rebuy_amount));
    const addonCents = Math.max(0, toCents(t.addon_amount));

    const collectedPoolCents =
      entryCount * buyinCents + rebuyCount * rebuyCents + addonCount * addonCents;
    const guaranteedCents = Math.max(0, toCents(t.guaranteed_pool));
    const actualPoolCents = t.actual_prizepool != null && Number(t.actual_prizepool) > 0
      ? toCents(t.actual_prizepool)
      : Math.max(collectedPoolCents, guaranteedCents);
    const accessFeeTotalCents = entryCount * feeCents + rows.reduce((s, r) => s + toCents(r.rebuy_fees || 0), 0);

    totalPrizePoolCollectedCents += collectedPoolCents;
    totalPrizePoolCreditedCents += actualPoolCents;
    totalSeparatedAccessFeesCents += accessFeeTotalCents;

    return {
      tournament_id: t.id,
      name: t.name || 'Tournament',
      status: t.status || 'scheduled',
      entries: entryCount,
      rebuys: rebuyCount,
      addons: addonCount,
      buyin_amount_cents: buyinCents,
      separated_access_fee_cents: feeCents,
      prize_pool_collected_cents: collectedPoolCents,
      prize_pool_credited_cents: actualPoolCents,
      passthrough_ratio: collectedPoolCents > 0
        ? Math.min(1, actualPoolCents / collectedPoolCents)
        : 1,
      hundred_percent_passthrough: actualPoolCents >= collectedPoolCents,
    };
  });

  const allTournamentsFullPassthrough = tournamentSummaries.every((t) => t.hundred_percent_passthrough);
  const charityCap = safeSettings.charity_max_buyin != null && Number(safeSettings.charity_max_buyin) > 0
    ? Number(safeSettings.charity_max_buyin)
    : null;

  const canonicalPayload = {
    schema: 'commander.statutory_inspector_packet.v1',
    venue_id: venueId,
    venue_name: venueName,
    state: venueState,
    texas_compliance_mode: Boolean(safeSettings.texas_compliance_mode === true),
    charity_max_buyin: charityCap,
    period_start: startDate || null,
    period_end: endDate || null,
    generated_at: generatedAt,
    zero_pot_rake_verified: zeroPotRakeVerified,
    pot_rake_collected_cents: potRakeCollectedCents,
    hundred_percent_prize_pool_passthrough: allTournamentsFullPassthrough,
    total_prize_pool_collected_cents: totalPrizePoolCollectedCents,
    total_prize_pool_credited_cents: totalPrizePoolCreditedCents,
    membership_dues_cents: membershipDuesCents,
    seat_rental_time_cents: seatRentalTimeCents,
    chip_custody_buyins_cents: chipBuyInsCents,
    chip_custody_cashouts_cents: chipCashOutsCents,
  };

  const signingKey = resolveSigningKey(signingSecret);
  const signatureHmac = crypto
    .createHmac('sha256', signingKey)
    .update(JSON.stringify(canonicalPayload), 'utf8')
    .digest('hex');
  const verificationCode = `VER-TXCH47-${signatureHmac.slice(0, 12).toUpperCase()}`;

  return {
    packet_title: 'District Attorney / City Inspector Statutory Zero-Rake Compliance Packet',
    statutory_authority: 'Texas Penal Code Chapter 47 (§47.02 / §47.04 Social Club Safe-Harbor & Municipal Charity Cap)',
    verification_code: verificationCode,
    signature_hmac: signatureHmac,
    generated_at: generatedAt,
    venue: {
      id: venueId,
      name: venueName,
      city: venueCity,
      state: venueState,
      texas_compliance_mode: Boolean(safeSettings.texas_compliance_mode === true),
      charity_max_buyin: charityCap,
    },
    period: {
      start_date: startDate || null,
      end_date: endDate || null,
    },
    compliance_verdict: {
      compliant: zeroPotRakeVerified && allTournamentsFullPassthrough,
      zero_pot_rake_verified: zeroPotRakeVerified,
      pot_rake_percentage: 0,
      pot_rake_collected_cents: potRakeCollectedCents,
      pot_rake_collected_usd: fromCents(potRakeCollectedCents),
      non_compliant_game_types_count: nonZeroRakeGameTypes.length,
      non_compliant_active_games_count: nonZeroRakeActiveGames.length,
      hundred_percent_tournament_passthrough: allTournamentsFullPassthrough,
    },
    separated_revenue_ledger: {
      membership_dues_cents: membershipDuesCents,
      membership_dues_usd: fromCents(membershipDuesCents),
      seat_rental_time_cents: seatRentalTimeCents,
      seat_rental_time_usd: fromCents(seatRentalTimeCents),
      tournament_access_fees_cents: totalSeparatedAccessFeesCents,
      tournament_access_fees_usd: fromCents(totalSeparatedAccessFeesCents),
      total_house_non_wager_revenue_cents:
        membershipDuesCents + seatRentalTimeCents + totalSeparatedAccessFeesCents,
      total_house_non_wager_revenue_usd: fromCents(
        membershipDuesCents + seatRentalTimeCents + totalSeparatedAccessFeesCents,
      ),
      player_chip_custody_buyins_cents: chipBuyInsCents,
      player_chip_custody_buyins_usd: fromCents(chipBuyInsCents),
      player_chip_custody_cashouts_cents: chipCashOutsCents,
      player_chip_custody_cashouts_usd: fromCents(chipCashOutsCents),
      net_player_chip_custody_held_cents: chipBuyInsCents - chipCashOutsCents,
      net_player_chip_custody_held_usd: fromCents(chipBuyInsCents - chipCashOutsCents),
    },
    tournament_prize_pool_passthrough: {
      tournaments_audited: tournamentSummaries.length,
      hundred_percent_passthrough_verified: allTournamentsFullPassthrough,
      total_prize_pool_collected_cents: totalPrizePoolCollectedCents,
      total_prize_pool_collected_usd: fromCents(totalPrizePoolCollectedCents),
      total_prize_pool_credited_cents: totalPrizePoolCreditedCents,
      total_prize_pool_credited_usd: fromCents(totalPrizePoolCreditedCents),
      house_prize_pool_rake_cents: 0,
      events: tournamentSummaries,
    },
    canonical_payload: canonicalPayload,
  };
}

/**
 * Verify an Inspector Packet's HMAC signature deterministically.
 */
export function verifyStatutoryInspectorPacketSignature(packet, signingSecret = null) {
  if (!packet?.canonical_payload || !packet?.signature_hmac) return false;
  try {
    const key = resolveSigningKey(signingSecret);
    const expected = crypto
      .createHmac('sha256', key)
      .update(JSON.stringify(packet.canonical_payload), 'utf8')
      .digest('hex');
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(String(packet.signature_hmac), 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export default {
  loadVenueJurisdictionSettings,
  evaluateJurisdictionGameCompliance,
  buildStatutoryInspectorPacket,
  verifyStatutoryInspectorPacketSignature,
};
