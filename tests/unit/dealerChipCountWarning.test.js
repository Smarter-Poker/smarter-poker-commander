// @vitest-environment jsdom
/** A dealer who counts more chips than were issued is told, and the window stays open (2026-12-24). */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, afterEach } from 'vitest';

globalThis.React = React;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { default: DealerChipCountModal } = await import('../../src/components/commander/tablets/DealerChipCountModal.jsx');

let root;
afterEach(() => { act(() => root.unmount()); root = null; });

async function countOneSeat(chip_check) {
  if (root) act(() => root.unmount());
  document.body.innerHTML = '';
  const onClose = vi.fn();
  const fetchFn = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: { chip_check } }) }));
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(React.createElement(DealerChipCountModal, {
    open: true, onClose, fetchFn, tournamentId: 't1', tableNumber: 6,
    players: [{ entry_id: 'e1', seat_number: 4, player_name: 'Mia', current_chips: 125000 }],
  })));
  const save = [...document.querySelectorAll('button')].find((b) => /save/i.test(b.textContent));
  await act(async () => { save.click(); });
  return { onClose, fetchFn, warning: document.querySelector('[data-testid="chip-count-over-issued"]')?.textContent || '' };
}

describe('dealer chip count', () => {
  it('says so and stays open when the stacks add up to more than was issued', async () => {
    const { onClose, fetchFn, warning } = await countOneSeat({ issued: 211400, counted: 539400 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(warning).toContain('Only 211,400 Were Issued');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes after the last seat when the stacks fit, or could not be checked', async () => {
    for (const check of [{ issued: 211400, counted: 211400 }, null]) {
      const { onClose, warning } = await countOneSeat(check);
      expect(warning).toBe('');
      expect(onClose).toHaveBeenCalledTimes(1);
    }
  });
});
