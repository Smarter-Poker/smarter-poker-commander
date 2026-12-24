import Link from 'next/link';
import { BarChart3, Clock, Loader2, TrendingUp, Trophy, Users } from 'lucide-react';
import CommanderMetricCard from '../shared/CommanderMetricCard';
import LoadError from '../shared/LoadError';
import { SatinButton, SatinChip } from '../shared/Satin';
import ReportEmptyState from '../reports/ReportEmptyState';

/** Charts and populated report metrics, requested only after analytics has loaded. */
export function PeakHoursGrid({ analytics }) {
  const hourCounts = new Array(24).fill(0);
  (analytics || []).forEach(day => {
    if (day.peak_hour != null && day.peak_hour >= 0 && day.peak_hour < 24) {
      hourCounts[day.peak_hour] += (Number(day.total_sessions) || 1);
    }
  });
  const totalWeighted = hourCounts.reduce((s, c) => s + c, 0);
  const maxCount = Math.max(...hourCounts, 1);

  return (
    <div className="cmd-panel p-5">
      <h2 className="text-base font-semibold text-white mb-4 flex items-center gap-2">
        <Clock className="w-5 h-5 text-[#F2F7FF]" />
        Peak Hours Heatmap
      </h2>
      {totalWeighted === 0 ? (
        <p className="text-sm text-[#BDD0E2] py-6 text-center">
          No Peak Hour Data Recorded For This Period. Run Daily Rollup To Populate.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-12 gap-1.5">
            {hourCounts.map((count, hour) => {
              const intensity = count / maxCount;
              const h = hour === 0 ? '12a' : hour < 12 ? `${hour}a` : hour === 12 ? '12p' : `${hour - 12}p`;
              return (
                <div key={hour} className="flex flex-col items-center gap-1">
                  <div
                    className="w-full aspect-square rounded-sm transition-colors"
                    style={{
                      backgroundColor: intensity > 0
                        ? `rgba(16, 84, 174, ${0.18 + intensity * 0.82})`
                        : '#2A4560',
                    }}
                    title={`${h}: ${count} Sessions`}
                  />
                  {hour % 3 === 0 && (
                    <span className="text-xs text-[#BDD0E2]">{h}</span>
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex items-center gap-2 mt-3">
            <span className="text-xs text-[#BDD0E2]">Less</span>
            {[0.18, 0.38, 0.58, 0.78, 1].map((opacity, i) => (
              <div key={i} className="w-3 h-3 rounded-sm" style={{ backgroundColor: `rgba(16, 84, 174, ${opacity})` }} />
            ))}
            <span className="text-xs text-[#BDD0E2]">More</span>
          </div>
        </>
      )}
    </div>
  );
}

export function ActivityTrendLine({ dailyData }) {
  const data = dailyData || [];
  if (data.length < 2) {
    return (
      <div className="cmd-panel p-5">
        <h2 className="text-base font-semibold text-white mb-4 flex items-center gap-2">
          <TrendingUp className="w-5 h-5 text-[#F2F7FF]" />
          Activity Trend
        </h2>
        <p className="text-sm text-[#BDD0E2] py-6 text-center">Not Enough Data For Trend Visualization</p>
      </div>
    );
  }

  const maxVal = Math.max(...data.map(d => d.value), 1);
  const width = 400;
  const height = 120;
  const padding = 10;
  const usableW = width - padding * 2;
  const usableH = height - padding * 2;

  const points = data.map((d, i) => {
    const x = padding + (i / (data.length - 1)) * usableW;
    const y = padding + usableH - (d.value / maxVal) * usableH;
    return `${x},${y}`;
  });

  const areaPoints = [...points, `${padding + usableW},${padding + usableH}`, `${padding},${padding + usableH}`];
  const labelStride = Math.max(1, Math.ceil(data.length / 7));

  return (
    <div className="cmd-panel p-5">
      <h2 className="text-base font-semibold text-white mb-4 flex items-center gap-2">
        <TrendingUp className="w-5 h-5 text-[#F2F7FF]" />
        Activity Trend
      </h2>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" style={{ maxHeight: 140 }}>
        <defs>
          <linearGradient id="trendGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1054AE" stopOpacity="0.3" />
            <stop offset="100%" stopColor="#1054AE" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <polygon points={areaPoints.join(' ')} fill="url(#trendGrad)" />
        <polyline points={points.join(' ')} fill="none" stroke="#1054AE" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        {data.map((d, i) => {
          const x = padding + (i / (data.length - 1)) * usableW;
          const y = padding + usableH - (d.value / maxVal) * usableH;
          return <circle key={i} cx={x} cy={y} r="3.5" fill="#1054AE" stroke="#040D18" strokeWidth="1.5" />;
        })}
      </svg>
      <div className="flex justify-between mt-2 gap-1">
        {data.map((d, i) => (
          i % labelStride === 0 || i === data.length - 1 ? (
            <span key={i} className="text-xs text-[#BDD0E2]">{d.label}</span>
          ) : null
        ))}
      </div>
    </div>
  );
}

export function StatCard({ title, value, subtitle, change, href }) {
  const hasChange = change !== undefined && change !== null;
  const isPositive = hasChange && change >= 0;

  const content = (
    <CommanderMetricCard
      label={title} value={value}
      className="text-2xl p-4 h-full transition-colors hover:border-[#5A7590]"
      footer={
        <>
          {subtitle && <p className="text-xs text-[#93A9C0] mt-0.5">{subtitle}</p>}
          {change === null ? (
            <p className="text-xs font-medium text-[#93A9C0] mt-1">No Prior Period Data</p>
          ) : hasChange ? (
            <p className={`text-xs font-semibold mt-1 ${isPositive ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
              {isPositive ? 'Up' : 'Down'} {Math.abs(change)}% Vs Prior Period
            </p>
          ) : null}
        </>
      }
    />
  );

  if (href) {
    return <Link href={href} className="block" aria-label={`${title}: Open Report`}>{content}</Link>;
  }
  return content;
}

export function SimpleBarChart({ data, emptyMessage, unit = '' }) {
  const items = Array.isArray(data) ? data : [];
  if (items.length === 0) {
    return (
      <p className="text-sm text-[#BDD0E2] py-6 text-center">
        {emptyMessage || 'No Data Available For This Period'}
      </p>
    );
  }
  const maxValue = Math.max(...items.map(d => d.value), 1);

  return (
    <div className="space-y-2.5">
      {items.map((item, index) => (
        <div key={`${item.label}-${index}`} className="flex items-center gap-3">
          <span className="text-xs text-[#BDD0E2] w-20 shrink-0 truncate" title={item.label}>{item.label}</span>
          <div className="flex-1 h-6 bg-[#132A42] rounded overflow-hidden">
            <div
              className="h-full bg-[#0C55C0] rounded transition-all duration-500"
              style={{ width: `${(item.value / maxValue) * 100}%` }}
            />
          </div>
          <span className="text-sm font-medium text-white w-16 text-right shrink-0">
            {item.value}{unit}
          </span>
        </div>
      ))}
    </div>
  );
}

export function TopPlayersTable({ players }) {
  if (!Array.isArray(players) || players.length === 0) {
    return (
      <div className="py-10 text-center text-sm text-[#BDD0E2]">
        No Player Activity Recorded Yet
      </div>
    );
  }

  return (
    <div className="overflow-x-auto" tabIndex={0} role="group" aria-label="Chart">
      <table className="w-full">
        <thead>
          <tr className="border-b border-[#445E77]">
            <th className="text-left py-3 px-4 text-sm font-medium text-[#BDD0E2]">Player</th>
            <th className="text-right py-3 px-4 text-sm font-medium text-[#BDD0E2]">Sessions</th>
            <th className="text-right py-3 px-4 text-sm font-medium text-[#BDD0E2]">Hours</th>
            <th className="text-right py-3 px-4 text-sm font-medium text-[#BDD0E2]">Buy-Ins</th>
          </tr>
        </thead>
        <tbody>
          {players.map((player, index) => (
            <tr key={player.id || index} className="border-b border-[#445E77] last:border-b-0">
              <td className="py-3 px-4">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-full bg-[#0C55C0]/20 flex items-center justify-center">
                    <span className="text-sm font-medium text-[#F2F7FF]">{index + 1}</span>
                  </div>
                  <span className="font-medium text-white">{player.name}</span>
                </div>
              </td>
              <td className="text-right py-3 px-4 text-sm text-white">{player.sessions}</td>
              <td className="text-right py-3 px-4 text-sm text-white">{player.hours}h</td>
              <td className="text-right py-3 px-4 text-sm font-medium text-[#F2F7FF]">
                {player.buyins === null ? 'Not Tracked' : `$${player.buyins.toLocaleString()}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}


const SORT_OPTIONS = [
  { key: 'total_hours', label: 'Hours' },
  { key: 'total_visits', label: 'Visits' },
  { key: 'total_buyin', label: 'Buy-Ins' },
];

export default function AnalyticsReport({
  missingDays,
  currentPeriodDays,
  stats,
  playersError,
  handleRunDailyRollup,
  rollingUp,
  openQuickStatDrillDown,
  playerSort,
  setPlayerSort,
  fetchAnalytics,
}) {
  return (
    <>
      {missingDays.length > 0 && (
        <div role="status" className="cmd-panel p-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-[#BDD0E2]">
            {currentPeriodDays.length === 0
              ? 'No Day In This Period Has Been Rolled Up Yet, So The Figures Below Read Zero.'
              : `${missingDays.length}${missingDays.length >= 20 ? '+' : ''} Days In This Period Have Not Been Rolled Up And Are Not In The Figures Below.`}
          </p>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleRunDailyRollup}
            disabled={rollingUp}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            {rollingUp && <Loader2 className="w-4 h-4 animate-spin" />}
            Roll Up Missing Days
          </SatinButton>
        </div>
      )}

      {!playersError && currentPeriodDays.length === 0 && stats.allTimeRoster === 0 && stats.totalSessions === 0 && (
        <ReportEmptyState
          id="analytics-empty"
          icon={BarChart3}
          title="Analytics Ready For Your Opening Day"
          description="Executive Trends, Peak-Hour Heatmaps, And Top Player Leaderboards Populate Automatically As Soon As Your First Tables And Members Are Active."
          steps={[
            'Open A Cash Table Or Schedule A Tournament From The Dashboard.',
            'Enroll Players In The Member Directory And Start Timed Sessions.',
            'Run Daily Rollup After Your First Shift To Lock In Trend Comparisons.',
          ]}
          actionLabel="Open Floor Map"
          actionHref="/commander/floor"
          secondaryActionLabel="Run Daily Rollup"
          onSecondaryAction={handleRunDailyRollup}
        />
      )}

      {/* Executive KPI Grid with Deep-Links */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <StatCard
          title="Player-Days"
          subtitle={`${stats.allTimeRoster} All-Time Roster`}
          value={stats.periodPlayerDays.toLocaleString()}
          change={stats.playersChange}
          href="/commander/reports/player-activity"
        />
        <StatCard
          title="Total Sessions"
          value={stats.totalSessions.toLocaleString()}
          change={stats.sessionsChange}
          href="/commander/reports/player-activity"
        />
        <StatCard
          title="Total Hours"
          value={`${stats.totalHours.toLocaleString()}h`}
          change={stats.hoursChange}
          href="/commander/reports/table-utilization"
        />
        <StatCard
          title="Total Buy-Ins"
          value={`$${stats.totalBuyins.toLocaleString()}`}
          change={stats.buyinsChange}
          href="/commander/reports/daily-summary"
        />
        <StatCard
          title="Room Revenue"
          subtitle="Time, Dues, Fees"
          value={`$${stats.roomRevenue.toLocaleString()}`}
          change={stats.revenueChange}
          href="/commander/reports/revenue"
        />
      </div>

      {/* Charts Row */}
      <div className="grid md:grid-cols-2 gap-6">
        <div className="cmd-panel p-5">
          <h2 className="text-base font-semibold text-white mb-4 flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-[#F2F7FF]" />
            Sessions By Period
          </h2>
          <SimpleBarChart
            data={stats.dailyData}
            emptyMessage="No Session Data For Selected Period"
          />
        </div>

        <div className="cmd-panel p-5">
          <h2 className="text-base font-semibold text-white mb-4 flex items-center gap-2">
            <Trophy className="w-5 h-5 text-[#F2F7FF]" />
            Game Type Breakdown
          </h2>
          <SimpleBarChart
            data={stats.gameTypeBreakdown}
            unit="h"
            emptyMessage="No Game Hours Categorized For Selected Period"
          />
        </div>
      </div>

      {/* Quick Stats (period-consistent math) */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: 'Avg Session', value: `${stats.avgSessionLength}h` },
          { label: 'Peak Hour', value: stats.peakHour },
          { label: 'Avg Buy-In', value: `$${stats.totalSessions > 0 ? Math.round(stats.totalBuyins / stats.totalSessions).toLocaleString() : 0}` },
          { label: 'Sessions Per Player-Day', value: stats.periodPlayerDays > 0 ? (stats.totalSessions / stats.periodPlayerDays).toFixed(1) : '0.0' },
        ].map((tile) => (
          <div
            key={tile.label}
            role="button"
            tabIndex={0}
            aria-label={`Inspect ${tile.label} Breakdown`}
            onClick={() => openQuickStatDrillDown(tile.label, tile.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openQuickStatDrillDown(tile.label, tile.value);
              }
            }}
            className="cmd-panel p-4 text-center cursor-pointer hover:border-[#1054AE] transition-colors"
          >
            <p className="text-2xl font-bold text-white">{tile.value}</p>
            <p className="text-sm text-[#BDD0E2]">{tile.label}</p>
          </div>
        ))}
      </div>

      {/* Top Players with Sort Toggle */}
      <div className="cmd-panel">
        <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <Users className="w-5 h-5 text-[#F2F7FF]" />
            Top Players (All-Time Roster: {stats.allTimeRoster})
          </h2>
          <div className="flex items-center gap-1.5">
            {SORT_OPTIONS.map(opt => (
              <SatinChip
                key={opt.key}
                selected={playerSort === opt.key}
                onClick={() => setPlayerSort(opt.key)}
                className="min-h-[44px] px-3 py-1.5 text-xs font-semibold"
              >
                {opt.label}
              </SatinChip>
            ))}
          </div>
        </div>
        {playersError
          ? <div className="p-4"><LoadError message={playersError} onRetry={() => fetchAnalytics()} /></div>
          : <TopPlayersTable players={stats.topPlayers} />}
      </div>

      {/* Peak Hours (currentPeriod ONLY) + Activity Trend */}
      <div className="grid md:grid-cols-2 gap-6">
        <PeakHoursGrid analytics={currentPeriodDays} />
        <ActivityTrendLine dailyData={stats.dailyData} />
      </div>
    </>
  );
}
