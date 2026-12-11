/**
 * Runs once per server instance before the first request (Next.js).
 * This app's own named Supabase secret key (SUPABASE_SECRET_KEY), when set,
 * replaces the shared legacy service key for every reader, including the
 * vendored commander-shared code (src/lib/supabaseSecretKey.cjs).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    require('./src/lib/supabaseSecretKey.cjs').installSupabaseSecretKey(process.env);
  }
}
