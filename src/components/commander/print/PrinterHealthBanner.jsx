/**
 * PrinterHealthBanner (Lazy-Loaded Floor Alert Strip)
 *
 * Non-blocking banner mounted dynamically (`ssr: false`) on Cashier,
 * TD Registration, and Print Station. Surfaces actionable thermal hardware
 * alerts BEFORE a tournament rush stalls:
 *  - Cover Open / Paper Out / Cutter Error (Star TSP100IIIW HTTP/ASB)
 *  - Paper Low or Software Paper-Roll Fuel Gauge <= 15%
 *  - Desktop v1.1.8 Disk-Backed Spool Jobs Waiting (with 1-click Retry)
 * Renders null when healthy so floor screens stay completely uncluttered.
 */
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { AlertTriangle, RefreshCw, Printer, X } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import {
  getLanPrinterStatus,
  getPaperRollStatus,
  getDesktopPrintSpool,
  retryDesktopPrintSpool,
  subscribePosPrintSettings,
  getConnectedPrinterInfo,
} from '../../../lib/commander/escposPrinter';

export default function PrinterHealthBanner({ className = '', onRetried }) {
  const [status, setStatus] = useState(null);
  const [roll, setRoll] = useState(null);
  const [spoolCount, setSpoolCount] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const checkHealth = useCallback(async () => {
    try {
      const info = getConnectedPrinterInfo();
      const targetKey = info?.host || info?.queueName;
      setRoll(getPaperRollStatus(targetKey));
      const [st, sp] = await Promise.all([
        targetKey ? getLanPrinterStatus(info?.host, info?.port || 9100).catch(() => null) : Promise.resolve(null),
        getDesktopPrintSpool().catch(() => null),
      ]);
      if (st) setStatus(st);
      setSpoolCount(Number(sp?.count) || 0);
    } catch { /* ignore non-fatal banner probe errors */ }
  }, []);

  useEffect(() => {
    let active = true;
    if (active) checkHealth();
    const unsub = subscribePosPrintSettings(() => {
      if (active) {
        const info = getConnectedPrinterInfo();
        setRoll(getPaperRollStatus(info?.host || info?.queueName));
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, [checkHealth]);

  const handleRetrySpool = async () => {
    setRetrying(true);
    try {
      const res = await retryDesktopPrintSpool();
      setSpoolCount(Number(res?.remaining) || 0);
      if (typeof onRetried === 'function') onRetried(res);
      await checkHealth();
    } finally {
      setRetrying(false);
    }
  };

  if (dismissed) return null;

  const alerts = [];
  let critical = false;
  if (status?.coverOpen) {
    alerts.push('Star Printer Cover Is Open');
    critical = true;
  }
  if (status?.paperOut) {
    alerts.push('Star Printer Is Out Of Paper');
    critical = true;
  }
  if (status?.cutterError) {
    alerts.push('Star Printer Cutter Error Detected');
    critical = true;
  }
  if (status?.paperLow) {
    alerts.push('Star Printer Paper Near End');
  } else if (roll?.lowWarning) {
    alerts.push(`Thermal Roll Low (${roll.remainingPct}% Estimated Remaining)`);
  }
  if (spoolCount > 0) {
    alerts.push(`${spoolCount} Unprinted Receipt(s) Waiting In Desktop Spool`);
  }

  if (alerts.length === 0) return null;

  return (
    <div
      data-testid="printer-health-banner"
      role="status"
      aria-live="polite"
      className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
        critical
          ? 'bg-[#EF4444]/15 border-[#EF4444]/60 text-[#F2F7FF]'
          : 'bg-[#0A1829] border-[#1054AE]/60 text-[#F2F7FF]'
      } ${className}`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <AlertTriangle className={`w-4 h-4 shrink-0 ${critical ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`} />
        <div className="text-xs sm:text-sm font-semibold leading-snug">
          <span className="font-bold mr-1.5">{critical ? 'Printer Attention Required:' : 'Thermal Printer Notice:'}</span>{' '}
          <span>{alerts.join(' | ')}</span>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {spoolCount > 0 && (
          <SatinButton
            variant="primary"
            size="sm"
            onClick={handleRetrySpool}
            disabled={retrying}
            data-testid="banner-retry-spool-btn"
          >
            <RefreshCw className={`w-3.5 h-3.5 mr-1 ${retrying ? 'animate-spin' : ''}`} />
            Retry Spooled ({spoolCount})
          </SatinButton>
        )}
        <Link
          href="/commander/print-station"
          className="inline-flex items-center gap-1 rounded-lg border border-[#445E77] bg-[#132A42] px-2.5 py-1.5 text-xs font-semibold text-[#F2F7FF] hover:bg-[#1B3753]"
        >
          <Printer className="w-3.5 h-3.5" />
          Print Station
        </Link>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss Printer Notice"
          className="p-1 rounded-lg text-[#BDD0E2] hover:text-white hover:bg-white/10"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
