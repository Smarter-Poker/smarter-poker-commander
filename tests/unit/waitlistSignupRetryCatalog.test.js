// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import AddPlayerModal from '../../src/components/commander/waitlist/AddPlayerModal';

afterEach(cleanup);

it('only retries failed games still offered, retaining failures and original request IDs across catalog changes', async () => {
  const games = ['NLH 1/2', 'PLO 5/10'];
  const onSubmit = vi.fn()
    .mockImplementationOnce(async (_, attempts) => attempts.map(attempt => ({ ...attempt, status: 'Failed', error: 'Room Limit' })))
    .mockImplementation(async (_, attempts) => attempts.map(attempt => ({ ...attempt, status: 'Added' })));
  const shared = { onSubmit, submittingRef: { current: false }, excludedGameKeys: [] };
  const form = boardGames => createElement(AddPlayerModal, { ...shared, boardGames });
  const { rerender } = render(form(games));
  fireEvent.change(screen.getByLabelText('Player Name *'), { target: { value: 'Fixture Player' } });
  fireEvent.click(screen.getByRole('button', { name: games[1] }));
  fireEvent.click(screen.getByRole('button', { name: 'Add To 2 Waitlists' }));
  await screen.findByRole('button', { name: 'Retry Failed Lists' });
  const original = onSubmit.mock.calls[0][1];
  rerender(form(['NLH $1/$2']));
  fireEvent.click(screen.getByRole('button', { name: 'Retry Failed Lists' }));
  await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
  expect(onSubmit.mock.calls[1][1].map(({ label, id }) => ({ label, id }))).toEqual([original[0]]);
  expect(screen.getByRole('status').textContent).toContain('PLO 5/10 · Failed · Room Limit');
  expect(screen.getByRole('status').textContent).toContain('Unavailable');
  expect(screen.queryByRole('button', { name: 'Retry Failed Lists' })).toBeNull();
  rerender(form(games));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry Failed Lists' }));
  await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(3));
  expect(onSubmit.mock.calls[2][1].map(({ label, id }) => ({ label, id }))).toEqual([original[1]]);
  await screen.findByRole('button', { name: 'Done' });
  expect(screen.getByRole('status').textContent).not.toContain('Failed');
});
