// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement, useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MysteryChestThemePicker from '../../src/components/commander/MysteryChestThemePicker';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));

afterEach(() => { cleanup(); vi.resetAllMocks(); });
const tournamentId = 'eeeeeeee-1111-4111-8111-aaaaaaaaaaaa';
const card = name => screen.getByRole('button', { name });
const response = (theme, id = tournamentId) => ({
  ok: true,
  json: async () => ({ success: true, data: { id, settings: { mystery_chest_theme: theme } } }),
});

function Editor({ initial }) {
  const [value, onSaved] = useState(initial);
  return createElement(MysteryChestThemePicker, { value, tournamentId, onSaved });
}

describe('Mystery Bounty theme controls', () => {
  it('shows six previews, defaults to Cobalt and confirms an event-only save before selecting', async () => {
    let finish;
    commanderFetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { container } = render(createElement(Editor, { initial: 'retired' }));
    expect(screen.getAllByRole('button')).toHaveLength(6);
    expect(new Set([...container.querySelectorAll('img')].map(image => image.src)).size).toBe(6);
    expect(card('Cobalt Royale').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(card('Cobalt Royale'));
    expect(commanderFetch).not.toHaveBeenCalled();
    fireEvent.click(card('Emerald High Roller'));
    fireEvent.click(card('Platinum Pulse'));
    expect(commanderFetch).toHaveBeenCalledTimes(1);
    const [url, init] = commanderFetch.mock.calls[0];
    expect(url).toBe('/api/commander/tournaments/' + tournamentId);
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ settings_patch: { mystery_chest_theme: 'emerald' } });
    expect(card('Cobalt Royale').getAttribute('aria-pressed')).toBe('true');
    finish(response('emerald'));
    await waitFor(() => expect(card('Emerald High Roller').getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByRole('status').textContent).toBe('Saved');
  });

  it('leaves the saved theme selected if confirmation is missing or for a different event', async () => {
    commanderFetch.mockResolvedValueOnce(response('ruby', 'different-id')).mockRejectedValueOnce(new Error('offline'));
    render(createElement(Editor, { initial: 'noir' }));
    for (const name of ['Ruby Imperial', 'Arctic Diamond']) {
      fireEvent.click(card(name));
      await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Could Not Save'));
      expect(card('Midnight Noir').getAttribute('aria-pressed')).toBe('true');
      expect(card(name).disabled).toBe(false);
    }
  });
});
