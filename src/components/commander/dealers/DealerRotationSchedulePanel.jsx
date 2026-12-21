/**
 * 30-Minute Dealer Push Schedule & Shift Down-Log Summary Panel
 * Lazy-loaded inside /commander/dealers via next/dynamic({ ssr: false }).
 */
import { useState, useEffect, useCallback } from 'react';
import { Clock, RefreshCw, RotateCw, Coffee, Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';

export default function DealerRotationSchedulePanel({ venueId, refreshKey = 0 } = {}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadSchedule = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = venueId ? `?venue_id=${encodeURIComponent(venueId)}&shift_minutes=180` : '?shift_minutes=180';
      const res = await commanderFetch(`/api/commander/dealers/rotation${qs}`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        setData(apiData(json));
      } else {
        setError(json?.error?.message || 'Could Not Load Push Schedule');
      }
    } catch {
      setError('Connection Error Loading Push Schedule');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    loadSchedule();
  }, [loadSchedule, refreshKey]);

  const currentSlots = asArray(data?.current_string?.slots);
  const pushes = asArray(data?.schedule?.pushes).slice(0, 4);
  const downDealers = asArray(data?.down_summary?.dealers).slice(0, 6);

  return (
    <section className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
      <div className="p-4 border-b border-[#445E77] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 shrink-0 rounded-lg bg-[#1054AE]/15 flex items-center justify-center">
            <RotateCw className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white">30-Minute Push Schedule &amp; String Rotation</h2>
            <p className="text-xs text-[#BDD0E2]">
              Live Dealer String, Break Slots &amp; Shift Down Summary
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={loadSchedule}
          disabled={loading}
          className="min-h-11 px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1.5"
        >
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Refresh
        </button>
      </div>

      {error && (
        <div className="m-4 p-3 rounded-xl bg-[#2A0A0A] border border-[#EF4444]/40 text-xs text-[#EF4444]">
          {error}
        </div>
      )}

      {!loading && data && (
        <div className="p-4 space-y-4">
          {/* Current String Snapshot */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-[#9FB3C8] uppercase">Active Rotation String</span>
              <span className="text-xs text-[#F2F7FF] font-semibold">
                {data.current_string?.break_slots || 0} Break Slot(s)
              </span>
            </div>
            {currentSlots.length === 0 ? (
              <p className="text-xs text-[#9FB3C8]">No Active Tables Or Clocked-In Dealers For Rotation String.</p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {currentSlots.map((slot, idx) => (
                  <div
                    key={`${slot.slot_type}-${slot.table_number || slot.break_index || idx}`}
                    className="p-2.5 rounded-xl bg-[#040D18] border border-[#2A4560] flex items-center justify-between gap-2"
                  >
                    <span className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1">
                      {slot.slot_type === 'break' ? (
                        <>
                          <Coffee className="w-3.5 h-3.5 text-[#F2F7FF]" /> Break #{slot.break_index}
                        </>
                      ) : (
                        `Table ${slot.table_number}`
                      )}
                    </span>
                    <span className="text-xs text-white truncate">{slot.dealer_name}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Next 30-Minute Pushes */}
          {pushes.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#BDD0E2]">
              <Clock className="w-4 h-4 text-[#F2F7FF]" />
              <span className="font-semibold text-white">Upcoming Pushes:</span>
              {pushes.map((p) => (
                <span key={p.push_index} className="px-2.5 py-1 rounded-lg bg-[#040D18] border border-[#2A4560] text-[#F2F7FF] font-mono">
                  Push #{p.push_index} ({p.duration_minutes}m)
                </span>
              ))}
            </div>
          )}

          {/* Shift Down Log Summary */}
          {downDealers.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-[#9FB3C8] uppercase mb-2">
                Today&apos;s Shift Down Summary ({data.down_summary?.total_rotations || 0} Downs)
              </p>
              <div className="grid sm:grid-cols-2 gap-2">
                {downDealers.map((d) => (
                  <div
                    key={d.dealer_id || d.dealer_name}
                    className="px-3 py-2 rounded-xl bg-[#040D18] border border-[#2A4560] flex items-center justify-between text-xs"
                  >
                    <span className="font-semibold text-white">{d.dealer_name}</span>
                    <span className="text-[#BDD0E2]">
                      {d.total_downs} Downs · {d.total_minutes}m · {d.breaks_taken} Breaks
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
