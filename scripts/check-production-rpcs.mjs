import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolveSupabaseSecretKey } from '../src/lib/supabaseSecretKey.cjs';

const manifest = JSON.parse(readFileSync(new URL('./ci/commander-schema-manifest.json', import.meta.url), 'utf8'));

export async function checkProductionRpcs(env, request = fetch) {
  if (env.VERCEL_ENV === 'preview' || env.VERCEL_ENV === 'development') return;
  if (env.VERCEL_ENV !== 'production') throw new Error('Missing Or Unknown Vercel Build Environment');
  const { key } = resolveSupabaseSecretKey(env);
  const origin = 'https://' + manifest.projectRef + '.supabase.co';
  if (!key || new URL(env.NEXT_PUBLIC_SUPABASE_URL).origin !== origin) {
    throw new Error('Commander Production Database Configuration Is Missing Or Mismatched');
  }
  const contracts = Object.fromEntries(Object.entries(manifest.rpcs)
    .filter(([name, rpc]) => /^(fn_)?commander_/.test(name) || rpc.sourceMigration)
    .map(([name, rpc]) => [name, rpc.params]));
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (!key.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + key;
  const response = await request(origin + '/rest/v1/rpc/commander_release_rpc_ready', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers, body: JSON.stringify({ contracts }),
  });
  if (!response.ok || await response.json() !== true) {
    throw new Error('Production RPC Check Failed. Verify Installed Migrations And Service Grants Before Redeploying.');
  }
  console.log('[production-rpcs] Verified ' + Object.keys(contracts).length + ' Commander RPC signatures');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await checkProductionRpcs(process.env);
}
