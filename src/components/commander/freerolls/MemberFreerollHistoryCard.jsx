/**
 * MemberFreerollHistoryCard - Member Profile 360 Free Roll Reliability & Event History
 *
 * Fetches GET /api/commander/freerolls/member-history?player_id=<playerId>.
 * Fail-silent: renders null when playerId is missing, fetch fails, or 0 history rows exist.
 */
import { useState, useEffect } from 'react';
import { Trophy, AlertTriangle, CheckCircle2, Clock } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { computeNoShowReliability } from '../../../lib/commander/freerollOperations';

const EVENT_STATUS_LABELS = {
  upcoming: 'Upcoming',
  qualifying: 'Qualifying',
  closed: 'Closed',
  running: 'Running',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

function formatEventStatus(raw) {
  const key = String(raw || '').toLowerCase().trim();
  if (!key) return 'Active';
  return EVENT_STATUS_LABELS[key] || key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function resolveRsvpLabel(row) {
  if (row?.checked_in_at || row?.attendance?.checked_in_at) return 'Checked In';
  const rsvp = String(row?.rsvp_status || '').toLowerCase().trim();
  if (rsvp === 'confirmed') return 'Confirmed';
  if (rsvp === 'no_show') return 'No-Show';
  if (rsvp === 'declined') return 'Declined';
  if (row?.registered_at || row?.attendance?.registered_at) return 'Registered';
  return 'Pending';
}

function formatMetrics(row) {
  const hrs = Number(row?.hours_logged) || 0;
  const pts = Math.round(Number(row?.points_earned) || 0);
  if (hrs > 0 && pts > 0) return `${hrs.toFixed(1)} Hrs / ${pts.toLocaleString('en-US')} Pts`;
  if (pts > 0) return `${pts.toLocaleString('en-US')} Pts`;
  return `${hrs.toFixed(1)} Hrs`;
}

function normalizeReliability(rawRel, rows) {
  if (rawRel && typeof rawRel === 'object') {
    const fallback = computeNoShowReliability(rows);
    return {
      showUpRatePct: Number(rawRel.showUpRatePct ?? rawRel.show_up_rate_pct ?? fallback.showUpRatePct) || 0,
      totalQualified: Number(rawRel.totalQualified ?? rawRel.total_qualified ?? fallback.totalQualified) || 0,
      totalCheckedIn: Number(rawRel.totalCheckedIn ?? rawRel.total_checked_in ?? fallback.totalCheckedIn) || 0,
      totalNoShows: Number(rawRel.totalNoShows ?? rawRel.total_no_shows ?? fallback.totalNoShows) || 0,
      consecutiveNoShows:
        Number(rawRel.consecutiveNoShows ?? rawRel.consecutive_no_shows ?? fallback.consecutiveNoShows) || 0,
    };
  }
  return computeNoShowReliability(rows);
}

export default function MemberFreerollHistoryCard({ playerId }) {
  const [history, setHistory] = useState([]);
  const [reliability, setReliability] = useState(null);

  useEffect(() => {
    if (!playerId) {
      setHistory([]);
      setReliability(null);
      return undefined;
    }

    let alive = true;
    const controller = new AbortController();

    async function loadHistory() {
      try {
        const res = await commanderFetch(
          `/api/commander/freerolls/member-history?player_id=${encodeURIComponent(String(playerId))}`,
          { signal: controller.signal }
        );
        if (!alive || !res?.ok) return;
        const json = await res.json().catch(() => null);
        if (!alive || !json || json.success === false) return;
        const d = apiData(json);
        const rows =
          asArray(d.history).length > 0
            ? asArray(d.history)
            : asArray(d.events).length > 0
              ? asArray(d.events)
              : asArray(d.qualifications).length > 0
                ? asArray(d.qualifications)
                : asArray(json.data);
        const validRows = rows.filter((r) => r && typeof r === 'object');
        setHistory(validRows);
        setReliability(validRows.length > 0 ? normalizeReliability(d.reliability, validRows) : null);
      } catch {
        // Fail-silent by contract
      }
    }

    loadHistory();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [playerId]);

  if (!playerId || history.length === 0 || !reliability) return null;

  const isRepeatNoShow = reliability.consecutiveNoShows >= 2;
  const recentRows = history.slice(0, 6);

  return (
    <section
      data-testid="member-freeroll-history-card"
      className="rounded-2xl bg-[#0D192E] border border-[#445E77] p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Trophy className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
          <h3 className="text-sm font-bold text-[#FFFFFF] truncate">Free Roll History</h3>
        </div>
        {isRepeatNoShow && (
          <span
            data-testid="repeat-no-show-warning"
            className="inline-flex items-center gap-1 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/60 px-2.5 py-0.5 text-xs font-bold text-[#EF4444]"
          >
            <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444]" aria-hidden="true" />
            {`Repeat No-Show (${reliability.consecutiveNoShows})`}
          </span>
        )}
      </div>

      {/* Show-Up Reliability Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="rounded-xl bg-[#132240] border border-[#445E77]/60 px-3 py-2">
          <p className="text-[11px] font-semibold text-[#9FB3C8]">Show-Up Reliability</p>
          <p className="text-base font-extrabold text-[#FFFFFF] tabular-nums mt-0.5">
            {`${reliability.showUpRatePct}%`}
          </p>
        </div>
        <div className="rounded-xl bg-[#132240] border border-[#445E77]/60 px-3 py-2">
          <p className="text-[11px] font-semibold text-[#9FB3C8]">Qualified</p>
          <p className="text-base font-extrabold text-[#F2F7FF] tabular-nums mt-0.5">
            {reliability.totalQualified}
          </p>
        </div>
        <div className="rounded-xl bg-[#132240] border border-[#445E77]/60 px-3 py-2">
          <p className="text-[11px] font-semibold text-[#9FB3C8]">Checked-In</p>
          <p className="text-base font-extrabold text-[#F2F7FF] tabular-nums mt-0.5">
            {reliability.totalCheckedIn}
          </p>
        </div>
        <div className="rounded-xl bg-[#132240] border border-[#445E77]/60 px-3 py-2">
          <p className="text-[11px] font-semibold text-[#9FB3C8]">No-Shows</p>
          <p
            className={`text-base font-extrabold tabular-nums mt-0.5 ${
              reliability.totalNoShows > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'
            }`}
          >
            {reliability.totalNoShows}
          </p>
        </div>
      </div>

      {/* Recent Free Roll Events */}
      <div className="space-y-2">
        {recentRows.map((row, idx) => {
          const eventName = row.freeroll_name || row.name || row.freeroll?.name || 'Club Free Roll';
          const eventStatus = formatEventStatus(row.freeroll_status || row.status || row.freeroll?.status);
          const totalStack =
            (Number(row.starting_chips) || 0) + (Number(row.bonus_chips) || 0);
          const rsvpLabel = resolveRsvpLabel(row);
          const isNoShow = rsvpLabel === 'No-Show';
          const isCheckedIn = rsvpLabel === 'Checked In';

          return (
            <div
              key={row.id || `${eventName}-${idx}`}
              className="rounded-xl bg-[#132240] border border-[#445E77]/60 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 min-w-0">
                  <p className="text-xs font-bold text-[#FFFFFF] truncate">{eventName}</p>
                  <span className="flex-shrink-0 rounded-full bg-[#0D192E] border border-[#445E77] px-2 py-0.5 text-[10px] font-bold text-[#BDD0E2]">
                    {eventStatus}
                  </span>
                </div>
                <p className="text-[11px] text-[#9FB3C8] mt-1">
                  {formatMetrics(row)}
                  {totalStack > 0 ? ` · ${totalStack.toLocaleString('en-US')} Chips` : ''}
                </p>
              </div>
              <span
                className={`flex-shrink-0 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold border ${
                  isNoShow
                    ? 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#EF4444]'
                    : isCheckedIn
                      ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#FFFFFF]'
                      : 'bg-[#0D192E] border-[#445E77] text-[#BDD0E2]'
                }`}
              >
                {isCheckedIn ? (
                  <CheckCircle2 className="w-3 h-3 text-[#FFFFFF]" aria-hidden="true" />
                ) : (
                  <Clock className="w-3 h-3 text-current" aria-hidden="true" />
                )}
                {rsvpLabel}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
