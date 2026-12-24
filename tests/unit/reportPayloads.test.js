// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement as h, forwardRef } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const diagnostics = vi.hoisted(() => ({ props: null }));
vi.mock('next/link', () => ({ default: forwardRef(({ children, prefetch: _prefetch, ...props }, ref) => h('a', { ...props, ref }, children)) }));
vi.mock('../../src/components/commander/ops/SystemSecurityOpsPanel', () => ({ default: () => h('div', {}, 'Security Operations') }));
vi.mock('../../src/components/commander/system/GoLiveReadinessCard', () => ({ default: ({ venueId }) => h('div', {}, `Readiness For ${venueId}`) }));
vi.mock('../../src/components/commander/system/SystemHealthOpsPanel', () => ({ default: ({ venueId }) => h('div', {}, `Health For ${venueId}`) }));
vi.mock('../../src/components/commander/system/SystemPrintFleetCard', () => ({ default: () => h('div', {}, 'Print Fleet') }));
vi.mock('../../src/components/commander/DistributionHealthCard', () => ({ default: () => h('div', {}, 'Distribution Health') }));
vi.mock('../../src/components/commander/system/SystemDiagnosticsPanels', () => ({
  default: (props) => {
    diagnostics.props = props;
    return h('div', {}, props.children);
  },
}));

import AnalyticsReport, { ActivityTrendLine, PeakHoursGrid, SimpleBarChart, StatCard, TopPlayersTable } from '../../src/components/commander/analytics/AnalyticsVisuals.jsx';
import SystemInfoDetails from '../../src/components/commander/system/SystemInfoDetails.jsx';

afterEach(cleanup);

describe('Deferred analytics presentation', () => {
  it('keeps the empty states and does not invent a trend from one day', () => {
    render(h('div', {},
      h(PeakHoursGrid, { analytics: [] }),
      h(ActivityTrendLine, { dailyData: [{ label: 'Mon', value: 3 }] }),
      h(SimpleBarChart, { data: [], emptyMessage: 'No Sessions In This Period' }),
      h(TopPlayersTable, { players: [] }),
    ));
    expect(screen.getByText('No Peak Hour Data Recorded For This Period. Run Daily Rollup To Populate.')).toBeTruthy();
    expect(screen.getByText('Not Enough Data For Trend Visualization')).toBeTruthy();
    expect(screen.getByText('No Sessions In This Period')).toBeTruthy();
    expect(screen.getByText('No Player Activity Recorded Yet')).toBeTruthy();
  });

  it('renders weighted peak-hour counts and the supplied chart values', () => {
    const { container } = render(h('div', {},
      h(PeakHoursGrid, { analytics: [{ peak_hour: 14, total_sessions: 4 }, { peak_hour: 14, total_sessions: 6 }, { peak_hour: 24, total_sessions: 9 }] }),
      h(ActivityTrendLine, { dailyData: [{ label: 'Mon', value: 0 }, { label: 'Tue', value: 10 }] }),
      h(SimpleBarChart, { data: [{ label: 'Wed', value: 5 }, { label: 'Thu', value: 10 }], unit: 'h' }),
    ));
    expect(screen.getByTitle('2p: 10 Sessions')).toBeTruthy();
    expect(screen.getByTitle('12a: 0 Sessions')).toBeTruthy();
    expect(container.querySelector('polyline').getAttribute('points')).toBe('10,110 390,10');
    expect(screen.getByText('5h')).toBeTruthy();
    expect(screen.getByText('10h')).toBeTruthy();
    expect(screen.getByText('Mon')).toBeTruthy();
    expect(screen.getByText('Tue')).toBeTruthy();
  });

  it('keeps player hours, currency and untracked buy-ins distinct', () => {
    render(h(TopPlayersTable, { players: [
      { id: 1, name: 'Alex', sessions: 3, hours: 2.5, buyins: null },
      { id: 2, name: 'Sam', sessions: 2, hours: 1, buyins: 1200 },
    ] }));
    const alex = within(screen.getByText('Alex').closest('tr'));
    expect(alex.getByText('2.5h')).toBeTruthy();
    expect(alex.getByText('Not Tracked')).toBeTruthy();
    const sam = within(screen.getByText('Sam').closest('tr'));
    expect(sam.getByText('$1,200')).toBeTruthy();
    expect(sam.getByText('1h')).toBeTruthy();
    expect(screen.getAllByRole('columnheader')).toHaveLength(4);
  });

  it('preserves report destinations and distinguishes absent from falling comparisons', () => {
    const { rerender } = render(h(StatCard, { title: 'Sessions', value: 8, change: null, href: '/commander/reports/player-activity' }));
    expect(screen.getByRole('link', { name: 'Sessions: Open Report' }).getAttribute('href')).toBe('/commander/reports/player-activity');
    expect(screen.getByText('No Prior Period Data')).toBeTruthy();
    rerender(h(StatCard, { title: 'Sessions', value: 8, change: -20 }));
    expect(screen.getByText('Down 20% Vs Prior Period')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('connects rollup, sorting, retry and keyboard drill-down to the unchanged page handlers', () => {
    const props = {
      missingDays: ['2026-12-13'], currentPeriodDays: [{ peak_hour: 14, total_sessions: 10 }],
      stats: {
        allTimeRoster: 12, periodPlayerDays: 5, totalSessions: 10, totalHours: 8,
        totalBuyins: 1200, roomRevenue: 80, avgSessionLength: 0.8, peakHour: '2p',
        dailyData: [{ label: 'Mon', value: 10 }], gameTypeBreakdown: [], topPlayers: [],
      },
      playersError: 'Player Roster Could Not Load', rollingUp: false, playerSort: 'total_hours',
      handleRunDailyRollup: vi.fn(), setPlayerSort: vi.fn(), fetchAnalytics: vi.fn(), openQuickStatDrillDown: vi.fn(),
    };
    const { rerender } = render(h(AnalyticsReport, props));
    fireEvent.click(screen.getByRole('button', { name: 'Roll Up Missing Days' }));
    expect(props.handleRunDailyRollup).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Visits', exact: true }));
    expect(props.setPlayerSort).toHaveBeenCalledWith('total_visits');
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(props.fetchAnalytics).toHaveBeenCalledTimes(1);
    const average = screen.getByRole('button', { name: 'Inspect Avg Session Breakdown' });
    fireEvent.keyDown(average, { key: 'Enter' });
    fireEvent.keyDown(average, { key: ' ' });
    expect(props.openQuickStatDrillDown).toHaveBeenCalledTimes(2);
    expect(props.openQuickStatDrillDown).toHaveBeenLastCalledWith('Avg Session', '0.8h');
    expect(screen.getByRole('link', { name: 'Room Revenue: Open Report' }).getAttribute('href')).toBe('/commander/reports/revenue');
    rerender(h(AnalyticsReport, { ...props, rollingUp: true }));
    expect(screen.getByRole('button', { name: 'Roll Up Missing Days' }).disabled).toBe(true);
  });
});

describe('Deferred System Info details', () => {
  it('keeps diagnostics actions, venue context, null-safe logs and all operational panels connected', async () => {
    const props = {
      info: {
        platform: 'Club Commander Cloud', version: '2.3.4', commit_sha: 'abc123',
        build_date: 'invalid', server_time: null, environment: 'production',
        venue: { id: 72, name: 'Fixture Room', timezone: 'America/Chicago', created_at: '2026-12-01T12:00:00Z' },
        counts: { tables: 8, active_staff: 4, active_games: 2, total_members: 130 },
        recent_log: [null, { id: 7, action: 'room_updated', created_at: 'invalid', performed_by_name: 'Alex' }],
      },
      staff: { venue_id: 72, name: 'Alex', role: 'owner' },
      venueName: 'Fixture Room', realtimeProbeSeq: 3, fetchInfo: vi.fn(),
    };
    render(h(SystemInfoDetails, props));

    await screen.findByText('Fixture Room');
    expect(screen.getByText('v2.3.4')).toBeTruthy();
    expect(screen.getByText('abc123')).toBeTruthy();
    expect(screen.getByText('America/Chicago')).toBeTruthy();
    expect(screen.getByText('Unknown')).toBeTruthy();
    expect(screen.getByText('room updated')).toBeTruthy();
    expect(screen.getByText('By Alex')).toBeTruthy();
    expect(screen.getAllByText('Unavailable')).toHaveLength(4);
    expect(screen.getByRole('link', { name: 'Troubleshooting Guide' }).getAttribute('href')).toBe('/commander/docs/troubleshooting');
    expect(screen.getByRole('link', { name: /Email Support/ }).getAttribute('href')).toBe('mailto:support@smarter.poker');
    await waitFor(() => {
      for (const label of ['Readiness For 72', 'Health For 72', 'Print Fleet', 'Distribution Health', 'Security Operations']) {
        expect(screen.getByText(label)).toBeTruthy();
      }
    });
    expect(diagnostics.props.info).toBe(props.info);
    expect(diagnostics.props.venueId).toBe(72);
    expect(diagnostics.props.realtimeProbeSeq).toBe(3);
    diagnostics.props.onRefreshInfo();
    expect(props.fetchInfo).toHaveBeenCalledWith({ showRefresh: true });

    // The copied file carries what the panels last reported.
    diagnostics.props.onRealtimeProbeChange({ status: 'connected', rttMs: 12 });
    diagnostics.props.onHardwareCheckupChange({ status: 'done', readinessScore: 90 });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText }, userAgent: 'test', onLine: true });
    fireEvent.click(screen.getByRole('button', { name: 'Copy Support Diagnostics' }));
    expect(await screen.findByRole('button', { name: 'Copied JSON' })).toBeTruthy();
    expect(JSON.parse(writeText.mock.calls[0][0])).toMatchObject({
      version: '2.3.4', venue_id: 72, staff_role: 'owner', realtime_probe: { rttMs: 12 }, hardware_checkup: { readinessScore: 90 },
      recent_log: [{ action: 'Unknown' }, { action: 'room_updated' }],
    });

    // A browser that refuses the clipboard gets the file, and is told so.
    writeText.mockRejectedValueOnce(new Error('denied'));
    const createObjectURL = vi.fn(() => 'blob:x');
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'Copied JSON' }));
    expect((await screen.findByRole('status')).textContent).toContain('The File Was Downloaded Instead');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
