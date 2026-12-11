/**
 * Security lane X1 (2026-12-11): this app prefers its own named Supabase
 * secret key (SUPABASE_SECRET_KEY, sb_secret_) over the shared legacy
 * service_role key, so the owner can mint one key per app and later revoke
 * the shared one.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import secretKeyModule from '../../src/lib/supabaseSecretKey.cjs';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';

const { resolveSupabaseSecretKey, installSupabaseSecretKey } = secretKeyModule;
const SECRET = 'sb_secret_fixture_synthetic_example_0000';
const LEGACY = 'eyJunit.legacy.jwt';
const quiet = { error() {} };
const saved = { s: process.env.SUPABASE_SECRET_KEY, l: process.env.SUPABASE_SERVICE_ROLE_KEY };
afterEach(() => {
  if (saved.s === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = saved.s;
  if (saved.l === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = saved.l;
});

describe('per-app Supabase secret key', () => {
  it('prefers the app key and installs it under the legacy name', () => {
    const env = { SUPABASE_SECRET_KEY: SECRET, SUPABASE_SERVICE_ROLE_KEY: LEGACY };
    expect(installSupabaseSecretKey(env, quiet)).toBe('secret');
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe(SECRET);
  });

  it('falls back to the legacy key, and refuses a publishable or malformed app key', () => {
    expect(resolveSupabaseSecretKey({ SUPABASE_SERVICE_ROLE_KEY: LEGACY })).toEqual({ key: LEGACY, source: 'legacy' });
    for (const bad of ['sb_publishable_fixture_synthetic_example', 'nope']) {
      const env = { SUPABASE_SECRET_KEY: bad, SUPABASE_SERVICE_ROLE_KEY: LEGACY };
      expect(installSupabaseSecretKey(env, quiet)).toBe('legacy');
      expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe(LEGACY);
    }
  });

  it('requireServiceRoleKey reads the app key at call time', () => {
    process.env.SUPABASE_SECRET_KEY = SECRET;
    process.env.SUPABASE_SERVICE_ROLE_KEY = LEGACY;
    expect(requireServiceRoleKey('test')).toBe(SECRET);
    delete process.env.SUPABASE_SECRET_KEY;
    expect(requireServiceRoleKey('test')).toBe(LEGACY);
  });

  it('is installed at build (next.config.js) and at server start (instrumentation.js)', () => {
    const root = resolve(__dirname, '../..');
    expect(readFileSync(resolve(root, 'next.config.js'), 'utf8').slice(0, 600))
      .toContain("require('./src/lib/supabaseSecretKey.cjs').installSupabaseSecretKey(process.env)");
    expect(readFileSync(resolve(root, 'instrumentation.js'), 'utf8'))
      .toContain("require('./src/lib/supabaseSecretKey.cjs').installSupabaseSecretKey(process.env)");
  });
});
