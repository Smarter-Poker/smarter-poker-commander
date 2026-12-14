// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement as h, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('next/link', () => ({ default: ({ children, ...props }) => h('a', props, children) }));

const { default: DisplayWorkflowTabs } = await import('../../src/components/commander/displays/DisplayWorkflowTabs.jsx');
const { default: CobaltDisplayPreviewTools } = await import('../../src/components/commander/displays/CobaltDisplayPreviewTools.jsx');
const read = (path) => readFileSync(resolve(__dirname, '../..', path), 'utf8');
const selfDescriptor = Object.getOwnPropertyDescriptor(window, 'self');

afterEach(() => {
  cleanup();
  if (selfDescriptor) Object.defineProperty(window, 'self', selfDescriptor);
  vi.restoreAllMocks();
});

describe('Cobalt display workflows', () => {
  it('keeps the page in control of selection and exposes the active action to keyboard and screen-reader users', () => {
    const selected = vi.fn();
    function Workflows() {
      const [activeKey, setActiveKey] = useState('issue');
      return h(DisplayWorkflowTabs, {
        label: 'Comp Workflows', activeKey,
        onSelect: (key) => { selected(key); setActiveKey(key); },
        items: [
          { key: 'issue', label: 'Issue Comp', description: 'Award A Player Comp' },
          { key: 'redeem', label: 'Redeem', description: 'Use A Player Balance', count: 3 },
        ],
      });
    }
    render(h(Workflows));
    const issue = screen.getByRole('button', { name: 'Issue Comp' });
    const redeem = screen.getByRole('button', { name: 'Redeem' });
    expect(issue.getAttribute('aria-pressed')).toBe('true');
    expect(redeem.getAttribute('aria-pressed')).toBe('false');
    expect(issue.type).toBe('button');
    expect(issue.getAttribute('data-variant')).toBe('card');
    fireEvent.click(redeem);
    expect(selected).toHaveBeenCalledTimes(1);
    expect(selected).toHaveBeenCalledWith('redeem');
    expect(issue.getAttribute('aria-pressed')).toBe('false');
    expect(redeem.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Use A Player Balance')).toBeTruthy();
    expect(redeem.textContent).toContain('3');
  });

  it('offers the correct editor and device hub without triggering fullscreen on a preview action', () => {
    const fullscreen = vi.fn();
    render(h('div', { onClick: fullscreen }, h(CobaltDisplayPreviewTools, {
      title: 'Leaderboard Display', manageHref: '/commander/leaderboard-builder', manageLabel: 'Build Leaderboards',
    }, h('button', { type: 'button' }, 'Back'))));
    const trigger = screen.getByLabelText('Leaderboard Display Tools', { selector: 'summary' });
    expect(trigger.tagName).toBe('SUMMARY');
    expect(trigger.getAttribute('data-variant')).toBe('secondary');
    fireEvent.click(trigger);
    expect(fullscreen).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Build Leaderboards' }).getAttribute('href')).toBe('/commander/leaderboard-builder');
    expect(screen.getByRole('link', { name: 'TV Devices & Layouts' }).getAttribute('href')).toBe('/commander/displays');
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy();
  });

  it('renders no controls inside a wall-preview iframe', () => {
    Object.defineProperty(window, 'self', { configurable: true, value: {} });
    const { container } = render(h(CobaltDisplayPreviewTools, {
      title: 'Promotions Display', manageHref: '/commander/promotions',
    }, h('button', { type: 'button' }, 'Back')));
    expect(container.innerHTML).toBe('');
  });
});

describe('All twelve Promotions & Displays destinations', () => {
  const staff = [
    ['/commander/displays', 'pages/commander/displays/index.js'],
    ['/commander/comps', 'pages/commander/comps.js'],
    ['/commander/leaderboard-builder', 'pages/commander/leaderboard-builder.js'],
    ['/commander/streaming', 'pages/commander/streaming.js'],
    ['/commander/notifications', 'pages/commander/notifications.js'],
    ['/commander/promotions', 'pages/commander/promotions.js'],
    ['/commander/high-hands', 'pages/commander/high-hands.js'],
  ];
  const previews = [
    ['/commander/displays/announcements?manage=1', 'announcements', 'showPreviewControls'],
    ['/commander/displays/promotions?preview=1', 'promotions', 'isPreview'],
    ['/commander/displays/leaderboard?preview=1', 'leaderboard', 'isPreview'],
    ['/commander/displays/combined?preview=1', 'combined', 'isPreview'],
    ['/commander/displays/dealers?preview=1', 'dealers', 'isPreview'],
  ];

  it('covers the exact dashboard tools while keeping public TVs outside the staff workspace', () => {
    const dashboard = read('pages/commander/dashboard.js');
    const start = dashboard.indexOf("id: 'displays'");
    const end = dashboard.indexOf("id: 'reports'", start);
    const block = dashboard.slice(start, end);
    const actual = [...block.matchAll(/href: '([^']+)'/g)].map((match) => match[1]);
    const expected = [...staff, ...previews].map(([href]) => href);
    expect(actual.slice().sort()).toEqual(expected.slice().sort());
    expect(expected).toHaveLength(12);

    for (const [, file] of staff) {
      expect(read(file), file).toContain('<CobaltWorkspace section="displays"');
    }
    for (const [, slug, gate] of previews) {
      const source = read(`pages/commander/displays/${slug}.js`);
      expect(source, slug).toMatch(new RegExp(`\\{${gate} && \\(\\s*<CobaltDisplayPreviewTools`));
      expect(source, slug).toContain('<DisplayPreviewBackButton');
      expect(source, slug).toContain('<TvDisplayShell');
      expect(source, slug).not.toContain('<CobaltWorkspace');
      expect(source, slug).not.toContain('<CommanderLayout');
    }
  });
});
