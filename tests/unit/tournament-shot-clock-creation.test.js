// @vitest-environment jsdom
import { createElement as h } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { validateTournamentPayload } from '../../src/lib/commander/tournamentPayload';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('../../vendor/commander-shared/src/lib/commander/commanderFetch', () => ({ commanderFetch: fetchMock }));
vi.mock('../../vendor/commander-shared/src/lib/commander/useCommanderSync', () => ({ broadcastChange: vi.fn() }));
const { default: CreateTournamentModal } = await import('../../src/components/commander/modals/CreateTournamentModal');

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url, options) => ({
    ok: true, status: 201,
    json: async () => ({ success: true, data: { id: 'created-event', ...JSON.parse(options.body) } }),
  }));
});
afterEach(cleanup);

function openCreate() {
  const onSubmit = vi.fn();
  const onClose = vi.fn();
  render(h(CreateTournamentModal, { isOpen: true, onClose, onSubmit, venueId: 7 }));
  fireEvent.click(screen.getByRole('button', { name: /Start From Scratch/ }));
  fireEvent.change(screen.getByPlaceholderText('e.g., Daily $150 NLH'), { target: { value: 'Nightly Bounty' } });
  return { onSubmit, onClose };
}

describe('the actual tournament creation shot-clock option', () => {
  it('starts off and submits that explicit choice', async () => {
    const { onSubmit } = openCreate();
    const toggle = screen.getByRole('checkbox', { name: 'Table-Tablet Shot Clock' });
    expect(toggle.checked).toBe(false);
    expect(screen.queryByText('Table-Tablet Clock (Sec)')).toBeNull();
    fireEvent.submit(screen.getByRole('button', { name: 'Create Tournament' }).closest('form'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    const payload = JSON.parse(fetchMock.mock.calls.find(([url]) => url === '/api/commander/tournaments')[1].body);
    expect(payload.settings.shot_clock_enabled).toBe(false);
    expect(payload.settings.shot_clock.enabled).toBe(false);
    expect(validateTournamentPayload(payload)).toBeNull();
  });

  it('submits configured action seconds and zero time banks when the director opts in', async () => {
    const { onSubmit } = openCreate();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Table-Tablet Shot Clock' }));
    fireEvent.change(screen.getByText('Table-Tablet Clock (Sec)').parentElement.querySelector('input'), { target: { value: '45' } });
    fireEvent.change(screen.getByText('Time Bank Chips').parentElement.querySelector('input'), { target: { value: '0' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Create Tournament' }).closest('form'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    const payload = JSON.parse(fetchMock.mock.calls.find(([url]) => url === '/api/commander/tournaments')[1].body);
    expect(payload.settings).toMatchObject({
      shot_clock_enabled: true, shot_clock_seconds: 45, shot_clock_time_banks: 0,
      shot_clock: { enabled: true, seconds: 45, time_bank_chips: 0, time_bank_seconds: 30, device_target: 'table_tablet' },
    });
    expect(validateTournamentPayload(payload)).toBeNull();
  });

  it('keeps the form and chosen setting visible when the server refuses the save', async () => {
    fetchMock.mockResolvedValue({
      ok: false, status: 400,
      json: async () => ({ success: false, error: { message: 'Shot Clock Seconds Must Be A Whole Number From 10 To 120' } }),
    });
    const { onSubmit, onClose } = openCreate();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Table-Tablet Shot Clock' }));
    fireEvent.submit(screen.getByRole('button', { name: 'Create Tournament' }).closest('form'));
    await screen.findByText('Shot Clock Seconds Must Be A Whole Number From 10 To 120');
    expect(screen.getByRole('checkbox', { name: 'Table-Tablet Shot Clock' }).checked).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
