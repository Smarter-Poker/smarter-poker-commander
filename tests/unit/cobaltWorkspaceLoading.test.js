// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createElement as h, forwardRef, useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const loaded = vi.hoisted(() => ({ inventory: vi.fn(), artwork: vi.fn() }));
vi.mock('next/router', () => ({ useRouter: () => ({ asPath: '/commander/settings', pathname: '/commander/settings' }) }));
vi.mock('next/link', () => ({ default: forwardRef(({ children, prefetch: _prefetch, ...props }, ref) => h('a', { ...props, ref }, children)) }));
vi.mock('../../src/lib/commander/cobaltWorkspaceTools', async (importOriginal) => {
  const actual = await importOriginal();
  loaded.inventory();
  return actual;
});
vi.mock('../../src/components/commander/dashboard/PokerToolArtwork', async (importOriginal) => {
  const actual = await importOriginal();
  loaded.artwork();
  return actual;
});
const { default: CobaltWorkspace } = await import('../../src/components/commander/shared/CobaltWorkspace.jsx');

afterEach(cleanup);

function Draft() {
  const [value, setValue] = useState('Unfinished Setting');
  return h('input', { 'aria-label': 'Draft Setting', value, onChange: (event) => setValue(event.target.value) });
}

it('loads the tool inventory only on demand and keeps the current form and keyboard navigation usable', async () => {
  render(h(CobaltWorkspace, { section: 'reports' }, h(Draft)));
  expect(loaded.inventory).not.toHaveBeenCalled();
  expect(loaded.artwork).not.toHaveBeenCalled();
  expect(screen.getByRole('navigation', { name: 'Workspace Navigation' }).textContent).toContain('Settings');
  const draft = screen.getByLabelText('Draft Setting');
  fireEvent.change(draft, { target: { value: 'Keep My Unsaved Setting' } });

  const firstToggle = screen.getByRole('button', { name: 'Tools', exact: true });
  fireEvent.click(firstToggle);
  // Escape must also work while the first chunk request is still pending.
  fireEvent.keyDown(firstToggle, { key: 'Escape' });
  expect(firstToggle.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(firstToggle);
  expect(screen.queryByRole('searchbox')).toBeNull();
  fireEvent.click(firstToggle);
  const search = await screen.findByRole('searchbox', { name: 'Find A Tool In Reports & System' });
  expect(loaded.inventory).toHaveBeenCalledTimes(1);
  expect(loaded.artwork).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(document.activeElement).toBe(search));
  fireEvent.change(search, { target: { value: 'analytics daily' } });
  expect(screen.getByRole('link', { name: 'Analytics Daily' }).getAttribute('href')).toBe('/commander/reports/analytics-daily');
  fireEvent.keyDown(search, { key: 'Escape' });
  const toggle = screen.getByRole('button', { name: 'Tools', exact: true });
  expect(document.activeElement).toBe(toggle);
  expect(screen.getByLabelText('Draft Setting')).toBe(draft);
  expect(draft.value).toBe('Keep My Unsaved Setting');

  fireEvent.click(toggle);
  const reopened = await screen.findByRole('searchbox', { name: 'Find A Tool In Reports & System' });
  expect(reopened.value).toBe('analytics daily');
  expect(loaded.inventory).toHaveBeenCalledTimes(1);
});
