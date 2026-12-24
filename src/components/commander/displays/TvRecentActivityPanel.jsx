/**
 * Inline Recent TV Activity Audit Panel (Dynamically loaded ssr: false)
 *
 * Surfaces recent TV display changes (removals, bulk removals, renames,
 * stick replacements, unpairs, hard repairs, settings clones) directly inside
 * /commander/displays#display-devices via GET /api/commander/displays/activity.
 */
import { useCallback, useState } from 'react';
import { History, RefreshCw, Loader2 } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';

const ACTION_LABELS = {
  tv_assignment_locked: 'Locked Screen',
  tv_assignment_unlocked: 'Unlocked Screen',
  tv_assignment_changed: 'Changed Screen',
  tv_screens_swapped: 'Swapped Screens',
  tv_deleted: 'Removed TV',
  tv_bulk_deleted: 'Bulk Removed TVs',
  tv_unpaired_keep_settings: 'Unpaired Stick',
  tv_hard_repair_requested: 'Hard Repair Requested',
  tv_settings_cloned: 'Cloned Settings',
  tv_renamed: 'Renamed TV',
  tv_replaced_on_pair: 'Replaced TV On Pair',
  fleet_pairing_sheet_issued: 'Printed Pairing Sheet',
};

function formatActivityAction(action) {
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  return String(action || 'TV Update')
    .replace(/^tv_/, '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function TvRecentActivityPanel({ venueId = null, formatSeen }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const loadActivity = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const json = await commanderFetchJSON(`/api/commander/displays/activity?venue_id=${encodeURIComponent(venueId)}&limit=20`);
      const list = asArray(apiData(json).activity);
      setItems(list);
      setLoadedOnce(true);
    } catch (err) {
      setErrorMsg(err?.message || 'Could Not Load TV Activity');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  const handleToggle = (e) => {
    const nextOpen = Boolean(e.currentTarget?.open);
    setOpen(nextOpen);
    if (nextOpen && !loadedOnce && !loading) {
      loadActivity();
    }
  };

  if (!venueId) return null;

  return (
    <details
      open={open}
      onToggle={handleToggle}
      data-testid="tv-recent-activity-panel"
      className="mt-3 bg-[#0A1829] rounded-xl border border-[#445E77]/80 px-4 py-3"
    >
      <summary className="cursor-pointer flex items-center justify-between gap-2 text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">
        <span className="inline-flex items-center gap-1.5">
          <History className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
          Recent TV Activity
        </span>
        {loadedOnce && (
          <span className="text-[11px] font-semibold text-[#9FB3C8]">
            {items.length} Recent {items.length === 1 ? 'Event' : 'Events'}
          </span>
        )}
      </summary>

      <div className="pt-3 mt-2 border-t border-[#445E77]/40 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-[#9FB3C8]">
            Audit Log Of TV Removals, Renames, Stick Swaps, Unpairs, And Repairs.
          </p>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={loading}
            data-testid="refresh-tv-activity-btn"
            onClick={loadActivity}
            className="min-h-[44px] sm:min-h-[32px] px-2.5 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
            Refresh
          </SatinButton>
        </div>

        {errorMsg && (
          <p role="alert" className="text-xs font-semibold text-[#EF4444]">
            {errorMsg}
          </p>
        )}

        {!loading && loadedOnce && items.length === 0 && !errorMsg && (
          <p className="text-xs text-[#9FB3C8]">
            No Recent TV Activity Recorded Yet.
          </p>
        )}

        {items.length > 0 && (
          <ul className="space-y-1.5" data-testid="tv-activity-list">
            {items.map((row) => (
              <li
                key={row.id}
                className="rounded-lg bg-[#040D18] border border-[#2A4560] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-bold text-[#FFFFFF]">{formatActivityAction(row.action)}</span>
                  <span className="text-[#BDD0E2]"> · {row.target_name || row.target_id}</span>
                  {row.metadata?.previous_name && row.metadata?.new_name && (
                    <span className="text-[#9FB3C8]">
                      {' '}({row.metadata.previous_name} &rarr; {row.metadata.new_name})
                    </span>
                  )}
                  {row.metadata?.replaced_device_id && (
                    <span className="text-[#9FB3C8]">
                      {' '}(Replaced {row.metadata.replaced_name || row.metadata.replaced_device_id})
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-[#9FB3C8] shrink-0">
                  {row.actor_name || 'Staff'}
                  {row.created_at && typeof formatSeen === 'function' ? ` · ${formatSeen(row.created_at)}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
