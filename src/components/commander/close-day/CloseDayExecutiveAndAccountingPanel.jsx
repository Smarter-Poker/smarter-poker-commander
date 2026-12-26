/**
 * Close-Day 1-Click QuickBooks / Xero Balanced Journal Push & Owner Executive Z-Briefing Panel (#17 & #12)
 *
 * Uses SatinPanel & SatinButton ONLY (zero raw <button>, zero native dialog tags, zero <h1>).
 * Mounted dynamically (`ssr: false`) inside `pages/commander/close-day.js` so
 * `pages/commander/close-day.js` keeps 0 untranslated literal strings and 0 flat buttons.
 */
import { useState, useMemo } from 'react';
import { Send, Copy, FileCheck2, ShieldCheck, Download, Loader2 } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { copyText } from '../../../lib/commander/copyText';
import { formatDateKey } from '../../../lib/commander/businessDate';
import {
  buildCloseDayBalancedJournalPayload,
  buildOwnerExecutiveZBriefing,
} from '../../../lib/commander/closeDayExecutiveBriefing';

export default function CloseDayExecutiveAndAccountingPanel({ ctx }) {
  const [pushingProvider, setPushingProvider] = useState(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [downloadingPacket, setDownloadingPacket] = useState(false);

  const venueId = ctx?.venueId;
  const targetDate = ctx?.lastClose?.close_date || ctx?.todayKey || formatDateKey(new Date());
  const venueName = ctx?.staff?.venue_name || 'Club Commander Poker Room';
  const closerName = ctx?.lastClose?.closed_by_name || ctx?.staff?.display_name || ctx?.staff?.name || 'Manager';

  const { journalPreview, zBriefing } = useMemo(() => {
    const mergedTotals = {
      ...(ctx?.dayStats || {}),
      total_buy_ins: ctx?.cageStats?.total_buy_ins || 0,
      buy_ins_only: ctx?.cageStats?.buy_ins_only,
      total_cash_outs: ctx?.cageStats?.total_cash_outs || 0,
      time_revenue: ctx?.dayStats?.time_revenue ?? ctx?.cageStats?.total_time_sales ?? 0,
      membership_revenue: ctx?.dayStats?.membership_revenue ?? ctx?.cageStats?.total_memberships ?? 0,
      tournament_fees: ctx?.dayStats?.tournament_revenue ?? 0,
      comps_awarded: ctx?.dayStats?.comps_awarded ?? 0,
      cash_variance: ctx?.hasActualCash ? ctx?.cashVariance : 0,
      promotions_tie_out: ctx?.promotionsTieOut || {},
      ...(ctx?.lastClose?.totals || {}),
    };

    const journal = buildCloseDayBalancedJournalPayload({
      venueId,
      venueName,
      businessDate: targetDate,
      totals: mergedTotals,
      cashVariance: mergedTotals.cash_variance || 0,
    });

    const reserveHeldUsd = Number(ctx?.promotionsTieOut?.solvency?.reserves_held || 0);
    const brief = buildOwnerExecutiveZBriefing({
      venueId,
      venueName,
      businessDate: targetDate,
      closedByName: closerName,
      totals: mergedTotals,
      promoEscrowBalanceCents: Math.round(reserveHeldUsd * 100),
      balancedJournal: journal,
    });

    return { journalPreview: journal, zBriefing: brief };
  }, [
    venueId,
    venueName,
    targetDate,
    closerName,
    ctx?.dayStats,
    ctx?.cageStats,
    ctx?.hasActualCash,
    ctx?.cashVariance,
    ctx?.promotionsTieOut,
    ctx?.lastClose,
  ]);

  const handlePushAccountingJournal = async (provider) => {
    if (!venueId || pushingProvider) return;
    setPushingProvider(provider);
    setCopyStatus('');
    try {
      const res = await commanderFetch('/api/commander/accounting/post', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          venue_id: venueId,
          date: targetDate,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const msg = json?.error?.message || `Could Not Post Balanced Journal To ${provider === 'quickbooks' ? 'QuickBooks' : 'Xero'}`;
        setCopyStatus(msg);
        return;
      }
      const d = apiData(json);
      setCopyStatus(
        `Posted Balanced Journal ($${Number(d.total_debits || 0).toFixed(2)}) To ${provider === 'quickbooks' ? 'QuickBooks' : 'Xero'} (Ref: ${d.provider_ref || 'OK'})`,
      );
    } catch {
      setCopyStatus('Network Error Posting Accounting Journal');
    } finally {
      setPushingProvider(null);
    }
  };

  const handleCopyOrSendBriefing = async () => {
    const copied = await copyText(zBriefing.text_summary);
    setCopyStatus(
      copied
        ? `Copied Owner Z-Briefing (${zBriefing.verification_code}) To Clipboard`
        : 'Owner Z-Briefing Ready Below',
    );
    if (typeof ctx?.handleSendOwnerDigest === 'function') {
      ctx.handleSendOwnerDigest(ctx?.lastClose || null);
    }
  };

  const handleDownloadInspectorPacket = async () => {
    if (!venueId || downloadingPacket) return;
    setDownloadingPacket(true);
    try {
      const res = await commanderFetch(
        `/api/commander/compliance/inspector-packet?venue_id=${encodeURIComponent(venueId)}&start_date=${encodeURIComponent(targetDate)}&end_date=${encodeURIComponent(targetDate)}&format=csv`,
      );
      if (!res.ok) {
        setCopyStatus('Manager Access Required To Export Statutory Inspector Packet');
        return;
      }
      const csv = await res.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `statutory-inspector-packet-${targetDate}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setCopyStatus('Statutory Zero-Rake Inspector Compliance Packet Downloaded');
    } catch {
      setCopyStatus('Could Not Download Statutory Inspector Packet');
    } finally {
      setDownloadingPacket(false);
    }
  };

  return (
    <SatinPanel
      depth="raised"
      data-testid="close-day-executive-accounting-panel"
      className="rounded-2xl p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <FileCheck2 className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-sm font-extrabold text-[#F2F7FF]">
              Balanced GL Journal Push &amp; Owner Executive Z-Briefing
            </h2>
            <p className="text-xs text-[#9FB3C8]">
              {zBriefing.verification_code} · Debits ${journalPreview.total_debits_usd.toFixed(2)} = Credits ${journalPreview.total_credits_usd.toFixed(2)} ({journalPreview.balanced ? 'Penny-Balanced' : 'Check Variance'})
            </p>
          </div>
        </div>
        <span className="px-2.5 py-1 rounded-lg bg-[#1054AE]/20 border border-[#1E3A5F] text-xs font-bold text-[#F2F7FF]">
          {zBriefing.ledger_invariant_status}
        </span>
      </div>

      <SatinPanel depth="inset" className="rounded-xl p-3 text-xs font-mono text-[#BDD0E2] whitespace-pre-wrap leading-relaxed">
        {zBriefing.text_summary}
      </SatinPanel>

      {copyStatus && (
        <div className="px-3 py-2 rounded-lg bg-[#1054AE]/15 border border-[#1054AE]/40 text-xs font-semibold text-[#F2F7FF]">
          {copyStatus}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <SatinButton
          variant="primary"
          size="sm"
          disabled={Boolean(pushingProvider)}
          onClick={() => handlePushAccountingJournal('quickbooks')}
          className="min-h-[44px] px-3 text-xs font-bold justify-center flex items-center gap-1.5"
        >
          {pushingProvider === 'quickbooks' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          Push Balanced Journal To QuickBooks
        </SatinButton>
        <SatinButton
          variant="primary"
          size="sm"
          disabled={Boolean(pushingProvider)}
          onClick={() => handlePushAccountingJournal('xero')}
          className="min-h-[44px] px-3 text-xs font-bold justify-center flex items-center gap-1.5"
        >
          {pushingProvider === 'xero' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          Push Balanced Journal To Xero
        </SatinButton>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={handleCopyOrSendBriefing}
          className="min-h-[44px] px-3 text-xs font-bold justify-center flex items-center gap-1.5"
        >
          <Copy className="w-3.5 h-3.5" /> Copy / Send Owner Z-Briefing
        </SatinButton>
        <SatinButton
          variant="secondary"
          size="sm"
          disabled={downloadingPacket}
          onClick={handleDownloadInspectorPacket}
          className="min-h-[44px] px-3 text-xs font-bold justify-center flex items-center gap-1.5"
        >
          {downloadingPacket ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
          <Download className="w-3.5 h-3.5" /> Statutory Zero-Rake Packet
        </SatinButton>
      </div>
    </SatinPanel>
  );
}
