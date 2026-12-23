// @vitest-environment jsdom
/** Cage Down slips (2026-12-22): the printable slip renders, and the entry screen sends the slip contract. */
import { createElement as h } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { getStaffSession } from '../../src/lib/commander/clientAuth';

const push = vi.fn(async () => true);
// One router object, as Next.js gives a page: a new object per render would re-run [router] effects for ever.
const router = { isReady: true, query: { count: '2' }, push };
vi.mock('next/router', () => ({ useRouter: () => router }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
vi.mock('../../src/lib/commander/clientAuth', () => ({ getStaffSession: vi.fn() }));
vi.mock('../../src/components/seo/SEOHead', () => ({ default: () => null }));
vi.mock('../../src/components/commander/shared/CommanderLayout', () => ({ default: ({ children }) => h('div', null, children) }));

const { default: SlipPage } = await import('../../src/components/commander/cashier/CageDownSlipSheet.jsx');
const { default: EntryPage } = await import('../../src/components/commander/cashier/CageDownSlipEntry.jsx');

const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
const session = (role) => JSON.stringify({ id: 's1', venue_id: 12, role, venue_name: 'Midway Card Room' });

beforeEach(() => { push.mockClear(); });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('printable Cage Down slip', () => {
  it('prints one sheet per requested slip, each with its own serial, the venue and numbered rows', async () => {
    getStaffSession.mockReturnValue(session('cashier'));
    const { container } = render(h(SlipPage));
    await waitFor(() => expect(container.querySelectorAll('section.cage-down-sheet')).toHaveLength(2));
    const serials = [...container.querySelectorAll('.serial')].map((el) => el.textContent);
    expect(serials[0]).toMatch(/^CD-\d{6}-[A-Z2-9]{4}$/);
    expect(new Set(serials).size).toBe(2);
    expect(screen.getAllByText('Midway Card Room')).toHaveLength(2);
    const firstSheetRows = container.querySelectorAll('section.cage-down-sheet')[0].querySelectorAll('tbody tr');
    expect(firstSheetRows).toHaveLength(15);
    for (const col of ['Time', 'Member Card Number Or Name', 'Amount', 'Cash Or Other', 'Initials', 'Notes']) {
      expect(screen.getAllByText(col).length).toBe(2);
    }
  });
});

describe('Enter Cage Down Slips', () => {
  it('is refused on screen for a cashier', () => {
    getStaffSession.mockReturnValue(session('cashier'));
    render(h(EntryPage));
    expect(screen.getByText('Cage Down Slip Entry Is For Managers')).toBeTruthy();
  });

  it('opens a slip, records a row with the slip fields, and shows the summary', async () => {
    getStaffSession.mockReturnValue(session('manager'));
    const posts = [];
    let summaryRows = [];
    commanderFetch.mockImplementation(async (url, options = {}) => {
      if (options.method === 'POST') {
        const body = JSON.parse(options.body);
        posts.push(body);
        summaryRows = [{ id: 'tx1', row: 1, type: 'buy_in', amount: 200, payment_method: 'cash', player_name: 'Walk In', occurred_at: body.cage_down.occurred_at, voided: false }];
        return answer({ success: true, data: { id: 'tx1' } }, 201);
      }
      if (url.startsWith('/api/commander/cashier/cage-down?')) {
        return answer({ success: true, data: { serial: 'CD-261222-ABCD', rows: summaryRows, row_count: summaryRows.length, live_count: summaryRows.length, by_type: summaryRows.length ? { buy_in: 200 } : {}, by_method: summaryRows.length ? { cash: 200 } : {}, net_in: summaryRows.length ? 200 : 0 } });
      }
      throw new Error(`Unexpected Request: ${url}`);
    });
    const { container } = render(h(EntryPage));
    fireEvent.change(screen.getByPlaceholderText('CD-261222-ABCD'), { target: { value: 'cd-261222-abcd' } });
    fireEvent.click(screen.getByText('Open Slip'));
    await screen.findByText('No Rows Entered From This Slip Yet');
    fireEvent.change(container.querySelector('input[type="datetime-local"]'), { target: { value: '2026-12-21T21:40' } });
    fireEvent.change(screen.getByText('No Card: Name On The Slip').querySelector('input'), { target: { value: 'Walk In' } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '200' } });
    fireEvent.click(screen.getByText('Record Row'));
    await screen.findByText('Row 1 Recorded');
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      venue_id: 12, type: 'buy_in', amount: '200', payment_method: 'cash', player_name: 'Walk In',
      cage_down: { serial: 'CD-261222-ABCD', row: '1', occurred_at: new Date('2026-12-21T21:40').toISOString() },
    });
    expect(posts[0].member_id).toBeUndefined();
    await screen.findByText('Recorded');
    expect(screen.getByText('Totals By Type')).toBeTruthy();
  });
});
