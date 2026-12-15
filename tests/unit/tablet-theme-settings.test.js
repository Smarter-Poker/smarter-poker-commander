// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import SettingsTabletOpsPanel, { normalizeTabletOpsConfig } from '../../src/components/commander/settings/SettingsTabletOpsPanel';
import { useTabletBackground } from '../../src/components/commander/tablets/BackgroundPicker';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { DEFAULT_TABLET_THEME, TABLET_THEMES, getTabletTheme, isTabletTheme, tabletTheme } from '../../src/lib/commander/tabletTheme';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn(), commanderFetchJSON: vi.fn() }));
vi.mock('../../src/lib/commander/useCommanderSync', () => ({ broadcastChange: vi.fn(), useCommanderSync: vi.fn() }));

globalThis.React = React;
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const settings = (venueId, ops = {}) => ({
  success: true,
  data: { venue_id: venueId, desk_customization: { tablet_ops: ops } },
});
const response = (venueId, ops) => new Response(JSON.stringify(settings(venueId, ops)));

describe('Table tablet design preferences', () => {
  it('offers exactly five stable designs with the approved default for unset or obsolete preferences', () => {
    expect(TABLET_THEMES.map((theme) => theme.id)).toEqual([
      'cobalt-edge', 'midnight-reserve', 'arena-command', 'emerald-club', 'arctic-steel',
    ]);
    expect(DEFAULT_TABLET_THEME).toBe('cobalt-edge');
    for (const theme of TABLET_THEMES) {
      expect(isTabletTheme(theme.id)).toBe(true);
      expect(tabletTheme(theme.id)).toBe(theme.id);
      expect(getTabletTheme(theme.id)).toBe(theme);
    }
    for (const value of [undefined, null, '', 'retired-design', '../cobalt-edge', 'toString', {}, ['arena-command'], 1]) {
      expect(isTabletTheme(value)).toBe(false);
      expect(tabletTheme(value)).toBe('cobalt-edge');
      expect(getTabletTheme(value).name).toBe('Cobalt Edge');
    }
    const existing = { table_theme: 'emerald-club', table_background: 'walnut', default_tablet_language: 'es' };
    expect(normalizeTabletOpsConfig(existing)).toMatchObject({ table_theme: 'emerald-club', default_tablet_language: 'es' });
    expect(existing).toEqual({ table_theme: 'emerald-club', table_background: 'walnut', default_tablet_language: 'es' });
    expect(normalizeTabletOpsConfig({}).table_theme).toBe('cobalt-edge');
    expect(normalizeTabletOpsConfig({ table_theme: 'old-design' }).table_theme).toBe('cobalt-edge');
  });

  it('selects a design, sends only that edited field, and requires the exact saved choice and venue', async () => {
    const onSaved = vi.fn();
    render(React.createElement(SettingsTabletOpsPanel, {
      venueId: 42,
      initialTabletOps: { table_theme: 'cobalt-edge', table_background: 'walnut', default_tablet_language: 'es' },
      onSaved,
    }));
    expect(screen.getByRole('group', { name: 'Table Tablet Design' }).querySelectorAll('button')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Cobalt Edge' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Arena Command' }));
    const save = screen.getByRole('button', { name: 'Save Tablet Ops' });
    expect(save.disabled).toBe(false);

    for (const answer of [response(99, { table_theme: 'arena-command' }), response(42, { table_theme: 'cobalt-edge' })]) {
      commanderFetch.mockResolvedValueOnce(answer);
      fireEvent.click(save);
      await waitFor(() => expect(save.disabled).toBe(false));
      expect(onSaved).not.toHaveBeenCalled();
      expect(screen.getByText('Could Not Save Table Tablet Settings')).toBeTruthy();
    }

    commanderFetch.mockResolvedValueOnce(response(42, { table_theme: 'arena-command', table_background: 'walnut', default_tablet_language: 'es' }));
    fireEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(commanderFetch.mock.calls.every(([url, request]) => url === '/api/commander/settings?venue_id=42'
      && JSON.stringify(JSON.parse(request.body)) === JSON.stringify({ desk_customization: { tablet_ops: { table_theme: 'arena-command' } } }))).toBe(true);
    expect(onSaved.mock.calls[0][0]).toMatchObject({ table_theme: 'arena-command', default_tablet_language: 'es' });
    expect(screen.getByRole('button', { name: 'Arena Command' }).getAttribute('aria-pressed')).toBe('true');
    expect(save.disabled).toBe(true);
  });

  it('does not rewrite a saved theme while changing another operation setting', async () => {
    const { container } = render(React.createElement(SettingsTabletOpsPanel, {
      venueId: 42,
      initialTabletOps: { table_theme: 'midnight-reserve', idle_tablet_dim_minutes: 15 },
    }));
    fireEvent.change(container.querySelector('#tablet-ops-idle-dim-minutes'), { target: { value: '30' } });
    commanderFetch.mockResolvedValueOnce(response(42, { table_theme: 'midnight-reserve', idle_tablet_dim_minutes: 30 }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Tablet Ops' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save Tablet Ops' }).disabled).toBe(true));
    expect(JSON.parse(commanderFetch.mock.calls[0][1].body)).toEqual({ desk_customization: { tablet_ops: { idle_tablet_dim_minutes: 30 } } });
    expect(screen.getByRole('button', { name: 'Midnight Reserve' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('leaves choices read-only until settings and manager permission are available', () => {
    const { rerender } = render(React.createElement(SettingsTabletOpsPanel, { venueId: 42, settingsLoaded: false }));
    expect(screen.getByRole('button', { name: 'Cobalt Edge' }).disabled).toBe(true);
    rerender(React.createElement(SettingsTabletOpsPanel, { venueId: 42, settingsLoaded: true, canManageSettings: false }));
    expect(screen.getByRole('button', { name: 'Arena Command' }).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save Tablet Ops' })).toBeNull();
  });
});

describe('Shared table design and background settings request', () => {
  it('uses one settings load and preserves the independent background when a design is saved', async () => {
    commanderFetchJSON.mockResolvedValueOnce(settings(42, { table_background: 'walnut' }));
    const { result } = renderHook(() => useTabletBackground(42));
    expect(result.current.theme).toBe('cobalt-edge');
    await waitFor(() => expect(result.current.current).toBe('walnut'));
    expect(commanderFetchJSON).toHaveBeenCalledTimes(1);
    commanderFetchJSON.mockResolvedValueOnce(settings(42, { table_theme: 'arctic-steel', table_background: 'walnut' }));
    await act(() => result.current.saveTheme('arctic-steel'));
    expect(result.current.theme).toBe('arctic-steel');
    expect(result.current.current).toBe('walnut');
    expect(JSON.parse(commanderFetchJSON.mock.calls[1][1].body)).toEqual({ desk_customization: { tablet_ops: { table_theme: 'arctic-steel' } } });
    expect(broadcastChange).toHaveBeenCalledWith('settings');
  });

  it('reconciles a lost save reply against the actual stored field, never against its fallback', async () => {
    commanderFetchJSON.mockResolvedValueOnce(settings(42, { table_theme: 'emerald-club', table_background: 'walnut' }));
    const { result } = renderHook(() => useTabletBackground(42));
    await waitFor(() => expect(result.current.theme).toBe('emerald-club'));
    commanderFetchJSON.mockRejectedValueOnce(new Error('Reply Lost'));
    commanderFetchJSON.mockResolvedValueOnce(settings(42, { table_background: 'walnut' }));
    await act(async () => {
      await expect(result.current.saveTheme('cobalt-edge')).rejects.toThrow('Reply Lost');
    });
    expect(broadcastChange).not.toHaveBeenCalled();

    commanderFetchJSON.mockRejectedValueOnce(new Error('Reply Lost'));
    commanderFetchJSON.mockResolvedValueOnce(settings(42, { table_theme: 'arena-command', table_background: 'walnut' }));
    await act(() => result.current.saveTheme('arena-command'));
    expect(result.current.theme).toBe('arena-command');
    expect(result.current.current).toBe('walnut');
    expect(broadcastChange).toHaveBeenCalledTimes(1);
  });

  it('does not apply an old venue save to a newly selected venue', async () => {
    commanderFetchJSON.mockResolvedValueOnce(settings(42, { table_background: 'walnut' }));
    const { result, rerender } = renderHook(({ venueId }) => useTabletBackground(venueId), { initialProps: { venueId: 42 } });
    await waitFor(() => expect(result.current.current).toBe('walnut'));
    let finishOldSave;
    commanderFetchJSON.mockImplementationOnce(() => new Promise((resolve) => { finishOldSave = resolve; }));
    let pending;
    act(() => { pending = result.current.saveTheme('arena-command'); });
    commanderFetchJSON.mockResolvedValueOnce(settings(99, { table_background: 'emerald', table_theme: 'midnight-reserve' }));
    rerender({ venueId: 99 });
    await waitFor(() => expect(result.current.theme).toBe('midnight-reserve'));
    await act(async () => {
      finishOldSave(settings(42, { table_theme: 'arena-command', table_background: 'walnut' }));
      await pending;
    });
    expect(result.current.theme).toBe('midnight-reserve');
    expect(result.current.current).toBe('emerald');
    expect(broadcastChange).not.toHaveBeenCalled();
  });
});
