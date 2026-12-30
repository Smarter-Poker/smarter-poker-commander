import { it, expect, vi } from 'vitest';
import { checkProductionRpcs } from '../../scripts/check-production-rpcs.mjs';
import vercel from '../../vercel.json';

const env = {
  VERCEL_ENV: 'production',
  NEXT_PUBLIC_SUPABASE_URL: 'https://kuklfnapbkmacvwxktbh.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture',
};

it('checks both member dependencies in the production build without calling a write RPC', async () => {
  expect(vercel.buildCommand).toMatch(/^node scripts\/check-production-rpcs.mjs && .*next build/);
  const request = vi.fn(async () => Response.json(true));
  await checkProductionRpcs(env, request);
  expect(request).toHaveBeenCalledOnce();
  const [url, options] = request.mock.calls[0];
  expect(url).toBe(env.NEXT_PUBLIC_SUPABASE_URL + '/rest/v1/rpc/commander_release_rpc_ready');
  const { contracts } = JSON.parse(options.body);
  expect(contracts.organizer_invite_setup).toEqual(['p_id', 'p_user']);
  expect(contracts.organizer_invite_begin).toEqual(['p_id', 'p_user']);
  expect(contracts.organizer_invite_finish).toEqual(['p_id', 'p_user', 'p_venue']);
  expect(contracts.commander_record_member_visit).toEqual(['p_venue_id', 'p_member_id', 'p_visited_at', 'p_self_checkin']);
  expect(contracts.commander_member_cashier_history).toEqual(['p_venue', 'p_member', 'p_limit']);
});

it('blocks production on absent, malformed, denied or unreachable database proof', async () => {
  for (const result of [Response.json(false), Response.json({}), Response.json(true, { status: 403 }), new Response('')]) {
    await expect(checkProductionRpcs(env, async () => result)).rejects.toThrow();
  }
  await expect(checkProductionRpcs(env, async () => { throw new Error('Offline'); })).rejects.toThrow();
  const request = vi.fn();
  await expect(checkProductionRpcs({ ...env, SUPABASE_SERVICE_ROLE_KEY: '' }, request)).rejects.toThrow();
  await expect(checkProductionRpcs({ ...env, NEXT_PUBLIC_SUPABASE_URL: 'https://example.org' }, request)).rejects.toThrow();
  await expect(checkProductionRpcs({}, request)).rejects.toThrow();
  await checkProductionRpcs({ VERCEL_ENV: 'preview' }, request);
  expect(request).not.toHaveBeenCalled();
});
