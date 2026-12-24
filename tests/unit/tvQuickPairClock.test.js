// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { PairTvByCodeBar } from '../../src/components/commander/displays/FireTvProControls';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: null }));
vi.mock('../../src/lib/commander/useCommanderSync', () => ({ broadcastChange: vi.fn() }));
vi.mock('../../src/lib/commander/tvRealtime', () => ({ broadcastTvSignal: vi.fn() }));

describe('Quick Pair clock choice', () => {
  const tournament = { id: '22222222-2222-4222-8222-222222222222', name: 'Night Flight' };
  const device = { device_id: 'old-tv', device_name: 'Old TV', display_mode: 'clock', device_type: 'tv', clock_tournament_id: tournament.id, is_online: false };
  let root;
  const render = (props = {}) => act(() => root.render(React.createElement(PairTvByCodeBar, {
    venueId: 42, activeTournaments: [tournament], devices: [device], initialCode: 'K7P4MX', ...props,
  })));
  const select = (field, value) => act(() => {
    const control = document.querySelector('#claim-tv-' + field);
    control.value = value;
    control.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const submit = () => document.querySelector('button[type="submit"]');
  const claim = async () => {
    await act(async () => submit().click());
    expect(commanderFetch).toHaveBeenCalledTimes(1);
    return JSON.parse(commanderFetch.mock.calls[0][1].body);
  };
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    commanderFetch.mockReset().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    render();
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  it('requires a current event before pairing a fixed clock', async () => {
    select('mode', 'clock');
    expect(submit().disabled).toBe(true);
    select('event', tournament.id);
    expect(submit().disabled).toBe(false);
    render({ activeTournaments: [] });
    expect(submit().disabled).toBe(true);
    render();
    expect(await claim()).toMatchObject({ display_mode: 'clock', clock_tournament_id: tournament.id });
  });

  it('retains the replacement pin until the operator chooses auto-follow', async () => {
    select('replace-device', device.device_id);
    expect(document.querySelector('#claim-tv-event').value).toBe(tournament.id);
    select('mode', 'live_clock');
    const body = await claim();
    expect(body).toMatchObject({ display_mode: 'live_clock', replace_device_id: device.device_id, override_replaced_mode: true });
    expect(body).not.toHaveProperty('clock_tournament_id');
  });

  it('blocks a replacement after the selected TV reconnects', () => {
    select('replace-device', device.device_id);
    render({ devices: [{ ...device, is_online: true }] });
    expect(submit().disabled).toBe(true);
    select('replace-device', '');
    expect(submit().disabled).toBe(false);
  });
});
