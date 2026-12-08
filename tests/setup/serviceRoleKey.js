/**
 * Unit tests name a service-role key (2026-12-08).
 *
 * Every API route now builds its database client with requireServiceRoleKey,
 * which throws when SUPABASE_SERVICE_ROLE_KEY is missing instead of falling
 * back to the public anon key. Handler tests mock the client itself, so the
 * value is never sent anywhere; it only has to exist. A test that needs the
 * key to be ABSENT deletes it for itself (serviceRoleKeyRequired.test.js,
 * w2c-no-anon-fallback.law.test.js).
 */
if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'unit-test-service-role-key';
}
