/**
 * TD Live Media Composer, Branded Winner & Final-Table SVG Social Card Studio & Satisfaction Pulse Summary
 * Phase 4 Lane C - Item P4-14
 *
 * Mounted via `next/dynamic(..., { ssr: false })` on:
 *   - `pages/commander/td/[tournamentId]/index.js`
 *   - `pages/commander/td/[tournamentId]/results.js`
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Megaphone,
  ChevronDown,
  ChevronUp,
  Shield,
  Download,
  RefreshCw,
  Send,
  Trophy,
  Sparkles,
  Clock,
} from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip, SatinBadge } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import {
  VALID_MEDIA_UPDATE_TYPES,
  DEFAULT_RFID_EMBARGO_MINUTES,
  buildTournamentWinnerShareCard,
} from '../../../lib/commander/tournamentMediaFeed';
import { summarizePlayerSatisfactionPulse } from '../../../lib/commander/tournamentOperationsWave6';

const UPDATE_TYPE_LABELS = Object.freeze({
  hand_update: 'Hand Update',
  chip_leader: 'Chip Leader',
  elimination: 'Elimination',
  level_change: 'Level Change',
  final_table: 'Final Table',
  winner: 'Official Winner',
  rfid_feature_hand: 'RFID Feature Hand',
});

export default function TdMediaFeedComposerPanel({
  tournamentId,
  tournament = null,
  venueName = '',
  entries = [],
  onNotify,
}) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadingFeed, setLoadingFeed] = useState(false);

  // Composer form state
  const [updateType, setUpdateType] = useState('hand_update');
  const [headline, setHeadline] = useState('');
  const [bodyMarkdown, setBodyMarkdown] = useState('');
  const [tableNumber, setTableNumber] = useState('');
  const [cardPlayerName, setCardPlayerName] = useState('');
  const [cardFinishPosition, setCardFinishPosition] = useState('1');
  const [cardPayoutUsd, setCardPayoutUsd] = useState('0');

  // Live & embargoed feed state
  const [liveUpdates, setLiveUpdates] = useState([]);
  const [embargoMinutes, setEmbargoMinutes] = useState(DEFAULT_RFID_EMBARGO_MINUTES);
  const [embargoedCount, setEmbargoedCount] = useState(0);
  const [localEmbargoQueue, setLocalEmbargoQueue] = useState([]);
  const [serverWinnerCard, setServerWinnerCard] = useState(null);

  const report = useCallback((type, text) => {
    if (typeof onNotify === 'function') onNotify({ type, text });
  }, [onNotify]);

  const loadMediaFeed = useCallback(async () => {
    if (!tournamentId) return;
    setLoadingFeed(true);
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/media-feed`,
      );
      const json = await readJson(res);
      if (res.ok && json?.success) {
        const d = asObject(apiData(json));
        setLiveUpdates(asArray(d.updates));
        setEmbargoMinutes(asNumber(d.rfid_embargo_minutes, DEFAULT_RFID_EMBARGO_MINUTES));
        setEmbargoedCount(asNumber(d.embargoed_rfid_count, 0));
        if (d.winner_share_card && typeof d.winner_share_card === 'object') {
          setServerWinnerCard(d.winner_share_card);
        }
      }
    } catch {
      /* non-fatal background refresh */
    } finally {
      setLoadingFeed(false);
    }
  }, [tournamentId]);

  useEffect(() => {
    if (expanded && tournamentId) {
      loadMediaFeed();
    }
  }, [expanded, tournamentId, loadMediaFeed]);

  // Seed Winner / Final-Table SVG studio defaults from top finisher or chip leader
  useEffect(() => {
    const safeEntries = asArray(entries).filter((e) => e && e.status !== 'cancelled');
    if (safeEntries.length === 0) return;
    const champion =
      safeEntries.find((e) => Number(e.finish_position) === 1)
      || [...safeEntries]
        .filter((e) => Number(e.finish_position) > 0)
        .sort((a, b) => Number(a.finish_position) - Number(b.finish_position))[0]
      || [...safeEntries].sort((a, b) => (Number(b.current_chips) || 0) - (Number(a.current_chips) || 0))[0];

    if (champion && !cardPlayerName) {
      setCardPlayerName(String(champion.player_name || 'Tournament Champion'));
      if (Number(champion.finish_position) > 0) {
        setCardFinishPosition(String(champion.finish_position));
      }
      if (Number(champion.payout_amount) > 0) {
        setCardPayoutUsd(String(champion.payout_amount));
      }
    }
  }, [entries, cardPlayerName]);

  const pulseSummary = useMemo(() => {
    const rawPulse = tournament?.settings?.satisfaction_pulse;
    const responses = Array.isArray(rawPulse?.responses)
      ? rawPulse.responses
      : (Array.isArray(rawPulse) ? rawPulse : []);
    if (responses.length === 0) return null;
    return summarizePlayerSatisfactionPulse({ responses });
  }, [tournament?.settings?.satisfaction_pulse]);

  const previewShareCard = useMemo(() => {
    const activeEntriesCount = Math.max(
      1,
      asNumber(
        tournament?.current_entries ?? tournament?.total_entries,
        asArray(entries).filter((e) => e && e.status !== 'cancelled').length || 1,
      ),
    );
    const resolvedName = cardPlayerName.trim()
      || serverWinnerCard?.player_name
      || 'Tournament Champion';
    const resolvedPlace = Math.max(1, Math.min(999, Math.trunc(Number(cardFinishPosition) || 1)));
    const resolvedPayout = Math.max(
      0,
      Number(cardPayoutUsd) || asNumber(serverWinnerCard?.payout_usd, 0),
    );

    return buildTournamentWinnerShareCard({
      tournament: {
        id: tournament?.id || tournamentId || 'event',
        name: tournament?.name || serverWinnerCard?.event_name || 'Championship Event',
        current_entries: activeEntriesCount,
      },
      venue: {
        name: venueName || tournament?.venue_name || serverWinnerCard?.venue_name || 'Club Commander',
      },
      entry: {
        player_name: resolvedName,
      },
      finishPosition: resolvedPlace,
      payoutAmount: resolvedPayout,
      totalEntries: activeEntriesCount,
    });
  }, [
    tournament,
    tournamentId,
    venueName,
    entries,
    cardPlayerName,
    cardFinishPosition,
    cardPayoutUsd,
    serverWinnerCard,
  ]);

  const handlePublishUpdate = async (e) => {
    e.preventDefault();
    if (!tournamentId || busy) return;
    if (headline.trim().length < 3) {
      report('error', 'Headline Must Be At Least 3 Characters');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        update_type: updateType,
        headline: headline.trim(),
        body_markdown: bodyMarkdown.trim(),
        ...(tableNumber.trim() ? { table_number: Math.max(1, Math.trunc(Number(tableNumber) || 1)) } : {}),
        ...(updateType === 'winner' || updateType === 'final_table'
          ? {
              winner_name: cardPlayerName.trim() || headline.trim(),
              finish_position: updateType === 'winner' ? 1 : Math.max(1, Math.trunc(Number(cardFinishPosition) || 9)),
              payout_amount: Math.max(0, Number(cardPayoutUsd) || 0),
            }
          : {}),
      };

      const res = await commanderFetch(
        `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/media-feed`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        const errMsg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Could Not Publish Media Update');
        report('error', errMsg);
        return;
      }

      const created = asObject(apiData(json).update);
      if (updateType === 'rfid_feature_hand') {
        setLocalEmbargoQueue((prev) => [
          {
            id: created.id || `embargo-${Date.now()}`,
            headline: created.headline || headline.trim(),
            created_at: created.created_at || new Date().toISOString(),
            update_type: 'rfid_feature_hand',
          },
          ...prev.slice(0, 9),
        ]);
        report('success', `RFID Feature Hand Queued Under ${embargoMinutes}-Minute Broadcast Embargo`);
      } else {
        report('success', 'Tournament Media Update Published Live');
      }

      setHeadline('');
      setBodyMarkdown('');
      setTableNumber('');
      await loadMediaFeed();
    } catch {
      report('error', 'Network Error Publishing Media Update');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadShareSvg = () => {
    if (typeof window === 'undefined' || !previewShareCard?.svg) return;
    const blob = new Blob([previewShareCard.svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeId = String(tournamentId || 'event').replace(/[^A-Za-z0-9_-]/g, '');
    const placeTag = previewShareCard.finish_position === 1
      ? 'champion'
      : `place_${previewShareCard.finish_position}`;
    a.href = url;
    a.download = `commander_${placeTag}_card_${safeId}.svg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }, 1000);
    report('success', 'Branded Cobalt & Satin Share Card SVG Downloaded');
  };

  return (
    <SatinPanel
      depth="raised"
      data-testid="td-media-feed-composer-panel"
      className="p-4 space-y-3 no-print"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <Megaphone className="w-4 h-4 text-[#F2F7FF]" />
          </div>
          <div>
            <div className="text-sm font-bold text-[#F2F7FF]">
              TD Live Media Blog, Winner SVG Card Studio &amp; Satisfaction Pulse
            </div>
            <div className="text-xs text-[#9FB3C8]">
              PII-Redacted Public Updates · 15-Minute RFID Broadcast Embargo · 1-Click Cobalt/Satin SVG Cards.
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {pulseSummary && (
            <SatinBadge>
              Pulse {pulseSummary.avg_overall}/5 ({pulseSummary.response_count})
            </SatinBadge>
          )}
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
          >
            {expanded ? 'Hide Media Studio' : 'Media & Winner Studio'}
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </SatinButton>
        </div>
      </div>

      {pulseSummary && (
        <SatinPanel
          depth="inset"
          data-testid="td-satisfaction-pulse-summary"
          className="p-3 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#F2F7FF]" />
              Live Player Satisfaction Pulse
            </span>
            <SatinBadge>
              NPS {pulseSummary.nps_score} · {pulseSummary.response_count} Responses
            </SatinBadge>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
            <div className="p-2 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
              <div className="text-[10px] text-[#9FB3C8] uppercase font-bold">Overall</div>
              <div className="text-sm font-bold text-[#F2F7FF]">{pulseSummary.avg_overall} / 5.0</div>
            </div>
            <div className="p-2 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
              <div className="text-[10px] text-[#9FB3C8] uppercase font-bold">Structure</div>
              <div className="text-sm font-bold text-[#F2F7FF]">{pulseSummary.avg_structure} / 5.0</div>
            </div>
            <div className="p-2 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
              <div className="text-[10px] text-[#9FB3C8] uppercase font-bold">Dealers</div>
              <div className="text-sm font-bold text-[#F2F7FF]">{pulseSummary.avg_dealers} / 5.0</div>
            </div>
            <div className="p-2 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
              <div className="text-[10px] text-[#9FB3C8] uppercase font-bold">Room</div>
              <div className="text-sm font-bold text-[#F2F7FF]">{pulseSummary.avg_room} / 5.0</div>
            </div>
          </div>
        </SatinPanel>
      )}

      {expanded && (
        <div className="pt-3 border-t border-[#1E3A5F] space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {/* Left: Live Media Blog Composer */}
            <SatinPanel depth="inset" className="p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-[#F2F7FF]">Compose Live Tournament Media Post</div>
                {updateType === 'rfid_feature_hand' && (
                  <SatinBadge tone="danger">
                    <Shield className="w-3 h-3 mr-1 inline" />
                    15-Minute RFID Embargo
                  </SatinBadge>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Media Update Category">
                {VALID_MEDIA_UPDATE_TYPES.map((tKey) => (
                  <SatinChip
                    key={tKey}
                    selected={updateType === tKey}
                    tone={tKey === 'rfid_feature_hand' ? 'danger' : 'default'}
                    onClick={() => setUpdateType(tKey)}
                    className="min-h-[44px] px-2.5 text-[11px] font-semibold"
                  >
                    {UPDATE_TYPE_LABELS[tKey] || tKey}
                  </SatinChip>
                ))}
              </div>

              <form onSubmit={handlePublishUpdate} className="space-y-2.5">
                <input
                  type="text"
                  value={headline}
                  onChange={(e) => setHeadline(e.target.value)}
                  placeholder="Headline (Min 3 Characters)"
                  aria-label="Media Post Headline"
                  className="w-full min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
                <textarea
                  rows={3}
                  value={bodyMarkdown}
                  onChange={(e) => setBodyMarkdown(e.target.value)}
                  placeholder="Hand Action, Stack Counts, Or Elimination Details (Phone And Email PII Auto-Redacted)"
                  aria-label="Media Post Body"
                  className="w-full p-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min="1"
                    value={tableNumber}
                    onChange={(e) => setTableNumber(e.target.value)}
                    placeholder="Table # (Optional)"
                    aria-label="Media Post Table Number"
                    className="min-h-[44px] px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                  />
                  <SatinButton
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={busy || headline.trim().length < 3}
                    className="min-h-[44px] px-3 text-xs font-bold flex items-center justify-center gap-1.5"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {busy
                      ? 'Publishing...'
                      : updateType === 'rfid_feature_hand'
                        ? 'Queue 15m Embargo Post'
                        : 'Publish Live Update'}
                  </SatinButton>
                </div>
              </form>
            </SatinPanel>

            {/* Right: Branded Cobalt/Satin Winner & Final-Table SVG Share Card Studio */}
            <SatinPanel depth="inset" className="p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
                  <Trophy className="w-3.5 h-3.5 text-[#F2F7FF]" />
                  Winner &amp; Final-Table SVG Social Card Studio
                </div>
                <SatinBadge>{previewShareCard.badge_title}</SatinBadge>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={cardPlayerName}
                  onChange={(e) => setCardPlayerName(e.target.value)}
                  placeholder="Player Name"
                  aria-label="Share Card Player Name"
                  className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
                <select
                  value={cardFinishPosition}
                  onChange={(e) => setCardFinishPosition(e.target.value)}
                  aria-label="Share Card Finish Position"
                  className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((pos) => (
                    <option key={pos} value={String(pos)}>
                      {pos === 1 ? '1st - Official Champion' : `${pos}${pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'} - Final Table`}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={cardPayoutUsd}
                  onChange={(e) => setCardPayoutUsd(e.target.value)}
                  placeholder="Payout ($)"
                  aria-label="Share Card Payout Dollars"
                  className="min-h-[44px] px-2.5 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
                />
              </div>

              <div className="rounded-xl overflow-hidden border border-[#1E3A5F] bg-[#040D18]">
                <img
                  src={previewShareCard.svg_data_uri}
                  alt="Branded Tournament Winner Share Card Preview"
                  className="w-full h-auto block"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-mono text-[#9FB3C8]">
                  {previewShareCard.verification_code}
                </span>
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={handleDownloadShareSvg}
                  data-testid="download-winner-share-svg-btn"
                  className="min-h-[44px] px-3.5 text-xs font-bold flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download .SVG Card
                </SatinButton>
              </div>
            </SatinPanel>
          </div>

          {/* Live & Embargoed Media Feed Stream */}
          <SatinPanel depth="inset" className="p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-[#F2F7FF]">
                  Published Feed ({liveUpdates.length} Live)
                </span>
                {(embargoedCount > 0 || localEmbargoQueue.length > 0) && (
                  <SatinBadge tone="danger">
                    <Clock className="w-3 h-3 mr-1 inline" />
                    {Math.max(embargoedCount, localEmbargoQueue.length)} Held Under {embargoMinutes}-Minute RFID Embargo
                  </SatinBadge>
                )}
              </div>
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={loadingFeed}
                onClick={loadMediaFeed}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingFeed ? 'animate-spin' : ''}`} />
                Refresh Feed
              </SatinButton>
            </div>

            {localEmbargoQueue.length > 0 && (
              <div className="space-y-1.5">
                {localEmbargoQueue.map((item) => (
                  <div
                    key={item.id}
                    className="p-2.5 rounded-lg bg-[#040D18] border border-[#EF4444]/40 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <span className="font-bold text-[#F2F7FF]">{item.headline}</span>
                      <span className="block text-[11px] text-[#9FB3C8]">
                        Queued For Public Release After {embargoMinutes}-Minute RFID Security Delay
                      </span>
                    </div>
                    <SatinBadge tone="danger">Embargoed RFID Post</SatinBadge>
                  </div>
                ))}
              </div>
            )}

            {liveUpdates.length === 0 ? (
              <div className="text-xs text-[#9FB3C8] py-2">
                No Public Media Updates Published Yet For This Tournament.
              </div>
            ) : (
              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {liveUpdates.slice(0, 15).map((upd, idx) => (
                  <div
                    key={upd.id || `upd-${idx}`}
                    className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#F2F7FF]">{upd.headline}</span>
                      <SatinBadge>
                        {UPDATE_TYPE_LABELS[upd.update_type] || upd.update_type}
                        {upd.table_number ? ` · T${upd.table_number}` : ''}
                      </SatinBadge>
                    </div>
                    {upd.body_markdown && (
                      <p className="text-xs text-[#BDD0E2] leading-relaxed">{upd.body_markdown}</p>
                    )}
                    <div className="text-[11px] text-[#9FB3C8]">
                      {upd.author_name || 'Tournament Media'}
                      {upd.created_at ? ` · ${new Date(upd.created_at).toLocaleTimeString()}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </SatinPanel>
        </div>
      )}
    </SatinPanel>
  );
}
