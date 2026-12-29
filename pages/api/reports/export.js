/**
 * Reports Export API
 * GET /api/commander/reports/export?venue_id=X&date=YYYY-MM-DD&format=csv|json
 * Export daily operational & cashier report as formula-safe CSV or JSON.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { csvSafeCell as escapeCsvCell } from '../../../src/lib/commander/csvSafe';
import { isCompAwardReversal } from '../../../src/lib/commander/compVoids';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyExportPermission, logExportAudit } from '../../../src/lib/commander/exportPermissions';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/export');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const { date, format = 'csv' } = req.query;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyExportPermission(res, staff, 'daily_summary', 'Daily Report Export')) return;

    const venueId = req.query.venue_id || staff.venue_id;
    if (!venueId || !date) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Venue ID And Date Are Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Report Export')) return;

    if (!isDateKey(String(date))) {
      return res.status(400).json({
        success: false,
        error: { code: 'BAD_DATE', message: 'Date Must Be YYYY-MM-DD' },
      });
    }

    const sb = getSupabase();
    const { data: venue, error: venueErr } = await sb
      .from('poker_venues')
      .select('id, name, timezone, state')
      .eq('id', venueId)
      .maybeSingle();

    if (venueErr) throw venueErr;
    if (!venue) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Venue Not Found' },
      });
    }

    const { timeZone: tz, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const day = businessDayRange(String(date), tz, rolloverHour);
    if (!day) {
      return res.status(400).json({
        success: false,
        error: { code: 'BAD_DATE', message: 'Date Must Be YYYY-MM-DD' },
      });
    }
    const startOfDay = day.start;
    const endOfDay = day.end;

    const [gamesRead, tableSessionsRead, compsRead, cashRead] = await Promise.all([
      readAllPages(
        () => sb
          .from('commander_games')
          .select(`
            id, game_type, stakes, status, current_players, max_players,
            started_at, closed_at,
            commander_tables:table_id (id, table_number)
          `)
          .eq('venue_id', venueId)
          .gte('started_at', startOfDay)
          .lt('started_at', endOfDay),
        { maxRows: 50000 }
      ),
      // Real integer venue_id table (replaces legacy commander_sessions UUID mismatch)
      readAllPages(
        () => sb
          .from('commander_table_sessions')
          .select('id, member_id, player_name, table_number, started_at, ended_at')
          .eq('venue_id', venueId)
          .gte('started_at', startOfDay)
          .lt('started_at', endOfDay),
        { maxRows: 50000 }
      ),
      readAllPages(
        () => sb
          .from('commander_member_comp_log')
          .select('id, amount, type')
          .eq('venue_id', venueId)
          .gte('created_at', startOfDay)
          .lt('created_at', endOfDay),
        { maxRows: 50000 }
      ),
      readAllPages(
        () => sb
          .from('commander_cash_transactions')
          .select('id, type, amount, payment_method, voided_at')
          .eq('venue_id', venueId)
          .gte('created_at', startOfDay)
          .lt('created_at', endOfDay),
        { maxRows: 50000 }
      ),
    ]);

    const games = gamesRead.rows || [];
    const sessions = tableSessionsRead.rows || [];
    const comps = compsRead.rows || [];
    const cashTxns = cashRead.rows || [];

    const totalGames = games.length;
    const playerKeys = new Set();
    sessions.forEach((s) => {
      if (s.member_id) playerKeys.add(`m:${s.member_id}`);
      else if (s.player_name) playerKeys.add(`n:${String(s.player_name).toLowerCase()}`);
      else playerKeys.add(`s:${s.id}`);
    });
    const uniquePlayers = playerKeys.size;

    const totalHours = games.reduce((sum, g) => {
      if (!g.started_at) return sum;
      const startMs = Math.max(new Date(g.started_at).getTime(), new Date(startOfDay).getTime());
      const endMs = g.closed_at
        ? Math.min(new Date(g.closed_at).getTime(), new Date(endOfDay).getTime())
        : Math.min(Date.now(), new Date(endOfDay).getTime());
      const hours = (endMs - startMs) / 3600000;
      return sum + (Number.isFinite(hours) && hours > 0 ? hours : 0);
    }, 0);

    const compsIssued = comps
      .filter((c) => c.type === 'award' || c.type === 'auto_hourly' || !c.type)
      .reduce((sum, c) => sum + Math.abs(parseFloat(c.amount) || 0), 0);
    const compsVoided = comps
      .filter((c) => isCompAwardReversal(c))
      .reduce((sum, c) => sum + Math.abs(parseFloat(c.amount) || 0), 0);
    const totalComps = roundMoney(Math.max(0, compsIssued - compsVoided));

    const activeCash = cashTxns.filter((t) => !t.voided_at && t.type !== 'void');
    const timeRevenue = roundMoney(
      activeCash.filter((t) => t.type === 'time_purchase').reduce((s, t) => s + (parseFloat(t.amount) || 0), 0)
    );
    const membershipRevenue = roundMoney(
      activeCash.filter((t) => t.type === 'membership').reduce((s, t) => s + (parseFloat(t.amount) || 0), 0)
    );

    await logExportAudit(sb, {
      venueId,
      staff,
      exportType: 'daily_summary',
      format: format === 'csv' ? 'csv' : 'json',
      dateFrom: String(date),
      dateTo: String(date),
      rowCount: games.length + sessions.length + cashTxns.length,
      action: 'export_daily_report',
      targetType: 'daily_report',
      targetId: String(date),
      req,
    });

    if (format === 'csv') {
      const csvRows = [
        ['Daily Report', venue.name, date],
        [],
        ['Summary'],
        ['Metric', 'Value'],
        ['Total Games', totalGames],
        ['Unique Players', uniquePlayers],
        ['Table Hours', totalHours.toFixed(1)],
        ['Time Sales', `$${timeRevenue.toFixed(2)}`],
        ['Membership Sales', `$${membershipRevenue.toFixed(2)}`],
        ['Comps Issued', `$${totalComps.toFixed(2)}`],
        [],
        ['Games Detail'],
        ['Game Type', 'Stakes', 'Table', 'Status', 'Players', 'Started', 'Duration (Hours)'],
      ];

      games.forEach((g) => {
        const duration = g.closed_at && g.started_at
          ? Math.max(0, (new Date(g.closed_at).getTime() - new Date(g.started_at).getTime()) / 3600000).toFixed(1)
          : 'Running';
        csvRows.push([
          g.game_type?.toUpperCase() || 'NLHE',
          g.stakes || 'N/A',
          g.commander_tables?.table_number || 'N/A',
          g.status,
          `${g.current_players || 0}/${g.max_players || 9}`,
          g.started_at ? new Date(g.started_at).toLocaleTimeString('en-US', { timeZone: tz }) : '',
          duration,
        ]);
      });

      const csvContent = `\uFEFF${csvRows.map((row) => row.map(escapeCsvCell).join(',')).join('\n')}`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename=report-${date}.csv`);
      return res.status(200).send(csvContent);
    }

    return res.status(200).json({
      success: true,
      data: {
        venue: venue.name,
        date,
        timezone: tz,
        summary: {
          totalGames,
          uniquePlayers,
          totalHours: totalHours.toFixed(1),
          timeRevenue: timeRevenue.toFixed(2),
          membershipRevenue: membershipRevenue.toFixed(2),
          totalComps: totalComps.toFixed(2),
        },
        games,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/export:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Export Report' },
      });
    }
  }
}
