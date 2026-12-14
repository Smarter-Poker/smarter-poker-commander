// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement as h, forwardRef, useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { COBALT_WORKSPACES, getWorkspaceTool, matchWorkspaceTool } from '../../src/lib/commander/cobaltWorkspaceTools.js';
import { workspaceCurrentLabel } from '../../src/lib/commander/cobaltWorkspaceNavigation.js';
import { translateString } from '../../src/lib/commander/staffTranslate.js';

const router = vi.hoisted(() => ({ asPath: '/commander/staff', pathname: '/commander/staff' }));
vi.mock('next/router', () => ({ useRouter: () => router }));
vi.mock('next/link', () => ({ default: forwardRef(({ children, prefetch: _prefetch, ...props }, ref) => h('a', { ...props, ref }, children)) }));
const { default: CobaltWorkspace, CobaltDisclosure } = await import('../../src/components/commander/shared/CobaltWorkspace.jsx');

beforeEach(() => { router.asPath = '/commander/staff'; router.pathname = '/commander/staff'; });
afterEach(cleanup);

function Draft() {
  const [note, setNote] = useState('Unfinished Shift Note');
  return h('input', { 'aria-label': 'Draft Note', value: note, onChange: (event) => setNote(event.target.value) });
}

describe('Cobalt workspace navigation', () => {
  it('finds section tools, keeps the in-progress page mounted, and returns keyboard focus after Escape', async () => {
    render(h(CobaltWorkspace, { section: 'staff' }, h(Draft)));
    const draft = screen.getByLabelText('Draft Note');
    fireEvent.change(draft, { target: { value: 'Keep This Draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    const search = await screen.findByRole('searchbox', { name: 'Find A Tool In Staff & Operations' });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: 'schedule' } });
    const palette = document.querySelector('[data-cobalt-tool-palette]');
    expect(within(palette).getAllByRole('link')).toHaveLength(1);
    expect(within(palette).getByRole('link', { name: 'Staff Schedule' }).getAttribute('href')).toBe('/commander/schedule');
    fireEvent.keyDown(search, { key: 'Escape' });
    const toggle = screen.getByRole('button', { name: 'Tools' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByLabelText('Draft Note')).toBe(draft);
    expect(draft.value).toBe('Keep This Draft');
  });

  it('omits inapplicable tools and preserves preview query parameters', async () => {
    const { rerender } = render(h(CobaltWorkspace, { section: 'staff', hideHrefs: ['/commander/time-billing'] }));
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    await screen.findByRole('searchbox', { name: 'Find A Tool In Staff & Operations' });
    expect(within(document.querySelector('[data-cobalt-tool-palette]')).queryByRole('link', { name: 'Time Billing' })).toBeNull();
    router.asPath = '/commander/displays/promotions?preview=1';
    rerender(h(CobaltWorkspace, { section: 'displays' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    const display = await screen.findByRole('link', { name: 'Display: Promotions' });
    expect(display.getAttribute('href')).toBe('/commander/displays/promotions?preview=1');
    expect(display.getAttribute('aria-current')).toBe('page');
  });

  it('does not remount hidden operational settings or discard form edits', () => {
    render(h(CobaltDisclosure, { title: 'Room Operating Settings', defaultOpen: true }, h(Draft)));
    const draft = screen.getByLabelText('Draft Note');
    fireEvent.change(draft, { target: { value: 'Preserved Setting' } });
    const toggle = screen.getByRole('button', { name: 'Room Operating Settings' });
    const region = document.getElementById(toggle.getAttribute('aria-controls'));
    fireEvent.click(toggle);
    expect(region.hidden).toBe(true);
    expect(region.contains(draft)).toBe(true);
    fireEvent.click(toggle);
    expect(region.hidden).toBe(false);
    expect(screen.getByLabelText('Draft Note')).toBe(draft);
    expect(draft.value).toBe('Preserved Setting');
  });
});

describe('The approved 41-destination inventory', () => {
  const source = readFileSync(resolve(__dirname, '../../pages/commander/dashboard.js'), 'utf8');
  it.each([['staff', 9], ['displays', 12], ['reports', 20]])('%s matches every dashboard label, route, and artwork (%i)', (section, count) => {
    const sectionStart = source.indexOf(`id: '${section}'`);
    const featuresStart = source.indexOf('features: [', sectionStart);
    const featuresEnd = source.indexOf('] }', featuresStart);
    const features = source.slice(featuresStart, featuresEnd);
    const expected = [...features.matchAll(/\{ label: '([^']+)', href: '([^']+)', art: '([^']+)' \}/g)]
      .map(([, label, href, art]) => ({ label, href, art }));
    expect(expected).toHaveLength(count);
    expect(COBALT_WORKSPACES[section].tools).toEqual(expected);
    for (const tool of expected) {
      const stem = resolve(__dirname, '../../pages', tool.href.split('?')[0].slice(1));
      expect(existsSync(`${stem}.js`) || existsSync(`${stem}/index.js`), tool.href).toBe(true);
      expect(getWorkspaceTool(tool.href)?.section).toBe(section);
      expect(workspaceCurrentLabel(section, tool.href)).toBe(tool.label);
    }
  });
  it('retains Spanish coverage of every shared title and route label', () => {
    const dictionary = JSON.parse(readFileSync(resolve(__dirname, '../../src/lib/commander/i18n/staff-es.json'), 'utf8'));
    for (const workspace of Object.values(COBALT_WORKSPACES)) {
      for (const label of [workspace.title, ...workspace.tools.map((tool) => tool.label)]) {
        expect(translateString(label, dictionary), label).toBeTruthy();
      }
    }
  });
  it('matches routes exactly without confusing a report with its hub or losing display preview state', () => {
    expect(matchWorkspaceTool({ href: '/commander/reports' }, '/commander/reports/revenue')).toBe(false);
    expect(matchWorkspaceTool({ href: '/commander/displays/promotions?preview=1' }, '/commander/displays/promotions?preview=1#controls')).toBe(true);
    expect(getWorkspaceTool('/commander/reports/analytics-daily')?.label).toBe('Analytics Daily');
    expect(getWorkspaceTool('/commander/not-a-tool')).toBeNull();
  });
});
