/**
 * TournamentOverlayFeedPanel - Live Tournament OBS Browser-Source Metadata & 16:9 Preview
 * Feeds game_variant, flight_label, mixed_game rotation, Limit/Stud stakes,
 * remaining Mystery Bounties, and synced live blind clock into streaming overlays.
 */
import useTournamentToolSwitches from '../../../hooks/useTournamentToolSwitches';
import { useState, useEffect, useMemo } from 'react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import {
  getActiveMixedGame,
  formatTournamentCurrency,
  summarizeMysteryBountyVault,
  estimateTournamentFinishTime,
} from '../../../lib/commander/tournamentAnalytics';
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
  const toolSwitches = useTournamentToolSwitches();
  const finishEtaOn = toolSwitches.isOn('finish_eta');
  const [overlayClockSeconds, setOverlayClockSeconds] = useState(null);
  const [showProjectedEta, setShowProjectedEta] = useState(true);
  const [showBioJson, setShowBioJson] = useState(false);
  const [copiedBioJson, setCopiedBioJson] = useState(false);
  const [copiedWidgetKey, setCopiedWidgetKey] = useState('');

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
    const paidPlacesCount = asArray(overlayLiveClock?.payouts?.places).length || asArray(mergedT.payout_structure).length || 0;
    const playersRem = Number(mergedT.players_remaining ?? 0);
    const mysteryVault = (String(mergedT.tournament_type || '').toLowerCase() === 'mystery_bounty' || rawTiers.length > 0)
      ? summarizeMysteryBountyVault(
          rawTiers.map((tier) => ({
            ...tier,
            count: tier?.count ?? tier?.total_count ?? tier?.total ?? 0,
            drawn: tier?.drawn ?? tier?.drawn_count ?? tier?.claimed ?? 0,
          })),
          asArray(settingsObj.mystery_bounty?.drawn_history || settingsObj.mystery_bounty?.pulls),
          {
            activationMode: settingsObj.mystery_bounty?.activation_mode || 'itm',
            activationLevel: Number(settingsObj.mystery_bounty?.activation_level) || 0,
            currentLevel: displayLevel,
            isItm: Boolean(paidPlacesCount > 0 && playersRem > 0 && playersRem <= paidPlacesCount),
            currentDay: Number(mergedT.current_day) || 1,
          }
        )
      : null;
    const mysteryRemainingCount = Number(mbSummary.remaining_envelopes ?? mysteryVault?.totalRemainingEnvelopes ?? 0) || 0;
    const mysteryTopRemaining = Number(mbSummary.top_remaining_usd ?? mbSummary.top_remaining ?? mysteryVault?.topRemainingBounty ?? 0) || 0;
    const mysteryLivePullEv = Number(mbSummary.live_pull_ev ?? mysteryVault?.livePullEv ?? 0) || 0;

    const secs = overlayClockSeconds ?? (Number.isFinite(Number(clockInfo.timeRemaining)) ? Number(clockInfo.timeRemaining) : null);
    const totalChipsInPlay = Number(mergedT.total_chips_in_play)
      || asArray(overlayLiveClock?.chips?.players).reduce((sum, p) => sum + (Number(p?.chips ?? p?.current_chips) || 0), 0)
      || (Number(mergedT.current_entries || 0) * Number(mergedT.starting_chips || 0));
    const projectedFinish = finishEtaOn && totalChipsInPlay > 0 && blindRows.length > 0
      ? estimateTournamentFinishTime({
          totalChipsInPlay,
          blindStructure: blindRows,
          currentLevelIndex: curIdx,
          secondsRemainingInLevel: secs ?? 0,
        })
      : null;
    const projectedFinishLabel = projectedFinish?.estimatedFinishIso
      ? new Date(projectedFinish.estimatedFinishIso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      : null;

    // Final Table Media / Commentator Bio structured feed (seat-by-seat stacks, BBs, share, bios)
    const rawChipPlayers = asArray(overlayLiveClock?.chips?.players);
    const finalTableRoster = rawChipPlayers
      .slice(0, Number(settingsObj.table_max) || 9)
      .map((p, idx) => {
        const chips = Number(p?.chips ?? p?.current_chips ?? 0) || 0;
        return {
          seat: Number(p?.seat_number) || (idx + 1),
          player_name: p?.player_name || p?.name || `Seat ${idx + 1}`,
          chips,
          big_blinds: bb > 0 && chips > 0 ? Math.round((chips / bb) * 10) / 10 : 0,
          chip_share_pct: totalChipsInPlay > 0 && chips > 0 ? Math.round((chips / totalChipsInPlay) * 1000) / 10 : 0,
          flight_origin: p?.flight_label || p?.source_flight || p?.metadata?.flight_label || flightLabel || null,
          hometown: p?.hometown || p?.city || p?.metadata?.hometown || null,
          bounties_collected: Number(p?.bounties_collected || 0),
          commentator_bio: p?.bio || p?.notes || p?.metadata?.bio || null,
        };
      });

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

    const broadcastFeedJson = {
      schema: 'club_commander.broadcast_overlay.v3',
      tournament_id: mergedT.id || overlayTournamentId || null,
      tournament_name: mergedT.name || 'No Active Tournament Selected',
      game_variant: gameVariant,
      game_variant_label: getGameVariantLabel(gameVariant),
      flight_label: flightLabel || null,
      currency,
      clock: {
        level: displayLevel,
        is_break: isBreak,
        is_running: isRunning,
        is_paused: isPaused,
        remaining_display: clockDisplay,
        stakes_line: stakesLine,
        big_blind: bb,
      },
      field: {
        players_remaining: playersRem,
        total_entries: Number(mergedT.current_entries ?? 0),
        total_chips_in_play: totalChipsInPlay,
      },
      projected_finish: projectedFinish ? {
        estimated_finish_iso: projectedFinish.estimatedFinishIso,
        estimated_finish_label: projectedFinishLabel,
        estimated_minutes_remaining: projectedFinish.estimatedMinutesRemaining,
        projected_end_level: projectedFinish.projectedEndLevel,
      } : null,
      mystery_bounty_vault: mysteryVault ? {
        is_activated: mysteryVault.isActivated,
        activation_label: mysteryVault.activationLabel,
        remaining_envelopes: mysteryVault.totalRemainingEnvelopes,
        total_envelopes: mysteryVault.totalEnvelopes,
        top_remaining_bounty: mysteryVault.topRemainingBounty,
        live_pull_ev: mysteryVault.livePullEv,
        tiers: mysteryVault.tiers.map((t) => ({
          label: t.label,
          amount: t.amount,
          remaining: t.remaining,
          total: t.total,
        })),
      } : null,
      final_table_media_bios: finalTableRoster,
    };

    const featureMoments = asArray(
      overlayLiveClock?.wave4_telemetry?.feature_moments
      || overlayLiveClock?.feature_moments
      || settingsObj.feature_moments
      || settingsObj.wave4_telemetry?.feature_moments
    );

    return {
      tournamentId: mergedT.id || overlayTournamentId || '',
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
      mysteryVault,
      mysteryRemainingCount,
      mysteryTopRemaining,
      mysteryLivePullEv,
      projectedFinish,
      projectedFinishLabel,
      finalTableRoster,
      featureMoments,
      broadcastFeedJson,
      playersRemaining: playersRem,
      totalEntries: Number(mergedT.current_entries ?? 0),
    };
  }, [tournaments, overlayTournamentId, overlayLiveClock, overlayClockSeconds, finishEtaOn]);

  const obsWidgets = useMemo(() => {
    const origin = typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://commander.smarter.poker';
    const tidParam = meta.tournamentId ? `&tournament_id=${encodeURIComponent(String(meta.tournamentId))}` : '';
    const bgParam = overlayBg === 'chroma' ? '&bg=chroma' : '';
    const posParam = overlayPosition === 'top' ? '&position=top' : '';
    return [
      { key: 'blinds', label: 'Blinds & Clock Lower-Third' },
      { key: 'top10', label: 'Top 10 Chip Counts Sidebar' },
      { key: 'payouts', label: 'Official Payout Ladder' },
      { key: 'mystery-vault', label: 'Mystery Bounty Vault' },
      { key: 'headsup', label: 'Heads-Up Stack Comparison' },
    ].map((item) => ({
      ...item,
      url: `${origin}/commander/displays/stream-overlay?widget=${item.key}${tidParam}${bgParam}${posParam}`,
    }));
  }, [meta.tournamentId, overlayBg, overlayPosition]);

  const handleCopyWidgetUrl = async (widgetKey, url) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedWidgetKey(widgetKey);
      setTimeout(() => setCopiedWidgetKey((curr) => (curr === widgetKey ? '' : curr)), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  const handleCopyBroadcastJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(meta.broadcastFeedJson, null, 2));
      setCopiedBioJson(true);
      setTimeout(() => setCopiedBioJson(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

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
              className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-bold"
            >
              {item.label}
            </SatinButton>
          );
        })}
        <SatinButton
          type="button"
          variant={showProjectedEta ? 'primary' : 'secondary'}
          size="sm"
          pressed={showProjectedEta}
          onClick={() => setShowProjectedEta((v) => !v)}
          className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-bold"
        >
          Projected Finish Time
        </SatinButton>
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
              {overlayMetaFlags?.showMysteryBounties && (meta.mysteryRemainingCount > 0 || meta.mysteryVault) && (
                <span className="px-2 py-0.5 rounded bg-[#0D192E] border border-[#1054AE] text-[#F2F7FF] font-bold">
                  Mystery Vault: {meta.mysteryRemainingCount} Left
                  {meta.mysteryTopRemaining > 0
                    ? ` · Top ${formatTournamentCurrency(meta.mysteryTopRemaining, meta.currency)}`
                    : ''}
                  {meta.mysteryLivePullEv > 0
                    ? ` · Pull EV ${formatTournamentCurrency(meta.mysteryLivePullEv, meta.currency)}`
                    : ''}
                </span>
              )}
              {showProjectedEta && meta.projectedFinishLabel && (
                <span className="px-2 py-0.5 rounded bg-[#132240] border border-[#445E77] text-[#F2F7FF] font-bold">
                  Est. Finish ~{meta.projectedFinishLabel}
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

      {/* Wave 3: Broadcast Desk JSON Feed (Final Table Media Bios + Mystery Vault EV + Projected Finish) */}
      <div
        data-testid="obs-broadcast-bio-json-panel"
        className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-3.5 space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <p className="text-xs font-extrabold text-[#F2F7FF]">
              Broadcast Desk Feed: Final Table Media Bios, Mystery Vault EV &amp; Finish ETA (JSON)
            </p>
            <p className="text-[11px] text-[#A9BDD1]">
              {meta.finalTableRoster.length} Finalist Bio Records
              {meta.mysteryVault ? ` · Mystery Pull EV ${formatTournamentCurrency(meta.mysteryLivePullEv, meta.currency)}` : ''}
              {meta.projectedFinishLabel ? ` · Est. Finish ~${meta.projectedFinishLabel}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setShowBioJson((v) => !v)}
              className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-bold"
            >
              {showBioJson ? 'Hide Feed JSON' : 'Inspect Feed JSON'}
            </SatinButton>
            <SatinButton
              type="button"
              variant="primary"
              size="sm"
              onClick={handleCopyBroadcastJson}
              className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-bold"
            >
              {copiedBioJson ? 'Copied Feed JSON' : 'Copy Feed JSON'}
            </SatinButton>
          </div>
        </div>
        {showBioJson && (
          <pre
            data-testid="obs-broadcast-bio-json-pre"
            className="max-h-56 overflow-auto rounded-lg bg-[#0A1829] border border-[#445E77] p-3 text-[11px] font-mono text-[#F2F7FF] whitespace-pre-wrap break-all"
          >
            {JSON.stringify(meta.broadcastFeedJson, null, 2)}
          </pre>
        )}
      </div>

      {/* Wave 4: 1-Click Zero-Config OBS / vMix Browser-Source Widget URLs */}
      <div
        data-testid="obs-widget-browser-sources"
        className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-3.5 space-y-2.5"
      >
        <div>
          <p className="text-xs font-extrabold text-[#F2F7FF]">
            1-Click OBS / vMix Browser-Source Widget URLs
          </p>
          <p className="text-[11px] text-[#A9BDD1]">
            Paste Directly Into Any OBS Or vMix Browser Source (1920x1080 Transparent Alpha).
          </p>
        </div>
        <div className="space-y-1.5">
          {obsWidgets.map((w) => (
            <div
              key={w.key}
              data-testid={`obs-widget-row-${w.key}`}
              className="rounded-lg bg-[#0A1829] border border-[#1E3A5F] px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
            >
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-[#F2F7FF]">{w.label}</p>
                <p className="text-[11px] font-mono text-[#9FB3C8] truncate">{w.url}</p>
              </div>
              <SatinButton
                type="button"
                variant={copiedWidgetKey === w.key ? 'primary' : 'secondary'}
                size="sm"
                data-testid={`copy-obs-widget-${w.key}`}
                onClick={() => handleCopyWidgetUrl(w.key, w.url)}
                className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-bold shrink-0"
              >
                {copiedWidgetKey === w.key ? 'Copied URL' : 'Copy URL'}
              </SatinButton>
            </div>
          ))}
        </div>
      </div>

      {/* Wave 4: Live Feature-Table Tagged Moments Feed Preview */}
      <div
        data-testid="obs-feature-moments-preview"
        className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-3.5 space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-extrabold text-[#F2F7FF]">
            Feature-Table Tagged Moments Feed
          </p>
          <span className="px-2 py-0.5 rounded-full bg-[#0A1829] border border-[#445E77] text-[10px] font-bold text-[#A9BDD1]">
            {meta.featureMoments.length} Tagged
          </span>
        </div>
        {meta.featureMoments.length === 0 ? (
          <p className="text-[11px] text-[#9FB3C8]">
            No Feature-Table Moments Tagged Yet. Dealers Can Tag All-In, Double-Up, Knockout, And Mystery Pull From Table Tablets.
          </p>
        ) : (
          <div className="space-y-1.5 max-h-44 overflow-y-auto">
            {[...meta.featureMoments].reverse().slice(0, 8).map((m, idx) => {
              const stampVal = m?.created_at || m?.tagged_at || null;
              return (
                <div
                  key={m?.id || `${stampVal || idx}-${idx}`}
                  className="rounded-lg bg-[#0A1829] border border-[#1E3A5F] px-3 py-1.5 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="px-2 py-0.5 rounded bg-[#0C55C0] text-[10px] font-extrabold uppercase text-[#FFFFFF] shrink-0">
                      {m?.label || String(m?.moment_type || 'Moment').replace(/_/g, ' ')}
                    </span>
                    <span className="font-semibold text-[#F2F7FF] truncate">
                      {m?.summary
                        || `${m?.table_number ? `Table ${m.table_number}` : 'Feature Table'}${m?.player_name ? ` · ${m.player_name}` : ''}${m?.note ? ` · ${m.note}` : ''}`}
                    </span>
                  </div>
                  {stampVal && (
                    <span className="text-[10px] font-mono text-[#9FB3C8] shrink-0">
                      {new Date(stampVal).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </SatinPanel>
  );
}
