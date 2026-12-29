/**
 * Waitlist Transparency & Anti-Bump Fairness Audit Drawer
 * Lazy-loaded inside /commander/waitlist/desk via next/dynamic({ ssr: false }).
 */
import { useState, useEffect, useCallback } from 'react';
import { ShieldCheck, X, RefreshCw, Loader2, Clock, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';
import { SatinDialog } from '../shared/Satin';

export default function WaitlistFairnessDrawer({ isOpen, onClose }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const loadAudit = useCallback(async () => {
    setData(null);
    setLoading(true);
    setError(null);
    try {
      const res = await commanderFetch('/api/commander/waitlist/audit-trail');
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setError(json?.error?.message || 'Failed To Load Waitlist Fairness Audit');
        return;
      }
      setData(apiData(json));
    } catch {
      setError('Connection Error Loading Waitlist Audit Trail');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      loadAudit();
    }
  }, [isOpen, loadAudit]);

  if (!isOpen) return null;

  const entries = Array.isArray(data?.audit_entries) ? data.audit_entries : [];

  return (
    <SatinDialog
      id="waitlist-fairness-drawer"
      open={isOpen}
      onDismiss={onClose}
      label="Waitlist Fairness Audit Trail"
      className="!z-[80] !justify-end !items-stretch !p-0"
      sheetClassName="!w-full !max-w-lg !h-full !max-h-full !rounded-none !border-l !border-[#445E77] !p-0 flex flex-col"
    >
        <div className="p-4 border-b border-[#445E77] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[#F2F7FF]" />
            <div>
              <h2 className="text-sm font-bold text-white">Waitlist Fairness &amp; Anti-Bump Audit</h2>
              <p className="text-xs text-[#BDD0E2]">7-Day Queue Telemetry &amp; Redacted Event Trail</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={loadAudit}
              disabled={loading}
              aria-label="Refresh Audit Trail"
              className="p-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF]"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Fairness Drawer"
              className="p-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-4 flex-1 overflow-y-auto space-y-4">
          {error && (
            <div className="rounded-xl px-3.5 py-2.5 bg-[#2A0A0A] border border-[#EF4444]/40 text-xs font-semibold text-[#EF4444]">
              {error}
            </div>
          )}

          {data && !error && !loading && <>
          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
              <div className="flex items-center gap-1 text-xs text-[#9FB3C8]">
                <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" /> Call-To-Seat
              </div>
              <p className="text-lg font-bold text-white mt-1">
                {data?.avg_call_to_seat_minutes ?? 0}m
              </p>
            </div>
            <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
              <div className="flex items-center gap-1 text-xs text-[#9FB3C8]">
                <AlertTriangle className="w-3.5 h-3.5 text-[#F2F7FF]" /> Manual Skips
              </div>
              <p className="text-lg font-bold text-white mt-1">
                {data?.manual_skip_count ?? 0}
              </p>
            </div>
            <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-3">
              <div className="flex items-center gap-1 text-xs text-[#9FB3C8]">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF]" /> Priority Rate
              </div>
              <p className="text-lg font-bold text-white mt-1">
                {data?.checked_in_priority_rate ?? 100}%
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wide">
              Recent Waitlist Audit Events ({entries.length})
            </h3>
            {entries.length === 0 ? (
              <p className="text-xs text-[#9FB3C8] py-4 text-center rounded-xl bg-[#040D18] border border-[#2A4560]">
                No Waitlist Audit Events Recorded In The Past 7 Days.
              </p>
            ) : (
              entries.map((item, idx) => (
                <div
                  key={item.id || idx}
                  className="rounded-xl bg-[#040D18] border border-[#2A4560] px-3 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-white truncate">{item.player_display}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                          item.is_manual_skip
                            ? 'bg-[#EF4444]/15 text-[#EF4444]'
                            : 'bg-[#132A42] text-[#F2F7FF]'
                        }`}
                      >
                        {item.action}
                      </span>
                    </div>
                    <p className="text-xs text-[#9FB3C8] mt-0.5">
                      By {item.actor_name}
                    </p>
                    {item.reason && <p className="text-xs text-[#BDD0E2]">{item.reason} · #{item.from_rank} → #{item.to_rank}</p>}
                  </div>
                  <span className="text-xs text-[#9FB3C8] shrink-0">
                    {item.created_at ? new Date(item.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                  </span>
                </div>
              ))
            )}
          </div>
          </>}
        </div>
    </SatinDialog>
  );
}
