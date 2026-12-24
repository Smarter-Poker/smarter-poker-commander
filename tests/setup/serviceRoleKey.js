/**
 * Unit tests name a service-role key (2026-12-08).
 *
 * Every API route now builds its database client with requireServiceRoleKey,
 * which throws when SUPABASE_SERVICE_ROLE_KEY is missing instead of falling
 * back to the public anon key. Handler tests mock the client itself, so the
 * value is a fixture; it only has to exist. External transport is refused so
 * a separately constructed SDK client cannot export test data. A test needing the
 * key to be ABSENT deletes it for itself (serviceRoleKeyRequired.test.js,
 * w2c-no-anon-fallback.law.test.js).
 */
import './noExternalNetwork.cjs';

process.env.SUPABASE_SERVICE_ROLE_KEY = 'unit-test-service-role-key';
process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1';
