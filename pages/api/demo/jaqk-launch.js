/**
 * POST /api/commander/demo/jaqk-launch
 *
 * 1-click sample launcher for Club JAQK (`venue_id = 1996`, `demo@clubjaqk.com`).
 *  1. Ensures the dedicated `demo@clubjaqk.com` account, manager staff row, and
 *     PIN `1234` hash exist (`ensureClubJaqkDemoAccount`).
 *  2. Pulses the 24/7 floor heartbeat (`runClubJaqk24x7FloorHeartbeat`).
 *  3. Signs in via an isolated non-persisting Supabase client (recovering once
 *     via `updateUserById` if the password ever drifted).
 *  4. Mints the HttpOnly `commander_admin_session` PIN cookie (best-effort).
 *  5. Returns `{ ok: true, access_token, refresh_token, user, floor }` so the
 *     browser can call `supabase.auth.setSession` + `completeCommanderLogin()`.
 */
// Auth: PUBLIC - rate-limited 1-click sandbox launcher strictly scoped to demo@clubjaqk.com (venue 1996)
import { createClient } from '../../../src/lib/supabaseServerClient';
import { resolveAnonKey } from '../../../src/lib/supabaseKeys';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { trustedClientAddress } from '../../../src/lib/trustedClientAddress';
import { createPinSession, buildSessionCookie } from '../../../src/lib/auth/pinSession.js';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  JAQK_DEMO_EMAIL,
  JAQK_DEMO_PASSWORD,
  JAQK_DEMO_DISPLAY_NAME,
  JAQK_OUTREACH_TOKEN_RE,
  JAQK_OWNER_ALERT_USER_ID,
  resolveJaqkDemoSurfaceKey,
  mergeExploredDemoSurfaces,
  ensureClubJaqkDemoAccount,
  runClubJaqk24x7FloorHeartbeat,
} from '../../../src/lib/commander/clubJaqkDemo24x7';

const DEFAULT_SUPABASE_URL = 'https://kuklfnapbkmacvwxktbh.supabase.co';

let _adminSupabase = null;
function getAdminSupabase() {
  if (!_adminSupabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || DEFAULT_SUPABASE_URL;
    const key = requireServiceRoleKey('demo/jaqk-launch');
    _adminSupabase = createClient(url, key);
  }
  return _adminSupabase;
}

function buildIsolatedAuthClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const anonKey = resolveAnonKey(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY).key;
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.auth)) return;

    const ip = trustedClientAddress(req);
    const rl = checkMemoryRateLimit(`jaqk-launch:${ip}`, 20, 60000);
    if (!rl.allowed) {
      return res.status(429).json({ error: 'Too Many Sample Launch Requests. Please Try Again Shortly.' });
    }

    const adminSupabase = getAdminSupabase();
    const ensured = await ensureClubJaqkDemoAccount(adminSupabase);
    const floor = await runClubJaqk24x7FloorHeartbeat(adminSupabase);

    const rawSurface = typeof req.body?.surface === 'string' ? req.body.surface.trim() : '/commander/dashboard';
    const outreachToken = typeof req.body?.outreachToken === 'string' ? req.body.outreachToken.trim() : '';
    let prospectPrefill = null;

    if (JAQK_OUTREACH_TOKEN_RE.test(outreachToken)) {
      try {
        const { data: row, error: outreachErr } = await adminSupabase
          .from('growth_auto_outreach_queue')
          .select(
            'id, tracking_token, organization_name, city, state, venue_id, vertical, captured_lead_id, demo_launched_at, demo_surfaces_explored, metadata',
          )
          .eq('tracking_token', outreachToken)
          .maybeSingle();

        if (outreachErr) {
          console.warn('[demo/jaqk-launch] outreach lookup warning:', outreachErr.message || outreachErr);
        } else if (row) {
          const nowIso = new Date().toISOString();
          const isFirstLaunch = !row.demo_launched_at;
          const initialSurfaceKey = resolveJaqkDemoSurfaceKey(rawSurface, 'dashboard');
          const nextSurfaces = mergeExploredDemoSurfaces(row.demo_surfaces_explored, initialSurfaceKey, 12);

          const { error: updateOutreachErr } = await adminSupabase
            .from('growth_auto_outreach_queue')
            .update({
              demo_launched_at: row.demo_launched_at || nowIso,
              demo_surfaces_explored: nextSurfaces,
              updated_at: nowIso,
            })
            .eq('id', row.id);

          if (updateOutreachErr) {
            console.warn('[demo/jaqk-launch] outreach telemetry update warning:', updateOutreachErr.message || updateOutreachErr);
          }

          if (row.captured_lead_id) {
            const { data: leadRow, error: leadReadErr } = await adminSupabase
              .from('growth_captured_leads')
              .select('id, triage_status, tool_config')
              .eq('id', row.captured_lead_id)
              .maybeSingle();

            if (leadReadErr) {
              console.warn('[demo/jaqk-launch] captured lead lookup warning:', leadReadErr.message || leadReadErr);
            } else if (
              leadRow
              && (!leadRow.triage_status || leadRow.triage_status === 'new' || leadRow.triage_status === 'contacted')
            ) {
              const prevTc =
                leadRow.tool_config && typeof leadRow.tool_config === 'object' && !Array.isArray(leadRow.tool_config)
                  ? leadRow.tool_config
                  : {};
              const { error: leadUpdateErr } = await adminSupabase
                .from('growth_captured_leads')
                .update({
                  triage_status: 'vip_starred',
                  tool_config: {
                    ...prevTc,
                    triageStatus: 'vip_starred',
                    jaqkDemoLaunchedAt: prevTc.jaqkDemoLaunchedAt || nowIso,
                  },
                  updated_at: nowIso,
                })
                .eq('id', leadRow.id);

              if (leadUpdateErr) {
                console.warn('[demo/jaqk-launch] captured lead vip_starred update warning:', leadUpdateErr.message || leadUpdateErr);
              }
            }
          }

          if (isFirstLaunch) {
            const orgTitle = row.organization_name || 'Poker Room Prospect';
            const locationLabel = [row.city, row.state].filter(Boolean).join(', ');
            const alertUrl = '/admin/growth-leads?tab=auto_outreach';
            const { error: notifErr } = await adminSupabase
              .from('notifications')
              .insert({
                user_id: JAQK_OWNER_ALERT_USER_ID,
                type: 'admin_alert',
                title: `Club JAQK Live Demo Launched: ${orgTitle}`,
                message: `${orgTitle}${locationLabel ? ` (${locationLabel})` : ''} opened the 24/7 Club JAQK live sample floor on ${initialSurfaceKey}.`,
                action_url: alertUrl,
                link: alertUrl,
                read: false,
                is_read: false,
                data: {
                  kind: 'jaqk_demo_launched',
                  url: alertUrl,
                  outreachId: row.id,
                  trackingToken: row.tracking_token,
                  organizationName: row.organization_name || null,
                  initialSurface: initialSurfaceKey,
                },
              });

            if (notifErr) {
              console.warn('[demo/jaqk-launch] owner notification insert warning:', notifErr.message || notifErr);
            }
          }

          const meta = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? row.metadata : {};
          prospectPrefill = {
            outreachToken: row.tracking_token,
            organizationName: row.organization_name || null,
            city: row.city || null,
            state: row.state || null,
            venueId: row.venue_id || null,
            venueSlug: meta.venueSlug || null,
            pokerTables: meta.pokerTables || null,
            vertical: row.vertical || 'poker_clubs',
          };
        }
      } catch (telemetryErr) {
        console.warn('[demo/jaqk-launch] outreach telemetry error:', telemetryErr?.message || telemetryErr);
      }
    }

    const authClient = buildIsolatedAuthClient();
    let signInRes = await authClient.auth.signInWithPassword({
      email: JAQK_DEMO_EMAIL,
      password: JAQK_DEMO_PASSWORD,
    });

    // Self-heal once if the sample account password ever drifted in GoTrue
    if ((signInRes.error || !signInRes.data?.session) && ensured?.user?.id && adminSupabase.auth?.admin?.updateUserById) {
      const { error: resetErr } = await adminSupabase.auth.admin.updateUserById(ensured.user.id, {
        password: JAQK_DEMO_PASSWORD,
        email_confirm: true,
        user_metadata: {
          full_name: JAQK_DEMO_DISPLAY_NAME,
          is_demo_sandbox: true,
          commander_two_factor_prompt_declined: ensured.user.id,
        },
      });
      if (resetErr) {
        console.warn('[demo/jaqk-launch] password self-heal warning:', resetErr.message || resetErr);
      } else {
        signInRes = await authClient.auth.signInWithPassword({
          email: JAQK_DEMO_EMAIL,
          password: JAQK_DEMO_PASSWORD,
        });
      }
    }

    const session = signInRes.data?.session;
    const sessionUser = signInRes.data?.user || session?.user;
    if (signInRes.error || !session?.access_token || !sessionUser?.id) {
      console.warn('[demo/jaqk-launch] signInWithPassword failed:', signInRes.error?.message || 'no session');
      return res.status(503).json({ error: 'Sample Floor Sign-In Is Temporarily Unavailable. Please Try Again.' });
    }

    // Best-effort admin PIN session cookie so PIN-gated surfaces open seamlessly
    try {
      const cookieVal = await createPinSession(sessionUser.id);
      res.setHeader('Set-Cookie', buildSessionCookie(cookieVal));
    } catch {
      /* PIN secret optional in local/test builds */
    }

    return res.status(200).json({
      ok: true,
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      user: {
        id: sessionUser.id,
        email: sessionUser.email || JAQK_DEMO_EMAIL,
        user_metadata: sessionUser.user_metadata || {
          full_name: JAQK_DEMO_DISPLAY_NAME,
          is_demo_sandbox: true,
        },
      },
      floor,
      prospectPrefill,
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch {
      /* ignore reporting error */
    }
    console.warn('[demo/jaqk-launch] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ error: 'Internal Server Error' });
    }
  }
}
