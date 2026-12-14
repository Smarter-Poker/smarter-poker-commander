/**
 * Live Tournament Director League Context Strip
 *
 * Surfaces real-time Poker League context directly inside live TD workflows:
 *  - register: Active League badge, live Early-Bird Bonus countdown, Season Dues
 *              notice, buy-in withholding rule, and quick link to League Roster.
 *  - payouts:  Projected League Points Preview (1st through 9th) plus Equal-Split
 *              and Chip-Leader Final-Table Deal / Chop points comparison.
 *  - players:  "Counts Toward [League Name]" badge + projected finish points ladder.
 *  - results:  "Counts Toward [League Name]" / "Auto-Scored Into [League Name]"
 *              confirmation banner + projected/awarded points per finishing place.
 */
import { useState, useEffect, useMemo } from 'react';
import { Trophy, Clock, ExternalLink, CheckCircle2, Handshake, DollarSign } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, asNumber, readJson } from '../../../lib/commander/apiShape';
import { businessDateKey } from '../../../lib/commander/businessDate';
import useVenueTimeZone from '../../../hooks/useVenueTimeZone';
import useClientNow from '../../../hooks/useClientNow';
import {
  DEAL_CHOP_RULES,
  calculateEventPoints,
  getScoringLabel,
  parseLeagueConfig,
} from '../../../lib/commander/leagueConfig';
import { matchesEventFilter } from '../../../lib/commander/leagueStandings';
import { ordinal } from '../../../lib/commander/seasonUi';

function leagueDateInSeason(league, dateKey) {
  if (!dateKey) return true;
  const start = league?.season_start || league?.start_date;
  const end = league?.season_end || league?.end_date;
  if (start && dateKey < String(start).slice(0, 10)) return false;
  if (end && dateKey > String(end).slice(0, 10)) return false;
  return true;
}

/**
 * Pure matcher: finds the active non-practice league(s) that a tournament
 * counts toward, honoring linked `settings.league_ids`, season dates, buy-in
 * bounds, and game variant filters.
 */
export function matchTournamentToActiveLeagues(
  leagues,
  tournament,
  { dateKey = null, fieldSize = 0 } = {}
) {
  if (!tournament || !Array.isArray(leagues) || leagues.length === 0) return [];
  const isCompleted = String(tournament.status || '').toLowerCase() === 'completed';
  const linkedIds = Array.isArray(tournament?.settings?.league_ids)
    ? tournament.settings.league_ids.map(String)
    : [];

  const eligible = leagues
    .filter((lg) => lg && String(lg.status || 'active').toLowerCase() === 'active')
    .map((lg) => ({ league: lg, config: parseLeagueConfig(lg.scoring_system) }))
    .filter(({ config }) => !config.practice)
    .filter(({ league }) => leagueDateInSeason(league, dateKey))
    .filter(({ league, config }) => {
      // Before completion, do not hide the league strip just because early
      // registration has not yet crossed min_players_for_points.
      const effectiveField = isCompleted
        ? Math.max(0, Number(fieldSize) || 0)
        : Math.max(Number(fieldSize) || 0, Number(config.min_players_for_points) || 0);
      return matchesEventFilter(config, tournament, effectiveField, league.id);
    });

  // Linked leagues take precedence, followed by creation order.
  return eligible.sort((a, b) => {
    const aLinked = linkedIds.includes(String(a.league.id)) ? 0 : 1;
    const bLinked = linkedIds.includes(String(b.league.id)) ? 0 : 1;
    return aLinked - bLinked;
  });
}

/**
 * Pure calculator: computes projected 1st-9th league points plus Equal-Split
 * and Chip-Leader chop point shares for `chopWays` finalists (default 3-way).
 */
export function buildProjectedLeaguePointsPreview(
  configInput,
  { fieldSize = 18, buyin = 0, payingPlaces = 3, chopWays = 3 } = {}
) {
  const cfg = parseLeagueConfig(configInput);
  const safeField = Math.max(2, Number(fieldSize) || 18);
  const safeBuyin = Math.max(0, Number(buyin) || 0);
  const paidCount = Math.max(1, Number(payingPlaces) || Math.min(3, safeField));
  const ctx = { fieldSize: safeField, buyin: safeBuyin, multiplier: 1 };

  const ladder = Array.from({ length: 9 }, (_, idx) => {
    const place = idx + 1;
    const cashed = place <= paidCount;
    const points = calculateEventPoints(
      { finish_position: place, knockouts: 0, cashed, early_bird: false, entries: 1 },
      cfg,
      ctx
    );
    return {
      place,
      label: ordinal(place),
      cashed,
      points,
    };
  });

  // Compute pure placement delta (mirroring leagueStandings.js chopPlacementShares)
  const baseNoPlace = calculateEventPoints(
    { finish_position: null, knockouts: 0, cashed: true, early_bird: false, entries: 2 },
    cfg,
    ctx
  );
  const placementOnly = (pos) => {
    const withPos = calculateEventPoints(
      { finish_position: pos, knockouts: 0, cashed: true, early_bird: false, entries: 2 },
      cfg,
      ctx
    );
    return Math.max(0, withPos - baseNoPlace);
  };

  const k = Math.max(2, Math.min(9, Number(chopWays) || 3));
  const chopSlots = Array.from({ length: k }, (_, i) => i + 1);
  const slotPlacementPts = chopSlots.map((p) => placementOnly(p));
  const fixedNonPlacement = ladder[0].points - placementOnly(1);

  const equalAvgPlacement =
    slotPlacementPts.reduce((sum, v) => sum + v, 0) / slotPlacementPts.length;
  const equalSplitPoints = Math.max(0, Math.round(fixedNonPlacement + equalAvgPlacement));

  const restPlacement = slotPlacementPts.slice(1);
  const restAvgPlacement = restPlacement.length
    ? restPlacement.reduce((sum, v) => sum + v, 0) / restPlacement.length
    : 0;
  const chipLeaderFirstPoints = Math.max(0, Math.round(fixedNonPlacement + slotPlacementPts[0]));
  const chipLeaderRestPoints = Math.max(0, Math.round(fixedNonPlacement + restAvgPlacement));

  const chopRuleMeta =
    DEAL_CHOP_RULES.find((r) => r.value === cfg.deal_chop_rule) || DEAL_CHOP_RULES[0];

  return {
    field_size: safeField,
    buyin: safeBuyin,
    chop_ways: k,
    deal_chop_rule: cfg.deal_chop_rule,
    deal_chop_label: chopRuleMeta.label,
    ladder,
    chop: {
      ways: k,
      equal_split_points: equalSplitPoints,
      chip_leader_points: chipLeaderFirstPoints,
      chip_leader_rest_points: chipLeaderRestPoints,
    },
  };
}

function formatCountdownLabel(msRemaining) {
  if (!Number.isFinite(msRemaining) || msRemaining <= 0) return null;
  const totalMinutes = Math.ceil(msRemaining / 60000);
  if (totalMinutes < 60) return `${totalMinutes}m Left`;
  const hrs = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hrs}h ${mins}m Left` : `${hrs}h Left`;
}

export default function TdLeagueContextStrip({
  tournament,
  mode = 'players',
  fieldSize = 0,
  payingPlaces = 3,
  playersRemaining = 0,
  standings = [],
  className = '',
}) {
  const venueTimeZone = useVenueTimeZone();
  const [now] = useClientNow({ intervalMs: 30000 });
  const [activeLeagues, setActiveLeagues] = useState([]);

  const venueId = tournament?.venue_id;

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    commanderFetch(`/api/commander/leagues?status=active&limit=50`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        const json = await readJson(res);
        if (!controller.signal.aborted && !apiFailed(res, json)) {
          setActiveLeagues(asArray(apiData(json).leagues));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [venueId]);

  const dateKey = useMemo(() => {
    if (!tournament) return null;
    const stamp = tournament.scheduled_start || tournament.actual_start || tournament.ended_at;
    const d = stamp ? new Date(stamp) : new Date();
    if (Number.isNaN(d.getTime())) return null;
    return businessDateKey(d, venueTimeZone || 'America/Chicago');
  }, [tournament, venueTimeZone]);

  const effectiveField = useMemo(() => {
    const raw = Number(fieldSize) || Number(tournament?.current_entries) || 0;
    return Math.max(0, raw);
  }, [fieldSize, tournament?.current_entries]);

  const matched = useMemo(
    () => matchTournamentToActiveLeagues(activeLeagues, tournament, { dateKey, fieldSize: effectiveField }),
    [activeLeagues, tournament, dateKey, effectiveField]
  );

  const primary = matched[0] || null;

  const chopWays = useMemo(() => {
    const rem = Number(playersRemaining) || 0;
    if (rem >= 2 && rem <= 9) return rem;
    return 3;
  }, [playersRemaining]);

  const preview = useMemo(() => {
    if (!primary) return null;
    return buildProjectedLeaguePointsPreview(primary.config, {
      fieldSize: Math.max(9, effectiveField || 18),
      buyin: asNumber(tournament?.buyin_amount, 0),
      payingPlaces: Math.max(1, Number(payingPlaces) || Number(tournament?.paying_places) || 3),
      chopWays,
    });
  }, [primary, effectiveField, tournament?.buyin_amount, tournament?.paying_places, payingPlaces, chopWays]);

  if (!primary || !preview) return null;

  const { league, config } = primary;
  const isCompleted = String(tournament?.status || '').toLowerCase() === 'completed';
  const startStamp = tournament?.actual_start || tournament?.scheduled_start || null;
  const startMs = startStamp ? Date.parse(startStamp) : NaN;
  const nowMs = now instanceof Date ? now.getTime() : Date.now();
  const preStart = ['scheduled', 'registration', 'registering'].includes(
    String(tournament?.status || '').toLowerCase()
  ) && (!Number.isFinite(startMs) || nowMs <= startMs);
  const earlyBirdCountdown = Number.isFinite(startMs) && preStart
    ? formatCountdownLabel(startMs - nowMs)
    : null;
  const belowMinPlayers =
    Number(config.min_players_for_points) > 0 && effectiveField < Number(config.min_players_for_points);

  const openLeagueConsole = () => {
    if (typeof window !== 'undefined') {
      window.open(`/commander/leagues?league_id=${encodeURIComponent(league.id)}`, '_blank', 'noopener');
    }
  };

  return (
    <section
      data-testid={`td-league-context-strip-${mode}`}
      aria-label="Active Poker League Context"
      className={`bg-[#0A1829] border border-[#1054AE]/60 rounded-xl p-3.5 space-y-2.5 no-print ${className}`}
    >
      {/* Top Banner Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-[#1054AE]/30 border border-[#1054AE]/60 text-[#F2F7FF]">
            {mode === 'results' && isCompleted ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            ) : (
              <Trophy className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            )}
            {mode === 'results' && isCompleted
              ? `Auto-Scored Into ${league.name}`
              : `Counts Toward ${league.name}`}
          </span>

          {league.season && (
            <span className="text-xs font-semibold text-[#BDD0E2]">{league.season}</span>
          )}

          <span className="px-2 py-0.5 rounded bg-[#132A42] text-[11px] font-semibold text-[#DCE8F5]">
            {getScoringLabel(league.scoring_system)}
          </span>

          {matched.length > 1 && (
            <span className="text-[11px] font-semibold text-[#BDD0E2]">
              +{matched.length - 1} More Active {matched.length - 1 === 1 ? 'League' : 'Leagues'}
            </span>
          )}
        </div>

        <SatinButton
          variant="secondary"
          size="sm"
          onClick={openLeagueConsole}
          className="min-h-[36px] px-3 py-1 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
        >
          {mode === 'register' ? 'League Roster' : 'League Standings'}
          <ExternalLink className="w-3 h-3 text-[#BDD0E2]" aria-hidden="true" />
        </SatinButton>
      </div>

      {/* Mode 1: Registration Context (Early-Bird Countdown + Season Dues + Withholding) */}
      {mode === 'register' && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {config.early_bird_bonus > 0 && (
            <span
              data-testid="td-league-early-bird-pill"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-semibold ${
                preStart
                  ? 'bg-[#1054AE]/20 border-[#1054AE]/60 text-[#F2F7FF]'
                  : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
              }`}
            >
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
              {preStart
                ? `Early-Bird Bonus Active: +${config.early_bird_bonus} Pts${earlyBirdCountdown ? ` (${earlyBirdCountdown})` : ' Before Start'}`
                : `Early-Bird Window Closed (+${config.early_bird_bonus} Pts Required Pre-Start Entry)`}
            </span>
          )}

          {config.season_dues > 0 && (
            <span
              data-testid="td-league-dues-pill"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] font-semibold"
            >
              <DollarSign className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              ${Number(config.season_dues).toLocaleString()} Season Dues
              {config.enrollment_mode === 'paid_only'
                ? ' (Paid Members Score)'
                : config.dues_required_for_championship
                  ? ' (Required For Final)'
                  : ''}
            </span>
          )}

          {config.funding_source === 'withholding' && (config.withholding_pct > 0 || config.withholding_flat > 0) && (
            <span className="px-2.5 py-1 rounded-lg bg-[#040D18] border border-[#445E77]/70 text-[#BDD0E2]">
              Escrow Withholding:{' '}
              {[
                config.withholding_pct > 0 ? `${config.withholding_pct}%` : null,
                config.withholding_flat > 0 ? `$${config.withholding_flat}` : null,
              ].filter(Boolean).join(' + ')}{' '}
              Per Entry
            </span>
          )}

          <span className="text-[#93A9C0]">
            +{config.participation} Attendance Pts
            {config.per_knockout > 0 ? ` · +${config.per_knockout} Pts/KO` : ''}
            {belowMinPlayers ? ` · Min ${config.min_players_for_points} Players For Points` : ''}
          </span>
        </div>
      )}

      {/* Mode 2: Payouts & Final-Table Deal / Chop League Points Preview */}
      {mode === 'payouts' && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#BDD0E2]">
            <span className="font-semibold text-[#F2F7FF]">
              Projected League Points Preview (1st Through 9th · Field {preview.field_size})
            </span>
            <span>
              Deal Rule: <strong className="text-[#F2F7FF]">{preview.deal_chop_label}</strong>
            </span>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-9 gap-1.5">
            {preview.ladder.map((slot) => (
              <div
                key={slot.place}
                className="px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77]/60 text-center"
              >
                <span className="block text-[10px] font-bold text-[#93A9C0] uppercase">{slot.label}</span>
                <strong className="text-xs font-mono text-[#F2F7FF]">{slot.points} Pts</strong>
              </div>
            ))}
          </div>

          <div
            data-testid="td-league-chop-preview"
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#040D18] border border-[#1054AE]/40 text-xs"
          >
            <div className="flex items-center gap-1.5 font-semibold text-[#F2F7FF]">
              <Handshake className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
              <span>{preview.chop.ways}-Way Final Table Chop Impact:</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[#BDD0E2]">
              <span>
                Equal Split: <strong className="font-mono text-[#F2F7FF]">{preview.chop.equal_split_points} Pts Each</strong>
              </span>
              <span>
                Chip-Leader Chop:{' '}
                <strong className="font-mono text-[#F2F7FF]">
                  {preview.chop.chip_leader_points} Pts Leader / {preview.chop.chip_leader_rest_points} Pts Others
                </strong>
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Mode 3 & 4: Players & Final Results Projected / Scored Finish Points */}
      {(mode === 'players' || mode === 'results') && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#BDD0E2]">
            <span>
              {mode === 'results' && isCompleted
                ? `Official Event Points Credited To ${league.name} Standings`
                : `Projected Finish Points (Field ${preview.field_size} · +${config.participation} Attendance${config.per_knockout > 0 ? ` · +${config.per_knockout}/KO` : ''})`}
            </span>
            {belowMinPlayers && (
              <span className="text-[#FCA5A5] font-semibold">
                Needs {config.min_players_for_points} Entrants To Award Points ({effectiveField} Entered)
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-9 gap-1.5">
            {preview.ladder.map((slot) => {
              const finisher = Array.isArray(standings)
                ? standings.find((s) => Number(s.position) === slot.place)
                : null;
              const pointsWithKo = finisher && Number(finisher.knockouts) > 0 && config.per_knockout > 0
                ? calculateEventPoints(
                    {
                      finish_position: slot.place,
                      knockouts: Number(finisher.knockouts) || 0,
                      cashed: Number(finisher.amount) > 0 || slot.cashed,
                      early_bird: false,
                      entries: 1 + (Number(finisher.rebuys) || 0),
                    },
                    config,
                    { fieldSize: preview.field_size, buyin: preview.buyin, multiplier: 1 }
                  )
                : slot.points;

              return (
                <div
                  key={slot.place}
                  className="px-2 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77]/60 text-center"
                >
                  <span className="block text-[10px] font-bold text-[#93A9C0] uppercase">{slot.label}</span>
                  <strong className="block text-xs font-mono text-[#F2F7FF]">{pointsWithKo} Pts</strong>
                  {finisher?.player_name && (
                    <span className="block text-[10px] text-[#BDD0E2] truncate" title={finisher.player_name}>
                      {finisher.player_name}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
