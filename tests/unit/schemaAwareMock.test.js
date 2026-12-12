/**
 * Schema-Aware Supabase Mock Harness Tests (2026-12-02)
 *
 * Proves that runtime/dynamic phantom-column queries and writes immediately fail
 * with PostgreSQL 42703 inside Vitest, while valid live-manifest queries pass.
 */
import { describe, it, expect } from 'vitest';
import { createSchemaAwareSupabaseMock } from '../helpers/schemaAwareSupabaseMock.js';

describe('Schema-aware Vitest Supabase mock harness', () => {
  it('allows valid live-manifest select, filter, order, and write queries', async () => {
    const sb = createSchemaAwareSupabaseMock({
      fixtures: {
        poker_venues: [{ id: 1996, name: 'Test Room', hours: '24/7' }],
      },
    });

    const { data, error } = await sb
      .from('poker_venues')
      .select('id, name, hours, hours_weekday, hours_weekend')
      .eq('id', 1996)
      .order('name', { ascending: true })
      .maybeSingle();

    expect(error).toBeNull();
    expect(data.name).toBe('Test Room');

    const upd = await sb
      .from('poker_venues')
      .update({ hours: '10am - 2am' })
      .eq('id', 1996);
    expect(upd.error).toBeNull();
  });

  it('throws PostgreSQL 42703 on dynamic phantom columns in .select()', () => {
    const sb = createSchemaAwareSupabaseMock();
    const dynamicCols = ['id', 'open_time', 'close_time'].join(', ');
    expect(() => sb.from('poker_venues').select(dynamicCols)).toThrow(/42703|does not exist/);
  });

  it('throws PostgreSQL 42703 on phantom columns in dynamic write spreads', () => {
    const sb = createSchemaAwareSupabaseMock();
    const dynamicPatch = { status: 'paid', ...{ paid_at: new Date().toISOString() } };
    expect(() => sb.from('commander_high_hands').update(dynamicPatch)).toThrow(/commander_high_hands\.paid_at does not exist/);
  });

  it('throws PostgreSQL 42703 on phantom columns in .eq() / .order() / .or()', () => {
    const sb = createSchemaAwareSupabaseMock();
    expect(() => sb.from('commander_members').select('id').eq('nonexistent_phantom_col', 'u1')).toThrow(/commander_members\.nonexistent_phantom_col does not exist/);
    expect(() => sb.from('commander_waitlist').select('id').order('updated_at')).toThrow(/commander_waitlist\.updated_at does not exist/);
    expect(() => sb.from('commander_members').select('id').or('nonexistent_phantom_col.eq.u1')).toThrow(/commander_members\.nonexistent_phantom_col does not exist/);
  });

  it('supports return-error mode for handlers testing 500 error branches', async () => {
    const sb = createSchemaAwareSupabaseMock({ onViolation: 'return-error' });
    const { data, error } = await sb.from('poker_venues').select('id, operating_hours').eq('id', 1).maybeSingle();
    expect(data).toBeNull();
    expect(error.code).toBe('42703');
    expect(error.message).toContain('poker_venues.operating_hours');
  });

  it('validates embedded relation projections against the live manifest', () => {
    const sb = createSchemaAwareSupabaseMock();
    expect(() =>
      sb.from('commander_tables').select('id, commander_games(id, game_type, stakes)')
    ).not.toThrow();
    expect(() =>
      sb.from('commander_tables').select('id, commander_tournaments(id, game_type)')
    ).toThrow(/commander_tournaments\.game_type does not exist/);
  });

  it('rejects unknown tables when strictUnknownTable is enabled', () => {
    const sb = createSchemaAwareSupabaseMock();
    expect(() => sb.from('commander_nonexistent_phantom_table')).toThrow(/does not exist/);
  });
});
