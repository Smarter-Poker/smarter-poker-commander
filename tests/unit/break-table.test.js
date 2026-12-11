import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import { breakTableThenClose } from '../../src/lib/commander/breakTable.js';

// QA wave 2 A22 (2026-12-07): closing a cash table with players seated just
// dropped them. A break moves them to open seats in the same game, or to the
// top of its list, before the close.

const ok = data => Promise.resolve({ ok: true, json: async () => ({ success: true, data }) });

describe('the reviewed table break', () => {
  const preview = { preview: 'reviewed-1', moves: [{ player_name: 'Ann', to_table: 2, to_seat: 3 }], waitlist: [] };
  const closed = { game_id: 'g1', moved: 1, listed: 0, closed: true };
  function run(fetcher) {
    const onClosed = vi.fn();
    const onError = vi.fn();
    const confirm = vi.fn((message, yes) => yes());
    const result = breakTableThenClose({ fetcher, gameId: 'g1', venueId: 7, tableNumber: 1, confirm, onClosed, onError, closeConfirmMessage: 'Close Table 1?' });
    return { result, onClosed, onError, confirm };
  }
  it('submits exactly the reviewed snapshot with the same key and acknowledges the atomic close', async () => {
    const fetcher = vi.fn().mockImplementationOnce(() => ok(preview)).mockImplementationOnce(() => ok(closed));
    const test = run(fetcher); await test.result;
    expect(test.confirm.mock.calls[0][0]).toMatch(/Ann To Table 2 Seat 3/);
    expect(fetcher.mock.calls.map(call => JSON.parse(call[1].body))).toEqual([
      { dry_run: true, request_id: expect.any(String) },
      { expected: preview.preview, request_id: JSON.parse(fetcher.mock.calls[0][1].body).request_id },
    ]);
    expect(test.onClosed).toHaveBeenCalledOnce(); expect(test.onError).not.toHaveBeenCalled();
  });
  it('confirms an empty game and verifies a committed receipt before acknowledging it', async () => {
    const fetcher = vi.fn().mockImplementationOnce(() => ok({ ...preview, moves: [] })).mockImplementationOnce(() => ok({}));
    const test = run(fetcher); await test.result;
    expect(test.confirm.mock.calls[0][0]).toBe('Close Table 1?');
    expect(test.onError).toHaveBeenCalledOnce(); expect(test.onClosed).not.toHaveBeenCalled();
  });
  it('recovers an uncertain close from its original receipt without another submission', async () => {
    const fetcher = vi.fn(() => ok(closed));
    const test = run(fetcher); await test.result;
    expect(fetcher).toHaveBeenCalledOnce(); expect(test.onClosed).toHaveBeenCalledOnce(); expect(test.confirm).not.toHaveBeenCalled();
  });
  it('requires a fresh review when the server rejects the preview', async () => {
    const fetcher = vi.fn().mockImplementationOnce(() => ok(preview)).mockImplementationOnce(async () => ({
      ok: false, json: async () => ({ success: false, error: { message: 'The open seats changed.' } }),
    }));
    const test = run(fetcher); await test.result;
    expect(test.onError).toHaveBeenCalledWith('The open seats changed.'); expect(test.onClosed).not.toHaveBeenCalled();
  });
});

describe('close paths use the break', () => {
  it('floor action sheet and tables page', () => {
    expect(fs.readFileSync('src/components/commander/tables/FloorTableActionSheet.jsx', 'utf8')).toMatch(/breakTableThenClose\(/);
    expect(fs.readFileSync('pages/commander/tables.js', 'utf8')).toMatch(/breakTableThenClose\(/);
  });
});
