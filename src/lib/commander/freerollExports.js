/**
 * Club Commander Free Rolls Export Utilities
 *
 * 1. Printable Podium Check-In & Chip Distribution Worksheet (`openPrintableChipWorksheet` / `buildChipWorksheetHtml`)
 * 2. 1-Click Branded 1080x1350 Social Media / Lobby Poster Flyer Canvas PNG Exporter
 *    (`downloadBrandedFreerollFlyer` / `buildFlyerSpec`)
 *
 * Strictly #SMARTERDESIGN palette (cobalt, navy, ice, white, slate, red only).
 * Zero em-dashes, zero native alert/confirm, zero .toISOString().slice().
 */
import {
  FREEROLL_QUALIFICATION_TYPES,
  GAME_VARIANTS,
  TOURNAMENT_FORMATS,
  computePayoutBreakdown,
  normalizeFreerollSettings,
} from './freerollTemplates';
import { playerStackSummary } from './freerollRoster';
import {
  calculateDealerStaffingForecast,
  buildOfficialHouseRulesSpec,
  computeProgressivePool,
} from './freerollOperations';
import { qrSymbol } from './qrSymbol';

export function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMoney(val) {
  const n = Math.max(0, Number(val) || 0);
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

function formatChips(val) {
  const n = Math.max(0, Number(val) || 0);
  return Math.round(n).toLocaleString('en-US');
}

function formatEventDateParts(isoValue) {
  if (!isoValue) {
    return { dateLabel: 'Date To Be Announced', timeLabel: 'Time TBA', fullLabel: 'Date To Be Announced' };
  }
  const parsed = new Date(isoValue);
  if (Number.isNaN(parsed.getTime())) {
    return { dateLabel: String(isoValue), timeLabel: '', fullLabel: String(isoValue) };
  }
  const dateLabel = parsed.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const timeLabel = parsed.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
  return {
    dateLabel,
    timeLabel,
    fullLabel: `${dateLabel} At ${timeLabel}`,
  };
}

function qualificationTypeMeta(qType) {
  return (
    FREEROLL_QUALIFICATION_TYPES.find((t) => t.value === qType) || {
      value: qType || 'cash_hours',
      label: 'Cash Game Hours',
      shortLabel: 'Cash Hours',
      unit: 'hrs',
    }
  );
}

function gameVariantLabel(val) {
  return GAME_VARIANTS.find((g) => g.value === val)?.label || "No-Limit Hold'em (NLHE)";
}

function tournamentFormatLabel(val) {
  return TOURNAMENT_FORMATS.find((f) => f.value === val)?.label || 'Freezeout (Single Entry)';
}

function buildQualificationSummaryLine(freeroll, settings) {
  const qType = freeroll?.qualification_type || 'cash_hours';
  const threshold = Number(freeroll?.qualification_threshold) || 0;
  const ptsThreshold = Number(settings?.points_threshold) || threshold;
  const topN = Number(settings?.top_n_cutoff) || 0;

  if (qType === 'open') return 'Open Entry For All Active Club Members';
  if (qType === 'cash_hours') {
    return threshold > 0 ? `Log ${threshold}+ Live Cash Game Hours` : 'Qualify Through Live Cash Game Hours';
  }
  if (qType === 'tournament_points') {
    if (topN > 0 && ptsThreshold > 0) return `Top ${topN} Players With ${ptsThreshold}+ Points`;
    if (topN > 0) return `Top ${topN} Leaderboard Point Earners`;
    return ptsThreshold > 0 ? `Earn ${ptsThreshold}+ Leaderboard Points` : 'Qualify Via Club Points Leaderboard';
  }
  if (qType === 'hybrid') {
    const connector = settings?.hybrid_logic === 'and' ? 'And' : 'Or';
    return `${threshold} Cash Hours ${connector} ${ptsThreshold} Points`;
  }
  if (qType === 'high_hand') {
    const needed = Math.max(1, threshold || 1);
    return `${needed}+ Qualifying High Hand ${needed === 1 ? 'Hit' : 'Hits'}`;
  }
  if (qType === 'vip_tier') return 'Exclusive VIP & Loyalty Tier Invitational';
  if (qType === 'new_player') {
    const days = Number(settings?.new_player_window_days) || 30;
    return `New Members Within ${days} Days`;
  }
  return freeroll?.qualification_rules_text
    ? String(freeroll.qualification_rules_text).slice(0, 120)
    : 'Custom House Qualification Rules';
}

function slugifyFilename(text) {
  const cleaned = String(text || 'freeroll-flyer')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return `${cleaned || 'freeroll-flyer'}-flyer.png`;
}

/**
 * Builds an XSS-escaped printable HTML document for podium check-in and chip distribution.
 * Pure function safe for Node unit tests and browser print windows.
 */
export function buildChipWorksheetHtml(freeroll = {}, rows = [], venueName = '') {
  const safeFreeroll = freeroll && typeof freeroll === 'object' ? freeroll : {};
  const settings = normalizeFreerollSettings(safeFreeroll.settings);
  const rawRows = Array.isArray(rows) ? rows : [];
  const clubTitle = String(venueName || safeFreeroll.venue_name || 'Poker Room').trim() || 'Poker Room';
  const eventName = String(safeFreeroll.name || 'Club Free Roll').trim() || 'Club Free Roll';
  const { fullLabel: scheduledLabel } = formatEventDateParts(safeFreeroll.scheduled_date);
  const qMeta = qualificationTypeMeta(safeFreeroll.qualification_type);
  const qualSummary = buildQualificationSummaryLine(safeFreeroll, settings);
  const tc = settings.tournament_config || {};
  const bc = settings.bonus_chips || {};
  const sponsor = settings.sponsor || {};

  const sortedRows = [...rawRows].sort((a, b) =>
    String(a?.player_name || '').localeCompare(String(b?.player_name || ''), undefined, { sensitivity: 'base' })
  );

  const qualifiedList = sortedRows.filter((r) => r?.is_qualified && !r?.is_alternate);
  const confirmedCount = qualifiedList.filter((r) => r?.rsvp_status === 'confirmed').length;
  const declinedCount = qualifiedList.filter((r) => r?.rsvp_status === 'declined').length;
  const staffing = calculateDealerStaffingForecast({
    qualifiedCount: qualifiedList.length,
    confirmedRsvpCount: confirmedCount,
    declinedRsvpCount: declinedCount,
    seatsPerTable: settings.rsvp?.seats_per_table || 9,
  });

  const dealerAddonChips = bc.dealer_addon_enabled ? Math.max(0, Number(bc.dealer_addon_chips) || 0) : 0;
  const dealerAddonFee = bc.dealer_addon_enabled ? Math.max(0, Number(bc.dealer_addon_fee) || 0) : 0;

  let grandBaseChips = 0;
  let grandEarlyBirdChips = 0;
  let grandAddonFees = 0;
  let grandTotalChips = 0;

  const tableRowsHtml = sortedRows
    .map((row, idx) => {
      const stack = playerStackSummary(safeFreeroll, row || {});
      const baseChips = Math.max(0, Number(stack.startingChips) || 0);
      const earlyBirdChips = row?.early_bird_awarded
        ? Math.max(0, Number(bc.early_bird_chips) || Number(stack.bonusChips) || 0)
        : Math.max(0, Number(stack.bonusChips) || 0);
      const addonPaid = Boolean(row?.dealer_addon_paid);
      const addonFeeVal = addonPaid ? Math.max(0, Number(row?.dealer_addon_amount) || dealerAddonFee) : 0;
      const addonChipsVal = addonPaid ? dealerAddonChips : 0;
      const totalStack = baseChips + earlyBirdChips + addonChipsVal;

      grandBaseChips += baseChips;
      grandEarlyBirdChips += earlyBirdChips;
      grandAddonFees += addonFeeVal;
      grandTotalChips += totalStack;

      const seatDraw =
        row?.seat_draw_table && row?.seat_draw_seat
          ? `T${row.seat_draw_table}-S${row.seat_draw_seat}`
          : row?.is_alternate
            ? 'ALT'
            : '-';

      const tierDisplay = row?.is_alternate ? `Alternate (${stack.tierLabel})` : stack.tierLabel;
      const addonCell = bc.dealer_addon_enabled
        ? addonPaid
          ? `${formatMoney(addonFeeVal)} Paid`
          : `[ ] ${formatMoney(dealerAddonFee)}`
        : 'N/A';

      return `<tr>
        <td class="num">${idx + 1}</td>
        <td class="name">${escapeHtml(row?.player_name || 'Unknown Player')}</td>
        <td>${escapeHtml(tierDisplay)}</td>
        <td class="center mono">${escapeHtml(seatDraw)}</td>
        <td class="num mono">${escapeHtml(formatChips(baseChips))}</td>
        <td class="num mono">${earlyBirdChips > 0 ? `+${escapeHtml(formatChips(earlyBirdChips))}` : '-'}</td>
        <td class="center">${escapeHtml(addonCell)}</td>
        <td class="num mono bold">${escapeHtml(formatChips(totalStack))}</td>
        <td class="sig"></td>
      </tr>`;
    })
    .join('\n');

  const payouts = computePayoutBreakdown(Number(safeFreeroll.prize_pool) || 0, settings.payout_config);
  const payoutPreview = payouts
    .slice(0, 6)
    .map((p) => `#${p.place}: ${formatMoney(p.amount)} (${p.percent}%)`)
    .join(' | ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(eventName)} - Podium Check-In Worksheet</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
      color: #0D192E;
      background: #FFFFFF;
      margin: 0;
      padding: 20px 24px;
      font-size: 12px;
      line-height: 1.4;
    }
    .header {
      border-bottom: 3px solid #1054AE;
      padding-bottom: 12px;
      margin-bottom: 14px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
    }
    .club {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 1.5px;
      text-transform: uppercase;
      color: #1054AE;
      margin: 0 0 2px;
    }
    h1 {
      font-size: 20px;
      font-weight: 800;
      margin: 0 0 4px;
      color: #0D192E;
    }
    .subtitle {
      font-size: 12px;
      color: #445E77;
      margin: 0;
    }
    .prize-box {
      background: #F2F7FF;
      border: 2px solid #1054AE;
      border-radius: 8px;
      padding: 8px 14px;
      text-align: right;
      min-width: 170px;
    }
    .prize-label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 1px;
      color: #1054AE;
    }
    .prize-amount {
      font-size: 22px;
      font-weight: 900;
      color: #0D192E;
    }
    .summary-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 8px;
      margin-bottom: 12px;
    }
    .stat-card {
      border: 1px solid #BDD0E2;
      background: #F2F7FF;
      border-radius: 6px;
      padding: 8px 10px;
    }
    .stat-label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      color: #445E77;
    }
    .stat-value {
      font-size: 15px;
      font-weight: 800;
      color: #0D192E;
      margin-top: 2px;
    }
    .rules-box {
      border: 1px solid #BDD0E2;
      border-radius: 6px;
      padding: 8px 12px;
      margin-bottom: 14px;
      font-size: 11px;
      color: #132240;
    }
    .rules-box strong { color: #0D192E; }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 14px;
    }
    th {
      background: #0D192E;
      color: #FFFFFF;
      font-size: 11px;
      font-weight: 700;
      text-align: left;
      padding: 7px 6px;
      border: 1px solid #0D192E;
      text-transform: uppercase;
      letter-spacing: 0.4px;
    }
    td {
      padding: 7px 6px;
      border: 1px solid #BDD0E2;
      vertical-align: middle;
    }
    tbody tr:nth-child(even) { background: #F2F7FF; }
    .num { text-align: right; }
    .center { text-align: center; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .bold { font-weight: 800; }
    .name { font-weight: 700; color: #0D192E; }
    .sig { min-width: 130px; }
    tfoot td {
      background: #F2F7FF;
      font-weight: 800;
      border-top: 2px solid #1054AE;
    }
    .footer {
      display: flex;
      justify-content: space-between;
      font-size: 10px;
      color: #445E77;
      border-top: 1px solid #BDD0E2;
      padding-top: 8px;
    }
    @media print {
      body { padding: 8px; }
      @page { margin: 0.45in; size: landscape; }
    }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <p class="club">${escapeHtml(clubTitle)} - Podium Check-In &amp; Chip Distribution Worksheet</p>
      <h1>${escapeHtml(eventName)}</h1>
      <p class="subtitle">
        ${escapeHtml(scheduledLabel)} | ${escapeHtml(qMeta.label)}: ${escapeHtml(qualSummary)}
        ${sponsor.enabled && sponsor.name ? ` | Presented By ${escapeHtml(sponsor.name)}` : ''}
      </p>
    </div>
    <div class="prize-box">
      <div class="prize-label">Prize Pool Guarantee</div>
      <div class="prize-amount">${escapeHtml(formatMoney(safeFreeroll.prize_pool))}</div>
    </div>
  </div>

  <div class="summary-grid">
    <div class="stat-card">
      <div class="stat-label">Roster / Qualified</div>
      <div class="stat-value">${sortedRows.length} Listed / ${qualifiedList.length} Qualified</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Staffing Forecast</div>
      <div class="stat-value">${staffing.tablesNeeded} Tables / ${staffing.dealersRecommended} Dealers</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Total Chips In Play</div>
      <div class="stat-value">${escapeHtml(formatChips(grandTotalChips))}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Dealer Add-On Collected</div>
      <div class="stat-value">${bc.dealer_addon_enabled ? escapeHtml(formatMoney(grandAddonFees)) : 'Not Enabled'}</div>
    </div>
  </div>

  <div class="rules-box">
    <div>
      <strong>Format:</strong> ${escapeHtml(gameVariantLabel(tc.game_variant))} | ${escapeHtml(tournamentFormatLabel(tc.format))}
      | ${escapeHtml(String(tc.blind_level_minutes || 15))} Min Levels | Blinds ${escapeHtml(tc.starting_blinds || '100/200')}${tc.big_blind_ante ? ' (BBA)' : ''}
      ${bc.early_bird_enabled ? ` | Early Bird: +${escapeHtml(formatChips(bc.early_bird_chips))} Chips (${escapeHtml(String(bc.early_bird_minutes_before || 15))} Min Prior)` : ''}
      ${bc.dealer_addon_enabled ? ` | Dealer Add-On: ${escapeHtml(formatMoney(dealerAddonFee))} For +${escapeHtml(formatChips(dealerAddonChips))} Chips` : ''}
    </div>
    ${payoutPreview ? `<div style="margin-top:4px;"><strong>Payout Guide:</strong> ${escapeHtml(payoutPreview)}</div>` : ''}
    ${safeFreeroll.qualification_rules_text ? `<div style="margin-top:4px;"><strong>House Rules:</strong> ${escapeHtml(safeFreeroll.qualification_rules_text)}</div>` : ''}
  </div>

  <table>
    <thead>
      <tr>
        <th class="num">#</th>
        <th>Player Name</th>
        <th>Tier</th>
        <th class="center">Seat Draw</th>
        <th class="num">Base Chips</th>
        <th class="num">Early Bird</th>
        <th class="center">Dealer Add-On ($)</th>
        <th class="num">Total Stack</th>
        <th>Check-In Signature</th>
      </tr>
    </thead>
    <tbody>
      ${tableRowsHtml || '<tr><td colspan="9" class="center">No Players On Roster Yet.</td></tr>'}
    </tbody>
    <tfoot>
      <tr>
        <td colspan="4">Totals (${sortedRows.length} Players)</td>
        <td class="num mono">${escapeHtml(formatChips(grandBaseChips))}</td>
        <td class="num mono">${escapeHtml(formatChips(grandEarlyBirdChips))}</td>
        <td class="center">${bc.dealer_addon_enabled ? escapeHtml(formatMoney(grandAddonFees)) : '-'}</td>
        <td class="num mono">${escapeHtml(formatChips(grandTotalChips))}</td>
        <td>Floor Supervisor: _________________</td>
      </tr>
    </tfoot>
  </table>

  <div class="footer">
    <span>Powered By Smarter.Poker Club Commander</span>
    <span>Printed: ${escapeHtml(new Date().toLocaleString('en-US'))}</span>
  </div>
</body>
</html>`;
}

/**
 * Opens a formatted print window for the Podium Check-In & Chip Distribution Worksheet.
 */
export function openPrintableChipWorksheet(freeroll, rows = [], venueName = '') {
  const html = buildChipWorksheetHtml(freeroll, rows, venueName);
  if (typeof window === 'undefined' || typeof window.open !== 'function') {
    return { opened: false, html };
  }
  const win = window.open('', '_blank', 'width=960,height=720');
  if (!win) {
    return { opened: false, html };
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
  if (typeof win.focus === 'function') win.focus();
  if (typeof win.print === 'function') {
    setTimeout(() => {
      try {
        win.print();
      } catch {
        // Ignore print cancellation errors
      }
    }, 150);
  }
  return { opened: true, html };
}

/**
 * Pure helper building structured poster flyer data (1080x1350) so both Canvas rendering
 * and Node unit tests share a single source of truth.
 */
export function buildFlyerSpec(freeroll = {}, venueName = '') {
  const safeFreeroll = freeroll && typeof freeroll === 'object' ? freeroll : {};
  const settings = normalizeFreerollSettings(safeFreeroll.settings);
  const sc = settings.stack_config || {};
  const bc = settings.bonus_chips || {};
  const tc = settings.tournament_config || {};
  const sponsor = settings.sponsor || {};
  const qMeta = qualificationTypeMeta(safeFreeroll.qualification_type);
  const { dateLabel, timeLabel, fullLabel } = formatEventDateParts(safeFreeroll.scheduled_date);

  const prizePool = Math.max(0, Number(safeFreeroll.prize_pool) || 0);
  const prizeCallout = prizePool > 0 ? `${formatMoney(prizePool)} GTD` : 'FREE ENTRY';
  const prizeSubtext =
    String(safeFreeroll.prize_description || '').trim() ||
    (prizePool > 0 ? `${formatMoney(prizePool)} Guaranteed Prize Pool` : 'Club Member Promotional Free Roll');

  const stackTiers = [];
  if (sc.mode === 'tiered' && Array.isArray(sc.tiers) && sc.tiers.length > 0) {
    sc.tiers.slice(0, 4).forEach((t) => {
      stackTiers.push({
        label: String(t.label || (t.max_rank ? `Top ${t.max_rank}` : `${t.min_value || 0}+ ${qMeta.unit}`)),
        chipsLabel: `${formatChips(t.chips || sc.base_chips)} Chips`,
      });
    });
  } else if (sc.mode === 'per_unit') {
    stackTiers.push({
      label: 'Base Starting Stack',
      chipsLabel: `${formatChips(sc.base_chips)} Chips`,
    });
    if (Number(sc.unit_bonus_chips) > 0) {
      stackTiers.push({
        label: `Volume Bonus (Per ${sc.unit_step || 1} ${qMeta.unit})`,
        chipsLabel: `+${formatChips(sc.unit_bonus_chips)} Chips`,
      });
    }
  } else {
    stackTiers.push({
      label: 'Starting Stack',
      chipsLabel: `${formatChips(sc.base_chips || 15000)} Chips`,
    });
  }

  const bonusChipsLines = [];
  if (bc.early_bird_enabled && Number(bc.early_bird_chips) > 0) {
    bonusChipsLines.push(
      `Early Bird Bonus: +${formatChips(bc.early_bird_chips)} Chips (${bc.early_bird_minutes_before || 15} Min Prior)`
    );
  }
  if (bc.dealer_addon_enabled && Number(bc.dealer_addon_chips) > 0) {
    bonusChipsLines.push(
      `Dealer Appreciation Add-On: ${formatMoney(bc.dealer_addon_fee)} For +${formatChips(bc.dealer_addon_chips)} Chips`
    );
  }
  if (bc.vip_bonus_enabled && Number(bc.vip_bonus_chips) > 0) {
    bonusChipsLines.push(`VIP Member Bonus: +${formatChips(bc.vip_bonus_chips)} Chips`);
  }
  if (Number(settings.off_peak_multiplier) > 1) {
    bonusChipsLines.push(
      `Off-Peak Multiplier: ${settings.off_peak_multiplier}x Hours${settings.off_peak_schedule ? ` (${settings.off_peak_schedule})` : ''}`
    );
  }

  const formatParts = [
    gameVariantLabel(tc.game_variant),
    tournamentFormatLabel(tc.format),
    `${tc.blind_level_minutes || 15} Min Levels`,
    `Blinds ${tc.starting_blinds || '100/200'}${tc.big_blind_ante ? ' BBA' : ''}`,
  ];

  const eventName = String(safeFreeroll.name || 'Club Free Roll').trim() || 'Club Free Roll';
  const clubHeader = String(venueName || safeFreeroll.venue_name || 'Club Commander Poker Room').trim().toUpperCase();

  return {
    width: 1080,
    height: 1350,
    clubHeader,
    badge: 'FREE ROLL',
    eventName,
    prizeCallout,
    prizeSubtext,
    dateLabel,
    timeLabel,
    fullDateLabel: fullLabel,
    qualificationTitle: qMeta.label,
    qualificationSummary: buildQualificationSummaryLine(safeFreeroll, settings),
    qualificationPeriod: String(safeFreeroll.qualification_period || 'weekly'),
    stackTiers,
    bonusChipsLines,
    formatLine: formatParts.join('  |  '),
    sponsor:
      sponsor.enabled && sponsor.name
        ? {
            enabled: true,
            name: String(sponsor.name).trim(),
            tagline: String(sponsor.tagline || '').trim(),
          }
        : { enabled: false, name: '', tagline: '' },
    footer: 'Powered By Smarter.Poker Club Commander',
    filename: slugifyFilename(eventName),
  };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawWrappedText(ctx, text, x, y, maxWidth, lineHeight, maxLines = 3) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  lines.forEach((line, idx) => {
    ctx.fillText(line, x, y + idx * lineHeight);
  });
  return y + lines.length * lineHeight;
}

/**
 * Renders a 1080x1350 branded cobalt-navy-silver HTML5 Canvas poster and downloads as PNG.
 */
export function downloadBrandedFreerollFlyer(freeroll, venueName = '') {
  const spec = buildFlyerSpec(freeroll, venueName);
  if (typeof document === 'undefined') {
    return { ok: false, filename: spec.filename, spec };
  }

  const canvas = document.createElement('canvas');
  canvas.width = spec.width;
  canvas.height = spec.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { ok: false, filename: spec.filename, spec };
  }

  const W = spec.width;
  const H = spec.height;

  // 1. Deep Navy Background + Cobalt Radial Glow (#SMARTERDESIGN)
  const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
  bgGrad.addColorStop(0, '#0D192E');
  bgGrad.addColorStop(0.5, '#132240');
  bgGrad.addColorStop(1, '#0D192E');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  const glow = ctx.createRadialGradient(W / 2, 340, 40, W / 2, 340, 560);
  glow.addColorStop(0, 'rgba(45, 83, 211, 0.42)');
  glow.addColorStop(0.55, 'rgba(16, 84, 174, 0.16)');
  glow.addColorStop(1, 'rgba(13, 25, 46, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Outer Frame Border
  ctx.strokeStyle = '#445E77';
  ctx.lineWidth = 4;
  drawRoundedRect(ctx, 28, 28, W - 56, H - 56, 28);
  ctx.stroke();

  // Top Cobalt Accent Bar
  const topBarGrad = ctx.createLinearGradient(56, 56, W - 56, 56);
  topBarGrad.addColorStop(0, '#0C55C0');
  topBarGrad.addColorStop(0.5, '#2D53D3');
  topBarGrad.addColorStop(1, '#1054AE');
  ctx.fillStyle = topBarGrad;
  drawRoundedRect(ctx, 56, 56, W - 112, 86, 18);
  ctx.fill();

  // Club Header
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 32px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(spec.clubHeader, W / 2, 99);

  // FREE ROLL Badge Pill
  drawRoundedRect(ctx, W / 2 - 150, 170, 300, 52, 26);
  ctx.fillStyle = '#1B3753';
  ctx.fill();
  ctx.strokeStyle = '#BDD0E2';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#F2F7FF';
  ctx.font = '900 24px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(spec.badge, W / 2, 197);

  // Event Name
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '900 54px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textBaseline = 'top';
  const afterTitleY = drawWrappedText(ctx, spec.eventName, W / 2, 246, W - 140, 62, 2);

  // Giant $GTD Callout Box
  const heroY = Math.max(368, afterTitleY + 18);
  const heroGrad = ctx.createLinearGradient(88, heroY, W - 88, heroY + 185);
  heroGrad.addColorStop(0, '#0C55C0');
  heroGrad.addColorStop(0.5, '#1565D0');
  heroGrad.addColorStop(1, '#1054AE');
  drawRoundedRect(ctx, 88, heroY, W - 176, 185, 24);
  ctx.fillStyle = heroGrad;
  ctx.fill();
  ctx.strokeStyle = '#BDD0E2';
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '900 94px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(spec.prizeCallout, W / 2, heroY + 78);

  ctx.fillStyle = '#F2F7FF';
  ctx.font = '700 24px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(spec.prizeSubtext.slice(0, 62), W / 2, heroY + 148);

  // Date & Time Pill
  const dateY = heroY + 212;
  drawRoundedRect(ctx, 130, dateY, W - 260, 62, 16);
  ctx.fillStyle = '#1B3753';
  ctx.fill();
  ctx.strokeStyle = '#445E77';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#F2F7FF';
  ctx.font = '800 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(spec.fullDateLabel, W / 2, dateY + 32);

  // Qualification Rules Card
  const qualY = dateY + 86;
  drawRoundedRect(ctx, 72, qualY, W - 144, 136, 20);
  ctx.fillStyle = '#0D192E';
  ctx.fill();
  ctx.strokeStyle = '#445E77';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#9FB3C8';
  ctx.font = '800 20px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(`HOW TO QUALIFY (${spec.qualificationTitle.toUpperCase()})`, W / 2, qualY + 34);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 30px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textBaseline = 'top';
  drawWrappedText(ctx, spec.qualificationSummary, W / 2, qualY + 60, W - 200, 36, 2);

  // Starting Stack Tiers & Bonus Chips Card
  const stackY = qualY + 160;
  const stackH = spec.sponsor.enabled ? 236 : 292;
  drawRoundedRect(ctx, 72, stackY, W - 144, stackH, 20);
  ctx.fillStyle = '#0D192E';
  ctx.fill();
  ctx.strokeStyle = '#445E77';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#9FB3C8';
  ctx.font = '800 20px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText('STARTING STACKS & BONUS CHIPS', W / 2, stackY + 34);

  const tiers = spec.stackTiers.slice(0, 3);
  const colW = (W - 204) / Math.max(1, tiers.length);
  tiers.forEach((tier, idx) => {
    const cx = 102 + colW * idx + colW / 2;
    drawRoundedRect(ctx, 102 + colW * idx + 8, stackY + 62, colW - 16, 92, 14);
    ctx.fillStyle = '#1B3753';
    ctx.fill();
    ctx.strokeStyle = '#1054AE';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#BDD0E2';
    ctx.font = '700 20px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(tier.label.slice(0, 22), cx, stackY + 90);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '900 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(tier.chipsLabel, cx, stackY + 128);
  });

  if (spec.bonusChipsLines.length > 0) {
    ctx.fillStyle = '#F2F7FF';
    ctx.font = '700 21px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    spec.bonusChipsLines.slice(0, 2).forEach((line, idx) => {
      ctx.fillText(line.slice(0, 74), W / 2, stackY + 184 + idx * 32);
    });
  }

  // Format & Blind Pace Strip
  let nextY = stackY + stackH + 22;
  ctx.fillStyle = '#BDD0E2';
  ctx.font = '700 22px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(spec.formatLine, W / 2, nextY + 16);
  nextY += 44;

  // Sponsor Credit Block (when enabled)
  if (spec.sponsor.enabled && spec.sponsor.name) {
    drawRoundedRect(ctx, 140, nextY + 4, W - 280, 72, 16);
    ctx.fillStyle = '#1E3A5F';
    ctx.fill();
    ctx.strokeStyle = '#1054AE';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 24px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(`PRESENTED BY ${spec.sponsor.name.toUpperCase()}`, W / 2, nextY + 28);

    if (spec.sponsor.tagline) {
      ctx.fillStyle = '#BDD0E2';
      ctx.font = '600 18px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(spec.sponsor.tagline.slice(0, 64), W / 2, nextY + 56);
    }
  }

  // Footer Branding
  ctx.fillStyle = '#8FA6BE';
  ctx.font = '700 20px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(spec.footer, W / 2, H - 56);

  try {
    const dataUrl = canvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = spec.filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return { ok: true, filename: spec.filename, spec };
  } catch {
    return { ok: false, filename: spec.filename, spec };
  }
}

/**
 * Builds an XSS-escaped 1-page Official Promotional House Rules & Regulatory Cage Posting Sheet
 * directly from live freeroll settings so paper cage postings never contradict software rules.
 */
export function buildOfficialHouseRulesHtml(freeroll = {}, venueName = '') {
  const spec = buildOfficialHouseRulesSpec(freeroll, venueName);
  const { fullLabel: eventDateLabel } = formatEventDateParts(spec.scheduledDate);
  const startLabel = spec.qualificationStart ? formatEventDateParts(spec.qualificationStart).fullLabel : 'Open Until Cutoff';
  const endLabel = spec.qualificationEnd ? formatEventDateParts(spec.qualificationEnd).fullLabel : 'Event Start';
  const qualMeta = qualificationTypeMeta(spec.qualificationType);
  const qualSummary = buildQualificationSummaryLine(freeroll, normalizeFreerollSettings(freeroll?.settings));

  const payoutRowsHtml = (spec.payouts || [])
    .slice(0, 15)
    .map(
      (p) =>
        `<tr><td>Place #${escapeHtml(p.place)}</td><td>${escapeHtml(p.percent)}%</td><td><strong>${escapeHtml(formatMoney(p.amount))}</strong></td></tr>`
    )
    .join('');

  const taxNotice = spec.taxFlags?.hasW2g
    ? 'IRS Form W-2G / 1099-MISC Reporting Applies To Prizes Of $600+ / $5,000+. Valid Government Photo ID And SSN/TIN Required Prior To Payout.'
    : spec.taxFlags?.has1099
      ? 'IRS Form 1099-MISC Reporting Applies To Promotional Prizes Of $600 Or More. Valid Government Photo ID Required Prior To Payout.'
      : 'Valid Government Photo ID And Active Club Membership Card Required For Verification And Prize Claim.';

  const reg = spec.registrationRules || {};
  const bc = spec.bonusChips || {};
  const tc = spec.tournamentConfig || {};

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Official Free Roll House Rules - ${escapeHtml(spec.eventName)}</title>
  <style>
    @page { size: letter portrait; margin: 0.45in; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0D192E; margin: 0; font-size: 11px; line-height: 1.4; }
    .header { border-bottom: 3px solid #1054AE; padding-bottom: 8px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; }
    .venue { font-size: 10px; font-weight: 800; letter-spacing: 0.14em; text-transform: uppercase; color: #1054AE; }
    h1 { margin: 2px 0 0; font-size: 18px; color: #0D192E; }
    .gtd { background: #0D192E; color: #FFFFFF; padding: 6px 12px; border-radius: 6px; text-align: right; }
    .gtd small { display: block; font-size: 9px; text-transform: uppercase; color: #BDD0E2; }
    .gtd strong { font-size: 16px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 10px; }
    .box { border: 1px solid #BDD0E2; border-radius: 6px; padding: 8px 10px; background: #F2F7FF; }
    .box h2 { margin: 0 0 5px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #1054AE; border-bottom: 1px solid #BDD0E2; padding-bottom: 3px; }
    .box ul { margin: 0; padding-left: 16px; }
    .box li { margin: 2px 0; }
    table { width: 100%; border-collapse: collapse; margin-top: 4px; font-size: 10.5px; }
    th, td { border-bottom: 1px solid #BDD0E2; padding: 3px 6px; text-align: left; }
    th { background: #EBF3FF; color: #0D192E; font-weight: 700; }
    .legal { border: 1px solid #445E77; background: #F2F7FF; border-radius: 6px; padding: 8px 10px; font-size: 10px; margin-top: 8px; }
    .footer { margin-top: 10px; display: flex; justify-content: space-between; font-size: 9.5px; color: #445E77; border-top: 1px solid #BDD0E2; padding-top: 6px; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="venue">${escapeHtml(spec.venueName)} - Official Promotional Rules</div>
      <h1>${escapeHtml(spec.eventName)}</h1>
      <div>Event Date: <strong>${escapeHtml(eventDateLabel)}</strong>${spec.sponsor ? ` &nbsp;|&nbsp; Presented By <strong>${escapeHtml(spec.sponsor.name)}</strong>` : ''}</div>
    </div>
    <div class="gtd">
      <small>Promotional Prize Pool</small>
      <strong>${escapeHtml(spec.prizePool > 0 ? `${formatMoney(spec.prizePool)} GTD` : 'FREE ENTRY')}</strong>
    </div>
  </div>

  <div class="grid">
    <div class="box">
      <h2>1. Qualification &amp; Eligibility</h2>
      <ul>
        <li><strong>Method:</strong> ${escapeHtml(qualMeta.label)} (${escapeHtml(qualSummary)})</li>
        <li><strong>Window:</strong> ${escapeHtml(startLabel)} To ${escapeHtml(endLabel)}</li>
        <li><strong>Eligible Games / Stakes:</strong> ${escapeHtml((spec.eligibleGames || []).join(', ').toUpperCase())} / ${escapeHtml(spec.minStakes)}</li>
        ${spec.offPeakMultiplier > 1 ? `<li><strong>Off-Peak Bonus:</strong> ${escapeHtml(spec.offPeakMultiplier)}x Credit ${spec.offPeakSchedule ? `(${escapeHtml(spec.offPeakSchedule)})` : ''}</li>` : ''}
        ${spec.excludedTables.length > 0 ? `<li><strong>Excluded Tables:</strong> Tables ${escapeHtml(spec.excludedTables.join(', '))}</li>` : ''}
        ${spec.maxQualifiers > 0 ? `<li><strong>Field Cap:</strong> Maximum ${escapeHtml(spec.maxQualifiers)} Qualifying Seats${reg.alternates_allowed ? ' (Standby Alternates Permitted)' : ''}</li>` : ''}
      </ul>
    </div>

    <div class="box">
      <h2>2. Format, Stacks &amp; Bonuses</h2>
      <ul>
        <li><strong>Structure:</strong> ${escapeHtml(gameVariantLabel(tc.game_variant))} - ${escapeHtml(tournamentFormatLabel(tc.format))}</li>
        <li><strong>Blinds / Levels:</strong> ${escapeHtml(tc.starting_blinds || '100/200')}${tc.big_blind_ante ? ' BBA' : ''}, ${escapeHtml(tc.blind_level_minutes || 15)}-Minute Levels</li>
        <li><strong>Base Stack:</strong> ${escapeHtml(formatChips(spec.stackConfig?.base_chips || 15000))} Chips (${escapeHtml(spec.stackConfig?.mode || 'flat')})</li>
        ${bc.early_bird_enabled && Number(bc.early_bird_chips) > 0 ? `<li><strong>Early Bird Bonus:</strong> +${escapeHtml(formatChips(bc.early_bird_chips))} Chips (${escapeHtml(bc.early_bird_minutes_before || 15)} Min Prior)</li>` : ''}
        ${bc.dealer_addon_enabled && Number(bc.dealer_addon_chips) > 0 ? `<li><strong>Dealer Appreciation Add-On:</strong> ${escapeHtml(formatMoney(bc.dealer_addon_fee))} For +${escapeHtml(formatChips(bc.dealer_addon_chips))} Chips</li>` : ''}
        <li><strong>Double-Qualifier Policy:</strong> ${escapeHtml(String(spec.doubleQualifierPolicy || 'bonus_chips').replace(/_/g, ' '))}</li>
      </ul>
    </div>
  </div>

  <div class="grid">
    <div class="box">
      <h2>3. Check-In, No-Show &amp; Fair Play</h2>
      <ul>
        <li><strong>Check-In Window:</strong> Opens ${escapeHtml(reg.checkin_opens_minutes ?? 60)} Min Prior, Closes ${escapeHtml(reg.checkin_closes_minutes ?? 15)} Min Prior To Start</li>
        <li><strong>Unclaimed Seats:</strong> ${escapeHtml(String(reg.no_show_policy || 'forfeit_at_start').replace(/_/g, ' '))}</li>
        <li><strong>Verification:</strong> ${reg.require_players_card ? 'Club Member Card Required. ' : ''}${reg.require_photo_id ? 'Government Photo ID Required. ' : ''}Minimum Age ${escapeHtml(reg.min_age || 21)}+.</li>
        <li><strong>Seat Transferability:</strong> ${reg.non_transferable ? 'Seats Are Strictly Non-Transferable.' : 'Transfers Permitted Per Floor Approval.'}</li>
        ${reg.anti_stalling_rule ? '<li><strong>Anti-Stalling Rule:</strong> Short micro-sessions and excessive away time are audited and may be disallowed by floor management.</li>' : ''}
        <li><strong>Chop / Deal Policy:</strong> ${escapeHtml(String(spec.chopPolicy || 'icm_allowed').replace(/_/g, ' '))}</li>
      </ul>
    </div>

    <div class="box">
      <h2>4. Scheduled Prize Payouts</h2>
      ${payoutRowsHtml ? `<table><thead><tr><th>Finish</th><th>Share</th><th>Est. Payout</th></tr></thead><tbody>${payoutRowsHtml}</tbody></table>` : '<p>Prize breakdown posted prior to start based on final verified entries.</p>'}
    </div>
  </div>

  ${spec.customRulesText ? `<div class="box" style="margin-bottom:8px;"><h2>5. Additional House Rules</h2><p style="margin:0;">${escapeHtml(spec.customRulesText)}</p></div>` : ''}

  <div class="legal">
    <strong>Compliance, Tax &amp; Responsible Gaming Notice:</strong> ${escapeHtml(taxNotice)} Self-excluded, banned, or suspended patrons are strictly ineligible to qualify, check in, or receive promotional prizes. Management reserves the right to modify, cancel, or interpret rules in accordance with local gaming regulations; floor supervisor decisions are final.
  </div>

  <div class="footer">
    <span>${escapeHtml(spec.venueName)} - Cage / Podium Posting Copy</span>
    <span>Powered By Smarter.Poker Club Commander</span>
  </div>
</body>
</html>`;
}

export function openOfficialHouseRulesSheet(freeroll, venueName = '') {
  if (typeof window === 'undefined') return false;
  const html = buildOfficialHouseRulesHtml(freeroll, venueName);
  const win = typeof window.open === 'function' ? window.open('', '_blank', 'width=880,height=980') : null;
  if (!win) {
    throw new Error('Pop-Up Blocked. Allow Pop-Ups To Print Official House Rules.');
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
  if (typeof win.focus === 'function') win.focus();
  if (typeof win.print === 'function') {
    setTimeout(() => {
      try {
        win.print();
      } catch {
        /* ignore print dialog cancel */
      }
    }, 150);
  }
  return true;
}

/**
 * Builds an XSS-escaped thermal check-in slip HTML document (80mm Star TSP100III / browser fallback)
 * prominently rendering a bold `TABLE X · SEAT Y` assignment box whenever assigned.
 */
export function buildThermalCheckinSlipHtml(freeroll = {}, qualification = {}, options = {}) {
  const safeFreeroll = freeroll && typeof freeroll === 'object' ? freeroll : {};
  const safeQual = qualification && typeof qualification === 'object' ? qualification : {};
  const safeOpts = options && typeof options === 'object' ? options : {};

  const stack = playerStackSummary(safeFreeroll, safeQual);
  const playerName = String(
    safeOpts.playerName || safeQual.player_name || 'Verified Member'
  ).trim() || 'Verified Member';
  const tierLabel = String(
    safeOpts.tierLabel || safeQual.tier_label || stack.tierLabel || 'Qualified'
  ).trim() || 'Qualified';
  const startingChips = Math.max(
    0,
    Number(safeOpts.startingChips ?? safeQual.starting_chips ?? stack.startingChips) || 0
  );
  const bonusChips = Math.max(
    0,
    Number(safeOpts.bonusChips ?? safeQual.bonus_chips ?? stack.bonusChips) || 0
  );
  const totalChips = startingChips + bonusChips;

  const rawTable =
    safeOpts.tableNumber ?? safeOpts.seatDrawTable ?? safeQual.seat_draw_table ?? safeQual.table_number ?? null;
  const rawSeat =
    safeOpts.seatNumber ?? safeOpts.seatDrawSeat ?? safeQual.seat_draw_seat ?? safeQual.seat_number ?? null;
  const hasSeatAssignment =
    rawTable !== null &&
    rawTable !== undefined &&
    String(rawTable).trim() !== '' &&
    rawSeat !== null &&
    rawSeat !== undefined &&
    String(rawSeat).trim() !== '';

  const tableLabel = hasSeatAssignment ? String(rawTable).trim() : '';
  const seatLabel = hasSeatAssignment ? String(rawSeat).trim() : '';
  const seatAssignmentHeadline = hasSeatAssignment
    ? `TABLE ${tableLabel} · SEAT ${seatLabel}`
    : 'See Podium For Seat Draw';

  const eventName = String(safeFreeroll.name || 'Club Free Roll').trim() || 'Club Free Roll';
  const clubTitle = String(
    safeOpts.venueName || safeFreeroll.venue_name || 'Club Commander Poker Room'
  ).trim() || 'Club Commander Poker Room';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Free Roll Seat Voucher</title>
  <style>
    body { font-family: 'Courier New', Courier, monospace; width: 300px; margin: 12px auto; color: #0D192E; background: #FFFFFF; font-size: 13px; }
    h1 { font-size: 16px; text-align: center; margin: 0 0 4px; color: #0D192E; }
    h2 { font-size: 13px; text-align: center; margin: 0 0 10px; border-bottom: 2px solid #0D192E; padding-bottom: 6px; color: #1054AE; }
    .seat-box { border: 3px solid #0D192E; background: #F2F7FF; color: #0D192E; border-radius: 8px; padding: 10px 8px; margin: 10px 0; text-align: center; font-size: 20px; font-weight: 900; letter-spacing: 0.8px; }
    .row { display: flex; justify-content: space-between; margin: 5px 0; gap: 8px; }
    .total { border-top: 1px dashed #0D192E; margin-top: 8px; padding-top: 6px; font-weight: 700; display: flex; justify-content: space-between; font-size: 14px; }
    .footer { text-align: center; margin-top: 12px; border-top: 1px dashed #0D192E; padding-top: 8px; font-size: 11px; color: #445E77; }
    @media print { body { margin: 0; } }
  </style>
</head>
<body>
  <h1>${escapeHtml(clubTitle)}</h1>
  <h2>FREE ROLL SEAT VOUCHER</h2>
  ${hasSeatAssignment ? `<div class="seat-box">${escapeHtml(seatAssignmentHeadline)}</div>` : ''}
  <div class="row"><span>Event</span><strong>${escapeHtml(eventName)}</strong></div>
  <div class="row"><span>Player</span><strong>${escapeHtml(playerName)}</strong></div>
  <div class="row"><span>Tier</span><strong>${escapeHtml(tierLabel)}</strong></div>
  <div class="row"><span>Seat Draw</span><strong>${escapeHtml(seatAssignmentHeadline)}</strong></div>
  <div class="row"><span>Base Stack</span><strong>${escapeHtml(formatChips(startingChips))}</strong></div>
  ${bonusChips > 0 ? `<div class="row"><span>Bonus Chips</span><strong>+${escapeHtml(formatChips(bonusChips))}</strong></div>` : ''}
  <div class="total"><span>TOTAL STACK</span><span>${escapeHtml(formatChips(totalChips))}</span></div>
  <div class="footer">Present At Podium For Chip Distribution<br />Smarter.Poker Club Commander</div>
</body>
</html>`;
}

/**
 * Prints a Free Roll Seat & Chip Stack Voucher directly to a connected Star TSP100III / ESC-POS
 * thermal printer via Commander's hardware print bridge, falling back cleanly to a thermal-sized
 * print window if no hardware printer is connected.
 */
export async function printFreerollSeatVoucherThermal({
  freeroll = {},
  playerName = 'Verified Member',
  tierLabel = 'Qualified',
  startingChips = 0,
  bonusChips = 0,
  seatDrawTable = null,
  seatDrawSeat = null,
  venueName = 'Poker Room',
} = {}) {
  const totalChips = Math.max(0, Number(startingChips) || 0) + Math.max(0, Number(bonusChips) || 0);
  const seatText =
    seatDrawTable && seatDrawSeat
      ? `TABLE ${seatDrawTable} · SEAT ${seatDrawSeat}`
      : 'See Podium For Seat Draw';
  const eventName = String(freeroll?.name || 'Club Free Roll');
  const clubTitle = String(venueName || freeroll?.venue_name || 'Club Commander Poker Room');

  try {
    const { printEscPosReceipt } = await import('./escposPrinter');
    if (typeof printEscPosReceipt === 'function') {
      const result = await printEscPosReceipt(
        {
          venueName: clubTitle,
          title: 'FREE ROLL SEAT VOUCHER',
          subtitle: eventName,
          playerName: String(playerName || 'Verified Member'),
          tableNumber: seatDrawTable || undefined,
          seatNumber: seatDrawSeat || undefined,
          lines: [
            { label: 'Event', value: eventName },
            { label: 'Player', value: String(playerName || 'Verified Member') },
            { label: 'Tier', value: String(tierLabel || 'Qualified') },
            { label: 'Seat Draw', value: seatText, bold: Boolean(seatDrawTable && seatDrawSeat) },
            { label: 'Base Stack', value: `${formatChips(startingChips)} Chips` },
            ...(Number(bonusChips) > 0
              ? [{ label: 'Bonus Chips', value: `+${formatChips(bonusChips)} Chips` }]
              : []),
            { label: 'TOTAL STACK', value: `${formatChips(totalChips)} Chips`, bold: true },
          ],
          footer: 'Present At Podium For Chip Distribution - Smarter.Poker Club Commander',
        },
        { role: 'tournament', silent: true }
      );
      if (result?.ok || result?.printed || result?.method) {
        return { ok: true, method: result.method || 'thermal' };
      }
    }
  } catch {
    /* fall back to browser thermal window below */
  }

  const html = buildThermalCheckinSlipHtml(
    freeroll,
    {
      player_name: playerName,
      tier_label: tierLabel,
      starting_chips: startingChips,
      bonus_chips: bonusChips,
      seat_draw_table: seatDrawTable,
      seat_draw_seat: seatDrawSeat,
    },
    {
      venueName,
      tableNumber: seatDrawTable,
      seatNumber: seatDrawSeat,
    }
  );

  if (typeof window === 'undefined') return { ok: false, method: 'none', html };

  const win = typeof window.open === 'function' ? window.open('', '_blank', 'width=380,height=520') : null;
  if (win) {
    win.document.open();
    win.document.write(html);
    win.document.close();
    if (typeof win.focus === 'function') win.focus();
    if (typeof win.print === 'function') {
      setTimeout(() => {
        try {
          win.print();
        } catch {
          /* ignore */
        }
      }, 120);
    }
    return { ok: true, method: 'browser_window', html };
  }
  return { ok: false, method: 'blocked', html };
}

/* -------------------------------------------------------------------------- */
/*  CPA / Bookkeeper 1-Click CSV Export Pack (RFC 4180 + Formula Guard)       */
/* -------------------------------------------------------------------------- */

function roundCurrency(val) {
  const n = Number(val) || 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Escapes a single CSV cell per RFC 4180 and neutralizes spreadsheet formula
 * injection by prefixing leading `=`, `+`, `-`, `@` (or leading tab/CR) on
 * string cells with `'`.
 */
export function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '0';
  }
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No';
  }
  let text = String(value);
  if (/^[=+\-@]/.test(text) || /^[\t\r]/.test(text) || /^\s+[=+\-@]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function serializeCsvRows(header, dataRows) {
  const lines = [header.map(escapeCsvCell).join(',')];
  for (const row of dataRows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return lines.join('\r\n');
}

function resolveQualificationStatusLabel(row) {
  if (row?.deferred_to_freeroll_id) return 'Deferred';
  if (Number(row?.voucher_claimed_amount) > 0) return 'Voucher Claimed';
  if (row?.is_alternate) return 'Alternate';
  if (row?.is_qualified) return 'Qualified';
  return 'In Progress';
}

/**
 * Qualifiers & Integrity Audit CSV for CPA / Floor Audit sign-off.
 */
export function buildQualifiersAuditCsv(freeroll = {}, rows = []) {
  const safeFreeroll = freeroll && typeof freeroll === 'object' ? freeroll : {};
  const list = Array.isArray(rows) ? rows : [];
  const header = [
    'Player Name',
    'Qualification Status',
    'Tier',
    'Hours Logged',
    'Off-Peak Hours',
    'Dispute Adjusted Minutes',
    'Points Earned',
    'Integrity Score',
    'Integrity Flags',
    'Starting Chips',
    'Bonus Chips',
    'Dealer Add-On Paid',
    'Add-On Amount',
    'Table',
    'Seat',
    'Checked-In At',
  ];

  const dataRows = list.map((rawRow) => {
    const row = rawRow && typeof rawRow === 'object' ? rawRow : {};
    const stack = playerStackSummary(safeFreeroll, row);
    const hoursLogged = Math.round((Math.max(0, Number(row.hours_logged) || 0) + Number.EPSILON) * 100) / 100;
    const offPeakHours =
      Math.round(
        (Math.max(0, Number(row.off_peak_hours ?? row.session_breakdown?.off_peak_hours) || 0) + Number.EPSILON) *
          100
      ) / 100;
    const disputeAdjustedMinutes =
      Math.round((Number(row.dispute_adjusted_minutes) || 0) * 100) / 100;
    const pointsEarned = Math.round(Number(row.points_earned) || 0);
    const integrityScore =
      row.integrity_score !== undefined && row.integrity_score !== null
        ? Math.max(0, Math.min(100, Math.round(Number(row.integrity_score) || 0)))
        : 100;
    const flagsList = Array.isArray(row.integrity_flags)
      ? row.integrity_flags.filter(Boolean).map((f) => String(f))
      : [];
    if (row.audit_flag && !flagsList.includes(String(row.audit_flag))) {
      flagsList.push(String(row.audit_flag));
    }
    const integrityFlags = flagsList.length > 0 ? flagsList.join('; ') : 'None';
    const startingChips = Math.max(0, Number(row.starting_chips ?? stack.startingChips) || 0);
    const bonusChips = Math.max(0, Number(row.bonus_chips ?? stack.bonusChips) || 0);
    const addonPaid = Boolean(row.dealer_addon_paid);
    const addonAmount = addonPaid ? roundCurrency(row.dealer_addon_amount) : 0;
    const checkedInAt = String(row.checked_in_at || row.attendance?.checked_in_at || '');

    return [
      String(row.player_name || 'Unknown Player'),
      resolveQualificationStatusLabel(row),
      String(row.tier_label || stack.tierLabel || ''),
      hoursLogged,
      offPeakHours,
      disputeAdjustedMinutes,
      pointsEarned,
      integrityScore,
      integrityFlags,
      startingChips,
      bonusChips,
      addonPaid ? 'Yes' : 'No',
      addonAmount,
      row.seat_draw_table ?? '',
      row.seat_draw_seat ?? '',
      checkedInAt,
    ];
  });

  return serializeCsvRows(header, dataRows);
}

/**
 * Financial Reconciliation CSV tying Guarantee, Progressive Accrual, Sponsor Offset,
 * Promo Pool Key, Dealer Add-Ons, Club Vouchers, Completed Payouts, and Chop Method.
 */
export function buildFinancialReconciliationCsv(freeroll = {}, rows = [], ledgerEntries = []) {
  const safeFreeroll = freeroll && typeof freeroll === 'object' ? freeroll : {};
  const settings = normalizeFreerollSettings(safeFreeroll.settings);
  const list = Array.isArray(rows) ? rows : [];
  const ledgerList = Array.isArray(ledgerEntries) ? ledgerEntries : [];

  const totalHours = list.reduce((sum, r) => sum + (Number(r?.hours_logged) || 0), 0);
  const prog = computeProgressivePool(safeFreeroll, totalHours);
  const baseGuarantee = roundCurrency(safeFreeroll.prize_pool);
  const progressiveAccrued = roundCurrency(
    safeFreeroll.progressive_pool_accrued !== undefined && safeFreeroll.progressive_pool_accrued !== null
      ? Math.max(Number(safeFreeroll.progressive_pool_accrued) || 0, prog.accruedAmount)
      : prog.accruedAmount
  );
  const sponsorContribution = settings.sponsor?.enabled
    ? roundCurrency(Math.max(0, Number(settings.sponsor.contribution_amount) || 0))
    : 0;
  const netHousePromoCost = roundCurrency(Math.max(0, baseGuarantee + progressiveAccrued - sponsorContribution));
  const promoPoolKey = String(
    safeFreeroll.promo_fund_pool_key || settings.progressive_pool?.promo_fund_pool_key || ''
  ).trim();

  const defaultAddonFee = settings.bonus_chips?.dealer_addon_enabled
    ? Math.max(0, Number(settings.bonus_chips.dealer_addon_fee) || 0)
    : 0;
  let dealerAddonCount = 0;
  let dealerAddonCollected = 0;
  let clubVouchersClaimed = 0;

  for (const r of list) {
    if (r?.dealer_addon_paid) {
      dealerAddonCount += 1;
      const amt = Number(r.dealer_addon_amount);
      dealerAddonCollected += Number.isFinite(amt) && amt > 0 ? amt : defaultAddonFee;
    }
    if (Number(r?.voucher_claimed_amount) > 0) {
      clubVouchersClaimed += Number(r.voucher_claimed_amount) || 0;
    }
  }

  let ledgerDebitTotal = 0;
  for (const entry of ledgerList) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.amount_cents !== undefined && entry.amount_cents !== null) {
      const cents = Number(entry.amount_cents) || 0;
      if (cents < 0 || entry.entry_type === 'payout') {
        ledgerDebitTotal += Math.abs(cents) / 100;
      }
    } else if (entry.entry_type === 'payout' || Number(entry.amount) < 0) {
      ledgerDebitTotal += Math.abs(Number(entry.amount) || 0);
    }
  }

  const completedPayoutTotal =
    safeFreeroll.completed_payout_total !== undefined && safeFreeroll.completed_payout_total !== null
      ? roundCurrency(safeFreeroll.completed_payout_total)
      : roundCurrency(ledgerDebitTotal);

  const chopMethod = String(
    safeFreeroll.chop_agreement?.method ||
      safeFreeroll.chop_agreement?.chop_method ||
      (safeFreeroll.chop_agreement ? 'Custom Chop' : 'None')
  );
  const scheduledDateLabel = safeFreeroll.scheduled_date
    ? formatEventDateParts(safeFreeroll.scheduled_date).fullLabel
    : '';

  const header = [
    'Event Name',
    'Scheduled Date',
    'Base Guarantee',
    'Progressive Accrued',
    'Sponsor Contribution',
    'Net House Promo Cost',
    'Promo Pool Key',
    'Dealer Add-On Count',
    'Dealer Add-On Collected',
    'Club Vouchers Claimed',
    'Completed Payout Total',
    'Chop Method',
  ];

  const dataRow = [
    String(safeFreeroll.name || 'Club Free Roll'),
    scheduledDateLabel,
    baseGuarantee,
    progressiveAccrued,
    sponsorContribution,
    netHousePromoCost,
    promoPoolKey,
    dealerAddonCount,
    roundCurrency(dealerAddonCollected),
    roundCurrency(clubVouchersClaimed),
    completedPayoutTotal,
    chopMethod,
  ];

  return serializeCsvRows(header, [dataRow]);
}

/**
 * 1099-MISC / W-2G Tax Compliance CSV for Freeroll Prize Winners.
 */
export function buildTaxComplianceCsv(freeroll = {}, winners = [], taxEvents = []) {
  const safeFreeroll = freeroll && typeof freeroll === 'object' ? freeroll : {};
  const settings = normalizeFreerollSettings(safeFreeroll.settings);
  const thresh1099 = Math.max(0, Number(settings.tax_reporting?.flag_1099_threshold ?? 600));
  const threshW2g = Math.max(0, Number(settings.tax_reporting?.flag_w2g_threshold ?? 5000));

  const effectiveWinners =
    Array.isArray(winners) && winners.length > 0
      ? winners
      : Array.isArray(safeFreeroll.completed_winners)
        ? safeFreeroll.completed_winners
        : [];
  const recordedEvents = Array.isArray(taxEvents) ? taxEvents : [];

  const recordedPlayerIds = new Set();
  const recordedNames = new Set();
  for (const ev of recordedEvents) {
    if (!ev || typeof ev !== 'object') continue;
    if (ev.player_id) recordedPlayerIds.add(String(ev.player_id));
    if (ev.player_name) recordedNames.add(String(ev.player_name).trim().toLowerCase());
  }

  const eventName = String(safeFreeroll.name || 'Club Free Roll');
  const scheduledDateLabel = safeFreeroll.scheduled_date
    ? formatEventDateParts(safeFreeroll.scheduled_date).fullLabel
    : '';
  const hasEventChop = Boolean(safeFreeroll.chop_agreement);

  const header = [
    'Event Name',
    'Scheduled Date',
    'Finish Place',
    'Winner Name',
    'Player ID',
    'Gross Payout',
    'Chop Adjusted',
    'Form Required',
    'Tax Event Recorded',
  ];

  const dataRows = effectiveWinners.map((rawWinner, idx) => {
    const w = rawWinner && typeof rawWinner === 'object' ? rawWinner : {};
    const place = Number(w.finish_position ?? w.place) || idx + 1;
    const winnerName = String(w.player_name || w.name || 'Winner');
    const playerId = w.player_id ? String(w.player_id) : '';
    const gross = roundCurrency(Math.max(0, Number(w.payout_amount ?? w.amount ?? w.gross_amount) || 0));
    const chopAdjusted = Boolean(w.chop_adjusted) || hasEventChop ? 'Yes' : 'No';
    const formRequired = gross >= threshW2g ? 'W-2G' : gross >= thresh1099 ? '1099-MISC' : 'NONE';
    const isRecorded =
      (playerId && recordedPlayerIds.has(playerId)) ||
      recordedNames.has(winnerName.trim().toLowerCase()) ||
      Boolean(w.tax_event_id || w.tax_event_recorded);

    return [
      eventName,
      scheduledDateLabel,
      place,
      winnerName,
      playerId,
      gross,
      chopAdjusted,
      formRequired,
      isRecorded ? 'Yes' : 'No',
    ];
  });

  return serializeCsvRows(header, dataRows);
}

/**
 * Safe browser Blob CSV downloader (no-op returning `{ ok: false }` in SSR/Node).
 */
export function downloadCsvFile(csvContent, filename = 'freeroll-export.csv') {
  const safeName =
    String(filename || 'freeroll-export.csv')
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, '-') || 'freeroll-export.csv';
  const normalizedName = safeName.toLowerCase().endsWith('.csv') ? safeName : `${safeName}.csv`;

  if (
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return { ok: false, filename: normalizedName };
  }

  try {
    const blob = new Blob([String(csvContent ?? '')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = normalizedName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore revoke cleanup errors */
      }
    }, 250);
    return { ok: true, filename: normalizedName };
  } catch {
    return { ok: false, filename: normalizedName };
  }
}

function normalizeExportOptions(options) {
  if (typeof options === 'string') return { venueName: options };
  return options && typeof options === 'object' ? options : {};
}

/**
 * Convenience 1-click browser CSV downloaders for FreerollOpsPanel.
 */
export function downloadQualifiersAuditCsv(freeroll = {}, rows = []) {
  const slug = String(freeroll?.name || 'freeroll')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'freeroll';
  return downloadCsvFile(buildQualifiersAuditCsv(freeroll, rows), `${slug}-qualifiers-audit.csv`);
}

export function downloadFinancialReconciliationCsv(freeroll = {}, rows = [], ledgerEntries = []) {
  const slug = String(freeroll?.name || 'freeroll')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'freeroll';
  return downloadCsvFile(
    buildFinancialReconciliationCsv(freeroll, rows, ledgerEntries),
    `${slug}-financial-reconciliation.csv`
  );
}

export function downloadTaxComplianceCsv(freeroll = {}, winners = [], taxEvents = []) {
  const slug = String(freeroll?.name || 'freeroll')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'freeroll';
  return downloadCsvFile(
    buildTaxComplianceCsv(freeroll, winners, taxEvents),
    `${slug}-tax-compliance.csv`
  );
}

/* -------------------------------------------------------------------------- */
/*  Downloadable Dynamic QR Qualifier Wallet Pass & RFC 5545 .ics Calendar    */
/* -------------------------------------------------------------------------- */

/**
 * Builds a crisp #SMARTERDESIGN mobile-wallet-sized printable/saveable qualifier pass
 * with an inline deterministic SVG QR matrix and `FREEROLL:<freerollId>:<playerId>` scan code.
 */
export function buildQualifierPassHtml(
  freeroll = {},
  qualification = {},
  rawOptions = {}
) {
  const { venueName = '', qrPayload = '' } = normalizeExportOptions(rawOptions);
  const safeFreeroll = freeroll && typeof freeroll === 'object' ? freeroll : {};
  const safeQual = qualification && typeof qualification === 'object' ? qualification : {};
  const stack = playerStackSummary(safeFreeroll, safeQual);

  const freerollId = String(safeFreeroll.id || 'event').trim() || 'event';
  const playerId = String(safeQual.player_id || safeQual.id || 'member').trim() || 'member';
  const scanCode = String(qrPayload || '').trim() || `FREEROLL:${freerollId}:${playerId}`;

  const qr = qrSymbol(scanCode, { quietZone: 2 });
  const clubTitle = String(
    venueName || safeFreeroll.venue_name || 'Club Commander Poker Room'
  ).trim() || 'Club Commander Poker Room';
  const eventName = String(safeFreeroll.name || 'Club Free Roll').trim() || 'Club Free Roll';
  const playerName = String(safeQual.player_name || 'Qualified Member').trim() || 'Qualified Member';
  const tierLabel = String(safeQual.tier_label || stack.tierLabel || 'Qualified').trim() || 'Qualified';
  const { fullLabel: eventStartLabel } = formatEventDateParts(safeFreeroll.scheduled_date);

  const startingChips = Math.max(0, Number(safeQual.starting_chips ?? stack.startingChips) || 0);
  const bonusChips = Math.max(0, Number(safeQual.bonus_chips ?? stack.bonusChips) || 0);
  const totalChips = startingChips + bonusChips;
  const prizePool = Math.max(
    0,
    (Number(safeFreeroll.prize_pool) || 0) + (Number(safeFreeroll.progressive_pool_accrued) || 0)
  );

  const hasSeat =
    safeQual.seat_draw_table !== null &&
    safeQual.seat_draw_table !== undefined &&
    String(safeQual.seat_draw_table).trim() !== '' &&
    safeQual.seat_draw_seat !== null &&
    safeQual.seat_draw_seat !== undefined &&
    String(safeQual.seat_draw_seat).trim() !== '';
  const seatBadgeText = hasSeat
    ? `TABLE ${String(safeQual.seat_draw_table).trim()} · SEAT ${String(safeQual.seat_draw_seat).trim()}`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(eventName)} - Qualifier Wallet Pass</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: #0D192E;
      color: #F2F7FF;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      justify-content: center;
      align-items: flex-start;
    }
    .wallet-card {
      width: 380px;
      background: #132240;
      border: 2px solid #1054AE;
      border-radius: 22px;
      overflow: hidden;
    }
    .card-top {
      background: #1054AE;
      padding: 16px 20px;
      color: #FFFFFF;
    }
    .club-name {
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 1.4px;
      text-transform: uppercase;
      color: #EBF3FF;
    }
    .event-title {
      font-size: 20px;
      font-weight: 900;
      margin: 4px 0 2px;
      color: #FFFFFF;
    }
    .event-start {
      font-size: 12px;
      font-weight: 700;
      color: #F2F7FF;
    }
    .card-body {
      padding: 18px 20px;
    }
    .seat-banner {
      background: #0F1E36;
      border: 2px solid #1054AE;
      border-radius: 12px;
      padding: 10px 12px;
      text-align: center;
      font-size: 20px;
      font-weight: 900;
      color: #FFFFFF;
      letter-spacing: 0.8px;
      margin-bottom: 14px;
    }
    .meta-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      margin-bottom: 14px;
    }
    .meta-cell {
      background: #0F1E36;
      border: 1px solid #445E77;
      border-radius: 10px;
      padding: 8px 10px;
    }
    .meta-label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.6px;
      color: #BDD0E2;
    }
    .meta-val {
      font-size: 14px;
      font-weight: 800;
      color: #FFFFFF;
      margin-top: 2px;
    }
    .qr-wrap {
      background: #FFFFFF;
      border-radius: 14px;
      padding: 14px;
      text-align: center;
      border: 2px solid #BDD0E2;
    }
    .scan-code {
      margin-top: 8px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      font-weight: 800;
      color: #0D192E;
      word-break: break-all;
    }
    .card-footer {
      padding: 10px 20px 14px;
      text-align: center;
      font-size: 11px;
      font-weight: 700;
      color: #BDD0E2;
      border-top: 1px solid #445E77;
      background: #0D192E;
    }
    @media print {
      body { background: #FFFFFF; padding: 0; }
    }
  </style>
</head>
<body>
  <div class="wallet-card">
    <div class="card-top">
      <div class="club-name">${escapeHtml(clubTitle)}</div>
      <div class="event-title">${escapeHtml(eventName)}</div>
      <div class="event-start">${escapeHtml(eventStartLabel)}${prizePool > 0 ? ` · ${escapeHtml(formatMoney(prizePool))} GTD` : ''}</div>
    </div>
    <div class="card-body">
      ${seatBadgeText ? `<div class="seat-banner">${escapeHtml(seatBadgeText)}</div>` : ''}
      <div class="meta-grid">
        <div class="meta-cell">
          <div class="meta-label">Qualifier</div>
          <div class="meta-val">${escapeHtml(playerName)}</div>
        </div>
        <div class="meta-cell">
          <div class="meta-label">Tier Status</div>
          <div class="meta-val">${escapeHtml(tierLabel)}</div>
        </div>
        <div class="meta-cell">
          <div class="meta-label">Base + Bonus</div>
          <div class="meta-val">${escapeHtml(formatChips(startingChips))}${bonusChips > 0 ? ` + ${escapeHtml(formatChips(bonusChips))}` : ''}</div>
        </div>
        <div class="meta-cell">
          <div class="meta-label">Total Stack</div>
          <div class="meta-val">${escapeHtml(formatChips(totalChips))} Chips</div>
        </div>
      </div>
      <div class="qr-wrap">
        <svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="${-qr.quietZone} ${-qr.quietZone} ${qr.width} ${qr.width}" shape-rendering="crispEdges" role="img" aria-label="Qualifier Pass QR Code">
          <rect x="${-qr.quietZone}" y="${-qr.quietZone}" width="${qr.width}" height="${qr.width}" fill="#FFFFFF" />
          <path d="${qr.path}" fill="#0D192E" />
        </svg>
        <div class="scan-code">${escapeHtml(scanCode)}</div>
      </div>
    </div>
    <div class="card-footer">Present At Podium Scanner For Express Seat Draw</div>
  </div>
</body>
</html>`;
}

/**
 * Opens a printable/saveable mobile-wallet-sized Qualifier Pass window.
 */
export function openPrintableQualifierPass(freeroll = {}, qualification = {}, options = {}) {
  const html = buildQualifierPassHtml(freeroll, qualification, options);
  if (typeof window === 'undefined' || typeof window.open !== 'function') {
    return { opened: false, html };
  }
  const win = window.open('', '_blank', 'width=440,height=720');
  if (!win) {
    return { opened: false, html };
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
  if (typeof win.focus === 'function') win.focus();
  if (typeof win.print === 'function') {
    setTimeout(() => {
      try {
        win.print();
      } catch {
        /* ignore print dialog cancellation */
      }
    }, 150);
  }
  return { opened: true, html };
}

function pad2Utc(n) {
  return String(n).padStart(2, '0');
}

function formatIcsUtcTimestamp(dateInput, fallbackMs = Date.now()) {
  const parsed = dateInput ? new Date(dateInput) : new Date(fallbackMs);
  const d = Number.isNaN(parsed.getTime()) ? new Date(fallbackMs) : parsed;
  return (
    String(d.getUTCFullYear()) +
    pad2Utc(d.getUTCMonth() + 1) +
    pad2Utc(d.getUTCDate()) +
    'T' +
    pad2Utc(d.getUTCHours()) +
    pad2Utc(d.getUTCMinutes()) +
    pad2Utc(d.getUTCSeconds()) +
    'Z'
  );
}

function escapeIcsText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

/**
 * Builds an RFC 5545 compliant `.ics` calendar event with a 2-hour `VALARM` reminder.
 */
export function buildFreerollIcsEvent(
  freeroll = {},
  rawOptions = {}
) {
  const { venueName = '', publicUrl = '', nowMs = Date.now() } = normalizeExportOptions(rawOptions);
  const safeFreeroll = freeroll && typeof freeroll === 'object' ? freeroll : {};
  const settings = normalizeFreerollSettings(safeFreeroll.settings);
  const eventName = String(safeFreeroll.name || 'Club Free Roll').trim() || 'Club Free Roll';
  const clubTitle = String(
    venueName || safeFreeroll.venue_name || 'Club Commander Poker Room'
  ).trim() || 'Club Commander Poker Room';
  const prizePool = Math.max(
    0,
    (Number(safeFreeroll.prize_pool) || 0) + (Number(safeFreeroll.progressive_pool_accrued) || 0)
  );
  const summaryTitle = prizePool > 0 ? `${eventName} (${formatMoney(prizePool)} GTD)` : eventName;

  const parsedStart = safeFreeroll.scheduled_date ? new Date(safeFreeroll.scheduled_date) : null;
  const startMs =
    parsedStart && !Number.isNaN(parsedStart.getTime()) ? parsedStart.getTime() : nowMs + 24 * 3600 * 1000;
  const durationHours = Math.max(1, Number(settings.tournament_config?.estimated_duration_hours) || 4);
  const endMs = startMs + durationHours * 3600 * 1000;

  const uidBase = String(safeFreeroll.id || eventName.toLowerCase().replace(/[^a-z0-9]+/g, '-')).trim() || 'freeroll';
  const qualLine = buildQualificationSummaryLine(safeFreeroll, settings);
  const descParts = [
    `${clubTitle} - ${summaryTitle}`,
    `Qualification: ${qualLine}`,
  ];
  if (publicUrl) descParts.push(`Event Details: ${String(publicUrl).trim()}`);

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Smarter.Poker//Club Commander Free Rolls//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:freeroll-${uidBase}@commander.smarter.poker`,
    `DTSTAMP:${formatIcsUtcTimestamp(nowMs, nowMs)}`,
    `DTSTART:${formatIcsUtcTimestamp(startMs, nowMs)}`,
    `DTEND:${formatIcsUtcTimestamp(endMs, nowMs)}`,
    `SUMMARY:${escapeIcsText(summaryTitle)}`,
    `LOCATION:${escapeIcsText(clubTitle)}`,
    `DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`,
  ];

  if (publicUrl && String(publicUrl).trim()) {
    lines.push(`URL:${escapeIcsText(String(publicUrl).trim())}`);
  }

  lines.push(
    'BEGIN:VALARM',
    'TRIGGER:-PT2H',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(`Reminder: ${summaryTitle} Starts In 2 Hours At ${clubTitle}`)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR'
  );

  return lines.join('\r\n');
}

/**
 * Downloads a freeroll `.ics` calendar file in the browser (no-op in SSR/Node).
 */
export function downloadFreerollIcs(freeroll = {}, options = {}) {
  const normalizedOpts = normalizeExportOptions(options);
  const ics = buildFreerollIcsEvent(freeroll, normalizedOpts);
  const rawSlug = String(freeroll?.name || 'club-freeroll')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  const filename = `${rawSlug || 'club-freeroll'}.ics`;

  if (
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return { ok: false, filename, ics };
  }

  try {
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    }, 250);
    return { ok: true, filename, ics };
  } catch {
    return { ok: false, filename, ics };
  }
}

export const downloadFreerollCalendarIcs = downloadFreerollIcs;

/* -------------------------------------------------------------------------- */
/*  1-Click Social Story / Feed Card (1080x1920 9:16 SVG) & Auto-Caption      */
/* -------------------------------------------------------------------------- */

function computeBubbleSnapshot(freeroll, settings, rows = []) {
  const list = Array.isArray(rows) ? rows : [];
  const qType = freeroll?.qualification_type || 'cash_hours';
  const threshold = Math.max(0, Number(freeroll?.qualification_threshold) || 0);
  const ptsThreshold = Math.max(0, Number(settings?.points_threshold) || threshold);
  const windowHours = Math.max(0.5, Number(settings?.bubble_nudge?.within_hours) || 2);
  const windowPoints = Math.max(10, Number(settings?.bubble_nudge?.within_points) || 50);

  let qualifiedCount = 0;
  let bubbleCount = 0;

  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    if (r.is_qualified && !r.is_alternate) {
      qualifiedCount += 1;
      continue;
    }
    if (qType === 'tournament_points' && ptsThreshold > 0) {
      const gapPts = ptsThreshold - (Number(r.points_earned) || 0);
      if (gapPts > 0 && gapPts <= windowPoints) bubbleCount += 1;
    } else if ((qType === 'cash_hours' || qType === 'hybrid') && threshold > 0) {
      const gapHrs = threshold - (Number(r.hours_logged) || 0);
      if (gapHrs > 0 && gapHrs <= windowHours) bubbleCount += 1;
    }
  }

  const bubbleUnitLabel =
    qType === 'tournament_points'
      ? `${windowPoints} Points`
      : `${windowHours} ${windowHours === 1 ? 'Hour' : 'Hours'}`;

  const bubbleHeadline =
    bubbleCount > 0
      ? `${bubbleCount} ${bubbleCount === 1 ? 'Player' : 'Players'} Within ${bubbleUnitLabel} Of Qualifying!`
      : qualifiedCount > 0
        ? `${qualifiedCount} ${qualifiedCount === 1 ? 'Player' : 'Players'} Already Locked In!`
        : 'Seats Are Wide Open - Start Logging Live Play Now!';

  return {
    qualifiedCount,
    bubbleCount,
    windowHours,
    windowPoints,
    bubbleUnitLabel,
    bubbleHeadline,
  };
}

/**
 * Generates ready-to-post Instagram / Facebook / X copy highlighting guarantee,
 * hours/points needed, hours remaining before cutoff, and live bubble count.
 */
export function buildFreerollSocialCaption(
  freeroll = {},
  rows = [],
  rawOptions = {}
) {
  const { venueName = '', nowMs = Date.now() } = normalizeExportOptions(rawOptions);
  const safeFreeroll = freeroll && typeof freeroll === 'object' ? freeroll : {};
  const settings = normalizeFreerollSettings(safeFreeroll.settings);
  const list = Array.isArray(rows) ? rows : [];
  const clubTitle = String(
    venueName || safeFreeroll.venue_name || 'Club Commander Poker Room'
  ).trim() || 'Club Commander Poker Room';
  const eventName = String(safeFreeroll.name || 'Club Free Roll').trim() || 'Club Free Roll';
  const totalHours = list.reduce((s, r) => s + (Number(r?.hours_logged) || 0), 0);
  const prog = computeProgressivePool(safeFreeroll, totalHours);
  const effectivePool = Math.max(
    prog.effectivePrizePool,
    (Number(safeFreeroll.prize_pool) || 0) + (Number(safeFreeroll.progressive_pool_accrued) || 0)
  );
  const prizeLine = effectivePool > 0 ? `${formatMoney(effectivePool)} Guaranteed Prize Pool` : 'Free Entry Member Event';
  const qualLine = buildQualificationSummaryLine(safeFreeroll, settings);
  const { fullLabel: eventDateLabel } = formatEventDateParts(safeFreeroll.scheduled_date);

  const cutoffRaw = safeFreeroll.qualification_end || safeFreeroll.scheduled_date || null;
  const cutoffMs = cutoffRaw ? Date.parse(cutoffRaw) : NaN;
  let cutoffLine = 'Qualification Window Open Now';
  if (Number.isFinite(cutoffMs)) {
    const diffHours = Math.max(0, Math.ceil((cutoffMs - nowMs) / 3600000));
    if (diffHours > 0 && diffHours <= 168) {
      cutoffLine = `${diffHours} ${diffHours === 1 ? 'Hour' : 'Hours'} Remaining Before Qualification Cutoff`;
    } else if (diffHours > 168) {
      const days = Math.ceil(diffHours / 24);
      cutoffLine = `${days} Days Remaining Before Qualification Cutoff`;
    } else {
      cutoffLine = 'Final Qualification Cutoff Reached - Event Starting Soon';
    }
  }

  const bubble = computeBubbleSnapshot(safeFreeroll, settings, list);

  const lines = [
    `${clubTitle} · ${eventName}`,
    `${prizeLine} · ${eventDateLabel}`,
    `How To Qualify: ${qualLine}`,
    cutoffLine,
    bubble.bubbleHeadline,
  ];

  if (bubble.qualifiedCount > 0 && bubble.bubbleCount > 0) {
    lines.push(`${bubble.qualifiedCount} Qualified Seats Already Claimed - Lock Yours At The Tables Today!`);
  }

  return lines.join('\n');
}

/**
 * Builds a 1080x1920 (9:16) Instagram/Facebook Story SVG strictly using #SMARTERDESIGN hexes
 * (`#0D192E`, `#132240`, `#0F1E36`, `#1054AE`, `#BDD0E2`, `#F2F7FF`, `#EBF3FF`, `#445E77`, `#FFFFFF`).
 */
export function buildFreerollSocialStorySvg(
  freeroll = {},
  rows = [],
  rawOptions = {}
) {
  const { venueName = '' } = normalizeExportOptions(rawOptions);
  const safeFreeroll = freeroll && typeof freeroll === 'object' ? freeroll : {};
  const settings = normalizeFreerollSettings(safeFreeroll.settings);
  const list = Array.isArray(rows) ? rows : [];
  const spec = buildFlyerSpec(safeFreeroll, venueName);
  const totalHours = list.reduce((s, r) => s + (Number(r?.hours_logged) || 0), 0);
  const prog = computeProgressivePool(safeFreeroll, totalHours);
  const effectivePool = Math.max(
    prog.effectivePrizePool,
    (Number(safeFreeroll.prize_pool) || 0) + (Number(safeFreeroll.progressive_pool_accrued) || 0)
  );
  const prizeCallout = effectivePool > 0 ? `${formatMoney(effectivePool)} GTD` : 'FREE ENTRY';
  const bubble = computeBubbleSnapshot(safeFreeroll, settings, list);
  const primaryStack = spec.stackTiers[0]?.chipsLabel || '15,000 Chips';
  const bonusHighlight = spec.bonusChipsLines[0] || 'Check In Early At The Podium For Seat Draw';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920" role="img" aria-label="${escapeHtml(spec.eventName)} Story Card">
  <defs>
    <linearGradient id="sdStoryBg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0D192E" />
      <stop offset="50%" stop-color="#132240" />
      <stop offset="100%" stop-color="#0D192E" />
    </linearGradient>
    <linearGradient id="sdCobaltHero" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1054AE" />
      <stop offset="100%" stop-color="#132240" />
    </linearGradient>
  </defs>

  <rect x="0" y="0" width="1080" height="1920" fill="url(#sdStoryBg)" />
  <rect x="36" y="36" width="1008" height="1848" rx="36" fill="none" stroke="#445E77" stroke-width="4" />

  <rect x="76" y="92" width="928" height="96" rx="22" fill="#1054AE" />
  <text x="540" y="150" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="32" font-weight="800">${escapeHtml(spec.clubHeader.slice(0, 42))}</text>

  <rect x="370" y="226" width="340" height="58" rx="29" fill="#0F1E36" stroke="#BDD0E2" stroke-width="2" />
  <text x="540" y="264" text-anchor="middle" fill="#F2F7FF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="24" font-weight="900">CLUB FREE ROLL</text>

  <text x="540" y="366" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="56" font-weight="900">${escapeHtml(spec.eventName.slice(0, 32))}</text>

  <rect x="84" y="428" width="912" height="250" rx="28" fill="url(#sdCobaltHero)" stroke="#BDD0E2" stroke-width="3" />
  <text x="540" y="556" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="102" font-weight="900">${escapeHtml(prizeCallout)}</text>
  <text x="540" y="628" text-anchor="middle" fill="#EBF3FF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="28" font-weight="700">${escapeHtml(spec.fullDateLabel)}</text>

  <rect x="84" y="724" width="912" height="188" rx="24" fill="#0F1E36" stroke="#1054AE" stroke-width="3" />
  <text x="540" y="782" text-anchor="middle" fill="#BDD0E2" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="22" font-weight="800">LIVE QUALIFICATION BUBBLE</text>
  <text x="540" y="846" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="34" font-weight="900">${escapeHtml(bubble.bubbleHeadline.slice(0, 48))}</text>
  <text x="540" y="890" text-anchor="middle" fill="#F2F7FF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="22" font-weight="700">${escapeHtml(`${bubble.qualifiedCount} Qualified Seats Locked In`)}</text>

  <rect x="84" y="954" width="912" height="220" rx="24" fill="#0D192E" stroke="#445E77" stroke-width="2" />
  <text x="540" y="1012" text-anchor="middle" fill="#BDD0E2" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="22" font-weight="800">HOW TO QUALIFY (${escapeHtml(spec.qualificationTitle.toUpperCase())})</text>
  <text x="540" y="1084" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="36" font-weight="800">${escapeHtml(spec.qualificationSummary.slice(0, 44))}</text>
  <text x="540" y="1140" text-anchor="middle" fill="#EBF3FF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="24" font-weight="700">${escapeHtml(spec.formatLine.slice(0, 64))}</text>

  <rect x="84" y="1216" width="912" height="230" rx="24" fill="#0F1E36" stroke="#445E77" stroke-width="2" />
  <text x="540" y="1274" text-anchor="middle" fill="#BDD0E2" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="22" font-weight="800">STARTING STACK &amp; BONUS CHIPS</text>
  <text x="540" y="1348" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="48" font-weight="900">${escapeHtml(primaryStack)}</text>
  <text x="540" y="1408" text-anchor="middle" fill="#F2F7FF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="24" font-weight="700">${escapeHtml(bonusHighlight.slice(0, 62))}</text>

  ${spec.sponsor.enabled && spec.sponsor.name ? `<rect x="130" y="1490" width="820" height="108" rx="20" fill="#132240" stroke="#1054AE" stroke-width="2" />
  <text x="540" y="1554" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="28" font-weight="800">PRESENTED BY ${escapeHtml(spec.sponsor.name.toUpperCase().slice(0, 36))}</text>` : ''}

  <rect x="160" y="1654" width="760" height="92" rx="46" fill="#1054AE" />
  <text x="540" y="1711" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="30" font-weight="900">JOIN THE WAITLIST &amp; LOCK YOUR SEAT</text>

  <text x="540" y="1828" text-anchor="middle" fill="#BDD0E2" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="22" font-weight="700">Powered By Smarter.Poker Club Commander</text>
</svg>`;
}

/**
 * Downloads the 1080x1920 9:16 Social Story Card in the browser (no-op in SSR/Node).
 */
export function downloadFreerollSocialStory(freeroll = {}, rows = [], options = {}) {
  const normalizedOpts = normalizeExportOptions(options);
  const svg = buildFreerollSocialStorySvg(freeroll, rows, normalizedOpts);
  const rawSlug = String(freeroll?.name || 'freeroll-story')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  const filename = `${rawSlug || 'freeroll-story'}-story.svg`;

  if (
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return { ok: false, filename, svg };
  }

  try {
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    }, 250);
    return { ok: true, filename, svg };
  } catch {
    return { ok: false, filename, svg };
  }
}
