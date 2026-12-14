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
} from './freerollOperations';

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
      ? `Table ${seatDrawTable} / Seat ${seatDrawSeat}`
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
            { label: 'Seat Draw', value: seatText },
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

  if (typeof window === 'undefined') return { ok: false, method: 'none' };
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Free Roll Seat Voucher</title>
  <style>
    body { font-family: 'Courier New', Courier, monospace; width: 300px; margin: 12px auto; color: #0D192E; font-size: 13px; }
    h1 { font-size: 16px; text-align: center; margin: 0 0 4px; }
    h2 { font-size: 13px; text-align: center; margin: 0 0 10px; border-bottom: 2px solid #0D192E; padding-bottom: 6px; }
    .row { display: flex; justify-content: space-between; margin: 5px 0; gap: 8px; }
    .total { border-top: 1px dashed #0D192E; margin-top: 8px; padding-top: 6px; font-weight: 700; display: flex; justify-content: space-between; font-size: 14px; }
    .footer { text-align: center; margin-top: 12px; border-top: 1px dashed #0D192E; padding-top: 8px; font-size: 11px; }
    @media print { body { margin: 0; } }
  </style>
</head>
<body>
  <h1>${escapeHtml(clubTitle)}</h1>
  <h2>FREE ROLL SEAT VOUCHER</h2>
  <div class="row"><span>Event</span><strong>${escapeHtml(eventName)}</strong></div>
  <div class="row"><span>Player</span><strong>${escapeHtml(playerName)}</strong></div>
  <div class="row"><span>Tier</span><strong>${escapeHtml(tierLabel)}</strong></div>
  <div class="row"><span>Seat Draw</span><strong>${escapeHtml(seatText)}</strong></div>
  <div class="row"><span>Base Stack</span><strong>${escapeHtml(formatChips(startingChips))}</strong></div>
  ${Number(bonusChips) > 0 ? `<div class="row"><span>Bonus Chips</span><strong>+${escapeHtml(formatChips(bonusChips))}</strong></div>` : ''}
  <div class="total"><span>TOTAL STACK</span><span>${escapeHtml(formatChips(totalChips))}</span></div>
  <div class="footer">Present At Podium For Chip Distribution<br />Smarter.Poker Club Commander</div>
</body>
</html>`;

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
    return { ok: true, method: 'browser_window' };
  }
  return { ok: false, method: 'blocked' };
}
