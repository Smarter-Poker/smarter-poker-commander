/**
 * Official Printable Structure Sheet, Series Schedule Brochure & ICM Deal Sign-Off Generators
 * (Championship Print Style - CSP-Compliant, Zero Inline Event Handlers)
 */
import {
  formatTournamentCurrency,
  simulateTournamentRun,
  calculateChipsetBreakdown,
  computePayoutPreset,
  getDefaultPayoutPreset,
  getDefaultTableMax,
  getDefaultRedrawLevels,
  normalizeShotClockConfig,
  translatePublicTournamentLabel,
  buildTaxComplianceFormsSummary,
  summarizeFestivalSeries,
} from './tournamentAnalytics';
import {
  buildFinalTableDealComparison,
  buildPreRegistrationFastTrackToken,
  buildAnnualPlayerWinLossStatement as baseBuildAnnualPlayerWinLossStatement,
  buildWinnerPressAndSocialPack,
} from './tournamentOperationsWave5';

function roundAnnualMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function normalizeAnnualCashSummary(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const buyInTotal = roundAnnualMoney(Math.max(0, Number(raw.buyInTotal ?? raw.buy_in_total ?? 0) || 0));
  const cashOutTotal = roundAnnualMoney(Math.max(0, Number(raw.cashOutTotal ?? raw.cash_out_total ?? 0) || 0));
  const netCashWinLoss = raw.netCashWinLoss !== undefined && raw.netCashWinLoss !== null
    ? roundAnnualMoney(Number(raw.netCashWinLoss) || 0)
    : raw.net_cash_win_loss !== undefined && raw.net_cash_win_loss !== null
      ? roundAnnualMoney(Number(raw.net_cash_win_loss) || 0)
      : roundAnnualMoney(cashOutTotal - buyInTotal);
  const sessionCount = Math.max(0, Math.trunc(Number(raw.sessionCount ?? raw.session_count ?? 0) || 0));
  return {
    buyInTotal,
    cashOutTotal,
    netCashWinLoss,
    sessionCount,
  };
}

export function normalizeAnnualW2gSummary(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const formsCount = Math.max(0, Math.trunc(Number(raw.formsCount ?? raw.forms_count ?? 0) || 0));
  const reportableGrossTotal = roundAnnualMoney(
    Math.max(0, Number(raw.reportableGrossTotal ?? raw.reportable_gross_total ?? 0) || 0),
  );
  const federalWithheldTotal = roundAnnualMoney(
    Math.max(0, Number(raw.federalWithheldTotal ?? raw.federal_withheld_total ?? 0) || 0),
  );
  return {
    formsCount,
    reportableGrossTotal,
    federalWithheldTotal,
  };
}

export function buildAnnualPlayerWinLossStatement(rawOpts = {}) {
  const opts = rawOpts && typeof rawOpts === 'object' ? rawOpts : {};
  const base = baseBuildAnnualPlayerWinLossStatement(opts);
  const netWinLoss = roundAnnualMoney(Number(base.net_profit_loss) || 0);
  const cashSummary = normalizeAnnualCashSummary(opts.cashSummary ?? opts.cash_summary);
  const w2gSummary = normalizeAnnualW2gSummary(opts.w2gSummary ?? opts.w2g_summary);

  if (!cashSummary && !w2gSummary) {
    return base;
  }

  const netCash = cashSummary ? cashSummary.netCashWinLoss : 0;
  const combinedNetWinLoss = roundAnnualMoney(netWinLoss + netCash);

  return {
    ...base,
    netWinLoss,
    combinedNetWinLoss,
    ...(cashSummary ? { cashSummary } : {}),
    ...(w2gSummary ? { w2gSummary } : {}),
  };
}
import { generateQrSvg } from './qrSvg';
import { getGameVariantLabel } from '../../components/commander/tournaments/tournamentTemplates';
import { isReportable } from './w2gRules';

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeFormatDate(val, opts = undefined, fallback = '') {
  if (val === null || val === undefined || val === '') return fallback;
  const d = val instanceof Date ? val : new Date(val);
  if (!Number.isFinite(d.getTime())) return fallback;
  return opts ? d.toLocaleDateString('en-US', opts) : d.toLocaleDateString('en-US');
}

function safeFormatTime(val, opts = { hour: 'numeric', minute: '2-digit' }, fallback = '') {
  if (val === null || val === undefined || val === '') return fallback;
  const d = val instanceof Date ? val : new Date(val);
  if (!Number.isFinite(d.getTime())) return fallback;
  return opts ? d.toLocaleTimeString('en-US', opts) : d.toLocaleTimeString('en-US');
}

function safeFormatDateTime(val, fallbackVal = null) {
  const d = val ? (val instanceof Date ? val : new Date(val)) : new Date();
  const resolved = Number.isFinite(d.getTime()) ? d : (fallbackVal instanceof Date ? fallbackVal : new Date());
  if (!Number.isFinite(resolved.getTime())) return '';
  return `${safeFormatDate(resolved)} ${safeFormatTime(resolved, { hour: 'numeric', minute: '2-digit' })}`.trim();
}

function safeOrigin(optionsOrigin) {
  if (typeof optionsOrigin === 'string' && /^https?:\/\//i.test(optionsOrigin.trim())) {
    return optionsOrigin.trim().replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return 'https://commander.smarter.poker';
}

function renderQrBlock(url, caption, size = 84) {
  if (!url) return '';
  let svg = '';
  try {
    svg = generateQrSvg(url, { size, quietZone: 3, fg: '#0A1829', bg: '#FFFFFF', title: caption });
  } catch {
    return '';
  }
  return `<div class="qr-card">
    <div class="qr-svg">${svg}</div>
    <div class="qr-caption">${esc(caption)}</div>
  </div>`;
}

function openPrintPopup(html, width = 900, height = 1050) {
  if (typeof window === 'undefined') return false;
  // Open a local blank document and detach the opener before writing to it.
  // The noopener feature returns null even when the browser opened the window.
  const win = window.open('about:blank', '_blank', `width=${width},height=${height}`);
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

const SHARED_PRINT_CSS = `
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; margin: 20px; color: #0A1829; font-size: 11px; background: #FFFFFF; }
  .header { border-bottom: 2px solid #0A1829; padding-bottom: 10px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; gap: 14px; }
  h1 { margin: 0; font-size: 18px; color: #0A1829; }
  .sub { color: #445E77; margin-top: 3px; font-size: 11px; }
  .qr-card { display: flex; align-items: center; gap: 8px; border: 1px solid #445E77; border-radius: 8px; padding: 5px 8px; background: #FFFFFF; flex-shrink: 0; }
  .qr-svg { width: 76px; height: 76px; display: flex; align-items: center; justify-content: center; }
  .qr-svg svg { width: 76px; height: 76px; display: block; }
  .qr-caption { max-width: 112px; font-size: 9px; font-weight: 700; line-height: 1.3; color: #0A1829; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
  .box { border: 1px solid #A9BDD1; border-radius: 6px; padding: 6px 8px; background: #F2F7FF; }
  .box label { display: block; font-size: 9px; text-transform: uppercase; color: #445E77; letter-spacing: .04em; font-weight: 700; }
  .box strong { font-size: 13px; color: #0A1829; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { border-bottom: 1px solid #A9BDD1; padding: 5px 6px; text-align: left; }
  th { background: #0A1829; color: #FFFFFF; font-size: 10px; text-transform: uppercase; }
  th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr.brk { background: #F2F7FF; }
  tr.brk.dinner { background: #E3EFFC; }
  tr.brk.day { background: #D2E4F8; }
  .badge { display: inline-block; background: #1054AE; color: #FFFFFF; font-size: 9px; padding: 1px 5px; border-radius: 3px; margin-left: 4px; font-weight: 700; }
  .badge-alert { display: inline-block; background: #EF4444; color: #FFFFFF; font-size: 9px; padding: 1px 5px; border-radius: 3px; font-weight: 700; }
  .rules { margin-top: 12px; padding: 8px 10px; border: 1px solid #A9BDD1; border-radius: 6px; background: #F2F7FF; line-height: 1.55; }
  .notice-w2g { margin-top: 12px; padding: 10px 12px; border: 2px solid #EF4444; border-radius: 6px; background: #FFF5F5; color: #0A1829; line-height: 1.5; }
  .sig-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 20px; margin-top: 22px; }
  .sig-block { padding-top: 26px; border-bottom: 1.5px solid #0A1829; }
  .sig-label { margin-top: 4px; font-size: 10px; font-weight: 700; color: #445E77; text-transform: uppercase; }
  .sig-inline { min-width: 140px; border-bottom: 1px solid #0A1829; display: inline-block; height: 14px; }
  .print-hint { font-size: 10px; color: #445E77; margin-top: 4px; }
  @media print { .no-print { display: none !important; } body { margin: 10px; } }
`;

export function buildPrintableStructureSheetHtml(
  template = {},
  { venueName = 'Club Commander', expectedEntries = 60, origin = null, publicUrl = null, lang = 'en' } = {}
) {
  const htmlLang = String(lang || 'en').toLowerCase() === 'es' ? 'es' : 'en';
  const tr = (label) => translatePublicTournamentLabel(label, htmlLang);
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
  const shotClock = normalizeShotClockConfig(template);
  const dealerBonus = template.dealer_bonus || template.settings?.dealer_bonus || null;
  const payoutPresetId = template.payout_preset || template.settings?.payout_preset || getDefaultPayoutPreset(template);

  const baseOrigin = safeOrigin(origin);
  const qrUrl = publicUrl
    || (template.id
      ? `${baseOrigin}/commander/tournaments/${encodeURIComponent(String(template.id))}/public`
      : `${baseOrigin}/commander/tournaments`);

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
      const tag = isDay
        ? 'BAG &amp; TAG'
        : (isDinner ? esc(tr('Dinner Break').toUpperCase()) : esc(tr('Break').toUpperCase()));
      const labelStr = String(row.label || tr('Break'));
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
    .map((b) => `${b.count} × ${b.denomination >= 1000 ? `${b.denomination / 1000}K` : b.denomination}`)
    .join(', ');

  const payoutList = payoutPreview.payouts
    .slice(0, 12)
    .map((p) => `<span><strong>#${p.place}:</strong> ${p.percentage}%</span>`)
    .join(' &nbsp;&middot;&nbsp; ');

  const titleFallback = tr('Official Structure Sheet');

  return `<!doctype html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8" />
<title>${esc(template.name || titleFallback)}</title>
<style>${SHARED_PRINT_CSS}</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>${esc(template.name || titleFallback)}</h1>
      <div class="sub">${esc(venueName)} &middot; ${esc(getGameVariantLabel(gv))} &middot; ${tableMax}-Max${template.flight_label ? ` &middot; ${esc(template.flight_label)}` : ''}</div>
      <div class="no-print print-hint">Press Cmd/Ctrl + P To Print Or Save PDF</div>
    </div>
    ${renderQrBlock(qrUrl, htmlLang === 'es' ? `${tr('Live Clock')} · ${tr('Payouts')}` : 'Scan For Live Clock, Payouts & Seat Card')}
  </div>
  <div class="grid">
    <div class="box"><label>Buy-In + Fee</label><strong>${buyin === 0 && fee === 0 ? 'Freeroll' : `${esc(formatTournamentCurrency(buyin, currency))}+${esc(formatTournamentCurrency(fee, currency))}`}${bounty > 0 ? ` (${esc(formatTournamentCurrency(bounty, currency))} Bounty)` : ''}</strong></div>
    <div class="box"><label>${esc(tr('Starting Stack'))}</label><strong>${startingChips.toLocaleString()} (${sim.startingBB} BB)</strong></div>
    <div class="box"><label>${esc(tr('Late Registration'))}</label><strong>${lateReg > 0 ? `Thru L${lateReg} (Max LR ${sim.maxLateRegBB} BB)` : 'None'}</strong></div>
    <div class="box"><label>${esc(htmlLang === 'es' ? `${tr('Estimated Finish')} (${expectedEntries})` : `Est. Runtime (${expectedEntries} Ent.)`)}</label><strong>${esc(sim.projectedFinishLabel)} (~L${sim.projectedFinishLevel})</strong></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>${esc(htmlLang === 'es' ? tr('Current Level') : 'Level')}</th>
        <th class="num">${esc(htmlLang === 'es' ? `${tr('Blinds')} (SB)` : 'Small Blind')}</th>
        <th class="num">${esc(htmlLang === 'es' ? `${tr('Blinds')} (BB)` : 'Big Blind')}</th>
        <th class="num">${esc(htmlLang === 'es' ? tr('Big Blind Ante') : 'Ante')}</th>
        ${hasLimits ? '<th class="num">Limits</th>' : ''}
        <th class="num">Duration</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="rules">
    <div><strong>Starting Chip Barrels:</strong> ${esc(barrelText || 'Standard Room Set')} (${chipset.totalRacks} Racks For ~${chipset.totalBuyins} Total Buy-Ins)</div>
    <div><strong>Rules &amp; Redraws:</strong> TDA 2024 Rules &middot; ${tableMax}-Max &middot; Redraws At ${esc(redraws.join(' / '))} Players${shotClock.enabled ? ` &middot; Table-Tablet Shot Clock: ${shotClock.seconds}s (${shotClock.time_bank_chips} Time Banks)` : ''}${dealerBonus?.enabled ? ` &middot; Optional Dealer Bonus ${esc(formatTournamentCurrency(dealerBonus.cost, currency))} For +${Number(dealerBonus.chips).toLocaleString()} Chips` : ''}</div>
    <div><strong>${esc(htmlLang === 'es' ? tr('Payouts') : 'Payout Schedule')} (${esc(payoutLabel)}):</strong> ${payoutList}</div>
    ${template.structure_notes ? `<div><strong>Notes:</strong> ${esc(template.structure_notes)}</div>` : ''}
  </div>
</body>
</html>`;
}

export function openPrintableStructureSheet(template, options = {}) {
  const html = buildPrintableStructureSheetHtml(template, options);
  return openPrintPopup(html, 900, 1050);
}

/**
 * Printable Multi-Event Series Schedule Brochure
 */
export function buildPrintableSeriesScheduleHtml(
  seriesName = 'Championship Series Schedule',
  events = [],
  { venueName = 'Club Commander', venueAddress = '', scheduleUrl = null, origin = null, currency = 'USD', notes = '', lang = 'en' } = {}
) {
  const htmlLang = String(lang || 'en').toLowerCase() === 'es' ? 'es' : 'en';
  const tr = (label) => translatePublicTournamentLabel(label, htmlLang);
  const list = Array.isArray(events) ? events : [];
  const baseOrigin = safeOrigin(origin);
  const qrUrl = scheduleUrl || `${baseOrigin}/commander/tournaments`;
  const totalGuarantee = list.reduce((sum, ev) => sum + (Number(ev?.guaranteed_pool ?? ev?.guarantee) || 0), 0);

  const rowsHtml = list.length === 0
    ? '<tr><td colspan="7" style="text-align:center;padding:16px;color:#445E77;">No Events Scheduled Yet</td></tr>'
    : list.map((ev, idx) => {
        const dateStr = ev?.date_label || safeFormatDate(ev?.scheduled_start, { weekday: 'short', month: 'short', day: 'numeric' }, 'TBD');
        const timeStr = ev?.time_label || safeFormatTime(ev?.scheduled_start, { hour: 'numeric', minute: '2-digit' }, 'TBD');
        const evCurrency = ev?.currency || ev?.settings?.currency || currency;
        const buyin = Number(ev?.buyin_amount) || 0;
        const fee = Number(ev?.buyin_fee) || 0;
        const gtd = Number(ev?.guaranteed_pool ?? ev?.guarantee) || 0;
        const stack = Number(ev?.starting_chips) || 0;
        const gv = ev?.game_variant || ev?.variant || ev?.settings?.game_variant || 'nlh';
        const fmt = [getGameVariantLabel(gv), ev?.tournament_type ? String(ev.tournament_type).replace(/_/g, ' ') : '', ev?.flight_label || ev?.settings?.flight_label || '']
          .filter(Boolean)
          .join(' · ');
        const shotClock = normalizeShotClockConfig(ev || {});

        return `<tr>
          <td><strong>#${esc(ev?.event_number || (idx + 1))}</strong></td>
          <td><div><strong>${esc(dateStr)}</strong></div><div style="color:#445E77;font-size:10px;">${esc(timeStr)}</div></td>
          <td>
            <div><strong>${esc(ev?.name || `Event ${idx + 1}`)}</strong></div>
            <div style="color:#445E77;font-size:10px;">${esc(fmt)}${shotClock.enabled ? ` &middot; Table-Tablet Shot Clock: ${shotClock.seconds}s` : ''}</div>
          </td>
          <td class="num"><strong>${buyin === 0 && fee === 0 ? 'Freeroll' : `${esc(formatTournamentCurrency(buyin, evCurrency))}${fee > 0 ? `+${esc(formatTournamentCurrency(fee, evCurrency))}` : ''}`}</strong></td>
          <td class="num">${gtd > 0 ? `<strong>${esc(formatTournamentCurrency(gtd, evCurrency))}</strong>` : '-'}</td>
          <td class="num">${stack > 0 ? stack.toLocaleString() : '-'}</td>
          <td class="num">${Number(ev?.late_registration_levels) > 0 ? `L${Number(ev.late_registration_levels)}` : '-'}</td>
        </tr>`;
      }).join('');

  return `<!doctype html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8" />
<title>${esc(seriesName)}</title>
<style>${SHARED_PRINT_CSS}</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>${esc(seriesName)}</h1>
      <div class="sub">${esc(venueName)}${venueAddress ? ` &middot; ${esc(venueAddress)}` : ''} &middot; ${list.length} Scheduled Event${list.length === 1 ? '' : 's'}${totalGuarantee > 0 ? ` &middot; ${esc(formatTournamentCurrency(totalGuarantee, currency))} ${esc(htmlLang === 'es' ? tr('Guarantee') : 'Total Guarantees')}` : ''}</div>
      <div class="no-print print-hint">Press Cmd/Ctrl + P To Print Or Save Series Brochure PDF</div>
    </div>
    ${renderQrBlock(qrUrl, htmlLang === 'es' ? `${tr('Live Clock')} · ${tr('Blind Structure')}` : 'Scan For Live Clocks, Structures & Seat Cards')}
  </div>
  <table>
    <thead>
      <tr>
        <th>Evt</th>
        <th>Date / Time</th>
        <th>Event &amp; Format</th>
        <th class="num">Buy-In</th>
        <th class="num">${esc(tr('Guarantee'))}</th>
        <th class="num">${esc(tr('Starting Stack'))}</th>
        <th class="num">${esc(htmlLang === 'es' ? tr('Late Registration') : 'Late Reg')}</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="rules">
    <div><strong>Official Series Notice:</strong> TDA 2024 Rules Govern All Events. Structures, Guarantees, And Starting Times Subject To Tournament Director Approval.</div>
    ${notes ? `<div><strong>Series Notes:</strong> ${esc(notes)}</div>` : ''}
  </div>
</body>
</html>`;
}

export function openPrintableSeriesSchedule(seriesName, events = [], options = {}) {
  const html = buildPrintableSeriesScheduleHtml(seriesName, events, options);
  return openPrintPopup(html, 960, 1050);
}

/**
 * Printable ICM / Chip-Chop Deal Sign-Off Sheet
 */
export function buildPrintableDealSheetHtml(
  tournament = {},
  dealResult = {},
  { venueName = 'Club Commander', directorName = '', origin = null } = {}
) {
  const currency = tournament?.currency || tournament?.settings?.currency || 'USD';
  const buyinCost = (Number(tournament?.buyin_amount) || 0) + (Number(tournament?.buyin_fee) || 0);
  const players = Array.isArray(dealResult?.players) ? dealResult.players : [];
  const totalPool = Number(dealResult?.totalPool ?? dealResult?.total_pool ?? 0);
  const savedForFirst = Number(dealResult?.savedForFirst ?? dealResult?.saved_for_first ?? 0);
  const distributablePool = Number(dealResult?.distributablePool ?? dealResult?.distributable_pool ?? Math.max(0, totalPool - savedForFirst));
  const modeRaw = String(dealResult?.mode || 'icm').toLowerCase();
  const modeLabel = modeRaw === 'chip_chop' ? 'Chip Chop' : modeRaw === 'even' ? 'Even Split' : 'ICM (Malmuth-Harville)';
  const stamp = new Date();
  const totalChips = players.reduce((s, p) => s + (Number(p?.chips) || 0), 0);

  let anyW2G = false;
  const rowsHtml = players.map((p, idx) => {
    const chips = Number(p?.chips) || 0;
    const chipPct = p?.chipPct != null
      ? Number(p.chipPct).toFixed(2)
      : (totalChips > 0 ? ((chips / totalChips) * 100).toFixed(2) : '0.00');
    const agreed = Math.round(Number(p?.dealAmount ?? p?.agreedPayout ?? p?.amount ?? 0));
    const netProfit = agreed - buyinCost;
    const requiresW2G = isReportable('tournament_win', netProfit);
    if (requiresW2G) anyW2G = true;
    return `<tr>
      <td><strong>#${idx + 1}</strong></td>
      <td><strong>${esc(p?.name || p?.player_name || `Player ${idx + 1}`)}</strong></td>
      <td class="num">${chips.toLocaleString()}</td>
      <td class="num">${esc(chipPct)}%</td>
      <td class="num"><strong>${esc(formatTournamentCurrency(agreed, currency))}</strong></td>
      <td>${requiresW2G ? '<span class="badge-alert">W-2G Required</span>' : 'Standard'}</td>
      <td><span class="sig-inline"></span></td>
    </tr>`;
  }).join('');

  const baseOrigin = safeOrigin(origin);
  const qrUrl = tournament?.id
    ? `${baseOrigin}/commander/tournaments/${encodeURIComponent(String(tournament.id))}/public`
    : `${baseOrigin}/commander/tournaments`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Deal Sign-Off Sheet - ${esc(tournament?.name || 'Tournament')}</title>
<style>${SHARED_PRINT_CSS}</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>Official Tournament Deal Sign-Off Sheet</h1>
      <div class="sub">${esc(venueName)} &middot; ${esc(tournament?.name || 'Tournament')} &middot; ${esc(modeLabel)} &middot; ${esc(safeFormatDateTime(stamp))}</div>
      <div class="no-print print-hint">Press Cmd/Ctrl + P To Print Official Deal Agreement</div>
    </div>
    ${renderQrBlock(qrUrl, 'Scan For Official Tournament Record', 72)}
  </div>
  <div class="grid">
    <div class="box"><label>Deal Method</label><strong>${esc(modeLabel)}</strong></div>
    <div class="box"><label>Remaining Prize Pool</label><strong>${esc(formatTournamentCurrency(totalPool, currency))}</strong></div>
    <div class="box"><label>Saved For 1st Place</label><strong>${esc(formatTournamentCurrency(savedForFirst, currency))}</strong></div>
    <div class="box"><label>Distributed Now</label><strong>${esc(formatTournamentCurrency(distributablePool, currency))}</strong></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>#</th>
        <th>Player Name</th>
        <th class="num">Chip Stack</th>
        <th class="num">Chip %</th>
        <th class="num">Agreed Payout</th>
        <th>Tax Notice</th>
        <th>Player Signature</th>
      </tr>
    </thead>
    <tbody>${rowsHtml || '<tr><td colspan="7" style="text-align:center;padding:16px;color:#445E77;">No Players In Deal</td></tr>'}</tbody>
  </table>
  ${savedForFirst > 0 ? `<div class="rules"><strong>Play-For-First Provision:</strong> All signatories agree that <strong>${esc(formatTournamentCurrency(savedForFirst, currency))}</strong> plus the championship trophy/title remains in play for the eventual 1st place finisher.</div>` : ''}
  ${anyW2G ? `<div class="notice-w2g"><strong>IRS Form W-2G Tax Reporting Notice (Net Winnings &gt; $5,000):</strong> One or more agreed payouts exceed $5,000 net of the ${esc(formatTournamentCurrency(buyinCost, currency))} tournament buy-in. Valid government photo ID and SSN/ITIN are required at the cage prior to disbursement. Failure to provide TIN requires mandatory 24% federal backup withholding.</div>` : ''}
  <div class="rules">
    <div><strong>Binding Agreement:</strong> By signing above, all remaining players voluntarily and irrevocably agree to redistribute the remaining prize pool as itemized above in accordance with house policy and TDA 2024 rules.</div>
  </div>
  <div class="sig-grid">
    <div>
      <div class="sig-block"></div>
      <div class="sig-label">Tournament Director Signature${directorName ? ` (${esc(directorName)})` : ''}</div>
    </div>
    <div>
      <div class="sig-block"></div>
      <div class="sig-label">Cage / Floor Witness Signature &amp; Badge #</div>
    </div>
  </div>
</body>
</html>`;
}

export function openPrintableDealSheet(tournament, dealResult, options = {}) {
  const html = buildPrintableDealSheetHtml(tournament, dealResult, options);
  return openPrintPopup(html, 920, 1050);
}

/**
 * End-of-Day Master Vault Bag Manifest (CSP-Safe, XSS-Escaped)
 */
// Bag rows arrive from the print station form (bag_number / exact_chips) and from bag-and-tag
// records (seal_number / bag_seal_number / bag_tag, chip_count / bagged_chips / verified_chips).
function vaultBagNumber(row) {
  const v = row?.bag_number ?? row?.seal_number ?? row?.bag_seal_number ?? row?.bag_tag ?? '';
  return String(v ?? '').trim();
}

function vaultBagChips(row) {
  const raw = row?.exact_chips ?? row?.verified_chips ?? row?.chip_count ?? row?.bagged_chips ?? row?.current_chips ?? row?.chips ?? 0;
  return Number(raw) || 0;
}

export function buildPrintableVaultBagManifestHtml(
  tournament = {},
  baggedEntries = [],
  audit = {},
  { venueName = 'Club Commander', directorName = '', flightLabel = '', origin = null } = {}
) {
  const t = tournament && typeof tournament === 'object' ? tournament : {};
  const list = Array.isArray(baggedEntries) ? baggedEntries.filter(Boolean) : [];
  const auditObj = audit && typeof audit === 'object' ? audit : {};
  const stamp = new Date();
  const resolvedFlight = flightLabel || t.flight_label || t.settings?.flight_label || (t.current_day ? `Day ${t.current_day}` : 'End Of Day');

  const sortedBags = [...list].sort((a, b) => {
    const bagA = vaultBagNumber(a);
    const bagB = vaultBagNumber(b);
    if (bagA && bagB && bagA !== bagB) return bagA.localeCompare(bagB, undefined, { numeric: true });
    return vaultBagChips(b) - vaultBagChips(a);
  });

  const totalBaggedChips = sortedBags.reduce(
    (sum, row) => sum + Math.max(0, vaultBagChips(row) || 0),
    0
  );
  const expectedChips = Number(
    auditObj.expectedTotalChips
    ?? auditObj.expected_chips
    ?? t.total_chips_in_play
    ?? totalBaggedChips
  ) || 0;
  const variance = auditObj.variance != null ? Number(auditObj.variance) : (totalBaggedChips - expectedChips);
  const auditStatus = auditObj.status || (variance === 0 ? 'balanced' : 'discrepancy');

  const rowsHtml = sortedBags.length === 0
    ? '<tr><td colspan="7" style="text-align:center;padding:16px;color:#445E77;">No Bagged Entries Recorded</td></tr>'
    : sortedBags.map((row, idx) => {
        const bagNum = vaultBagNumber(row) || String(idx + 1).padStart(3, '0');
        const playerName = row?.player_name || row?.name || `Player ${idx + 1}`;
        const rowFlight = row?.flight_label || row?.source_flight || resolvedFlight;
        const chips = Math.max(0, vaultBagChips(row) || 0);
        const day2Tbl = row?.day2_table ?? row?.table_number ?? 'TBD';
        const day2Seat = row?.day2_seat ?? row?.seat_number ?? 'TBD';
        return `<tr>
          <td><strong>#${esc(bagNum)}</strong></td>
          <td><strong>${esc(playerName)}</strong></td>
          <td>${esc(rowFlight)}</td>
          <td>T${esc(day2Tbl)} &middot; S${esc(day2Seat)}</td>
          <td class="num"><strong>${chips.toLocaleString()}</strong></td>
          <td style="text-align:center;">&#9744; Sealed</td>
          <td><span class="sig-inline" style="min-width:96px;"></span></td>
        </tr>`;
      }).join('');

  const baseOrigin = safeOrigin(origin);
  const qrUrl = t.id
    ? `${baseOrigin}/commander/tournaments/${encodeURIComponent(String(t.id))}/public`
    : `${baseOrigin}/commander/tournaments`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Vault Bag Manifest - ${esc(t.name || 'Tournament')}</title>
<style>${SHARED_PRINT_CSS}</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>End-Of-Day Master Vault Bag Manifest</h1>
      <div class="sub">${esc(venueName)} &middot; ${esc(t.name || 'Tournament')} &middot; ${esc(resolvedFlight)} &middot; ${esc(safeFormatDateTime(stamp))}</div>
      <div class="no-print print-hint">Press Cmd/Ctrl + P To Print Master Vault Custody Manifest</div>
    </div>
    ${renderQrBlock(qrUrl, 'Scan For Official Day 2 Seat Draw', 72)}
  </div>
  <div class="grid">
    <div class="box"><label>Total Sealed Bags</label><strong>${sortedBags.length.toLocaleString()}</strong></div>
    <div class="box"><label>Total Bagged Chips</label><strong>${totalBaggedChips.toLocaleString()}</strong></div>
    <div class="box"><label>Expected In Play</label><strong>${expectedChips.toLocaleString()}</strong></div>
    <div class="box"><label>Chip Audit Variance</label><strong>${variance === 0 ? '0 (Balanced)' : `${variance > 0 ? '+' : ''}${variance.toLocaleString()}`}</strong></div>
  </div>
  ${auditStatus !== 'balanced' && variance !== 0 ? `<div class="notice-w2g"><strong>Chip Audit Discrepancy Notice:</strong> Counted bag total differs from expected chips in play by <strong>${variance > 0 ? '+' : ''}${variance.toLocaleString()}</strong> chips. Verify color-up roundings, surrendered multi-flight bags, and dealer bag counts before sealing vault.</div>` : ''}
  <table>
    <thead>
      <tr>
        <th>Bag #</th>
        <th>Player Name</th>
        <th>Flight</th>
        <th>Day 2 Seat</th>
        <th class="num">Exact Bagged Chips</th>
        <th style="text-align:center;">Seal Check</th>
        <th>Vault Initials</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="rules">
    <div><strong>Vault Chain Of Custody:</strong> All bags above have been verified against player-signed bag tags, sealed in tamper-evident pouches, and transferred to locked tournament vault storage until Day 2 unbagging.</div>
  </div>
  <div class="sig-grid">
    <div>
      <div class="sig-block"></div>
      <div class="sig-label">Tournament Director Signature${directorName ? ` (${esc(directorName)})` : ''}</div>
    </div>
    <div>
      <div class="sig-block"></div>
      <div class="sig-label">Cage / Vault Custodian Signature &amp; Badge #</div>
    </div>
  </div>
</body>
</html>`;
}

export function printVaultBagManifest(tournament, baggedEntries = [], audit = {}, options = {}) {
  const html = buildPrintableVaultBagManifestHtml(tournament, baggedEntries, audit, options);
  return openPrintPopup(html, 940, 1080);
}

/**
 * Final Table Media & Commentator Bio Sheet (CSP-Safe, XSS-Escaped)
 */
export function buildPrintableFinalTableMediaSheetHtml(
  tournament = {},
  finalTablePlayers = [],
  { venueName = 'Club Commander', currentBigBlind = 0, prizePool = 0, origin = null } = {}
) {
  const t = tournament && typeof tournament === 'object' ? tournament : {};
  const currency = t.currency || t.settings?.currency || 'USD';
  const gv = t.game_variant || t.variant || t.settings?.game_variant || 'nlh';
  const players = Array.isArray(finalTablePlayers) ? finalTablePlayers.filter(Boolean) : [];
  const sortedBySeat = [...players].sort((a, b) => (Number(a?.seat_number) || 99) - (Number(b?.seat_number) || 99));
  const totalChips = sortedBySeat.reduce((s, p) => s + Math.max(0, Number(p?.current_chips ?? p?.chips ?? 0) || 0), 0);
  const bb = Number(currentBigBlind) || Number(t.current_big_blind) || 0;
  const pool = Number(prizePool) || Number(t.actual_prizepool) || Number(t.guaranteed_pool) || 0;
  const stamp = new Date();

  const rowsHtml = sortedBySeat.length === 0
    ? '<tr><td colspan="7" style="text-align:center;padding:16px;color:#445E77;">No Final Table Players Assigned Yet</td></tr>'
    : sortedBySeat.map((p, idx) => {
        const seatNum = p?.seat_number ?? (idx + 1);
        const name = p?.player_name || p?.name || `Seat ${seatNum}`;
        const chips = Math.max(0, Number(p?.current_chips ?? p?.chips ?? 0) || 0);
        const bbVal = bb > 0 && chips > 0 ? (Math.round((chips / bb) * 10) / 10).toFixed(1) : '--';
        const pct = totalChips > 0 && chips > 0 ? `${((chips / totalChips) * 100).toFixed(1)}%` : '--';
        const hometown = p?.hometown || p?.city || p?.metadata?.hometown || '-';
        const flight = p?.flight_label || p?.source_flight || p?.metadata?.flight_label || '';
        const bio = p?.bio || p?.notes || p?.metadata?.bio || p?.notable_results || 'No Media Notes';
        const bounties = Number(p?.bounties_collected || 0);
        return `<tr>
          <td><strong>S${esc(seatNum)}</strong></td>
          <td><strong>${esc(name)}</strong>${flight ? ` <span class="badge">${esc(flight)}</span>` : ''}</td>
          <td class="num"><strong>${chips.toLocaleString()}</strong></td>
          <td class="num">${esc(bbVal)} BB</td>
          <td class="num">${esc(pct)}</td>
          <td>${esc(hometown)}${bounties > 0 ? ` &middot; ${bounties} KO` : ''}</td>
          <td>${esc(bio)}</td>
        </tr>`;
      }).join('');

  const baseOrigin = safeOrigin(origin);
  const qrUrl = t.id
    ? `${baseOrigin}/commander/tournaments/${encodeURIComponent(String(t.id))}/public`
    : `${baseOrigin}/commander/tournaments`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Final Table Media Sheet - ${esc(t.name || 'Tournament')}</title>
<style>${SHARED_PRINT_CSS}</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>Final Table Media &amp; Commentator Bio Sheet</h1>
      <div class="sub">${esc(venueName)} &middot; ${esc(t.name || 'Tournament')} &middot; ${esc(getGameVariantLabel(gv))} &middot; ${esc(safeFormatDate(stamp))}</div>
      <div class="no-print print-hint">Press Cmd/Ctrl + P To Print Booth &amp; Media Reference Sheet</div>
    </div>
    ${renderQrBlock(qrUrl, 'Scan For Live Final Table Updates', 72)}
  </div>
  <div class="grid">
    <div class="box"><label>Finalists</label><strong>${sortedBySeat.length} Players</strong></div>
    <div class="box"><label>Prize Pool</label><strong>${pool > 0 ? esc(formatTournamentCurrency(pool, currency)) : 'TBD'}</strong></div>
    <div class="box"><label>Total Chips In Play</label><strong>${totalChips.toLocaleString()}</strong></div>
    <div class="box"><label>Current Big Blind</label><strong>${bb > 0 ? bb.toLocaleString() : 'TBD'}</strong></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Seat</th>
        <th>Player</th>
        <th class="num">Chip Stack</th>
        <th class="num">Big Blinds</th>
        <th class="num">Share</th>
        <th>Hometown / KOs</th>
        <th>Commentator Bio &amp; Notes</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="rules">
    <div><strong>Broadcast Desk Notes:</strong> Verify seat cards, RFID card-reader alignment, and player pronunciation prior to First Hand Deal. Chip counts reflect official Final Table redraw totals.</div>
  </div>
</body>
</html>`;
}

export function printFinalTableMediaSheet(tournament, finalTablePlayers = [], options = {}) {
  const html = buildPrintableFinalTableMediaSheetHtml(tournament, finalTablePlayers, options);
  return openPrintPopup(html, 960, 1080);
}

/**
 * 80mm / Sheet Satellite Seat Award Voucher With Scannable QR Code (CSP-Safe, XSS-Escaped)
 */
export function buildPrintableSatelliteVoucherHtml(
  tournament = {},
  voucher = {},
  { venueName = 'Club Commander', origin = null } = {}
) {
  const t = tournament && typeof tournament === 'object' ? tournament : {};
  const v = voucher && typeof voucher === 'object' ? voucher : {};
  const currency = v.currency || t.currency || t.settings?.currency || 'USD';
  const playerName = v.player_name || v.winner_name || 'Seat Winner';
  const targetEvent = v.target_event_name || v.target_event || t.settings?.satellite_target_event || 'Target Championship Event';
  const seatValue = Math.max(0, Number(v.seat_value ?? v.target_seat_cost ?? v.amount ?? 0) || 0);
  const oddChipCash = Math.max(0, Number(v.odd_chip_cash ?? v.cash_remainder ?? 0) || 0);
  const voucherCode = v.voucher_code || v.code || v.id || `SAT-${String(Date.now()).slice(-6)}`;
  const expiresLabel = safeFormatDate(v.expires_at, { month: 'short', day: 'numeric', year: 'numeric' })
    || v.expiration_label
    || 'End Of Series';
  const finishPlace = v.finish_position ? `#${v.finish_position}` : '';
  const issuedDisplay = safeFormatDateTime(v.issued_at);
  const baseOrigin = safeOrigin(origin);
  const qrPayload = v.qr_payload || `${baseOrigin}/commander/tournaments/${encodeURIComponent(String(t.id || 'satellite'))}/public?voucher=${encodeURIComponent(String(voucherCode))}`;
  let qrSvg = '';
  try {
    qrSvg = generateQrSvg(qrPayload, {
      size: 132,
      quietZone: 3,
      fg: '#0A1829',
      bg: '#FFFFFF',
      title: 'Satellite Seat Voucher QR',
    });
  } catch {
    qrSvg = '';
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Satellite Seat Voucher - ${esc(playerName)}</title>
<style>
  @page { margin: 0; size: 80mm auto; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', Arial, sans-serif; background: #FFFFFF; color: #0A1829; font-size: 12px; -webkit-print-color-adjust: exact; }
  .slip { width: 74mm; margin: 0 auto; padding: 5mm 4mm 7mm; }
  .venue { text-align: center; font-size: 16px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.06em; }
  .banner { text-align: center; font-size: 13px; font-weight: 900; text-transform: uppercase; margin: 2.5mm 0; padding: 1.5mm 0; border-top: 2px solid #0A1829; border-bottom: 2px solid #0A1829; }
  .player { text-align: center; font-size: 18px; font-weight: 900; text-transform: uppercase; margin: 2mm 0; word-break: break-word; }
  .target-box { border: 2px solid #0A1829; border-radius: 4px; padding: 2.5mm; text-align: center; margin: 2.5mm 0; background: #F2F7FF; }
  .target-lbl { font-size: 9px; font-weight: 800; text-transform: uppercase; color: #445E77; letter-spacing: 0.06em; }
  .target-val { font-size: 14px; font-weight: 900; color: #0A1829; margin-top: 1mm; }
  .row { display: flex; justify-content: space-between; align-items: baseline; margin: 1.5mm 0; gap: 2mm; }
  .divider { border-top: 1px dashed #445E77; margin: 2.5mm 0; }
  .qr-wrap { text-align: center; margin: 3mm 0; }
  .qr-wrap svg { width: 34mm; height: 34mm; display: inline-block; }
  .code { text-align: center; font-family: monospace; font-size: 13px; font-weight: 900; letter-spacing: 0.08em; }
  .sig-lbl { font-size: 10px; font-weight: 800; text-transform: uppercase; margin-top: 4mm; color: #445E77; }
  .sig-line { border-bottom: 1.5px solid #0A1829; height: 7mm; }
  .foot { text-align: center; font-size: 10px; color: #445E77; margin-top: 2.5mm; line-height: 1.35; }
</style>
</head>
<body>
  <div class="slip">
    <div class="venue">${esc(venueName)}</div>
    <div class="banner">Satellite Seat Award Voucher</div>
    <div style="text-align:center;font-weight:700;font-size:11px;">${esc(t.name || 'Satellite Qualifier')}${finishPlace ? ` &middot; ${esc(finishPlace)}` : ''}</div>
    <div class="player">${esc(playerName)}</div>
    <div class="target-box">
      <div class="target-lbl">Awarded Target Seat</div>
      <div class="target-val">${esc(targetEvent)}</div>
      ${seatValue > 0 ? `<div style="font-size:13px;font-weight:900;margin-top:1mm;">Seat Value: ${esc(formatTournamentCurrency(seatValue, currency))}</div>` : ''}
    </div>
    ${oddChipCash > 0 ? `<div class="row"><span>Odd-Chip Cash Remainder:</span><strong>${esc(formatTournamentCurrency(oddChipCash, currency))}</strong></div>` : ''}
    <div class="row"><span>Voucher Code:</span><strong>${esc(voucherCode)}</strong></div>
    <div class="row"><span>Valid Through:</span><strong>${esc(expiresLabel)}</strong></div>
    <div class="row"><span>Issued:</span><span>${esc(issuedDisplay)}</span></div>
    ${qrSvg ? `<div class="qr-wrap">${qrSvg}</div>` : ''}
    <div class="code">${esc(voucherCode)}</div>
    <div class="divider"></div>
    <div class="sig-lbl">Winner Signature</div>
    <div class="sig-line"></div>
    <div class="sig-lbl">Tournament Director / Cage Authorization</div>
    <div class="sig-line"></div>
    <div class="foot">Present Voucher And Photo ID At Tournament Cage To Claim Seat.</div>
    <div class="foot">Non-Transferable Unless Approved By House Rules &middot; Smarter.Poker</div>
  </div>
</body>
</html>`;
}

export function printSatelliteVoucher(tournament, voucher = {}, options = {}) {
  const html = buildPrintableSatelliteVoucherHtml(tournament, voucher, options);
  return openPrintPopup(html, 460, 820);
}

/**
 * Branded 1200x630 Pure-SVG Winner Social Graphic Card (Zero External Image Fetches, XSS-Escaped)
 */
export function buildWinnerSocialCardSvg(
  tournament = {},
  winner = {},
  { venueName = 'Club Commander', dateLabel = '' } = {}
) {
  const t = tournament && typeof tournament === 'object' ? tournament : {};
  const w = winner && typeof winner === 'object' ? winner : {};
  const currency = w.currency || t.currency || t.settings?.currency || 'USD';
  const eventName = String(t.name || 'Championship Poker Event').slice(0, 56);
  const winnerName = String(w.player_name || w.name || 'Tournament Champion').slice(0, 38);
  const payout = Math.max(0, Number(w.payout_amount ?? w.payout ?? w.amount ?? 0) || 0);
  const entriesCount = Math.max(0, Number(t.current_entries ?? t.total_entries ?? w.total_entries ?? 0) || 0);
  const prizePool = Math.max(0, Number(t.actual_prizepool ?? t.prize_pool ?? t.guaranteed_pool ?? 0) || 0);
  const gv = t.game_variant || t.variant || t.settings?.game_variant || 'nlh';
  const variantLabel = getGameVariantLabel(gv);
  const resolvedDate = dateLabel || safeFormatDate(new Date(), { month: 'long', day: 'numeric', year: 'numeric' });
  const payoutText = payout > 0 ? formatTournamentCurrency(payout, currency) : 'Champion';
  const prizePoolText = prizePool > 0 ? formatTournamentCurrency(prizePool, currency) : '--';
  const entriesText = entriesCount > 0 ? `${entriesCount.toLocaleString()} Entries` : 'Official Event';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${esc(`${winnerName} - ${eventName} Champion`)}">
  <defs>
    <linearGradient id="cmdBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0A1829" />
      <stop offset="55%" stop-color="#0D192E" />
      <stop offset="100%" stop-color="#0D192E" />
    </linearGradient>
    <linearGradient id="cmdAccent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#1054AE" />
      <stop offset="100%" stop-color="#1E3A5F" />
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#cmdBg)" />
  <rect x="28" y="28" width="1144" height="574" rx="24" fill="none" stroke="#1E3A5F" stroke-width="3" />
  <rect x="28" y="28" width="1144" height="10" rx="5" fill="url(#cmdAccent)" />
  <rect x="64" y="68" width="248" height="40" rx="20" fill="#1054AE" />
  <text x="188" y="94" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="16" font-weight="800" letter-spacing="2.4" fill="#F2F7FF">OFFICIAL CHAMPION</text>
  <text x="1136" y="94" text-anchor="end" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="20" font-weight="700" fill="#A9BDD1">${esc(venueName)} &#183; ${esc(resolvedDate)}</text>
  <text x="64" y="176" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="34" font-weight="700" fill="#A9BDD1">${esc(eventName)}</text>
  <text x="64" y="274" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="72" font-weight="900" fill="#F2F7FF">${esc(winnerName)}</text>
  <text x="64" y="346" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="52" font-weight="900" fill="#F2F7FF">${esc(payoutText)}</text>
  <rect x="64" y="406" width="336" height="104" rx="16" fill="#0A1829" stroke="#445E77" stroke-width="2" />
  <text x="92" y="444" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="1.6" fill="#A9BDD1">TOTAL ENTRIES</text>
  <text x="92" y="486" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="30" font-weight="800" fill="#F2F7FF">${esc(entriesText)}</text>
  <rect x="432" y="406" width="336" height="104" rx="16" fill="#0A1829" stroke="#445E77" stroke-width="2" />
  <text x="460" y="444" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="1.6" fill="#A9BDD1">PRIZE POOL</text>
  <text x="460" y="486" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="30" font-weight="800" fill="#F2F7FF">${esc(prizePoolText)}</text>
  <rect x="800" y="406" width="336" height="104" rx="16" fill="#0A1829" stroke="#445E77" stroke-width="2" />
  <text x="828" y="444" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="14" font-weight="700" letter-spacing="1.6" fill="#A9BDD1">GAME FORMAT</text>
  <text x="828" y="486" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="28" font-weight="800" fill="#F2F7FF">${esc(variantLabel)}</text>
  <line x1="64" y1="544" x2="1136" y2="544" stroke="#1E3A5F" stroke-width="2" />
  <text x="64" y="578" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="17" font-weight="700" fill="#A9BDD1">Official Verified Result</text>
  <text x="1136" y="578" text-anchor="end" font-family="-apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif" font-size="17" font-weight="800" fill="#F2F7FF">Powered By Smarter.Poker &#183; Club Commander</text>
</svg>`;
}

/**
 * Wave 4 (1/4): IRS Form W-2G / Foreign 1042-S / Form 5754 Multi-Recipient Split Attribution Sheet
 */
export function buildPrintableTaxForms5754Html(
  tournament = {},
  taxSummary = {},
  { venueName = 'Club Commander', directorName = '', origin = null } = {}
) {
  const t = tournament && typeof tournament === 'object' ? tournament : {};
  const rawSummary = taxSummary && typeof taxSummary === 'object' ? taxSummary : {};
  const computed = Array.isArray(rawSummary.recipients)
    ? rawSummary
    : buildTaxComplianceFormsSummary({
        playerName: rawSummary.playerName || rawSummary.player_name || 'Winner',
        tinProvided: rawSummary.tinProvided ?? rawSummary.tin_provided ?? true,
        isForeignPlayer: Boolean(rawSummary.isForeignPlayer ?? rawSummary.is_foreign),
        grossPayout: Number(rawSummary.grossPayout ?? rawSummary.gross_payout ?? 0),
        buyinCost: Number(rawSummary.buyinCost ?? rawSummary.buyin_cost ?? ((Number(t.buyin_amount) || 0) + (Number(t.buyin_fee) || 0))),
        splitRecipients: Array.isArray(rawSummary.splitRecipients) ? rawSummary.splitRecipients : [],
        foreignTreatyExempt: Boolean(rawSummary.foreignTreatyExempt ?? rawSummary.treaty_exempt),
      });

  const currency = t.currency || t.settings?.currency || 'USD';
  const recipients = Array.isArray(computed.recipients) ? computed.recipients : [];
  const grossPayout = Number(computed.grossPayout || 0);
  const buyinCost = Number(computed.buyinCost || 0);
  const totalNet = Number(computed.totalNetWinnings || 0);
  const totalWithholding = Number(computed.totalWithholding || 0);
  const totalDisbursed = Number(computed.totalNetDisbursed || 0);
  const requires5754 = Boolean(computed.requiresForm5754);
  const stamp = new Date();

  const rowsHtml = recipients.length === 0
    ? '<tr><td colspan="9" style="text-align:center;padding:16px;color:#445E77;">No Recipients Recorded</td></tr>'
    : recipients.map((r, idx) => {
        const formType = String(r?.form_type || 'NONE');
        const badgeHtml = formType === 'NONE'
          ? 'Below Threshold'
          : `<span class="badge-alert">IRS ${esc(formType)}</span>`;
        const tinText = r?.tin_provided === false ? 'Missing TIN' : 'TIN Verified';
        return `<tr>
          <td><strong>#${idx + 1}</strong></td>
          <td><strong>${esc(r?.recipient_name || `Recipient ${idx + 1}`)}</strong></td>
          <td class="num">${Number(r?.share_pct || 0).toFixed(2)}%</td>
          <td class="num">${esc(formatTournamentCurrency(r?.gross_share || 0, currency))}</td>
          <td class="num">${esc(formatTournamentCurrency(r?.buyin_basis_share || 0, currency))}</td>
          <td class="num"><strong>${esc(formatTournamentCurrency(r?.net_taxable_winnings || 0, currency))}</strong></td>
          <td>${badgeHtml} &middot; ${esc(tinText)}</td>
          <td class="num">${esc(formatTournamentCurrency(r?.withholding_amount || 0, currency))} (${Number(r?.withholding_rate_pct || 0)}%)</td>
          <td class="num"><strong>${esc(formatTournamentCurrency(r?.net_disbursement_to_player || 0, currency))}</strong></td>
        </tr>`;
      }).join('');

  const sigRowsHtml = recipients.map((r, idx) => `
    <div>
      <div class="sig-block"></div>
      <div class="sig-label">Recipient #${idx + 1}: ${esc(r?.recipient_name || `Recipient ${idx + 1}`)} (${Number(r?.share_pct || 0).toFixed(1)}% &middot; SSN/ITIN On File)</div>
    </div>
  `).join('');

  const baseOrigin = safeOrigin(origin);
  const qrUrl = t.id
    ? `${baseOrigin}/commander/tournaments/${encodeURIComponent(String(t.id))}/public`
    : `${baseOrigin}/commander/tournaments`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>IRS W-2G / 1042-S / Form 5754 Tax Summary - ${esc(t.name || 'Tournament')}</title>
<style>${SHARED_PRINT_CSS}</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>IRS W-2G / 1042-S / Form 5754 Multi-Recipient Tax Summary</h1>
      <div class="sub">${esc(venueName)} &middot; ${esc(t.name || 'Tournament')} &middot; ${esc(safeFormatDateTime(stamp))}</div>
      <div class="no-print print-hint">Press Cmd/Ctrl + P To Print Cage Tax Attribution Packet</div>
    </div>
    ${renderQrBlock(qrUrl, 'Scan For Official Event Audit', 72)}
  </div>
  <div class="grid">
    <div class="box"><label>Gross Payout</label><strong>${esc(formatTournamentCurrency(grossPayout, currency))}</strong></div>
    <div class="box"><label>Net Taxable (Less ${esc(formatTournamentCurrency(buyinCost, currency))} Buy-In)</label><strong>${esc(formatTournamentCurrency(totalNet, currency))}</strong></div>
    <div class="box"><label>Federal Withholding</label><strong>${esc(formatTournamentCurrency(totalWithholding, currency))}</strong></div>
    <div class="box"><label>Net Disbursed (${requires5754 ? 'Form 5754 Required' : 'Single Payee'})</label><strong>${esc(formatTournamentCurrency(totalDisbursed, currency))}</strong></div>
  </div>
  ${requires5754 ? '<div class="notice-w2g"><strong>IRS Form 5754 Multi-Recipient Attribution Required:</strong> Two or more recipients share reportable tournament winnings. Collect signed Form 5754 with each recipient&#39;s government photo ID and SSN/ITIN before releasing cage funds, and issue separate Form W-2G or Form 1042-S statements per share below.</div>' : ''}
  <table>
    <thead>
      <tr>
        <th>#</th>
        <th>Recipient</th>
        <th class="num">Share %</th>
        <th class="num">Gross Share</th>
        <th class="num">Buy-In Basis</th>
        <th class="num">Net Taxable</th>
        <th>IRS Form / TIN</th>
        <th class="num">Withheld</th>
        <th class="num">Net Paid</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="rules">
    <div><strong>Tax Compliance Certification:</strong> Under penalties of perjury, each signatory certifies that the split attribution percentages and taxpayer identification records provided at the cage accurately reflect beneficial ownership of the tournament prize.</div>
  </div>
  ${sigRowsHtml ? `<div class="sig-grid">${sigRowsHtml}</div>` : ''}
  <div class="sig-grid">
    <div>
      <div class="sig-block"></div>
      <div class="sig-label">Tournament Director Signature${directorName ? ` (${esc(directorName)})` : ''}</div>
    </div>
    <div>
      <div class="sig-block"></div>
      <div class="sig-label">Cage Compliance Supervisor &amp; Badge #</div>
    </div>
  </div>
</body>
</html>`;
}

export function printTaxForms5754(tournament, taxSummary = {}, options = {}) {
  const html = buildPrintableTaxForms5754Html(tournament, taxSummary, options);
  return openPrintPopup(html, 960, 1080);
}

/**
 * Wave 4 (2/4): Printable Pocket Festival Guide (Compact Foldable Schedule + Series Summary)
 */
export function buildPrintablePocketFestivalGuideHtml(
  festivalName = 'Championship Festival Pocket Guide',
  events = [],
  summary = null,
  { venueName = 'Club Commander', currency = 'USD', origin = null, scheduleUrl = null, lang = 'en' } = {}
) {
  const list = Array.isArray(events) ? events.filter(Boolean) : [];
  const resolvedSummary = summary && typeof summary === 'object' && typeof summary.eventCount === 'number'
    ? summary
    : summarizeFestivalSeries(list, { festivalName });
  const htmlLang = String(lang || 'en').toLowerCase() === 'es' ? 'es' : 'en';
  const tr = (label) => translatePublicTournamentLabel(label, htmlLang);
  const baseOrigin = safeOrigin(origin);
  const qrUrl = scheduleUrl || `${baseOrigin}/commander/tournaments`;

  const rowsHtml = list.length === 0
    ? '<tr><td colspan="6" style="text-align:center;padding:12px;color:#445E77;">No Festival Events Scheduled</td></tr>'
    : list.map((ev, idx) => {
        const datePart = safeFormatDate(ev?.scheduled_start, { month: 'short', day: 'numeric' });
        const timePart = safeFormatTime(ev?.scheduled_start, { hour: 'numeric', minute: '2-digit' });
        const whenStr = ev?.date_label || (datePart && timePart ? `${datePart} ${timePart}` : (datePart || 'TBD'));
        const evCurrency = ev?.currency || ev?.settings?.currency || currency;
        const buyin = Number(ev?.buyin_amount) || 0;
        const fee = Number(ev?.buyin_fee) || 0;
        const gtd = Number(ev?.guaranteed_pool ?? ev?.guarantee) || 0;
        const stack = Number(ev?.starting_chips) || 0;
        const gv = ev?.game_variant || ev?.variant || ev?.settings?.game_variant || 'nlh';
        return `<tr>
          <td><strong>#${esc(ev?.event_number || (idx + 1))}</strong></td>
          <td>${esc(whenStr)}</td>
          <td><strong>${esc(ev?.name || `Event ${idx + 1}`)}</strong> &middot; <span style="color:#445E77;">${esc(getGameVariantLabel(gv))}</span></td>
          <td class="num"><strong>${buyin === 0 && fee === 0 ? 'Freeroll' : `${esc(formatTournamentCurrency(buyin, evCurrency))}${fee > 0 ? `+${esc(formatTournamentCurrency(fee, evCurrency))}` : ''}`}</strong></td>
          <td class="num">${gtd > 0 ? esc(formatTournamentCurrency(gtd, evCurrency)) : '-'}</td>
          <td class="num">${stack > 0 ? stack.toLocaleString() : '-'}</td>
        </tr>`;
      }).join('');

  return `<!doctype html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8" />
<title>${esc(festivalName)}</title>
<style>
  ${SHARED_PRINT_CSS}
  body { max-width: 680px; margin: 14px auto; font-size: 10px; }
  h1 { font-size: 16px; }
  th, td { padding: 4px 5px; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>${esc(festivalName)}</h1>
      <div class="sub">${esc(venueName)} &middot; ${resolvedSummary.eventCount} Events${resolvedSummary.totalGuarantee > 0 ? ` &middot; ${esc(formatTournamentCurrency(resolvedSummary.totalGuarantee, currency))} ${esc(tr('Guarantee'))}` : ''}</div>
      <div class="no-print print-hint">Pocket Trifold Layout &middot; Press Cmd/Ctrl + P To Print</div>
    </div>
    ${renderQrBlock(qrUrl, htmlLang === 'es' ? `${tr('Live Clock')} · ${tr('Payouts')}` : 'Live Clocks & Seat Cards', 68)}
  </div>
  <div class="grid">
    <div class="box"><label>Events</label><strong>${resolvedSummary.eventCount}</strong></div>
    <div class="box"><label>${esc(tr('Guarantee'))}</label><strong>${esc(formatTournamentCurrency(resolvedSummary.totalGuarantee || 0, currency))}</strong></div>
    <div class="box"><label>${esc(tr('Total Entries'))}</label><strong>${Number(resolvedSummary.totalEntries || 0).toLocaleString()}</strong></div>
    <div class="box"><label>${esc(tr('Prize Pool'))}</label><strong>${esc(formatTournamentCurrency(resolvedSummary.totalCollectedPool || 0, currency))}</strong></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>#</th>
        <th>Date / Time</th>
        <th>Event</th>
        <th class="num">Buy-In</th>
        <th class="num">${esc(tr('Guarantee'))}</th>
        <th class="num">${esc(tr('Starting Stack'))}</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="rules">
    <div><strong>Pocket Festival Guide:</strong> Scan the QR code above on your phone for live blind clocks, chip counts, redraw seat cards, and express re-entry status.</div>
  </div>
</body>
</html>`;
}

export function printPocketFestivalGuide(festivalName, events = [], summary = null, options = {}) {
  const html = buildPrintablePocketFestivalGuideHtml(festivalName, events, summary, options);
  return openPrintPopup(html, 740, 980);
}

/**
 * Wave 4 (3/4): Festival Entry Wristband / Lanyard Thermal Layout With Scannable QR
 */
export function buildPrintableWristbandSlipHtml(
  tournament = {},
  entry = {},
  { venueName = 'Club Commander', origin = null } = {}
) {
  const t = tournament && typeof tournament === 'object' ? tournament : {};
  const e = entry && typeof entry === 'object' ? entry : {};
  const playerName = e.player_name || e.name || 'Registered Player';
  const tableNum = e.table_number ?? '--';
  const seatNum = e.seat_number ?? '--';
  const flightLabel = e.flight_label || t.flight_label || t.settings?.flight_label || '';
  const startingChips = Math.max(0, Number(e.starting_chips ?? e.current_chips ?? t.starting_chips ?? 0) || 0);
  const entryCode = e.wristband_code || e.qr_code || e.entry_code || e.id || `WB-${String(Date.now()).slice(-6)}`;
  const issuedDisplay = safeFormatDateTime(e.issued_at);
  const baseOrigin = safeOrigin(origin);
  const qrPayload = e.qr_payload
    || `${baseOrigin}/commander/tournaments/${encodeURIComponent(String(t.id || 'event'))}/public?entry=${encodeURIComponent(String(entryCode))}`;
  let qrSvg = '';
  try {
    qrSvg = generateQrSvg(qrPayload, {
      size: 120,
      quietZone: 3,
      fg: '#0A1829',
      bg: '#FFFFFF',
      title: 'Festival Entry Wristband QR',
    });
  } catch {
    qrSvg = '';
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Festival Entry Wristband - ${esc(playerName)}</title>
<style>
  @page { margin: 0; size: 80mm auto; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', Arial, sans-serif; background: #FFFFFF; color: #0A1829; font-size: 12px; -webkit-print-color-adjust: exact; }
  .band { width: 74mm; margin: 0 auto; padding: 4mm 4mm 6mm; border: 2px solid #0A1829; }
  .venue { text-align: center; font-size: 14px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.06em; }
  .banner { text-align: center; font-size: 11px; font-weight: 900; text-transform: uppercase; margin: 2mm 0; padding: 1mm 0; border-top: 2px solid #0A1829; border-bottom: 2px solid #0A1829; }
  .player { text-align: center; font-size: 18px; font-weight: 900; text-transform: uppercase; margin: 2mm 0; word-break: break-word; }
  .seat-grid { display: flex; justify-content: center; gap: 5mm; margin: 2.5mm 0; }
  .seat-box { width: 28mm; text-align: center; border: 2px solid #0A1829; border-radius: 4px; padding: 1.5mm 0; background: #F2F7FF; }
  .seat-lbl { font-size: 9px; font-weight: 800; text-transform: uppercase; color: #445E77; }
  .seat-val { font-size: 22px; font-weight: 900; color: #0A1829; }
  .row { display: flex; justify-content: space-between; align-items: baseline; margin: 1.2mm 0; font-size: 11px; }
  .qr-wrap { text-align: center; margin: 2.5mm 0; }
  .qr-wrap svg { width: 32mm; height: 32mm; display: inline-block; }
  .code { text-align: center; font-family: monospace; font-size: 12px; font-weight: 900; letter-spacing: 0.08em; }
  .foot { text-align: center; font-size: 9px; color: #445E77; margin-top: 2mm; line-height: 1.35; }
</style>
</head>
<body>
  <div class="band">
    <div class="venue">${esc(venueName)}</div>
    <div class="banner">Festival Entry Wristband / Lanyard Pass</div>
    <div style="text-align:center;font-weight:800;font-size:11px;">${esc(t.name || 'Championship Event')}${flightLabel ? ` &middot; ${esc(flightLabel)}` : ''}</div>
    <div class="player">${esc(playerName)}</div>
    <div class="seat-grid">
      <div class="seat-box"><div class="seat-lbl">Table</div><div class="seat-val">${esc(tableNum)}</div></div>
      <div class="seat-box"><div class="seat-lbl">Seat</div><div class="seat-val">${esc(seatNum)}</div></div>
    </div>
    ${startingChips > 0 ? `<div class="row"><span>Starting Stack:</span><strong>${startingChips.toLocaleString()} Chips</strong></div>` : ''}
    <div class="row"><span>Issued:</span><span>${esc(issuedDisplay)}</span></div>
    ${qrSvg ? `<div class="qr-wrap">${qrSvg}</div>` : ''}
    <div class="code">${esc(entryCode)}</div>
    <div class="foot">Dealer Scan Verified &middot; Keep Wristband Visible At Table</div>
  </div>
</body>
</html>`;
}

export function printWristbandSlip(tournament, entry = {}, options = {}) {
  const html = buildPrintableWristbandSlipHtml(tournament, entry, options);
  return openPrintPopup(html, 460, 760);
}

/**
 * Wave 4 (4/4): 80mm ITM Bust-To-Cage Express Payout Pass + Scannable QR
 */
export function buildPrintableExpressPayoutPassHtml(
  tournament = {},
  pass = {},
  { venueName = 'Club Commander', origin = null } = {}
) {
  const t = tournament && typeof tournament === 'object' ? tournament : {};
  const p = pass && typeof pass === 'object' ? pass : {};
  const currency = p.currency || t.currency || t.settings?.currency || 'USD';
  const playerName = p.player_name || p.name || 'In-The-Money Finisher';
  const finishPlace = p.finish_position ? `#${p.finish_position}` : 'ITM';
  const grossPayout = Math.max(0, Number(p.gross_payout ?? p.payout_amount ?? p.amount ?? 0) || 0);
  const buyinBasis = Math.max(0, Number(p.buyin_amount ?? t.buyin_amount ?? 0) || 0);
  const netWinnings = p.net_winnings != null
    ? Math.max(0, Number(p.net_winnings) || 0)
    : Math.max(0, grossPayout - buyinBasis);
  const w2gRequired = p.w2g_required !== undefined ? Boolean(p.w2g_required) : isReportable('tournament_win', netWinnings);
  const passCode = p.pass_code || p.code || `PAY-${String(Date.now()).slice(-6)}`;
  const issuedDisplay = safeFormatDateTime(p.issued_at);
  const baseOrigin = safeOrigin(origin);
  const qrPayload = p.qr_payload
    || `${baseOrigin}/commander/tournaments/${encodeURIComponent(String(t.id || 'event'))}/public?payout_pass=${encodeURIComponent(String(passCode))}`;
  let qrSvg = '';
  try {
    qrSvg = generateQrSvg(qrPayload, {
      size: 126,
      quietZone: 3,
      fg: '#0A1829',
      bg: '#FFFFFF',
      title: 'ITM Express Payout Pass QR',
    });
  } catch {
    qrSvg = '';
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>ITM Express Payout Pass - ${esc(playerName)}</title>
<style>
  @page { margin: 0; size: 80mm auto; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', Arial, sans-serif; background: #FFFFFF; color: #0A1829; font-size: 12px; -webkit-print-color-adjust: exact; }
  .slip { width: 74mm; margin: 0 auto; padding: 5mm 4mm 7mm; }
  .venue { text-align: center; font-size: 15px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.06em; }
  .banner { text-align: center; font-size: 13px; font-weight: 900; text-transform: uppercase; margin: 2mm 0; padding: 1.5mm 0; border-top: 2px solid #0A1829; border-bottom: 2px solid #0A1829; }
  .player { text-align: center; font-size: 18px; font-weight: 900; text-transform: uppercase; margin: 2mm 0; word-break: break-word; }
  .payout-box { border: 2.5px solid #0A1829; border-radius: 4px; padding: 2.5mm; text-align: center; margin: 2.5mm 0; background: #F2F7FF; }
  .payout-lbl { font-size: 9px; font-weight: 800; text-transform: uppercase; color: #445E77; letter-spacing: 0.06em; }
  .payout-val { font-size: 22px; font-weight: 900; color: #0A1829; margin-top: 1mm; }
  .row { display: flex; justify-content: space-between; align-items: baseline; margin: 1.4mm 0; gap: 2mm; }
  .w2g-box { border: 2px solid #0A1829; padding: 2mm; text-align: center; font-size: 10px; font-weight: 900; text-transform: uppercase; margin: 2.5mm 0; }
  .qr-wrap { text-align: center; margin: 2.5mm 0; }
  .qr-wrap svg { width: 33mm; height: 33mm; display: inline-block; }
  .code { text-align: center; font-family: monospace; font-size: 13px; font-weight: 900; letter-spacing: 0.08em; }
  .sig-lbl { font-size: 10px; font-weight: 800; text-transform: uppercase; margin-top: 4mm; color: #445E77; }
  .sig-line { border-bottom: 1.5px solid #0A1829; height: 7mm; }
  .foot { text-align: center; font-size: 10px; color: #445E77; margin-top: 2mm; line-height: 1.35; }
</style>
</head>
<body>
  <div class="slip">
    <div class="venue">${esc(venueName)}</div>
    <div class="banner">ITM Express Cage Payout Pass</div>
    <div style="text-align:center;font-weight:700;font-size:11px;">${esc(t.name || 'Tournament')} &middot; Finish ${esc(finishPlace)}</div>
    <div class="player">${esc(playerName)}</div>
    <div class="payout-box">
      <div class="payout-lbl">Verified Gross Payout</div>
      <div class="payout-val">${esc(formatTournamentCurrency(grossPayout, currency))}</div>
    </div>
    <div class="row"><span>Finish Position:</span><strong>${esc(finishPlace)}</strong></div>
    <div class="row"><span>Net Winnings:</span><strong>${esc(formatTournamentCurrency(netWinnings, currency))}</strong></div>
    <div class="row"><span>Issued:</span><span>${esc(issuedDisplay)}</span></div>
    ${w2gRequired
      ? '<div class="w2g-box">IRS Form W-2G Required &middot; Present Photo ID &amp; SSN/TIN</div>'
      : '<div class="w2g-box">Express Cage Lane Eligible &middot; Present Photo ID</div>'}
    ${qrSvg ? `<div class="qr-wrap">${qrSvg}</div>` : ''}
    <div class="code">${esc(passCode)}</div>
    <div class="sig-lbl">Floor / Dealer Verification</div>
    <div class="sig-line"></div>
    <div class="sig-lbl">Player Receipt Signature</div>
    <div class="sig-line"></div>
    <div class="foot">Present Pass At Tournament Cage For Immediate Disbursement &middot; Smarter.Poker</div>
  </div>
</body>
</html>`;
}

export function printExpressPayoutPass(tournament, pass = {}, options = {}) {
  const html = buildPrintableExpressPayoutPassHtml(tournament, pass, options);
  return openPrintPopup(html, 460, 820);
}

/**
 * Wave 5 (1/4): Final-Table Deal Agreement Receipt (Per-Player Payout + Signature/PIN + 10% Left To Play)
 */
export function buildPrintableFinalTableDealReceiptHtml(
  tournament = {},
  dealInput = {},
  { venueName = 'Club Commander', directorName = '', dealMethod = 'icm', origin = null } = {}
) {
  const t = tournament && typeof tournament === 'object' ? tournament : {};
  const raw = dealInput && typeof dealInput === 'object' ? dealInput : {};
  const currency = t.currency || t.settings?.currency || 'USD';
  const computed = Array.isArray(raw.rows)
    ? raw
    : buildFinalTableDealComparison({
        players: Array.isArray(raw.players) ? raw.players : [],
        remainingPayouts: Array.isArray(raw.remainingPayouts) ? raw.remainingPayouts : [],
        leftToPlayPct: raw.leftToPlayPct ?? raw.left_to_play_pct ?? 10,
        saverAmountEach: raw.saverAmountEach ?? raw.saver_amount_each ?? 0,
        saverCount: raw.saverCount ?? raw.saver_count ?? 0,
      });

  const methodKey = String(dealMethod || raw.deal_method || 'icm').toLowerCase();
  const methodLabel = methodKey === 'chip_chop'
    ? 'Chip Chop'
    : methodKey === 'hybrid'
      ? 'Hybrid (ICM + Chip Chop)'
      : 'ICM (Malmuth-Harville)';
  const rows = Array.isArray(computed.rows) ? computed.rows : [];
  const totalPool = Number(computed.total_remaining_pool || 0);
  const leftPct = Number(computed.left_to_play_pct ?? 10);
  const leftAmount = Number(computed.left_to_play_amount || 0);
  const saversTotal = Number(computed.savers_total || 0);
  const distributable = Number(computed.distributable_pool || 0);
  const stamp = new Date();

  const rowsHtml = rows.length === 0
    ? '<tr><td colspan="7" style="text-align:center;padding:16px;color:#445E77;">No Players In Final-Table Deal</td></tr>'
    : rows.map((r, idx) => {
        const agreedAmt = methodKey === 'chip_chop'
          ? Number(r.chip_chop_payout || 0)
          : methodKey === 'hybrid'
            ? Number(r.hybrid_payout || 0)
            : Number(r.icm_payout ?? r.agreed_payout ?? 0);
        return `<tr>
          <td><strong>#${idx + 1}</strong></td>
          <td><strong>${esc(r.player_name || `Player ${idx + 1}`)}</strong></td>
          <td class="num">${Number(r.chips || 0).toLocaleString()}</td>
          <td class="num">${Number(r.chip_pct || 0).toFixed(1)}%</td>
          <td class="num"><strong>${esc(formatTournamentCurrency(agreedAmt, currency))}</strong></td>
          <td><span class="sig-inline" style="min-width:110px;"></span></td>
          <td><span class="sig-inline" style="min-width:58px;"></span></td>
        </tr>`;
      }).join('');

  const baseOrigin = safeOrigin(origin);
  const qrUrl = t.id
    ? `${baseOrigin}/commander/tournaments/${encodeURIComponent(String(t.id))}/public`
    : `${baseOrigin}/commander/tournaments`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Final-Table Deal Agreement Receipt - ${esc(t.name || 'Tournament')}</title>
<style>${SHARED_PRINT_CSS}</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>Final-Table Deal Agreement Receipt</h1>
      <div class="sub">${esc(venueName)} &middot; ${esc(t.name || 'Tournament')} &middot; ${esc(methodLabel)} &middot; ${esc(safeFormatDateTime(stamp))}</div>
      <div class="no-print print-hint">Press Cmd/Ctrl + P To Print Final-Table Deal Agreement Receipt</div>
    </div>
    ${renderQrBlock(qrUrl, 'Scan For Official Deal Record', 72)}
  </div>
  <div class="grid">
    <div class="box"><label>Remaining Pool</label><strong>${esc(formatTournamentCurrency(totalPool, currency))}</strong></div>
    <div class="box"><label>${esc(leftPct)}% Left To Play</label><strong>${esc(formatTournamentCurrency(leftAmount, currency))}</strong></div>
    <div class="box"><label>Distributable Now</label><strong>${esc(formatTournamentCurrency(distributable, currency))}</strong></div>
    <div class="box"><label>Savers / Status</label><strong>${saversTotal > 0 ? esc(formatTournamentCurrency(saversTotal, currency)) : (computed.penny_exact_verified ? 'Penny-Exact' : 'Verified')}</strong></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>#</th>
        <th>Player Name</th>
        <th class="num">Chip Stack</th>
        <th class="num">Chip %</th>
        <th class="num">Agreed Payout</th>
        <th>Player Signature</th>
        <th>4-Digit PIN</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="rules">
    <div><strong>Left-To-Play &amp; Binding Terms:</strong> All signatories irrevocably agree to the itemized payouts above. ${leftAmount > 0 ? `<strong>${esc(formatTournamentCurrency(leftAmount, currency))} (${esc(leftPct)}%)</strong> plus the championship trophy remains in play for the eventual 1st place winner.` : 'Remaining Prize Pool Is Distributed In Full Per The Table Above.'}</div>
  </div>
  <div class="sig-grid">
    <div>
      <div class="sig-block"></div>
      <div class="sig-label">Tournament Director Signature${directorName ? ` (${esc(directorName)})` : ''}</div>
    </div>
    <div>
      <div class="sig-block"></div>
      <div class="sig-label">Cage Witness Signature &amp; PIN / Badge #</div>
    </div>
  </div>
</body>
</html>`;
}

export function printFinalTableDealReceipt(tournament, dealInput = {}, options = {}) {
  const html = buildPrintableFinalTableDealReceiptHtml(tournament, dealInput, options);
  return openPrintPopup(html, 920, 1060);
}

/**
 * Wave 5 (2/4): 80mm Thermal Fast-Track Pre-Reg Check-In Ticket + QR Code
 */
export function buildPrintableFastTrackPreRegTicketHtml(
  tournament = {},
  preReg = {},
  { venueName = 'Club Commander', origin = null } = {}
) {
  const t = tournament && typeof tournament === 'object' ? tournament : {};
  const p = preReg && typeof preReg === 'object' ? preReg : {};
  const currency = p.currency || t.currency || t.settings?.currency || 'USD';
  const tokenObj = p.token_code
    ? p
    : buildPreRegistrationFastTrackToken({
        venueId: p.venue_id || t.venue_id || 'venue',
        tournamentId: p.tournament_id || t.id || 'event',
        playerName: p.player_name || p.name || 'Registered Player',
        flightLabel: p.flight_label || t.flight_label || 'Flight A',
        waiverAccepted: Boolean(p.waiver_accepted),
        waiverVersion: p.waiver_version || 'TDA-2026-V1',
        buyinAmount: Number(p.buyin_amount ?? t.buyin_amount ?? 0),
      });

  const playerName = tokenObj.player_name || 'Registered Player';
  const flightLabel = tokenObj.flight_label || 'Flight A';
  const buyinAmount = Number(tokenObj.buyin_amount ?? t.buyin_amount ?? 0);
  const tokenCode = tokenObj.token_code || 'PREREG-0000-0000';
  const waiverAccepted = Boolean(tokenObj.waiver_accepted);
  const waiverVersion = tokenObj.waiver_version || 'TDA-2026-V1';
  const issuedDisplay = safeFormatDateTime(p.issued_at);
  const baseOrigin = safeOrigin(origin);
  const qrPayload = p.qr_payload
    || `${baseOrigin}/commander/tournaments/${encodeURIComponent(String(tokenObj.tournament_id || t.id || 'event'))}/public?prereg=${encodeURIComponent(String(tokenCode))}`;

  let qrSvg = '';
  try {
    qrSvg = generateQrSvg(qrPayload, {
      size: 132,
      quietZone: 3,
      fg: '#0A1829',
      bg: '#FFFFFF',
      title: 'Fast-Track Pre-Reg Check-In QR',
    });
  } catch {
    qrSvg = '';
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Fast-Track Pre-Reg Check-In Ticket - ${esc(playerName)}</title>
<style>
  @page { margin: 0; size: 80mm auto; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', Arial, sans-serif; background: #FFFFFF; color: #0A1829; font-size: 12px; -webkit-print-color-adjust: exact; }
  .slip { width: 74mm; margin: 0 auto; padding: 5mm 4mm 7mm; }
  .venue { text-align: center; font-size: 15px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.06em; }
  .banner { text-align: center; font-size: 12px; font-weight: 900; text-transform: uppercase; margin: 2mm 0; padding: 1.5mm 0; border-top: 2px solid #0A1829; border-bottom: 2px solid #0A1829; }
  .player { text-align: center; font-size: 18px; font-weight: 900; text-transform: uppercase; margin: 2mm 0; word-break: break-word; }
  .row { display: flex; justify-content: space-between; align-items: baseline; margin: 1.4mm 0; gap: 2mm; }
  .status-box { border: 2px solid #0A1829; padding: 2mm; text-align: center; font-size: 10px; font-weight: 900; text-transform: uppercase; margin: 2.5mm 0; background: #F2F7FF; }
  .qr-wrap { text-align: center; margin: 2.5mm 0; }
  .qr-wrap svg { width: 34mm; height: 34mm; display: inline-block; }
  .code { text-align: center; font-family: monospace; font-size: 13px; font-weight: 900; letter-spacing: 0.08em; }
  .divider { border-top: 1px dashed #445E77; margin: 2.5mm 0; }
  .foot { text-align: center; font-size: 10px; color: #445E77; margin-top: 2mm; line-height: 1.35; }
</style>
</head>
<body>
  <div class="slip">
    <div class="venue">${esc(venueName)}</div>
    <div class="banner">Fast-Track Pre-Reg Check-In Ticket</div>
    <div style="text-align:center;font-weight:700;font-size:11px;">${esc(t.name || 'Tournament')} &middot; ${esc(flightLabel)}</div>
    <div class="player">${esc(playerName)}</div>
    <div class="row"><span>Buy-In:</span><strong>${esc(formatTournamentCurrency(buyinAmount, currency))}</strong></div>
    <div class="row"><span>Media Waiver:</span><strong>${waiverAccepted ? `Signed (${esc(waiverVersion)})` : 'Signature Required'}</strong></div>
    <div class="row"><span>Issued:</span><span>${esc(issuedDisplay)}</span></div>
    <div class="status-box">${waiverAccepted ? '5-Second Cage Fast-Track Ready' : 'Complete Digital Waiver At Cage'}</div>
    ${qrSvg ? `<div class="qr-wrap">${qrSvg}</div>` : ''}
    <div class="code">${esc(tokenCode)}</div>
    <div class="divider"></div>
    <div class="foot">Scan QR At Tournament Cage Express Lane With Photo ID To Receive Seat Card.</div>
  </div>
</body>
</html>`;
}

export function printFastTrackPreRegTicket(tournament, preReg = {}, options = {}) {
  const html = buildPrintableFastTrackPreRegTicketHtml(tournament, preReg, options);
  return openPrintPopup(html, 460, 780);
}

/**
 * Wave 5 (3/4): Annual Player Win/Loss Statement (Tax-Year Summary Table)
 */
export function buildPrintableAnnualWinLossHtml(
  statementInput = {},
  entries = [],
  { venueName = 'Club Commander', currency = 'USD', origin = null } = {}
) {
  const raw = statementInput && typeof statementInput === 'object' ? statementInput : {};
  const list = Array.isArray(entries) && entries.length > 0
    ? entries
    : (Array.isArray(raw.entries) ? raw.entries : []);
  const cashSummary = normalizeAnnualCashSummary(raw.cashSummary ?? raw.cash_summary);
  const w2gSummary = normalizeAnnualW2gSummary(raw.w2gSummary ?? raw.w2g_summary);
  const computed = typeof raw.total_events === 'number' && typeof raw.net_profit_loss === 'number'
    ? {
        ...raw,
        ...(cashSummary ? { cashSummary } : {}),
        ...(w2gSummary ? { w2gSummary } : {}),
      }
    : buildAnnualPlayerWinLossStatement({
        playerName: raw.playerName || raw.player_name || 'Player',
        taxYear: raw.taxYear || raw.tax_year || new Date().getFullYear(),
        entries: list,
        ...(cashSummary ? { cashSummary } : {}),
        ...(w2gSummary ? { w2gSummary } : {}),
      });

  const playerName = computed.player_name || 'Player';
  const taxYear = computed.tax_year || new Date().getFullYear();
  const totalIn = Number(computed.total_buyins || 0) + Number(computed.total_rebuys || 0) + Number(computed.total_addons || 0);
  const totalOut = Number(computed.total_cashes || 0) + Number(computed.total_bounties_won || 0);
  const net = Number(computed.net_profit_loss || 0);
  const resolvedCash = computed.cashSummary || cashSummary;
  const resolvedW2g = computed.w2gSummary || w2gSummary;
  const combinedNet = computed.combinedNetWinLoss !== undefined
    ? Number(computed.combinedNetWinLoss)
    : net + (resolvedCash ? Number(resolvedCash.netCashWinLoss || 0) : 0);
  const hasUnifiedSections = Boolean(resolvedCash || resolvedW2g);
  const stamp = new Date();

  const rowsHtml = list.length === 0
    ? '<tr><td colspan="5" style="text-align:center;padding:16px;color:#445E77;">Summary Statement Only &middot; No Individual Event Lines Attached</td></tr>'
    : list.map((e) => {
        const buyIn = (Number(e.buyin_amount) || 0) + (Number(e.rebuy_amount) || 0) + (Number(e.addon_amount) || 0);
        const payOut = (Number(e.payout_amount) || 0) + (Number(e.bounty_payout) || 0);
        const rowNet = payOut - buyIn;
        return `<tr>
          <td>${esc(e.event_date || '-')}</td>
          <td><strong>${esc(e.tournament_name || 'Tournament')}</strong></td>
          <td class="num">${esc(formatTournamentCurrency(buyIn, currency))}</td>
          <td class="num">${esc(formatTournamentCurrency(payOut, currency))}</td>
          <td class="num"><strong>${rowNet < 0 ? '-' : ''}${esc(formatTournamentCurrency(Math.abs(rowNet), currency))}</strong></td>
        </tr>`;
      }).join('');

  const cashSectionHtml = resolvedCash
    ? `<table style="margin-top:14px;">
    <thead>
      <tr>
        <th>Tracked Carded Cash-Game Activity</th>
        <th class="num">Tax Year ${esc(taxYear)} Total</th>
      </tr>
    </thead>
    <tbody>
      <tr><td>Tracked Carded Cash Sessions</td><td class="num">${Number(resolvedCash.sessionCount || 0).toLocaleString()}</td></tr>
      <tr><td>Carded Cash-Game Buy-Ins</td><td class="num">${esc(formatTournamentCurrency(resolvedCash.buyInTotal || 0, currency))}</td></tr>
      <tr><td>Carded Cash-Game Cash-Outs</td><td class="num">${esc(formatTournamentCurrency(resolvedCash.cashOutTotal || 0, currency))}</td></tr>
      <tr><td><strong>Net Carded Cash-Game Win / Loss</strong></td><td class="num"><strong>${Number(resolvedCash.netCashWinLoss || 0) < 0 ? '-' : ''}${esc(formatTournamentCurrency(Math.abs(Number(resolvedCash.netCashWinLoss || 0)), currency))}</strong></td></tr>
    </tbody>
  </table>`
    : '';

  const w2gSectionHtml = resolvedW2g
    ? `<table style="margin-top:14px;">
    <thead>
      <tr>
        <th>IRS Form W-2G Summary</th>
        <th class="num">Tax Year ${esc(taxYear)} Total</th>
      </tr>
    </thead>
    <tbody>
      <tr><td>Form W-2G Filings Count</td><td class="num">${Number(resolvedW2g.formsCount || 0).toLocaleString()}</td></tr>
      <tr><td>Reportable Gross Winnings</td><td class="num">${esc(formatTournamentCurrency(resolvedW2g.reportableGrossTotal || 0, currency))}</td></tr>
      <tr><td><strong>Federal Income Tax Withheld</strong></td><td class="num"><strong>${esc(formatTournamentCurrency(resolvedW2g.federalWithheldTotal || 0, currency))}</strong></td></tr>
    </tbody>
  </table>`
    : '';

  const baseOrigin = safeOrigin(origin);
  const qrUrl = `${baseOrigin}/commander/tournaments`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Annual Player Win/Loss Statement (${esc(taxYear)}) - ${esc(playerName)}</title>
<style>${SHARED_PRINT_CSS}</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>${hasUnifiedSections ? 'Unified Annual CPA Player Win/Loss &amp; W-2G Statement' : 'Annual Player Tournament Win/Loss Statement'}</h1>
      <div class="sub">${esc(venueName)} &middot; Player: ${esc(playerName)} &middot; Tax Year ${esc(taxYear)} &middot; Generated ${esc(safeFormatDate(stamp))}</div>
      <div class="no-print print-hint">Press Cmd/Ctrl + P To Print Or Save Tax-Year Win/Loss PDF</div>
    </div>
    ${renderQrBlock(qrUrl, 'Official Room Record', 70)}
  </div>
  <div class="grid">
    <div class="box"><label>Total Events</label><strong>${Number(computed.total_events || 0).toLocaleString()}</strong></div>
    <div class="box"><label>Total Buy-Ins / Rebuys</label><strong>${esc(formatTournamentCurrency(totalIn, currency))}</strong></div>
    <div class="box"><label>Total Cashes &amp; Bounties</label><strong>${esc(formatTournamentCurrency(totalOut, currency))}</strong></div>
    <div class="box"><label>${resolvedCash ? 'Combined Net Win / Loss' : 'Net Profit / Loss'}</label><strong>${(resolvedCash ? combinedNet : net) < 0 ? '-' : ''}${esc(formatTournamentCurrency(Math.abs(resolvedCash ? combinedNet : net), currency))}</strong></div>
  </div>
  ${cashSectionHtml}
  ${w2gSectionHtml}
  <table${hasUnifiedSections ? ' style="margin-top:14px;"' : ''}>
    <thead>
      <tr>
        <th>Category</th>
        <th class="num">Tax Year ${esc(taxYear)} Total</th>
      </tr>
    </thead>
    <tbody>
      <tr><td>Tournament Buy-Ins</td><td class="num">${esc(formatTournamentCurrency(computed.total_buyins || 0, currency))}</td></tr>
      <tr><td>Rebuys &amp; Re-Entries</td><td class="num">${esc(formatTournamentCurrency(computed.total_rebuys || 0, currency))}</td></tr>
      <tr><td>Add-Ons</td><td class="num">${esc(formatTournamentCurrency(computed.total_addons || 0, currency))}</td></tr>
      <tr><td>Tournament Cashes</td><td class="num">${esc(formatTournamentCurrency(computed.total_cashes || 0, currency))}</td></tr>
      <tr><td>Bounties Won</td><td class="num">${esc(formatTournamentCurrency(computed.total_bounties_won || 0, currency))}</td></tr>
      <tr><td><strong>Net Tournament Profit / Loss</strong></td><td class="num"><strong>${net < 0 ? '-' : ''}${esc(formatTournamentCurrency(Math.abs(net), currency))}</strong></td></tr>
      <tr><td><strong>W-2G Qualifying Events (&ge; $5,000 Net)</strong></td><td class="num"><strong>${Number(computed.w2g_qualifying_count || 0)}</strong></td></tr>
    </tbody>
  </table>
  <table style="margin-top:14px;">
    <thead>
      <tr>
        <th>Date</th>
        <th>Tournament Event</th>
        <th class="num">Total Buy-In</th>
        <th class="num">Total Payout</th>
        <th class="num">Net Profit / Loss</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="rules">
    <div><strong>Tax Record Notice:</strong> This annual win/loss statement summarizes tracked room activity for ${esc(taxYear)} and is provided for player and CPA recordkeeping. Consult a qualified tax advisor and official IRS Form W-2G filings when preparing tax returns.</div>
  </div>
</body>
</html>`;
}

export function printAnnualWinLossStatement(statementInput = {}, entries = [], options = {}) {
  const html = buildPrintableAnnualWinLossHtml(statementInput, entries, options);
  return openPrintPopup(html, 920, 1060);
}

/**
 * Wave 5 (4/4): Official Winner Press & Results Sheet
 */
export function buildPrintableWinnerPressResultsHtml(
  tournament = {},
  payouts = [],
  { venueName = 'Club Commander', durationMinutes = 0, featureMoments = [], origin = null } = {}
) {
  const t = tournament && typeof tournament === 'object' ? tournament : {};
  const currency = t.currency || t.settings?.currency || 'USD';
  const totalEntries = Number(t.total_entries ?? t.current_entries ?? payouts.length ?? 0);
  const prizePool = Number(t.prize_pool ?? t.actual_prizepool ?? t.guaranteed_pool ?? 0);
  const pack = buildWinnerPressAndSocialPack({
    tournamentName: t.name || 'Main Event',
    venueName,
    totalEntries,
    prizePool,
    durationMinutes: Number(durationMinutes || t.duration_minutes || 0),
    payouts: Array.isArray(payouts) ? payouts : [],
    featureMoments: Array.isArray(featureMoments) ? featureMoments : [],
  });
  const stamp = new Date();
  const baseOrigin = safeOrigin(origin);
  const qrUrl = t.id
    ? `${baseOrigin}/commander/tournaments/${encodeURIComponent(String(t.id))}/public`
    : `${baseOrigin}/commander/tournaments`;

  const resultsRows = pack.final_table_results.length === 0
    ? '<tr><td colspan="4" style="text-align:center;padding:16px;color:#445E77;">No Official Results Recorded</td></tr>'
    : pack.final_table_results.map((r, idx) => `<tr>
        <td><strong>#${esc(r.finish_position || (idx + 1))}</strong></td>
        <td><strong>${esc(r.player_name || `Player ${idx + 1}`)}</strong></td>
        <td class="num"><strong>${esc(formatTournamentCurrency(r.payout_amount || 0, currency))}</strong></td>
        <td class="num">${Number(r.bounty_payout || 0) > 0 ? esc(formatTournamentCurrency(r.bounty_payout, currency)) : '-'}</td>
      </tr>`).join('');

  const highlightsHtml = pack.featured_highlights.length > 0
    ? `<div class="rules"><div><strong>Featured Tournament Highlights:</strong></div>${pack.featured_highlights.map((h) => `<div>&bull; ${esc(typeof h === 'string' ? h : (h?.summary || h?.label || ''))}</div>`).join('')}</div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Official Winner Press &amp; Results - ${esc(t.name || 'Tournament')}</title>
<style>${SHARED_PRINT_CSS}</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>${esc(pack.headline)}</h1>
      <div class="sub">${esc(venueName)} &middot; Official Press Release &amp; Final Table Results &middot; ${esc(safeFormatDate(stamp))}</div>
      <div class="no-print print-hint">Press Cmd/Ctrl + P To Print Or Save Official Winner Press Pack</div>
    </div>
    ${renderQrBlock(qrUrl, 'Official Results Page', 72)}
  </div>
  <div class="grid">
    <div class="box"><label>Champion</label><strong>${esc(pack.metrics_card_json.champion)}</strong></div>
    <div class="box"><label>1st Place Prize</label><strong>${esc(formatTournamentCurrency(pack.metrics_card_json.first_place_prize, currency))}</strong></div>
    <div class="box"><label>Total Entries</label><strong>${Number(pack.metrics_card_json.total_entries || 0).toLocaleString()}</strong></div>
    <div class="box"><label>Prize Pool / Time</label><strong>${esc(formatTournamentCurrency(pack.metrics_card_json.prize_pool, currency))} &middot; ${esc(pack.metrics_card_json.duration)}</strong></div>
  </div>
  <div class="rules">
    <div><strong>Official Press Release:</strong></div>
    <div style="margin-top:4px;">${esc(pack.press_release_text)}</div>
  </div>
  <div class="rules">
    <div><strong>Social Media Caption:</strong></div>
    <div style="margin-top:4px;font-family:monospace;">${esc(pack.social_caption)}</div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Place</th>
        <th>Player Name</th>
        <th class="num">Official Payout</th>
        <th class="num">Bounties</th>
      </tr>
    </thead>
    <tbody>${resultsRows}</tbody>
  </table>
  ${highlightsHtml}
</body>
</html>`;
}

export function printWinnerPressResultsSheet(tournament, payouts = [], options = {}) {
  const html = buildPrintableWinnerPressResultsHtml(tournament, payouts, options);
  return openPrintPopup(html, 940, 1080);
}
