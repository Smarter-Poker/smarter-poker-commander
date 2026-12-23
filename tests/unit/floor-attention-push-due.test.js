import { describe, expect, it } from 'vitest';
import { DEALER_PUSH_DUE_MINUTES, floorAttentionRows, floorFeeds } from '../../src/lib/commander/floorAttention';

const dealers = floorFeeds.find(feed => feed.key === 'dealers');
const now = Date.parse('2026-12-11T20:00:00Z');
const at = minutes => new Date(now - minutes * 60000).toISOString();

describe('dealer push due in Needs Attention and shift handoff', () => {
  it('lists a dealer down past the push point with name and minutes, linked to the table', () => {
    const rows = floorAttentionRows(dealers, { string_slots: [
      { table_id: 't7', table_number: 7, dealer_id: 'd1', dealer_name: 'Ana', started_at: at(DEALER_PUSH_DUE_MINUTES + 4) },
    ] }, false, now);
    expect(rows).toEqual([expect.objectContaining({
      href: '/commander/dealer-rotation?tableId=t7&focus=push',
      label: 'Table 7 Dealer Push Due',
      detail: `Ana · ${DEALER_PUSH_DUE_MINUTES + 4} Min On Table`,
    })]);
  });

  it('leaves a dealer inside the push point and an unknown start time out', () => {
    expect(floorAttentionRows(dealers, { string_slots: [
      { table_id: 't1', table_number: 1, dealer_id: 'd1', dealer_name: 'Bo', started_at: at(DEALER_PUSH_DUE_MINUTES - 1) },
      { table_id: 't2', table_number: 2, dealer_id: 'd2', dealer_name: 'Cy', started_at: null },
      { table_id: 't3', table_number: 3, dealer_id: 'd3', dealer_name: 'Di', started_at: 'not a date' },
    ] }, true, now)).toEqual([]);
  });

  it('still lists an uncovered table alongside a push due one', () => {
    const labels = floorAttentionRows(dealers, { string_slots: [
      { table_id: 't4', table_number: 4, dealer_id: null, game_label: '1/2 NLH' },
      { table_id: 't5', table_number: 5, dealer_id: 'd5', dealer_name: 'Ed', started_at: at(45) },
    ] }, false, now).map(row => row.label);
    expect(labels).toEqual(['Table 4 Needs A Dealer', 'Table 5 Late Push']);
  });

  // 2026-12-22: floor alerts for late pushes (10+ minutes over) and double downs.
  it('calls a push 10 or more minutes over a Late Push, ranked with an urgent call', () => {
    const slot = (over) => ({ string_slots: [
      { table_id: 't5', table_number: 5, dealer_id: 'd5', dealer_name: 'Ed', started_at: at(DEALER_PUSH_DUE_MINUTES + over) },
    ] });
    expect(floorAttentionRows(dealers, slot(9), false, now)[0]).toMatchObject({ label: 'Table 5 Dealer Push Due', rank: 1 });
    expect(floorAttentionRows(dealers, slot(10), false, now)[0]).toMatchObject({
      label: 'Table 5 Late Push', detail: 'Ed · 10 Min Late', rank: 0, alert: 'late_push',
      href: '/commander/dealer-rotation?tableId=t5&focus=push',
      inlineAction: { type: 'advance_push', label: 'Advance Push', tableNumber: 5, tableId: 't5' },
    });
  });

  it('calls two full downs without a push a Double Down, then a Triple Down', () => {
    const slot = (mins) => ({ string_slots: [
      { table_id: 't5', table_number: 5, dealer_id: 'd5', dealer_name: 'Ed', started_at: at(mins) },
    ] });
    expect(floorAttentionRows(dealers, slot(59), false, now)[0].label).toBe('Table 5 Late Push');
    expect(floorAttentionRows(dealers, slot(65), false, now)[0]).toMatchObject({
      label: 'Table 5 Double Down', detail: 'Ed · 1h 5m On Table, No Push', rank: 0, alert: 'double_down',
    });
    expect(floorAttentionRows(dealers, slot(95), false, now)[0].label).toBe('Table 5 Triple Down');
  });

  it('times every dealer on the room\'s own saved down length', () => {
    const data = (down_minutes) => ({ down_minutes, string_slots: [
      { table_id: 't5', table_number: 5, dealer_id: 'd5', dealer_name: 'Ed', started_at: at(32) },
    ] });
    expect(floorAttentionRows(dealers, data(40), false, now)).toEqual([]);
    expect(floorAttentionRows(dealers, data(30), false, now)[0].label).toBe('Table 5 Dealer Push Due');
    expect(floorAttentionRows(dealers, data(20), false, now)[0]).toMatchObject({ label: 'Table 5 Late Push', detail: 'Ed · 12 Min Late' });
    // A saved value that is not an option falls back to the default, never to zero.
    expect(floorAttentionRows(dealers, data(0), false, now)[0].label).toBe('Table 5 Dealer Push Due');
  });
});

import { feedRoutes } from '../../src/lib/commander/floorAttention';
import { canRoleAccessRoute } from '../../src/lib/commander/roleAccess';

describe('who gets the Table Tablets feed', () => {
  const tablets = floorFeeds.find(feed => feed.key === 'tablets');
  const allowed = role => feedRoutes(tablets).every(route => canRoleAccessRoute(role, route));

  it('needs Tables access as well as Table Tablets, so a dealer does not get it', () => {
    expect(feedRoutes(tablets)).toEqual(['/commander/table-tablets', '/commander/tables']);
    expect(canRoleAccessRoute('dealer', '/commander/table-tablets')).toBe(true);
    expect(allowed('dealer')).toBe(false);
  });

  it('is shown to floor staff, managers and owners', () => {
    for (const role of ['floor', 'manager', 'owner']) expect(allowed(role)).toBe(true);
  });
});
