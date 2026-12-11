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
    expect(labels).toEqual(['Table 4 Needs A Dealer', 'Table 5 Dealer Push Due']);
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
