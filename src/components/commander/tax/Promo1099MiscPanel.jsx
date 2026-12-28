import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Loader2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { buildVenue1099MiscCsv } from '../../../lib/commander/promo1099MiscAggregator';

function formatUsd(val) {
  return `$${asNumber(val, 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function Promo1099MiscPanel({
  venueId,
  year,
  report,
  payerName = '',
  payerEin = '',
  search = '',
  onToast,
}) {
  const [scope, setScope] = useState('reportable');
  const [exportingCsv, setExportingCsv] = useState(false);

  const safeReport = asObject(report);
  const allRecipients = asArray(safeReport.recipients);
  const reportableCount = asNumber(safeReport.reportable_count, 0);
  const missingW9Count = asNumber(safeReport.missing_w9_count, 0);
  const rgRedactedCount = asNumber(safeReport.rg_redacted_count, 0);
  const totalReportableUsd = asNumber(safeReport.total_reportable_usd, 0);

  const visibleRecipients = useMemo(() => {
    const q = String(search || '').trim().toLowerCase();
    const base = scope === 'all'
      ? allRecipients
      : allRecipients.filter((r) => Boolean(r?.requires_1099_misc));
    if (!q) return base;
    return base.filter((r) =>
      String(r?.player_name || '').toLowerCase().includes(q)
      || String(r?.member_number || '').toLowerCase().includes(q)
    );
  }, [allRecipients, scope, search]);

  const triggerBrowserCsvDownload = (csvText, targetYear) => {
    const blob = new Blob([`\uFEFF${csvText}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `irs-1099-misc-promos-${targetYear}.csv`;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }, 1000);
  };

  const handleExport1099MiscCsv = async () => {
    if (exportingCsv) return;
    const targetYear = Number(year) || new Date().getFullYear();
    setExportingCsv(true);
    try {
      if (venueId) {
        const params = new URLSearchParams({
          venue_id: String(venueId),
          year: String(targetYear),
          format: '1099-misc-csv',
        });
        const res = await commanderFetch(`/api/commander/tax/w2g?${params.toString()}`);
        if (res.ok) {
          const text = await res.text();
          triggerBrowserCsvDownload(text, targetYear);
          if (typeof onToast === 'function') {
            onToast({ type: 'success', msg: `Form 1099-MISC Promotional CSV Exported For ${targetYear}` });
          }
          return;
        }
        const errJson = await readJson(res);
        const errMsg = typeof errJson?.error?.message === 'string'
          ? errJson.error.message
          : 'Could Not Export Form 1099-MISC CSV From Server';
        if (typeof onToast === 'function') onToast({ type: 'error', msg: errMsg });
        return;
      }

      const fallbackCsv = buildVenue1099MiscCsv({
        year: targetYear,
        payerName,
        payerEin,
        recipients: allRecipients,
      });
      triggerBrowserCsvDownload(fallbackCsv, targetYear);
      if (typeof onToast === 'function') {
        onToast({ type: 'success', msg: `Form 1099-MISC Promotional CSV Exported For ${targetYear}` });
      }
    } catch {
      if (typeof onToast === 'function') {
        onToast({ type: 'error', msg: 'Could Not Download Form 1099-MISC CSV' });
      }
    } finally {
      setExportingCsv(false);
    }
  };

  return (
    <SatinPanel
      depth="raised"
      data-testid="promo-1099-misc-panel"
      className="p-4 space-y-4 bg-[#0D192E] border border-[#1E3A5F] rounded-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
            1099-MISC Cumulative Promotional Winnings (600 USD Or More YTD)
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            Deduplicated Calendar-Year High Hands, Splash Pots, Bad Beats, Hot Seats, Drawings, Mystery Draws, And Zero-Buy-In Freerolls With Pre-Payout Encrypted W-9 Verification.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinChip
            selected={scope === 'reportable'}
            onClick={() => setScope('reportable')}
            className="min-h-[44px] px-3.5 text-xs font-semibold"
          >
            {`Reportable 600 USD Plus (${reportableCount})`}
          </SatinChip>
          <SatinChip
            selected={scope === 'all'}
            onClick={() => setScope('all')}
            className="min-h-[44px] px-3.5 text-xs font-semibold"
          >
            {`All Promotional Winners (${allRecipients.length})`}
          </SatinChip>
          <SatinButton
            variant="primary"
            size="sm"
            disabled={exportingCsv}
            onClick={handleExport1099MiscCsv}
            data-testid="export-1099-misc-csv-btn"
            className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
          >
            {exportingCsv ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="w-4 h-4" aria-hidden="true" />
            )}
            Export 1099-MISC CSV
          </SatinButton>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
          <div className="text-xs text-[#BDD0E2]">1099-MISC Recipients</div>
          <div className="text-lg font-bold text-[#F2F7FF] mt-0.5">{reportableCount}</div>
        </SatinPanel>
        <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
          <div className="text-xs text-[#BDD0E2]">Missing Encrypted W-9</div>
          <div className={`text-lg font-bold mt-0.5 ${missingW9Count > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
            {missingW9Count}
          </div>
        </SatinPanel>
        <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
          <div className="text-xs text-[#BDD0E2]">Reportable Box 3 Total</div>
          <div className="text-lg font-bold text-[#F2F7FF] mt-0.5">{formatUsd(totalReportableUsd)}</div>
        </SatinPanel>
        <SatinPanel depth="inset" className="p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
          <div className="text-xs text-[#BDD0E2]">RG Marketing Redacted</div>
          <div className="text-lg font-bold text-[#F2F7FF] mt-0.5">{rgRedactedCount}</div>
        </SatinPanel>
      </div>

      {visibleRecipients.length === 0 ? (
        <SatinPanel depth="inset" className="p-5 text-center text-xs text-[#BDD0E2] bg-[#040D18] border border-[#1E3A5F] rounded-lg">
          {scope === 'reportable'
            ? 'Zero Members Have Reached 600.00 USD In Cumulative Promotional Winnings For This Calendar Year.'
            : 'No Promotional Payouts Recorded For This Calendar Year.'}
        </SatinPanel>
      ) : (
        <div className="space-y-2">
          {visibleRecipients.map((rec) => {
            const bk = asObject(rec.breakdown);
            const hasTin = Boolean(rec.tin_on_file);
            return (
              <SatinPanel
                key={rec.recipient_key}
                depth="row"
                data-testid="promo-1099-recipient-row"
                className="p-3.5 rounded-xl bg-[#040D18] border border-[#1E3A5F] space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-sm text-[#F2F7FF]">{rec.player_name}</span>
                    {rec.member_number && (
                      <span className="px-2 py-0.5 rounded bg-[#102238] border border-[#1E3A5F] text-[#BDD0E2] font-mono">
                        #{rec.member_number}
                      </span>
                    )}
                    {hasTin ? (
                      <span
                        data-testid="w9-status-verified"
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#0C55C0] text-[#F2F7FF] font-bold"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Verified v1: Encrypted{rec.tin_last4 ? ` (***-**-${rec.tin_last4})` : ''}
                      </span>
                    ) : (
                      <span
                        data-testid="w9-status-missing"
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444] text-[#EF4444] font-bold"
                      >
                        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                        Missing W-9
                      </span>
                    )}
                    {rec.rg_self_excluded && (
                      <span
                        data-testid="rg-marketing-redacted-badge"
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#102238] border border-[#1E3A5F] text-[#BDD0E2] font-semibold"
                      >
                        <ShieldAlert className="w-3.5 h-3.5 text-[#EF4444]" aria-hidden="true" />
                        RG Marketing Redacted
                      </span>
                    )}
                  </div>
                  <div className="text-right">
                    <div className="font-bold text-sm text-[#F2F7FF]">{formatUsd(rec.ytd_usd)} YTD</div>
                    <div className="text-[#BDD0E2]">
                      {rec.payout_count} Payout{rec.payout_count === 1 ? '' : 's'}
                      {rec.requires_1099_misc ? ' / 1099-MISC Required' : ' / Below 600 USD Threshold'}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-[#BDD0E2]">
                  {asNumber(bk.high_hand_cents) > 0 && (
                    <span>High Hands: <strong className="text-[#F2F7FF]">{formatUsd(bk.high_hand_usd)}</strong></span>
                  )}
                  {asNumber(bk.splash_pot_cents) > 0 && (
                    <span>Splash Pots: <strong className="text-[#F2F7FF]">{formatUsd(bk.splash_pot_usd)}</strong></span>
                  )}
                  {asNumber(bk.bad_beat_cents) > 0 && (
                    <span>Bad Beats: <strong className="text-[#F2F7FF]">{formatUsd(bk.bad_beat_usd)}</strong></span>
                  )}
                  {asNumber(bk.hot_seat_cents) > 0 && (
                    <span>Hot Seats: <strong className="text-[#F2F7FF]">{formatUsd(bk.hot_seat_usd)}</strong></span>
                  )}
                  {asNumber(bk.drawing_cents) > 0 && (
                    <span>Drawings: <strong className="text-[#F2F7FF]">{formatUsd(bk.drawing_usd)}</strong></span>
                  )}
                  {asNumber(bk.mystery_draw_cents) > 0 && (
                    <span>Mystery Draws: <strong className="text-[#F2F7FF]">{formatUsd(bk.mystery_draw_usd)}</strong></span>
                  )}
                  {asNumber(bk.freeroll_cents) > 0 && (
                    <span>Freerolls: <strong className="text-[#F2F7FF]">{formatUsd(bk.freeroll_usd)}</strong></span>
                  )}
                  {asNumber(bk.other_promo_cents) > 0 && (
                    <span>Other Promotions: <strong className="text-[#F2F7FF]">{formatUsd(bk.other_promo_usd)}</strong></span>
                  )}
                  {!rec.rg_self_excluded && (rec.contact_email || rec.contact_phone) && (
                    <span className="ml-auto inline-flex items-center gap-1 text-[#BDD0E2]">
                      <ShieldCheck className="w-3.5 h-3.5 text-[#0C55C0]" aria-hidden="true" />
                      Tax Contact Verified
                    </span>
                  )}
                </div>
              </SatinPanel>
            );
          })}
        </div>
      )}
    </SatinPanel>
  );
}
