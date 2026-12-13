/**
 * Official Printable Structure Sheet Generator
 * Opens a clean print-ready HTML document for any tournament template or event,
 * complete with buy-in breakdown, starting stack & chipset barrels, max-late-reg BB,
 * TDA 2024 rules, redraw schedule, full blind/color-up/dinner/bag-and-tag ladder,
 * and preset payout percentages.
 */
import {
  formatTournamentCurrency,
  simulateTournamentRun,
  calculateChipsetBreakdown,
  computePayoutPreset,
  getDefaultPayoutPreset,
  getDefaultTableMax,
  getDefaultRedrawLevels,
} from './tournamentAnalytics';
import { getGameVariantLabel } from '../../components/commander/tournaments/tournamentTemplates';

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildPrintableStructureSheetHtml(template = {}, { venueName = 'Club Commander', expectedEntries = 60 } = {}) {
  const levels = Array.isArray(template.blind_structure) ? template.blind_structure : [];
  const currency = template.currency || template.settings?.currency || 'USD';
  const gv = template.game_variant || template.variant || template.settings?.game_variant || 'nlh';
  const tableMax = template.table_max || template.settings?.table_max || getDefaultTableMax(gv, template.tournament_type);
  const redraws = Array.isArray(template.redraw_levels) && template.redraw_levels.length > 0
    ? template.redraw_levels
    : (Array.isArray(template.settings?.redraw_levels) ? template.settings.redraw_levels : getDefaultRedrawLevels(tableMax));
  const startingChips = Number(template.starting_chips) || 20000;
  const lateReg = Number(template.late_registration_levels) || 0;
  const buyin = Number(template.buyin_amount) || 0;
  const fee = Number(template.buyin_fee) || 0;
  const bounty = Number(template.bounty_amount) || 0;
  const shotClock = template.shot_clock || template.settings?.shot_clock || null;
  const dealerBonus = template.dealer_bonus || template.settings?.dealer_bonus || null;
  const payoutPresetId = template.payout_preset || template.settings?.payout_preset || getDefaultPayoutPreset(template);

  const sim = simulateTournamentRun({
    startingChips,
    expectedEntries,
    blindStructure: levels,
    lateRegLevels: lateReg,
    dealerBonusChips: dealerBonus?.enabled ? dealerBonus.chips : 0,
  });

  const chipset = calculateChipsetBreakdown({
    startingChips,
    expectedEntries,
    blindStructure: levels,
  });

  const payoutPreview = computePayoutPreset(payoutPresetId, expectedEntries, 0);
  // Keep the exact payout curve and percentages. Only its public title changes.
  const payoutLabel = {
    wsop_15: 'Top 15%',
    wpt_prime_12_5: 'Top 12.5%',
    mspt_11: 'Top 11%',
  }[payoutPreview.preset] || payoutPreview.label;
  const hasLimits = levels.some((r) => !r?.is_break && Number(r?.big_bet) > 0);

  let playNum = 0;
  const rowsHtml = levels.map((row) => {
    if (row?.is_break) {
      const isDinner = Boolean(row.is_dinner_break) || /dinner/i.test(String(row.label || ''));
      const isDay = Boolean(row.is_day_break) || /bag\s*&\s*tag|end\s+of\s+day/i.test(String(row.label || ''));
      const tag = isDay ? 'BAG &amp; TAG' : (isDinner ? 'DINNER BREAK' : 'BREAK');
      const labelStr = String(row.label || 'Break');
      const colorUpSuffix = row.color_up && !/color[\s-]*up/i.test(labelStr)
        ? ` &middot; Color Up ${esc(row.color_up >= 1000 ? `${row.color_up / 1000}Ks` : `${row.color_up}s`)}`
        : '';
      return `<tr class="brk ${isDay ? 'day' : isDinner ? 'dinner' : ''}">
        <td><strong>${tag}</strong></td>
        <td colspan="${hasLimits ? 4 : 3}">${esc(labelStr)}${colorUpSuffix}</td>
        <td class="num"><strong>${Number(row.duration ?? row.duration_minutes ?? 10)}m</strong></td>
      </tr>`;
    }
    playNum += 1;
    const isLr = lateReg > 0 && playNum === lateReg;
    return `<tr>
      <td>${playNum}${isLr ? ' <span class="badge">LR Ends</span>' : ''}</td>
      <td class="num">${Number(row.small_blind || 0).toLocaleString()}</td>
      <td class="num"><strong>${Number(row.big_blind || 0).toLocaleString()}</strong></td>
      <td class="num">${Number(row.ante || 0) > 0 ? Number(row.ante).toLocaleString() : '-'}</td>
      ${hasLimits ? `<td class="num">${Number(row.small_bet || row.big_blind || 0).toLocaleString()}/${Number(row.big_bet || (row.big_blind || 0) * 2).toLocaleString()}${Number(row.bring_in) > 0 ? ` (BI ${Number(row.bring_in).toLocaleString()})` : ''}</td>` : ''}
      <td class="num">${Number(row.duration ?? row.duration_minutes ?? 0)}m</td>
    </tr>`;
  }).join('');

  const barrelText = chipset.perPlayer
    .map((b) => `${b.count} x ${b.denomination >= 1000 ? `${b.denomination / 1000}K` : b.denomination}`)
    .join(', ');

  const payoutList = payoutPreview.payouts
    .slice(0, 12)
    .map((p) => `<span><strong>#${p.place}:</strong> ${p.percentage}%</span>`)
    .join(' &nbsp;&middot;&nbsp; ');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(template.name || 'Tournament Structure Sheet')}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; margin: 20px; color: #0b1626; font-size: 11px; }
  .header { border-bottom: 2px solid #0b1626; padding-bottom: 10px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; }
  h1 { margin: 0; font-size: 18px; }
  .sub { color: #3d5168; margin-top: 3px; font-size: 11px; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
  .box { border: 1px solid #cbd5e1; border-radius: 6px; padding: 6px 8px; }
  .box label { display: block; font-size: 9px; text-transform: uppercase; color: #475569; letter-spacing: .04em; }
  .box strong { font-size: 13px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { border-bottom: 1px solid #e2e8f0; padding: 4px 6px; text-align: left; }
  th { background: #0f172a; color: #fff; font-size: 10px; text-transform: uppercase; }
  th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr.brk { background: #f1f5f9; }
  tr.brk.dinner { background: #dbeafe; }
  tr.brk.day { background: #bfdbfe; }
  .badge { display: inline-block; background: #0f172a; color: #fff; font-size: 9px; padding: 1px 4px; border-radius: 3px; margin-left: 4px; }
  .rules { margin-top: 12px; padding: 8px; border: 1px solid #cbd5e1; border-radius: 6px; background: #f8fafc; line-height: 1.5; }
  .print-btn { padding: 6px 14px; background: #1054AE; color: #fff; border: 0; border-radius: 6px; font-weight: 600; cursor: pointer; }
  @media print { .no-print { display: none !important; } body { margin: 10px; } }
</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>${esc(template.name || 'Tournament Structure')}</h1>
      <div class="sub">${esc(venueName)} &middot; ${esc(getGameVariantLabel(gv))} &middot; ${tableMax}-Max${template.flight_label ? ` &middot; ${esc(template.flight_label)}` : ''}</div>
    </div>
    <div class="no-print" style="font-size:11px;color:#3d5168;">Press Cmd/Ctrl + P To Print Or Save PDF</div>
  </div>
  <div class="grid">
    <div class="box"><label>Buy-In + Fee</label><strong>${buyin === 0 && fee === 0 ? 'Freeroll' : `${esc(formatTournamentCurrency(buyin, currency))}+${esc(formatTournamentCurrency(fee, currency))}`}${bounty > 0 ? ` (${esc(formatTournamentCurrency(bounty, currency))} Bounty)` : ''}</strong></div>
    <div class="box"><label>Starting Stack</label><strong>${startingChips.toLocaleString()} (${sim.startingBB} BB)</strong></div>
    <div class="box"><label>Late Registration</label><strong>${lateReg > 0 ? `Thru L${lateReg} (Max LR ${sim.maxLateRegBB} BB)` : 'None'}</strong></div>
    <div class="box"><label>Est. Runtime (${expectedEntries} Ent.)</label><strong>${esc(sim.projectedFinishLabel)} (~L${sim.projectedFinishLevel})</strong></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Level</th>
        <th class="num">Small Blind</th>
        <th class="num">Big Blind</th>
        <th class="num">Ante</th>
        ${hasLimits ? '<th class="num">Limits</th>' : ''}
        <th class="num">Duration</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="rules">
    <div><strong>Starting Chip Barrels:</strong> ${esc(barrelText || 'Standard Room Set')} (${chipset.totalRacks} Racks For ~${chipset.totalBuyins} Total Buy-Ins)</div>
    <div><strong>Rules &amp; Redraws:</strong> TDA 2024 Rules &middot; ${tableMax}-Max &middot; Redraws At ${esc(redraws.join(' / '))} Players${shotClock?.enabled ? ` &middot; ${shotClock.seconds || 30}s Action Shot Clock (${shotClock.time_bank_chips || 0} Time Banks)` : ''}${dealerBonus?.enabled ? ` &middot; Optional Dealer Bonus ${esc(formatTournamentCurrency(dealerBonus.cost, currency))} For +${Number(dealerBonus.chips).toLocaleString()} Chips` : ''}</div>
    <div><strong>Payout Schedule (${esc(payoutLabel)}):</strong> ${payoutList}</div>
    ${template.structure_notes ? `<div><strong>Notes:</strong> ${esc(template.structure_notes)}</div>` : ''}
  </div>
</body>
</html>`;
}

export function openPrintableStructureSheet(template, options = {}) {
  if (typeof window === 'undefined') return false;
  const html = buildPrintableStructureSheetHtml(template, options);
  // Open a local blank document and detach the opener before writing to it.
  // The noopener feature returns null even when the browser opened the window.
  const win = window.open('about:blank', '_blank', 'width=900,height=1050');
  if (!win) return false;
  win.opener = null;
  win.document.open();
  win.document.write(html);
  win.document.close();
  setTimeout(() => {
    try { win.print(); } catch { /* user may close window before print fires */ }
  }, 250);
  return true;
}
