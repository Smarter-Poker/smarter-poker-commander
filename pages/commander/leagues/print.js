/**
 * Printable League Poster And Standings Sheet (2026-12-13, leagues phase 2)
 * /commander/leagues/print?league_id=<id>[&sheet=standings]
 *
 * 8.5 x 11 bulletin-board poster: official rules, points table, payout
 * ladder, championship details and a QR code to the live player page; or a
 * standings sheet with the cut line marked. Opened from the Season Console
 * in its own tab and printed from there.
 */
import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import QRCode from 'qrcode';
import SEOHead from '../../../src/components/seo/SEOHead';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../src/lib/commander/apiShape';
import {
  parseLeagueConfig, buildLeagueRulesSummary, FORMULA_TYPES, FUNDING_SOURCES,
} from '../../../src/lib/commander/leagueConfig';

const PLAYER_PAGE = 'https://smarter.poker/hub/commander/leagues';

const PRINT_CSS = `        @page { size: letter; margin: 0.5in; }
        @media print { .no-print { display: none !important; } body { background: #fff; } }
        .league-print { font-family: Inter, Arial, sans-serif; max-width: 7.5in; margin: 0 auto; padding: 0.25in; }
        .league-print h1 { font-size: 28pt; font-weight: 800; margin: 0; }
        .league-print h2 { font-size: 13pt; font-weight: 700; margin: 14pt 0 6pt; border-bottom: 2px solid #000; }
        .league-print table { width: 100%; border-collapse: collapse; font-size: 11pt; }
        .league-print td, .league-print th { border: 1px solid #999; padding: 3pt 6pt; text-align: left; }
        .league-print .cut td { border-bottom: 3px solid #000; }
      
`;

export default function LeaguePrintPage() {
  const router = useRouter();
  const { league_id: leagueId, sheet } = router.query;
  const [board, setBoard] = useState(null);
  const [qr, setQr] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!router.isReady || !leagueId) return;
    let alive = true;
    (async () => {
      try {
        const res = await commanderFetch(`/api/commander/leagues/${encodeURIComponent(leagueId)}/standings?limit=1000`);
        const json = await readJson(res);
        if (apiFailed(res, json)) { if (alive) setError('Could Not Load This League'); return; }
        if (alive) setBoard(apiData(json));
        const url = await QRCode.toDataURL(`${PLAYER_PAGE}/${leagueId}`, { margin: 1, width: 240 });
        if (alive) setQr(url);
      } catch {
        if (alive) setError('Could Not Load This League');
      }
    })();
    return () => { alive = false; };
  }, [router.isReady, leagueId]);

  if (error) return <main className="p-8 text-black bg-white min-h-screen">{error}</main>;
  if (!board) return <main className="p-8 text-black bg-white min-h-screen">Loading...</main>;

  const league = board.league || {};
  const cfg = parseLeagueConfig(league.scoring_system);
  const formula = FORMULA_TYPES.find(f => f.value === cfg.formula_type)?.label || 'Placement Points';
  const places = Object.entries(cfg.points_by_place || {}).sort((a, b) => Number(a[0]) - Number(b[0])).slice(0, 12);
  const cutRank = board.summary?.cut_line_rank;
  const standingsSheet = sheet === 'standings';

  return (
    <main className="league-print bg-white text-black min-h-screen">
      <SEOHead title={`${league.name || 'League'} ${standingsSheet ? 'Standings' : 'Rules'}`} />
      <InlineStyle css={PRINT_CSS} />
      <div className="no-print mb-4 flex gap-2">
        <SatinButton variant="primary" onClick={() => window.print()}>Print</SatinButton>
        <SatinButton onClick={() => window.close()}>Close</SatinButton>
      </div>

      <header className="flex items-start justify-between gap-4">
        <div>
          <h1>{league.name}</h1>
          <p style={{ fontSize: '13pt' }}>{league.season ? `${league.season} · ` : ''}{league.season_start ? String(league.season_start).slice(0, 10) : ''}{league.season_end ? ` To ${String(league.season_end).slice(0, 10)}` : ''}</p>
          <p style={{ fontSize: '11pt' }}>{cfg.game_variant} · {cfg.planned_events} Events · {formula}</p>
        </div>
        {qr && (
          <figure style={{ textAlign: 'center', margin: 0 }}>
            <img src={qr} alt="QR Code To Live Standings" width={120} height={120} />
            <figcaption style={{ fontSize: '9pt' }}>Live Standings</figcaption>
          </figure>
        )}
      </header>

      {standingsSheet ? (
        <>
          <h2>Standings After {board.summary?.total_events || 0} Events</h2>
          <table>
            <thead><tr><th>#</th><th>Player</th><th>Pts</th><th>Events</th><th>Wins</th><th>ITM</th>{cfg.championship_enabled && <th>Status</th>}</tr></thead>
            <tbody>
              {(board.standings || []).slice(0, 60).map(s => (
                <tr key={s.player_key} className={cutRank && s.rank === cutRank ? 'cut' : ''}>
                  <td>{s.rank}</td><td>{s.player_name}</td><td>{s.points}</td><td>{s.events_played}</td><td>{s.wins}</td><td>{s.cashes}</td>
                  {cfg.championship_enabled && <td>{s.clinched ? 'Clinched' : s.qualified ? 'In' : s.points_from_cut ? `${s.points_from_cut} Back` : ''}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          {cutRank ? <p style={{ fontSize: '10pt', marginTop: '6pt' }}>Heavy Line Marks The Championship Cut (Top {cutRank}).</p> : null}
        </>
      ) : (
        <>
          <h2>Official League Rules</h2>
          <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: '11pt', margin: 0 }}>{buildLeagueRulesSummary(league)}</pre>
          {cfg.deal_chop_rule !== 'official_order' && <p style={{ fontSize: '11pt' }}>Deals: {cfg.deal_chop_rule === 'split_equal' ? 'Chopping Players Split The Remaining Finish Points Equally' : 'The Chip Leader Takes 1st Place Points, The Rest Split The Remainder'}.</p>}
          {cfg.enrollment_mode !== 'auto' && <p style={{ fontSize: '11pt' }}>Only {cfg.enrollment_mode === 'paid_only' ? 'Paid' : 'Registered'} League Members Earn Points{cfg.season_dues > 0 ? ` (Season Dues $${cfg.season_dues})` : ''}.</p>}

          {places.length > 0 && cfg.formula_type !== 'field_linear' && cfg.formula_type !== 'logarithmic_gpi' && (
            <>
              <h2>Points Table</h2>
              <table><tbody>
                <tr>{places.map(([p]) => <th key={p}>{p}</th>)}</tr>
                <tr>{places.map(([p, v]) => <td key={p}>{v}</td>)}</tr>
              </tbody></table>
            </>
          )}

          {Array.isArray(cfg.payout_structure) && cfg.payout_structure.length > 0 && (
            <>
              <h2>Season Payouts ({FUNDING_SOURCES.find(f => f.value === cfg.funding_source)?.label || 'Season Pool'})</h2>
              <table><tbody>
                {cfg.payout_structure.map(p => (
                  <tr key={p.place}><td>{p.label || `Place ${p.place}`}</td><td>{p.pct}%</td><td>{board.summary?.prize_pool ? `$${Math.floor(board.summary.prize_pool * p.pct / 100).toLocaleString()}` : ''}</td></tr>
                ))}
              </tbody></table>
            </>
          )}
          <p style={{ fontSize: '10pt', marginTop: '14pt' }}>Scan The QR Code For Live Standings, Your Points Breakdown And The Championship Cut Line.</p>
        </>
      )}
    </main>
  );
}
