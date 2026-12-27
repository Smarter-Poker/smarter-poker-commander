import { useState, useEffect, useCallback } from 'react';
import { ShieldCheck, Copy, Check, Coins, AlertTriangle, RefreshCw } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { copyText } from '../../../lib/commander/copyText';

function fmtUsd(dollarsVal) {
  const dollars = asNumber(dollarsVal, 0);
  const sign = dollars < 0 ? '-' : '';
  return `${sign}$${Math.abs(dollars).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export default function CloseDayAuditAnchorAndChipCard({ venueId, auditChainAnchor }) {
  const [copied, setCopied] = useState(false);
  const [chipSummary, setChipSummary] = useState(null);
  const [loadingChips, setLoadingChips] = useState(false);

  const loadChipInventory = useCallback(async (signal) => {
    if (!venueId) return;
    setLoadingChips(true);
    try {
      const res = await commanderFetch(
        `/api/commander/cashier/chip-inventory?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {},
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!apiFailed(res, json)) {
        setChipSummary(asObject(apiData(json).summary || apiData(json)));
      }
    } catch {
      // Optional card summary; keep page responsive
    } finally {
      if (!signal?.aborted) setLoadingChips(false);
    }
  }, [venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadChipInventory(ctrl.signal);
    return () => ctrl.abort();
  }, [loadChipInventory]);

  const anchor = asObject(auditChainAnchor);
  const rootHash = typeof anchor.root_hash === 'string' ? anchor.root_hash : '';
  const entryCount = asNumber(anchor.entry_count, 0);
  const totals = asObject(chipSummary?.totals);
  const denomRows = asArray(chipSummary?.denominations);

  const handleCopyRootHash = async () => {
    if (!rootHash) return;
    const ok = await copyText(rootHash);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  return (
    <div className="space-y-4" data-testid="close-day-audit-anchor-chip-panel">
      <SatinPanel depth="raised" className="rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            <h3 className="text-sm font-extrabold text-[#F2F7FF]">
              Nightly Audit-Chain SHA-256 Root Hash Receipt
            </h3>
          </div>
          {rootHash && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={handleCopyRootHash}
              data-testid="copy-audit-root-hash-btn"
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied Root Hash' : 'Copy Root Hash'}
            </SatinButton>
          )}
        </div>
        <div className="p-3 rounded-xl bg-[#040D18] border border-[#445E77] space-y-1.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[#BDD0E2]">
            <span>
              Audit Entries Chained: <strong className="text-[#F2F7FF]">{entryCount}</strong>
            </span>
            <span>
              Chain Status:{' '}
              <strong className={anchor.verified === false ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}>
                {anchor.verified === false ? 'Verification Alert' : 'Tamper-Evident Verified'}
              </strong>
            </span>
            {anchor.anchor_email_queued && (
              <span className="text-[#F2F7FF] font-semibold">External Anchor Receipt Queued</span>
            )}
          </div>
          <div className="font-mono text-[11px] break-all text-[#F2F7FF]" data-testid="close-day-root-hash-value">
            {rootHash || 'SHA-256 Root Hash Computes Automatically Across Today Audit Chain'}
          </div>
        </div>
      </SatinPanel>

      <SatinPanel depth="raised" className="rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Coins className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            <h3 className="text-sm font-extrabold text-[#F2F7FF]">
              Physical Chip Inventory &amp; Street-Float Summary
            </h3>
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadChipInventory()}
            disabled={loadingChips}
            aria-label="Refresh Physical Chip Float Summary"
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingChips ? 'animate-spin' : ''}`} />
          </SatinButton>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          <div className="p-2.5 rounded-xl bg-[#040D18] border border-[#445E77]">
            <div className="text-[#BDD0E2]">Vault Reserve</div>
            <div className="text-sm font-extrabold font-mono text-[#F2F7FF] mt-0.5">
              {fmtUsd(totals.vault_usd)}
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-[#040D18] border border-[#445E77]">
            <div className="text-[#BDD0E2]">Cage Drawers</div>
            <div className="text-sm font-extrabold font-mono text-[#F2F7FF] mt-0.5">
              {fmtUsd(totals.drawer_usd)}
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-[#040D18] border border-[#445E77]">
            <div className="text-[#BDD0E2]">Table Trays</div>
            <div className="text-sm font-extrabold font-mono text-[#F2F7FF] mt-0.5">
              {fmtUsd(totals.table_tray_usd)}
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-[#040D18] border border-[#445E77]">
            <div className="text-[#BDD0E2]">Street Float</div>
            <div className="text-sm font-extrabold font-mono text-[#F2F7FF] mt-0.5">
              {fmtUsd(totals.street_float_usd)}
            </div>
          </div>
        </div>

        {denomRows.some((r) => asNumber(r.street_float_count, 0) < 0) && (
          <div className="p-2.5 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#FCA5A5] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Counterfeit Or Excess Street-Float Redemption Detected On One Or More Denominations.</span>
          </div>
        )}
      </SatinPanel>
    </div>
  );
}
