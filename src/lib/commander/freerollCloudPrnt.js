/**
 * Freeroll Podium Star CloudPRNT & Print Station Slip Helper
 *
 * Enqueues 80mm thermal seat & chip slips directly into `commander_print_jobs`
 * using Commander's unified Print Queue schema so both:
 *  - Star Micronics CloudPRNT LAN/Wi-Fi printers (`/api/commander/print-jobs/cloudprnt`)
 *  - Floor Print Stations (`/commander/print-station`)
 * claim and print crisp podium seat/stack slips with zero browser popup dialogs.
 */
import crypto from 'node:crypto';
import { normalizeFreerollSettings } from './freerollTemplates';

function toPositiveIntOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function toNonNegativeInt(value, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback;
}

export function buildFreerollVerificationCode({ freerollId, qualificationId, timestamp }) {
  const seed = `${freerollId || 'fr'}:${qualificationId || 'qual'}:${timestamp || ''}`;
  const hex = crypto.createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 8).toUpperCase();
  return `FR-${hex}`;
}

/**
 * Pure builder for a Freeroll Podium Seat & Chip Slip payload.
 */
export function buildFreerollPodiumSlipPayload({
  freeroll = {},
  qualification = {},
  venueName = '',
  tableNumber,
  seatNumber,
  totalChips,
  baseChips,
  bonusChips,
  addonChips,
  addonFee,
  staffId = null,
  staffName = '',
  timestamp = null,
} = {}) {
  const settings = normalizeFreerollSettings(freeroll?.settings);
  const resolvedTable = toPositiveIntOrNull(
    tableNumber !== undefined ? tableNumber : qualification?.seat_draw_table
  );
  const resolvedSeat = toPositiveIntOrNull(
    seatNumber !== undefined ? seatNumber : qualification?.seat_draw_seat
  );

  const seatBanner =
    resolvedTable && resolvedSeat
      ? `TABLE ${resolvedTable} · SEAT ${resolvedSeat}`
      : resolvedTable
        ? `TABLE ${resolvedTable}`
        : null;

  const defaultStack = Math.max(0, Number(settings.stack_config?.base_chips) || 15000);
  const resolvedBase =
    baseChips !== undefined && baseChips !== null && baseChips !== ''
      ? toNonNegativeInt(baseChips, defaultStack)
      : toNonNegativeInt(
          qualification?.bagged_chips || qualification?.starting_chips || defaultStack,
          defaultStack
        );

  const configuredAddonChips = Math.max(0, Number(settings.bonus_chips?.dealer_addon_chips) || 0);
  const configuredAddonFee = Math.max(0, Number(settings.bonus_chips?.dealer_addon_fee) || 0);
  const hasAddonPaid = Boolean(qualification?.dealer_addon_paid);

  const resolvedAddonChips =
    addonChips !== undefined && addonChips !== null && addonChips !== ''
      ? toNonNegativeInt(addonChips, 0)
      : hasAddonPaid
        ? configuredAddonChips
        : 0;

  const resolvedAddonFee =
    addonFee !== undefined && addonFee !== null && addonFee !== ''
      ? Math.max(0, Math.round((Number(addonFee) || 0) * 100) / 100)
      : hasAddonPaid
        ? Math.max(0, Math.round((Number(qualification?.dealer_addon_amount ?? configuredAddonFee) || 0) * 100) / 100)
        : 0;

  const rawQualBonus = toNonNegativeInt(qualification?.bonus_chips, 0);
  const resolvedBonus =
    bonusChips !== undefined && bonusChips !== null && bonusChips !== ''
      ? toNonNegativeInt(bonusChips, 0)
      : addonChips === undefined && hasAddonPaid && rawQualBonus >= resolvedAddonChips
        ? rawQualBonus - resolvedAddonChips
        : rawQualBonus;

  const computedTotal = resolvedBase + resolvedBonus + resolvedAddonChips;
  const resolvedTotal =
    totalChips !== undefined && totalChips !== null && totalChips !== ''
      ? toNonNegativeInt(totalChips, computedTotal)
      : computedTotal;

  const isoTimestamp = timestamp || new Date().toISOString();
  const verificationCode = buildFreerollVerificationCode({
    freerollId: freeroll?.id,
    qualificationId: qualification?.id,
    timestamp: isoTimestamp,
  });

  const cleanVenueName = String(venueName || freeroll?.venue_name || 'Club Commander').trim();
  const eventName = String(freeroll?.name || 'Club Promotional Free Roll').trim();
  const playerName = String(qualification?.player_name || 'Freeroll Qualifier').trim();
  const tierLabel = qualification?.tier_label ? String(qualification.tier_label).trim() : null;

  const lines = [];
  if (seatBanner) {
    lines.push({ label: 'Seat Assignment', value: seatBanner });
  }
  if (tierLabel) {
    lines.push({ label: 'Qualifier Tier', value: tierLabel });
  }
  lines.push({ label: 'Starting Chips', value: resolvedBase.toLocaleString('en-US') });
  if (resolvedBonus > 0) {
    lines.push({ label: 'Bonus Chips', value: `+${resolvedBonus.toLocaleString('en-US')}` });
  }
  if (resolvedAddonChips > 0) {
    const addonLabel = resolvedAddonFee > 0 ? `Dealer Add-On ($${resolvedAddonFee})` : 'Dealer Add-On';
    lines.push({ label: addonLabel, value: `+${resolvedAddonChips.toLocaleString('en-US')}` });
  }
  lines.push({ label: 'Total Stack', value: resolvedTotal.toLocaleString('en-US') });
  lines.push({ label: 'Verify Code', value: verificationCode });

  const receipt = {
    receipt_kind: 'freeroll_podium_slip',
    header: cleanVenueName.toUpperCase(),
    venue_name: cleanVenueName,
    venueName: cleanVenueName,
    title: seatBanner ? `FREEROLL SEAT SLIP — ${seatBanner}` : 'FREEROLL PODIUM CHIP SLIP',
    receipt_label: seatBanner || 'FREEROLL SEAT & CHIP SLIP',
    tournament_name: eventName,
    event_name: eventName,
    player_name: playerName,
    player_id: qualification?.player_id || null,
    qualification_id: qualification?.id || null,
    seat_banner: seatBanner,
    table_number: resolvedTable,
    seat_number: resolvedSeat,
    chips: resolvedTotal,
    total_chips: resolvedTotal,
    base_chips: resolvedBase,
    bonus_chips: resolvedBonus,
    addon_chips: resolvedAddonChips,
    addon_fee: resolvedAddonFee,
    ...(resolvedAddonFee > 0 ? { amount: resolvedAddonFee } : {}),
    tier_label: tierLabel,
    verification_code: verificationCode,
    transaction_number: verificationCode,
    ...(staffName ? { employee_name: String(staffName).trim() } : {}),
    timestamp: isoTimestamp,
    copy_label: seatBanner ? `${seatBanner} · PODIUM SEAT SLIP` : 'FREEROLL PODIUM SLIP',
    lines,
  };

  const jobRow = {
    venue_id: Number(freeroll?.venue_id) || 0,
    tournament_id: settings.linked_tournament_id || null,
    job_type: 'custom',
    status: 'queued',
    title: seatBanner
      ? `Freeroll Slip: ${playerName} (${seatBanner})`
      : `Freeroll Slip: ${playerName}`,
    payload: {
      receipts: [receipt],
      freeroll_id: freeroll?.id || null,
      qualification_id: qualification?.id || null,
      seat_banner: seatBanner,
      verification_code: verificationCode,
    },
    receipt_count: 1,
    source: 'freeroll_podium',
    table_number: resolvedTable,
    created_by: staffId || null,
  };

  return { receipt, jobRow };
}

/**
 * Inserts a Star CloudPRNT / Print Station seat & chip slip into `commander_print_jobs`.
 * Best-effort safe by default (returns inserted row or null on DB error).
 */
export async function enqueueFreerollCloudPrntSlip(
  supabase,
  {
    freeroll,
    qualification,
    venueName = '',
    tableNumber,
    seatNumber,
    totalChips,
    baseChips,
    bonusChips,
    addonChips,
    addonFee,
    staffId = null,
    staffName = '',
    timestamp = null,
  } = {}
) {
  try {
    if (!supabase || !freeroll?.venue_id) return null;
    const { jobRow } = buildFreerollPodiumSlipPayload({
      freeroll,
      qualification,
      venueName,
      tableNumber,
      seatNumber,
      totalChips,
      baseChips,
      bonusChips,
      addonChips,
      addonFee,
      staffId,
      staffName,
      timestamp,
    });

    const { data, error } = await supabase
      .from('commander_print_jobs')
      .insert(jobRow)
      .select()
      .maybeSingle();

    if (error) {
      console.warn('[freerollCloudPrnt] commander_print_jobs insert failed:', error.message || error);
      return null;
    }

    return data || { ...jobRow };
  } catch (err) {
    console.warn('[freerollCloudPrnt] enqueue exception:', err?.message || err);
    return null;
  }
}
