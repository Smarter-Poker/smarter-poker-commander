/** @vitest-environment jsdom */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ReportToolCatalog from '../../src/components/commander/reports/ReportToolCatalog';
import {
  REPORT_DISCOVERY_TOOLS, REPORT_SHORTCUTS, filterReportTools, reportToolHref,
} from '../../src/components/commander/reports/reportTools';
import { REPORT_TOOLS } from '../../src/lib/commander/cobaltWorkspaceTools';

afterEach(cleanup);

describe('Cobalt Reports & System discovery', () => {
  it('offers every one of the 20 dashboard destinations and keeps the two report shortcuts', () => {
    const onNavigate = vi.fn();
    const { container } = render(React.createElement(ReportToolCatalog, { onNavigate }));
    expect(REPORT_TOOLS).toHaveLength(20);
    const offered = Array.from(container.querySelectorAll('[data-report-tool]')).map((tile) => tile.dataset.reportTool);
    expect(offered).toEqual(REPORT_TOOLS.map((tool) => tool.href));
    expect(new Set(offered).size).toBe(20);
    expect(offered).toContain('/commander/reports/analytics-daily');
    expect(offered).not.toContain('/commander/marketplace');

    for (const tool of REPORT_TOOLS) {
      fireEvent.click(screen.getByRole('button', { name: tool.label, exact: true }));
      expect(onNavigate).toHaveBeenLastCalledWith(expect.objectContaining({ href: tool.href }));
    }
    for (const shortcut of REPORT_SHORTCUTS) {
      fireEvent.click(screen.getByRole('button', { name: shortcut.label, exact: true }));
      expect(onNavigate).toHaveBeenLastCalledWith(shortcut);
    }
  });

  it('combines a category with search and lets Escape restore all tools', () => {
    render(React.createElement(ReportToolCatalog, { onNavigate: vi.fn() }));
    const categories = screen.getByRole('group', { name: 'Report Tool Categories' });
    const search = screen.getByRole('searchbox', { name: 'Find A Report Or System Tool' });
    const players = within(categories).getByRole('button', { name: 'Players & Staff' });
    fireEvent.click(players);
    expect(players.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Revenue Report', exact: true })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reputation', exact: true })).toBeTruthy();

    fireEvent.change(search, { target: { value: 'venue configuration' } });
    expect(screen.getByText('No Tools Match These Filters')).toBeTruthy();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search.value).toBe('');
    expect(within(categories).getByRole('button', { name: 'All Tools' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('20 Of 20 Tools');
  });

  it('finds tools by their job and opens a unique search result with Enter', () => {
    const onNavigate = vi.fn();
    render(React.createElement(ReportToolCatalog, { onNavigate }));
    const search = screen.getByRole('searchbox', { name: 'Find A Report Or System Tool' });
    fireEvent.change(search, { target: { value: 'W-2G' } });
    expect(screen.getByRole('status').textContent).toBe('1 Of 20 Tools');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onNavigate).toHaveBeenCalledWith(expect.objectContaining({ href: '/commander/reports/tax-compliance' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear Report Search' }));
    expect(search.value).toBe('');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it('recovers from a no-result combination with the visible clear action', () => {
    render(React.createElement(ReportToolCatalog, { onNavigate: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: 'Performance', exact: true }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'unmatched-tool-name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear Tool Filters' }));
    expect(screen.getByRole('status').textContent).toBe('20 Of 20 Tools');
  });

  it('categorizes all tools and matches complete multi-word queries', () => {
    expect(REPORT_DISCOVERY_TOOLS.every((tool) => tool.description && tool.group && tool.keywords)).toBe(true);
    expect(filterReportTools(' CASH  DRAWER ').map((tool) => tool.href)).toEqual(['/commander/reports/daily-summary']);
    expect(filterReportTools('desktop', 'operations').map((tool) => tool.href)).toEqual(['/commander/downloads']);
    expect(filterReportTools('desktop', 'people')).toEqual([]);
  });
});

describe('Report destination date context', () => {
  const revenue = REPORT_DISCOVERY_TOOLS.find((tool) => tool.href === '/commander/reports/revenue');

  it('carries a preset period only to reports that accept one', () => {
    expect(reportToolHref(revenue, { range: 'week' })).toBe('/commander/reports/revenue?range=week');
    const settings = REPORT_DISCOVERY_TOOLS.find((tool) => tool.href === '/commander/settings');
    expect(reportToolHref(settings, { range: 'week' })).toBe('/commander/settings');
  });

  it('retains the manual-time deep link when forwarding a custom window', () => {
    expect(reportToolHref(REPORT_SHORTCUTS[0], { range: 'custom', start: '2026-12-01', end: '2026-12-14' }))
      .toBe('/commander/reports/daily-summary?section=card-time&range=custom&start=2026-12-01&end=2026-12-14');
    expect(reportToolHref(REPORT_SHORTCUTS[1], { range: 'month' }))
      .toBe('/commander/reports/staff-activity?tab=floor');
  });

  it('does not propagate incomplete, impossible, reversed, or unknown date windows', () => {
    for (const options of [
      { range: 'custom', start: '', end: '2026-12-14' },
      { range: 'custom', start: '2026-02-30', end: '2026-12-14' },
      { range: 'custom', start: '2026-12-15', end: '2026-12-14' },
      { range: 'unknown' },
    ]) expect(reportToolHref(revenue, options)).toBe(revenue.href);
  });
});
