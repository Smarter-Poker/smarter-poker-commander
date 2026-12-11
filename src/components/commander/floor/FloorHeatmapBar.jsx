/**
 * FloorHeatmapBar - Interactive Floor Map Heatmap Layer Toolbar & Pure Style Helper
 *
 * #SMARTERDESIGN compliant toolbar for /commander/floor allowing floor managers
 * to toggle live visual heatmap layers over the spatial floor map:
 *   - 'normal'      : Standard View
 *   - 'open_seats'  : Open Seats (#2D53D3 + open count badge)
 *   - 'low_time'    : Low Time Alerts (#EF4444 for seated players < 15m remaining)
 *   - 'floor_calls' : Floor Calls (#EF4444 for active pending floor calls)
 *   - 'utilization' : Seat Fill Heat (Full #2D53D3, Active #2D53D3, Short-Handed #2D53D3, Idle #445E77)
 */
import { Layers, Users, Clock, Bell, Flame } from 'lucide-react';
import { legibleText } from '../../../lib/commander/sdBlue';

export const HEATMAP_MODES = [
  { id: 'normal', label: 'Standard View', accent: '#2D53D3', icon: Layers },
  { id: 'open_seats', label: 'Open Seats', accent: '#2D53D3', icon: Users },
  { id: 'low_time', label: 'Low Time Alerts', accent: '#EF4444', icon: Clock },
  { id: 'floor_calls', label: 'Floor Calls', accent: '#EF4444', icon: Bell },
  { id: 'utilization', label: 'Seat Fill Heat', accent: '#2D53D3', icon: Flame },
];

/**
 * Pure deterministic heatmap styling calculator for a single table node.
 * Shared by pages/commander/floor.js and unit tests.
 *
 * @param {'normal'|'open_seats'|'low_time'|'floor_calls'|'utilization'} mode
 * @param {object} [tableMetrics]
 * @returns {{
 *   active: boolean,
 *   borderColor: string | null,
 *   glow: string | null,
 *   opacity: number,
 *   tier: string,
 *   badgeText: string | null,
 *   badgeColor: string | null,
 *   badgeTextColor: string,
 * }}
 */
export function getTableHeatmapStyle(mode, tableMetrics = {}) {
  const m = tableMetrics && typeof tableMetrics === 'object' ? tableMetrics : {};
  const status = String(m.status || 'available');
  const isActive = m.isActive !== undefined ? Boolean(m.isActive) : status === 'in_use';
  const maxSeats = Math.max(1, Number(m.maxSeats ?? m.max_seats ?? 9) || 9);
  const occupiedSeats = Math.max(0, Number(m.occupiedSeats ?? m.occupied ?? m.current_players ?? 0) || 0);
  const openSeats = m.openSeats !== undefined
    ? Math.max(0, Number(m.openSeats) || 0)
    : Math.max(0, maxSeats - occupiedSeats);
  const lowTimeCount = Math.max(0, Number(m.lowTimeCount ?? m.low_time_count ?? 0) || 0);
  const floorCallCount = Math.max(0, Number(m.floorCallCount ?? m.floor_call_count ?? (m.hasFloorCall ? 1 : 0)) || 0);

  if (!mode || mode === 'normal') {
    return {
      active: false,
      borderColor: null,
      glow: null,
      opacity: 1,
      tier: 'normal',
      badgeText: null,
      badgeColor: null,
      badgeTextColor: '#F2F7FF',
    };
  }

  if (mode === 'open_seats') {
    const unavailable = status === 'maintenance' || status === 'breaking';
    if (!unavailable && openSeats > 0) {
      return {
        active: true,
        borderColor: '#2D53D3',
        glow: '0 0 18px rgba(45, 83, 211, 0.55)',
        opacity: 1,
        tier: 'open',
        badgeText: `${openSeats} Open`,
        badgeColor: '#2D53D3',
        badgeTextColor: '#040D18',
      };
    }
    return {
      active: true,
      borderColor: '#445E77',
      glow: 'none',
      opacity: 0.45,
      tier: unavailable ? status : 'full',
      badgeText: status === 'maintenance' ? 'Maintenance' : status === 'breaking' ? 'Breaking' : 'Full',
      badgeColor: '#2A4560',
      badgeTextColor: '#BDD0E2',
    };
  }

  if (mode === 'low_time') {
    if (lowTimeCount > 0) {
      return {
        active: true,
        borderColor: '#EF4444',
        glow: '0 0 20px rgba(239, 68, 68, 0.65)',
        opacity: 1,
        tier: 'low_time',
        badgeText: `${lowTimeCount} Low Time`,
        badgeColor: '#EF4444',
        badgeTextColor: '#F2F7FF',
      };
    }
    return {
      active: true,
      borderColor: '#2A4560',
      glow: 'none',
      opacity: 0.45,
      tier: 'clear',
      badgeText: null,
      badgeColor: null,
      badgeTextColor: '#BDD0E2',
    };
  }

  if (mode === 'floor_calls') {
    if (floorCallCount > 0) {
      return {
        active: true,
        borderColor: '#EF4444',
        glow: '0 0 22px rgba(239, 68, 68, 0.72)',
        opacity: 1,
        tier: 'floor_call',
        badgeText: `${floorCallCount} ${floorCallCount === 1 ? 'Floor Call' : 'Floor Calls'}`,
        badgeColor: '#EF4444',
        badgeTextColor: '#F2F7FF',
      };
    }
    return {
      active: true,
      borderColor: '#2A4560',
      glow: 'none',
      opacity: 0.45,
      tier: 'clear',
      badgeText: null,
      badgeColor: null,
      badgeTextColor: '#BDD0E2',
    };
  }

  if (mode === 'utilization') {
    const fillRatio = occupiedSeats / maxSeats;
    if (!isActive || occupiedSeats <= 0) {
      return {
        active: true,
        borderColor: '#445E77',
        glow: '0 0 6px rgba(68, 94, 119, 0.28)',
        opacity: 0.7,
        tier: 'idle',
        badgeText: 'Idle',
        badgeColor: '#445E77',
        badgeTextColor: '#F2F7FF',
      };
    }
    if (occupiedSeats >= maxSeats || fillRatio >= 1) {
      return {
        active: true,
        borderColor: '#2D53D3',
        glow: '0 0 18px rgba(45, 83, 211, 0.6)',
        opacity: 1,
        tier: 'full',
        badgeText: 'Full (100%)',
        badgeColor: '#2D53D3',
        badgeTextColor: '#F2F7FF',
      };
    }
    if (fillRatio >= 0.6) {
      return {
        active: true,
        borderColor: '#2D53D3',
        glow: '0 0 16px rgba(45, 83, 211, 0.5)',
        opacity: 1,
        tier: 'active',
        badgeText: `${Math.round(fillRatio * 100)}% Active`,
        badgeColor: '#2D53D3',
        badgeTextColor: '#040D18',
      };
    }
    return {
      active: true,
      borderColor: '#2D53D3',
      glow: '0 0 14px rgba(45, 83, 211, 0.45)',
      opacity: 1,
      tier: 'short_handed',
      badgeText: 'Short-Handed',
      badgeColor: '#2D53D3',
      badgeTextColor: '#040D18',
    };
  }

  return {
    active: false,
    borderColor: null,
    glow: null,
    opacity: 1,
    tier: 'normal',
    badgeText: null,
    badgeColor: null,
    badgeTextColor: '#F2F7FF',
  };
}

export default function FloorHeatmapBar({
  mode = 'normal',
  onModeChange,
  summary = {},
}) {
  const activeTables = Math.max(0, Number(summary.activeTables) || 0);
  const openSeats = Math.max(0, Number(summary.openSeats) || 0);
  const floorCalls = Math.max(0, Number(summary.floorCalls) || 0);
  const lowTimeTables = Math.max(0, Number(summary.lowTimeTables) || 0);
  const occupancyPct = Math.max(0, Math.min(100, Math.round(Number(summary.occupancyPct) || 0)));

  const modeCounts = {
    open_seats: openSeats,
    low_time: lowTimeTables,
    floor_calls: floorCalls,
  };

  return (
    <div
      role="region"
      aria-label="Floor Heatmap Controls"
      style={{
        padding: '8px 16px',
        background: '#0A1829',
        borderBottom: '1px solid #2A4560',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        flexShrink: 0,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        {/* Mode Toggle Pills */}
        <div
          role="group"
          aria-label="Heatmap Layer Modes"
          style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
        >
          {HEATMAP_MODES.map((item) => {
            const Icon = item.icon;
            const isSelected = mode === item.id;
            const count = modeCounts[item.id];
            const showCount = typeof count === 'number' && count > 0;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => onModeChange && onModeChange(item.id)}
                style={{
                  minHeight: 40,
                  padding: '0 12px',
                  borderRadius: 10,
                  background: isSelected ? `${item.accent}24` : '#132A42',
                  border: `1px solid ${isSelected ? item.accent : '#2A4560'}`,
                  color: legibleText(isSelected ? item.accent : '#BDD0E2'),
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  boxShadow: isSelected ? `var(--sd-key-depth), 0 0 12px ${item.accent}33` : 'var(--sd-key-depth)',
                  transition: 'border-color 0.15s, background 0.15s',
                }}
              >
                <Icon size={14} color={legibleText(isSelected ? item.accent : '#9FB3C8')} aria-hidden="true" />
                <span>{item.label}</span>
                {showCount && (
                  <span
                    style={{
                      padding: '1px 7px',
                      borderRadius: 999,
                      fontSize: 12,
                      fontWeight: 800,
                      background: item.accent,
                      color: legibleText(item.accent === '#EF4444' || item.accent === '#F2F7FF' ? '#F2F7FF' : '#040D18'),
                      lineHeight: 1.3,
                    }}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Live Room Summary Counters */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <SummaryChip label="Active Tables" value={activeTables} color="#F2F7FF" />
          <SummaryChip label="Open Seats" value={openSeats} color="#F2F7FF" />
          <SummaryChip label="Floor Calls" value={floorCalls} color={legibleText(floorCalls > 0 ? '#EF4444' : '#9FB3C8')} />
          <SummaryChip label="Room Occupancy" value={`${occupancyPct}%`} color="#F2F7FF" />
        </div>
      </div>

      {/* Seat Fill Heat Legend */}
      {mode === 'utilization' && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            flexWrap: 'wrap',
            fontSize: 12,
            color: '#BDD0E2',
            paddingTop: 4,
            borderTop: '1px solid #2A456050',
          }}
        >
          <span style={{ fontWeight: 700, color: '#9FB3C8' }}>Seat Fill Heat:</span>
          <LegendItem color="#F2F7FF" label="Full" />
          <LegendItem color="#F2F7FF" label="Active" />
          <LegendItem color="#F2F7FF" label="Short-Handed" />
          <LegendItem color="#445E77" label="Idle" />
        </div>
      )}
    </div>
  );
}

function SummaryChip({ label, value, color }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '4px 10px',
        borderRadius: 8,
        background: '#040D18',
        border: '1px solid #2A4560',
      }}
    >
      <span style={{ fontSize: 12, fontWeight: 700, color: '#9FB3C8' }}>{label}:</span>
      <span style={{ fontSize: 13, fontWeight: 800, color: legibleText(color) }}>{value}</span>
    </div>
  );
}

function LegendItem({ color, label }) {
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 600 }}>
      <span
        style={{
          width: 10,
          height: 10,
          borderRadius: '50%',
          background: color,
          display: 'inline-block',
        }}
      />
      {label}
    </span>
  );
}
