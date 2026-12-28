// Thin re-export shim of @smarter-poker/commander-shared Wave 5 tournament engines,
// extended with unified Cash-Game + Tournament + W-2G CPA statement support (P4-14).
import {
  buildAnnualPlayerWinLossStatement as baseBuildAnnualPlayerWinLossStatement,
} from '@smarter-poker/commander-shared/lib/commander/tournamentOperationsWave5';

export * from '@smarter-poker/commander-shared/lib/commander/tournamentOperationsWave5';

function roundMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function normalizeAnnualCashSummary(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const buyInTotal = roundMoney(Math.max(0, Number(raw.buyInTotal ?? raw.buy_in_total ?? 0) || 0));
  const cashOutTotal = roundMoney(Math.max(0, Number(raw.cashOutTotal ?? raw.cash_out_total ?? 0) || 0));
  const netCashWinLoss = raw.netCashWinLoss !== undefined && raw.netCashWinLoss !== null
    ? roundMoney(Number(raw.netCashWinLoss) || 0)
    : raw.net_cash_win_loss !== undefined && raw.net_cash_win_loss !== null
      ? roundMoney(Number(raw.net_cash_win_loss) || 0)
      : roundMoney(cashOutTotal - buyInTotal);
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
  const reportableGrossTotal = roundMoney(
    Math.max(0, Number(raw.reportableGrossTotal ?? raw.reportable_gross_total ?? 0) || 0),
  );
  const federalWithheldTotal = roundMoney(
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
  const netWinLoss = roundMoney(Number(base.net_profit_loss) || 0);
  const cashSummary = normalizeAnnualCashSummary(opts.cashSummary ?? opts.cash_summary);
  const w2gSummary = normalizeAnnualW2gSummary(opts.w2gSummary ?? opts.w2g_summary);

  if (!cashSummary && !w2gSummary) {
    return base;
  }

  const netCash = cashSummary ? cashSummary.netCashWinLoss : 0;
  const combinedNetWinLoss = roundMoney(netWinLoss + netCash);

  return {
    ...base,
    netWinLoss,
    combinedNetWinLoss,
    ...(cashSummary ? { cashSummary } : {}),
    ...(w2gSummary ? { w2gSummary } : {}),
  };
}
