/**
 * Public Dynamic 1200x630 OpenGraph Social Preview Card (SVG)
 * GET /api/og/freeroll-card/[id]
 *
 * Strictly #SMARTERDESIGN cobalt/navy/chrome hex palette ONLY:
 *   #0D192E, #132240, #1054AE, #BDD0E2, #F2F7FF, #EBF3FF, #445E77, #FFFFFF, #C62828
 * Only renders event data for `is_public = true` non-cancelled freerolls;
 * returns a generic branded Club Commander fallback for private/missing IDs.
 */
// Auth: PUBLIC (edge-cached OpenGraph social card SVG for public freerolls; zero PII)
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { escapeHtml } from '../../../../src/lib/commander/freerollCompliancePack';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('og/freeroll-card/[id]');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function truncateText(text, maxLen) {
  const s = String(text || '').trim();
  if (s.length <= maxLen) return s;
  return `${s.substring(0, Math.max(0, maxLen - 3))}...`;
}

function formatPrizePool(amount) {
  const n = Math.max(0, Math.round(Number(amount) || 0));
  return n > 0 ? `$${n.toLocaleString('en-US')} GTD` : 'PROMOTIONAL PRIZE POOL';
}

function formatQualRule(freeroll) {
  const qType = freeroll?.qualification_type || 'cash_hours';
  const threshold = Number(freeroll?.qualification_threshold) || 0;
  if (qType === 'open') return 'Open Entry For Active Club Members';
  if (qType === 'tournament_points') {
    return threshold > 0 ? `Qualify With ${threshold}+ Points` : 'Tournament Points Leaderboard';
  }
  if (qType === 'high_hand') return 'High Hand / Splash Qualifier';
  if (qType === 'vip_tier') return 'VIP Member Tier Qualifier';
  if (qType === 'hybrid') {
    return threshold > 0 ? `${threshold}+ Hours Or Club Points` : 'Hybrid Hours + Points Qualifier';
  }
  return threshold > 0 ? `Log ${threshold}+ Live Cash Hours` : 'Live Cash Hours Qualifier';
}

function formatScheduledLabel(iso) {
  if (!iso) return 'Schedule TBA';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Schedule TBA';
  return d.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function buildFreerollOgSvg({
  clubName = 'CLUB COMMANDER',
  eventTitle = 'Promotional Free Roll',
  prizePoolLabel = 'PROMOTIONAL PRIZE POOL',
  qualRuleLabel = 'Live Poker Room Promotional Event',
  scheduledLabel = 'Check Club Schedule',
  qualifiedLabel = 'Live Qualification Open',
  isFallback = false,
} = {}) {
  const safeClub = escapeHtml(truncateText(clubName.toUpperCase(), 48));
  const safeTitle = escapeHtml(truncateText(eventTitle, 44));
  const safePrize = escapeHtml(truncateText(prizePoolLabel, 30));
  const safeRule = escapeHtml(truncateText(qualRuleLabel, 58));
  const safeDate = escapeHtml(truncateText(scheduledLabel, 36));
  const safeQual = escapeHtml(truncateText(qualifiedLabel, 36));
  const badgeText = isFallback ? 'SMARTER.POKER' : 'LIVE PROMOTIONAL FREE ROLL';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${safeTitle}">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0D192E" />
      <stop offset="60%" stop-color="#132240" />
      <stop offset="100%" stop-color="#0D192E" />
    </linearGradient>
    <linearGradient id="accentBar" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#1054AE" />
      <stop offset="100%" stop-color="#BDD0E2" />
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bgGrad)" />
  <rect x="0" y="0" width="1200" height="10" fill="url(#accentBar)" />
  <rect x="44" y="42" width="1112" height="546" rx="20" fill="#132240" stroke="#445E77" stroke-width="2" />

  <rect x="84" y="82" width="320" height="38" rx="19" fill="#1054AE" />
  <text x="244" y="106" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="16" font-weight="800" letter-spacing="1.5" fill="#FFFFFF">${badgeText}</text>

  <text x="84" y="166" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="24" font-weight="700" letter-spacing="2" fill="#BDD0E2">${safeClub}</text>
  <text x="84" y="238" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="52" font-weight="900" fill="#FFFFFF">${safeTitle}</text>

  <rect x="84" y="274" width="540" height="96" rx="14" fill="#0D192E" stroke="#1054AE" stroke-width="3" />
  <text x="112" y="308" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="15" font-weight="700" letter-spacing="1.4" fill="#BDD0E2">LIVE PRIZE POOL</text>
  <text x="112" y="352" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="40" font-weight="900" fill="#F2F7FF">${safePrize}</text>

  <rect x="652" y="274" width="464" height="96" rx="14" fill="#0D192E" stroke="#445E77" stroke-width="2" />
  <text x="680" y="308" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="15" font-weight="700" letter-spacing="1.4" fill="#BDD0E2">QUALIFIED PLAYERS</text>
  <text x="680" y="352" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="34" font-weight="800" fill="#EBF3FF">${safeQual}</text>

  <rect x="84" y="402" width="1032" height="106" rx="14" fill="#0D192E" stroke="#445E77" stroke-width="1.5" />
  <text x="112" y="438" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="15" font-weight="700" letter-spacing="1.2" fill="#BDD0E2">QUALIFICATION RULE</text>
  <text x="112" y="478" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="26" font-weight="700" fill="#FFFFFF">${safeRule}</text>

  <text x="84" y="556" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="22" font-weight="700" fill="#BDD0E2">EVENT DATE: ${safeDate}</text>
  <text x="1116" y="556" text-anchor="end" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="20" font-weight="800" letter-spacing="1.5" fill="#1054AE">POWERED BY CLUB COMMANDER</text>
</svg>`;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'GET allowed' } });
    }

    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');

    const freerollId = req.query?.id;
    if (!freerollId || typeof freerollId !== 'string' || !UUID_RE.test(freerollId)) {
      return res.status(200).send(buildFreerollOgSvg({ isFallback: true }));
    }

    const supabase = getSupabase();
    const { data: freeroll, error: frErr } = await supabase
      .from('commander_freerolls')
      .select('id, venue_id, name, qualification_type, qualification_threshold, scheduled_date, prize_pool, progressive_pool_accrued, status, is_public')
      .eq('id', freerollId)
      .maybeSingle();

    if (frErr) {
      console.warn('[og/freeroll-card] freeroll lookup error:', frErr.message);
      return res.status(200).send(buildFreerollOgSvg({ isFallback: true }));
    }

    // Never leak private or cancelled freerolls.
    if (!freeroll || freeroll.is_public !== true || freeroll.status === 'cancelled') {
      return res.status(200).send(buildFreerollOgSvg({ isFallback: true }));
    }

    const [venueRes, countRes] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name')
        .eq('id', freeroll.venue_id)
        .maybeSingle(),
      supabase
        .from('commander_freeroll_qualifications')
        .select('id', { count: 'exact', head: true })
        .eq('freeroll_id', freerollId)
        .eq('is_qualified', true),
    ]);

    if (venueRes.error) {
      console.warn('[og/freeroll-card] venue lookup error:', venueRes.error.message);
    }
    if (countRes.error) {
      console.warn('[og/freeroll-card] qualified count error:', countRes.error.message);
    }

    const effectivePool =
      Math.max(0, Number(freeroll.prize_pool) || 0) +
      Math.max(0, Number(freeroll.progressive_pool_accrued) || 0);
    const qualifiedCount = Math.max(0, Number(countRes.count) || 0);

    const svg = buildFreerollOgSvg({
      clubName: venueRes.data?.name || 'Club Commander Poker Room',
      eventTitle: freeroll.name || 'Promotional Free Roll',
      prizePoolLabel: formatPrizePool(effectivePool),
      qualRuleLabel: formatQualRule(freeroll),
      scheduledLabel: formatScheduledLabel(freeroll.scheduled_date),
      qualifiedLabel: `${qualifiedCount} Qualified`,
      isFallback: false,
    });

    return res.status(200).send(svg);
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[og/freeroll-card] error:', err);
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
      return res.status(200).send(buildFreerollOgSvg({ isFallback: true }));
    }
  }
}
