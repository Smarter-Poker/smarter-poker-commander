/**
 * TournamentOverlayFeedPanel — Live Tournament OBS Browser-Source Metadata & 16:9 Preview
 * Feeds game_variant, flight_label, mixed_game rotation, Limit/Stud stakes,
 * remaining Mystery Bounties, and synced live blind clock into streaming overlays.
 */
import { useState, useEffect, useMemo } from 'react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getActiveMixedGame, formatTournamentCurrency } from '../../../lib/commander/tournamentAnalytics';
import { getGameVariantLabel } from '../tournaments/tournamentTemplates';

function asObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

export default function TournamentOverlayFeedPanel({
  tournaments = [],
  overlayTournamentId = '',
  overlayBg = 'transparent',
  overlayPosition = 'bottom',
  overlayMetaFlags,
  onToggleFlag,
}) {
  const [overlayLiveClock, setOverlayLiveClock] = useState(null);
  const [overlayClockSeconds, setOverlayClockSeconds] = useState(null);

  useEffect(() => {
    if (!overlayTournamentId) {
      setOverlayLiveClock(null);
      setOverlayClockSeconds(null);
      return undefined;
    }
    const ctrl = new AbortController();
    const loadOverlayClock = async () => {
      try {
        const res = await commanderFetch(
          `/api/commander/tournaments/${encodeURIComponent(overlayTournamentId)}/clock?include=chips,payouts`,
          { signal: ctrl.signal }
        );
        const json = await res.json().catch(() => null);
        if (ctrl.signal.aborted || !res.ok || !json?.success) return;
        const payload = asObject(json.data);
        setOverlayLiveClock(payload);
        const rem = payload?.clock?.timeRemaining;
        setOverlayClockSeconds(Number.isFinite(Number(rem)) ? Math.max(0, Math.floor(Number(rem))) : null);
      } catch (err) {
        if (err?.name !== 'AbortError') console.warn('Overlay live clock fetch warning:', err?.message || err);
      }
    };
    loadOverlayClock();
    const poll = setInterval(loadOverlayClock, 15000);
    return () => {
      ctrl.abort();
      clearInterval(poll);
    };
  }, [overlayTournamentId]);

  useEffect(() => {
    if (!overlayLiveClock?.clock?.isRunning) return undefined;
    const t = setInterval(() => {
      setOverlayClockSeconds((prev) => (prev === null ? null : Math.max(0, prev - 1)));
    }, 1000);
    return () => clearInterval(t);
  }, [overlayLiveClock?.clock?.isRunning, overlayLiveClock?.clock?.currentLevel]);

  const meta = useMemo(() => {
    const selectedTourney = tournaments.find((t) => String(t.id) === String(overlayTournamentId)) || null;
    const liveT = asObject(overlayLiveClock?.tournament);
    const mergedT = { ...asObject(selectedTourney), ...liveT };
    const settingsObj = asObject(mergedT.settings);
    const gameVariant = settingsObj.game_variant || mergedT.game_variant || mergedT.variant || 'nlh';
    const currency = settingsObj.currency || 'USD';
    const flightLabel = mergedT.flight_label || settingsObj.flight_label || '';
    const clockInfo = asObject(overlayLiveClock?.clock);
    const curBlind = asObject(overlayLiveClock?.currentBlind);
    const blindRows = Array.isArray(mergedT.blind_structure) ? mergedT.blind_structure : [];
    const curIdx = Number(clockInfo.currentLevel ?? mergedT.current_level ?? 0);
    const fallbackRow = asObject(blindRows[curIdx] || blindRows[0]);
    const displayLevel = Number(curBlind.level) || (blindRows.length > 0
      ? Math.max(1, blindRows.slice(0, curIdx + 1).filter((r) => r && !r.is_break).length)
      : Math.max(1, curIdx + 1));

    const sb = Number(curBlind.smallBlind ?? curBlind.small_blind ?? fallbackRow.small_blind ?? 0);
    const bb = Number(curBlind.bigBlind ?? curBlind.big_blind ?? fallbackRow.big_blind ?? 0);
    const ante = Number(curBlind.ante ?? fallbackRow.ante ?? 0);
    const smallBet = Number(curBlind.smallBet ?? curBlind.small_bet ?? fallbackRow.small_bet ?? 0);
    const bigBet = Number(curBlind.bigBet ?? curBlind.big_bet ?? fallbackRow.big_bet ?? 0);
    const bringIn = Number(curBlind.bringIn ?? curBlind.bring_in ?? fallbackRow.bring_in ?? 0);
    const isBreak = Boolean(curBlind.isBreak || curBlind.is_break || clockInfo.onBreak || fallbackRow.is_break);
    const isRunning = Boolean(clockInfo.isRunning);
    const isPaused = Boolean(clockInfo.isPaused);

    const mixedGame = overlayLiveClock?.meta?.mixed_game
      || overlayLiveClock?.mixed_game
      || getActiveMixedGame(gameVariant, Math.max(0, displayLevel - 1));

    const mbSummary = asObject(overlayLiveClock?.meta?.mystery_bounty_summary || overlayLiveClock?.mystery_bounty_summary);
    const rawTiers = asArray(settingsObj.mystery_bounty?.tiers?.length ? settingsObj.mystery_bounty.tiers : settingsObj.mystery_bounty_envelopes);
    const fallbackMbRemaining = rawTiers.reduce((acc, tier) => {
      const tot = Number(tier?.total_count ?? tier?.count) || 0;
      const drawn = Number(tier?.drawn_count ?? tier?.drawn) || 0;
      return acc + Math.max(0, tot - drawn);
    }, 0);
    const fallbackMbTop = rawTiers.reduce((max, tier) => {
      const tot = Number(tier?.total_count ?? tier?.count) || 0;
      const drawn = Number(tier?.drawn_count ?? tier?.drawn) || 0;
      return (tot - drawn) > 0 ? Math.max(max, Number(tier?.amount) || 0) : max;
    }, 0);
    const mysteryRemainingCount = Number(mbSummary.remaining_envelopes ?? fallbackMbRemaining) || 0;
    const mysteryTopRemaining = Number(mbSummary.top_remaining_usd ?? mbSummary.top_remaining ?? fallbackMbTop) || 0;

    const secs = overlayClockSeconds ?? (Number.isFinite(Number(clockInfo.timeRemaining)) ? Number(clockInfo.timeRemaining) : null);
    let clockDisplay = '--:--';
    if (secs !== null) {
      const safe = Math.max(0, Math.floor(secs));
      const h = Math.floor(safe / 3600);
      const m = Math.floor((safe % 3600) / 60);
      const s = safe % 60;
      clockDisplay = h > 0
        ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
        : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }

    const stakesLine = isBreak
      ? (curBlind.label || fallbackRow.label || 'Scheduled Break')
      : bigBet > 0
        ? `Limits ${Number(smallBet || bb).toLocaleString()} / ${bigBet.toLocaleString()}${bringIn > 0 ? ` · Bring-In ${bringIn.toLocaleString()}` : ''}${ante > 0 ? ` · Ante ${ante.toLocaleString()}` : ''}`
        : (bb > 0
          ? `${sb.toLocaleString()} / ${bb.toLocaleString()}${ante > 0 ? (ante === bb ? ` (${ante.toLocaleString()} BBA)` : ` (${ante.toLocaleString()} Ante)`) : ''}`
          : 'Blinds TBD');

    return {
      tournamentName: mergedT.name || 'No Active Tournament Selected',
      gameVariantLabel: getGameVariantLabel(gameVariant),
      flightLabel,
      currency,
      displayLevel,
      isBreak,
      isRunning,
      isPaused,
      clockDisplay,
      stakesLine,
      hasLimitStudStakes: bigBet > 0 || bringIn > 0,
      mixedGame,
      mysteryRemainingCount,
      mysteryTopRemaining,
      playersRemaining: Number(mergedT.players_remaining ?? 0),
      totalEntries: Number(mergedT.current_entries ?? 0),
    };
  }, [tournaments, overlayTournamentId, overlayLiveClock, overlayClockSeconds]);

  return (
    <SatinPanel depth="raised" className="p-5 space-y-4" data-testid="obs-tournament-metadata-preview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[#FFFFFF]">
            Live Tournament Overlay Metadata &amp; Preview
          </h3>
          <p className="text-xs text-[#9FB3C8] mt-0.5">
            Configure Which Live Tournament Metadata Feeds Into The OBS Browser Source And Preview The 16:9 Broadcast Bar.
          </p>
        </div>
        <span className="px-2.5 py-1 rounded-full bg-[#0D192E] border border-[#445E77] text-xs font-bold text-[#F2F7FF]">
          {meta.isRunning ? 'Clock Running' : meta.isPaused ? 'Clock Paused' : 'Standby'}
        </span>
      </div>

      <div className="flex flex-wrap gap-2">
        {[
          { key: 'showVariant', label: 'Game Variant' },
          { key: 'showFlight', label: 'Flight Label' },
          { key: 'showMixedGame', label: 'Mixed-Game Rotation' },
          { key: 'showLimits', label: 'Limit / Stud Stakes' },
          { key: 'showMysteryBounties', label: 'Mystery Bounties' },
          { key: 'showLiveClock', label: 'Live Blind Clock' },
        ].map((item) => {
          const active = Boolean(overlayMetaFlags?.[item.key]);
          return (
            <SatinButton
              key={item.key}
              type="button"
              variant={active ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={active}
              onClick={() => onToggleFlag(item.key)}
              className="min-h-[38px] px-3 text-xs font-bold"
            >
              {item.label}
            </SatinButton>
          );
        })}
      </div>

      <div
        className="relative rounded-xl overflow-hidden border border-[#445E77] min-h-[156px] flex flex-col justify-between p-3"
        style={{
          background: overlayBg === 'chroma'
            ? '#0000FF'
            : 'repeating-conic-gradient(#0D192E 0% 25%, #0A1829 0% 50%) 50% / 20px 20px',
        }}
      >
        {overlayPosition === 'bottom' && (
          <div className="flex justify-end">
            <span className="px-2 py-0.5 rounded bg-[#0A1829]/85 border border-[#445E77] text-[10px] font-bold text-[#A9BDD1] uppercase tracking-wider">
              1920×1080 OBS Preview ({overlayBg === 'chroma' ? 'Chroma Key' : 'Transparent Alpha'})
            </span>
          </div>
        )}

        <div className="w-full rounded-xl bg-[#0A1829]/95 border-2 border-[#1054AE] px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-2xl">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-extrabold text-[#FFFFFF] truncate">
                {meta.tournamentName}
              </span>
              {overlayMetaFlags?.showVariant && (
                <span className="px-2 py-0.5 rounded bg-[#0C55C0] text-[#FFFFFF] text-[11px] font-extrabold tracking-wide">
                  {meta.gameVariantLabel}
                </span>
              )}
              {overlayMetaFlags?.showFlight && meta.flightLabel && (
                <span className="px-2 py-0.5 rounded bg-[#0D192E] border border-[#445E77] text-[#F2F7FF] text-[11px] font-bold">
                  {meta.flightLabel}
                </span>
              )}
              {overlayMetaFlags?.showMixedGame && meta.mixedGame?.current && (
                <span className="px-2 py-0.5 rounded bg-[#1054AE]/30 border border-[#1054AE] text-[#F2F7FF] text-[11px] font-extrabold">
                  Now: {meta.mixedGame.current.label}
                  {meta.mixedGame.next ? ` · Next: ${meta.mixedGame.next.code}` : ''}
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 flex-wrap text-xs text-[#A9BDD1]">
              {(overlayMetaFlags?.showLimits || !meta.hasLimitStudStakes) && (
                <span className="font-bold text-[#F2F7FF]">
                  {meta.isBreak ? meta.stakesLine : `Level ${meta.displayLevel} · ${meta.stakesLine}`}
                </span>
              )}
              {meta.playersRemaining > 0 && (
                <span>
                  {meta.playersRemaining} / {meta.totalEntries || meta.playersRemaining} Players
                </span>
              )}
              {overlayMetaFlags?.showMysteryBounties && meta.mysteryRemainingCount > 0 && (
                <span className="px-2 py-0.5 rounded bg-[#0D192E] border border-[#1054AE] text-[#F2F7FF] font-bold">
                  Mystery Bounties: {meta.mysteryRemainingCount} Left
                  {meta.mysteryTopRemaining > 0
                    ? ` · Top ${formatTournamentCurrency(meta.mysteryTopRemaining, meta.currency)}`
                    : ''}
                </span>
              )}
            </div>
          </div>

          {overlayMetaFlags?.showLiveClock && (
            <div className="flex items-center gap-2.5 flex-shrink-0 bg-[#0D192E] border border-[#445E77] rounded-lg px-3 py-1.5">
              <div className="text-right">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8]">
                  {meta.isBreak ? 'Break' : `Level ${meta.displayLevel}`}
                </p>
                <p className="text-xl font-mono font-black text-[#FFFFFF] tabular-nums leading-tight">
                  {meta.clockDisplay}
                </p>
              </div>
            </div>
          )}
        </div>

        {overlayPosition === 'top' && (
          <div className="flex justify-end">
            <span className="px-2 py-0.5 rounded bg-[#0A1829]/85 border border-[#445E77] text-[10px] font-bold text-[#A9BDD1] uppercase tracking-wider">
              1920×1080 OBS Preview ({overlayBg === 'chroma' ? 'Chroma Key' : 'Transparent Alpha'})
            </span>
          </div>
        )}
      </div>
    </SatinPanel>
  );
}
