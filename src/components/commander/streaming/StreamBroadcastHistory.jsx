/**
 * Lazy-loaded Collapsible Recent Broadcasts History Panel.
 */
import { History, ChevronDown, ChevronUp } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { formatClientDateTime } from '../../../hooks/useClientNow';
import { formatEndedDuration } from './streamOverlayUtils';

export default function StreamBroadcastHistory({
  recentBroadcasts,
  showHistory,
  onToggleHistory,
}) {
  return (
    <SatinPanel as="section" depth="raised" className="overflow-hidden">
      <SatinButton
        variant="ghost"
        onClick={onToggleHistory}
        className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between text-left"
      >
        <span className="text-sm font-semibold text-white flex items-center gap-2">
          <History className="w-4 h-4 text-[#F2F7FF]" />
          Recent Broadcasts ({recentBroadcasts.length})
        </span>
        {showHistory ? (
          <ChevronUp className="w-4 h-4 text-[#BDD0E2]" />
        ) : (
          <ChevronDown className="w-4 h-4 text-[#BDD0E2]" />
        )}
      </SatinButton>
      {showHistory && (
        <div className="border-t border-[#2A4560] divide-y divide-[#2A4560]">
          {recentBroadcasts.length === 0 ? (
            <p className="p-4 text-sm text-[#93A9C0]">No Completed Broadcasts Recorded Yet.</p>
          ) : (
            recentBroadcasts.map((item) => (
              <div
                key={`${item.table_id}-${item.ended_at}`}
                className="p-4 flex flex-wrap items-center justify-between gap-2 text-sm"
              >
                <div>
                  <p className="font-semibold text-white">
                    Table {item.table_number}{item.stream_title ? ` - ${item.stream_title}` : ''}
                  </p>
                  <p className="text-xs text-[#93A9C0]">
                    Started: {formatClientDateTime(item.started_at)} | Ended: {formatClientDateTime(item.ended_at)}
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs text-[#F2F7FF] font-semibold">
                  <span className="px-2 py-1 rounded bg-[#040D18] border border-[#2A4560]">
                    Duration: {formatEndedDuration(item.started_at, item.ended_at)}
                  </span>
                  <span className="px-2 py-1 rounded bg-[#040D18] border border-[#2A4560]">
                    {item.delay_minutes ?? 15}m Delay
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </SatinPanel>
  );
}
