// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import SettingsTabletOpsPanel from '../../src/components/commander/settings/SettingsTabletOpsPanel';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';

vi.mock('../../src/lib/commander/commanderFetch', () => ({commanderFetch: vi.fn()}));
vi.mock('../../src/components/commander/shared/Satin', () => ({ SatinButton: 'button', SatinChip: 'span' }));
globalThis.React = React;
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Tablet settings controls', () => {
  it('blocks fractions, sends only edited fields, and requires a confirmed room and value', async () => {
    const saved = vi.fn();
    const {container} = render(React.createElement(SettingsTabletOpsPanel, {venueId:42,
      initialTabletOps:{idle_tablet_dim_minutes: 15, default_tablet_language: 'es'}, onSaved:saved}));
    const dim = container.querySelector('#tablet-ops-idle-dim-minutes');
    const save = screen.getByRole('button', {name:'Save Tablet Ops'});
    fireEvent.change(dim, {target:{value:'30.5'}});
    fireEvent.blur(dim);
    expect(save.disabled).toBe(true);
    expect(dim.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(dim, {target:{value:'30'}});
    const answer = (venue_id, tablet_ops) => new Response(JSON.stringify({success:true, data:{venue_id, desk_customization: {tablet_ops}}}));
    for (const response of [answer(42, null), answer(42, {idle_tablet_dim_minutes:15}), answer(11, {idle_tablet_dim_minutes:30})]) {
      commanderFetch.mockResolvedValueOnce(response);
      fireEvent.click(save);
      await waitFor(() => expect(save.disabled).toBe(false));
      expect(saved).not.toHaveBeenCalled();
      expect(screen.getByText('Could Not Save Table Tablet Settings')).toBeTruthy();
    }
    commanderFetch.mockResolvedValueOnce(answer(42, {idle_tablet_dim_minutes:30, default_tablet_language:'en'}));
    fireEvent.click(save);
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    const [url, request] = commanderFetch.mock.calls[0];
    expect(url).toBe('/api/commander/settings?venue_id=42');
    expect(JSON.parse(request.body)).toEqual({desk_customization:{tablet_ops:{idle_tablet_dim_minutes:30}}});
    expect(saved.mock.calls[0][0]).toMatchObject({idle_tablet_dim_minutes:30, default_tablet_language:'en'});
    expect(save.disabled).toBe(true);
  });
});
