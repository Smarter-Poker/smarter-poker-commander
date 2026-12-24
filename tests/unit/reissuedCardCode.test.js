// @vitest-environment jsdom
/**
 * A reissued member card carries its new code (2026-12-24). The window had
 * loaded the member's details before the reissue, and put them back over the
 * answer: the old, revoked code was on the screen and on the printed card.
 */
import { createElement as h } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const server = vi.fn();
const print = vi.fn(async () => ({ printed: true }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: (...args) => server(...args) }));
vi.mock('../../src/lib/commander/escposPrinter', () => ({ getConnectedPrinterInfo: () => ({ connected: false }), tryReconnectThermalPrinter: async () => ({ connected: false }), getSavedBrotherQlHost: () => '' }));
vi.mock('../../src/components/commander/cashier/cashierUtils', async (load) => ({ ...(await load()), autoPrintMemberCard: (...args) => print(...args) }));
import PrintMemberCardModal from '../../src/components/commander/cashier/PrintMemberCardModal';

const ID = '11111111-1111-4111-8111-111111111111';
const answer = (data) => ({ ok: true, status: 200, json: async () => ({ success: true, data }), text: async () => JSON.stringify({ success: true, data }), headers: { get: () => 'application/json' } });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it.each([
  ['with the member', (row) => ({ member: row, revoked_qr: 'OLD-CODE', new_qr: 'NEW-CODE', card_version: 2 })],
  ['with the code only', () => ({ revoked_qr: 'OLD-CODE', new_qr: 'NEW-CODE', card_version: 2 })],
])('prints the new code, never the revoked one, when the server answers %s', async (_, reissued) => {
  let row = { id: ID, first_name: 'Pat', last_name: 'Fixture', member_number: 'M-1', qr_code: 'OLD-CODE', card_version: 1 };
  let detailReads = 0;
  server.mockImplementation(async (url) => {
    if (String(url).endsWith('/rotate-qr')) { row = { ...row, qr_code: 'NEW-CODE', card_version: 2 }; return answer(reissued(row)); }
    if (String(url).includes(`/members/${ID}?`)) { detailReads += 1; return answer({ member: { ...row, effective_photo_url: null, earned_tier_label: 'gold' } }); }
    return answer({});
  });
  const onNotify = vi.fn();
  render(h(PrintMemberCardModal, { venueId: 12, venueName: 'Fixture Room', staffRole: 'owner', showClubFeatures: true, initialPlayer: { id: ID, first_name: 'Pat', last_name: 'Fixture' }, onNotify, onClose: vi.fn() }));
  const press = async (name) => { const key = await screen.findByRole('button', { name }); await waitFor(() => expect(key.disabled).toBe(false)); fireEvent.click(key); };
  await waitFor(() => expect(detailReads).toBe(1));
  await press(/^Print Member Card/);
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(print.mock.calls[0][0].qr_code).toBe('OLD-CODE');
  await press('Revoke Lost & Reissue');
  await waitFor(() => expect(onNotify).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('Old Card Revoked') })));
  await press(/^Print Member Card/);
  await waitFor(() => expect(print).toHaveBeenCalledTimes(2));
  expect(print.mock.calls[1][0].qr_code).toBe('NEW-CODE');
});
