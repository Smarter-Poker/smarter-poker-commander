// @vitest-environment jsdom
import { createElement } from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import TableChangeBoardPanel from '../../src/components/commander/waitlist/TableChangeBoardPanel';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
vi.mock('../../src/lib/commander/useCommanderSync', () => ({ useCommanderSync: () => {}, broadcastChange: vi.fn() }));
afterEach(cleanup);

it('keeps the operation ID after a lost reply, confirms the original request, and uses a new ID for a new addition', async () => {
  const attempts = [];
  const toast = vi.fn();
  commanderFetch.mockImplementation(async (_url, options) => {
    if (options?.method !== 'POST') return Response.json({ success: true, data: { requests: [] } });
    const payload = JSON.parse(options.body);
    attempts.push(payload);
    if (attempts.length <= 2) throw new Error('Response lost');
    return Response.json({ success: true, data: { request: { id: payload.request_id }, requests: [] } });
  });
  render(createElement(TableChangeBoardPanel, { venueId: 12, onToast: toast }));
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Add Seat Preference' }));
  const name = value => fireEvent.change(screen.getByLabelText('Table Change Player Name'), { target: { value } });
  const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Add To Board' }));
  open();
  name('Taylor Lane');
  submit();
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
  name('Morgan');
  submit();
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
  name('Taylor  Lane');
  submit();
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(3));
  open();
  name('Taylor Lane');
  submit();
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(4));
  const ids = attempts.map(x => x.request_id);
  expect(ids[0]).toMatch(/^[\da-f-]{36}$/);
  expect(ids[1]).not.toBe(ids[0]);
  expect(ids[2]).toBe(ids[0]);
  expect(ids[3]).not.toBe(ids[0]);
  expect(toast.mock.calls.at(-1)[0].type).toBe('success');
});
