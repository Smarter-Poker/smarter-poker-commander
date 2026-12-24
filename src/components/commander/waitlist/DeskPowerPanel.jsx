/**
 * Waitlist Desk Power Panel
 * Lazy-loaded compact collapsible operations strip for pages/commander/waitlist/desk.js:
 *  - Room PA Voice Paging Toggle + 1-Tap Test PA
 *  - Live Wait-Time ETA Pills per active game (AI predictions + computed fallback)
 *  - AI Game-Start Radar banner with 1-Tap Open Game prompt
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Volume2, VolumeX, Radio, Clock, Sparkles,
  ChevronDown, ChevronUp, RefreshCw, PlusCircle
} from 'lucide-react';
import { commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber } from '../../../lib/commander/apiShape';
import { isPaEnabled, togglePaEnabled, announceCustom } from '../../../lib/commander/paAnnouncer';
import { SatinButton } from '../shared/Satin';
import {
  ANNOUNCER_VOICES,
  ANNOUNCER_VOICE_EVENT,
  AUDIO_LOCK_EVENT,
  DEFAULT_ANNOUNCER_VOICE,
  getSelectedAnnouncerVoice,
  hasSavedLocalAnnouncerVoice,
  setSelectedAnnouncerVoice,
  normalizeAnnouncerVoice,
  getAudioUnlockState,
  armRoomAudio,
  preloadAnnouncerVoice,
} from '../../../lib/commander/announcementVoices';

function normStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

function normGameType(gt) {
  const clean = String(gt || '').trim().toUpperCase();
  if (clean === 'NLHE' || clean === 'HOLDEM' || clean === 'NO LIMIT HOLDEM') return 'NLH';
  return clean;
}

function makeGameKey(gameType, stakes) {
  return `${normGameType(gameType)}|${normStakes(stakes)}`;
}

export default function DeskPowerPanel({
  venueId,
  tables = [],
  waitlists = [],
  onOpenGamePrompt,
  onRefresh,
  onToast,
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [paOn, setPaOn] = useState(false);
  const [announcerVoice, setAnnouncerVoice] = useState(DEFAULT_ANNOUNCER_VOICE);
  const [audioLockState, setAudioLockState] = useState('unknown');
  const [aiGameStarts, setAiGameStarts] = useState([]);
  const [aiWaitTimes, setAiWaitTimes] = useState([]);
  const [loadingAi, setLoadingAi] = useState(false);

  // Sync PA voice toggle, announcer voice, and autoplay lock state on mount and across components
  useEffect(() => {
    const initialVoice = getSelectedAnnouncerVoice();
    setPaOn(isPaEnabled());
    setAnnouncerVoice(initialVoice);
    setAudioLockState(getAudioUnlockState());
    if (isPaEnabled()) {
      preloadAnnouncerVoice(initialVoice).catch(() => {});
    }
    const onPaChange = (ev) => {
      const enabledNow = typeof ev?.detail?.enabled === 'boolean' ? ev.detail.enabled : isPaEnabled();
      setPaOn(enabledNow);
      if (enabledNow) preloadAnnouncerVoice(getSelectedAnnouncerVoice()).catch(() => {});
    };
    const onVoiceChange = (ev) => {
      const next = normalizeAnnouncerVoice(ev?.detail?.voiceId || getSelectedAnnouncerVoice());
      setAnnouncerVoice(next);
      if (isPaEnabled()) preloadAnnouncerVoice(next).catch(() => {});
    };
    const onLockChange = (ev) => {
      setAudioLockState(ev?.detail?.state || getAudioUnlockState());
    };
    window.addEventListener('commander-pa-enabled-change', onPaChange);
    window.addEventListener(ANNOUNCER_VOICE_EVENT, onVoiceChange);
    window.addEventListener(AUDIO_LOCK_EVENT, onLockChange);
    return () => {
      window.removeEventListener('commander-pa-enabled-change', onPaChange);
      window.removeEventListener(ANNOUNCER_VOICE_EVENT, onVoiceChange);
      window.removeEventListener(AUDIO_LOCK_EVENT, onLockChange);
    };
  }, []);

  // Inherit venue default announcer voice when operator has no local override
  useEffect(() => {
    if (!venueId) return undefined;
    let cancelled = false;
    commanderFetchJSON(`/api/commander/settings?venue_id=${encodeURIComponent(venueId)}`)
      .then((json) => {
        if (cancelled || hasSavedLocalAnnouncerVoice()) return;
        const v = json?.data?.default_announcer_voice;
        if (typeof v === 'string' && v.trim()) {
          const norm = normalizeAnnouncerVoice(v);
          setAnnouncerVoice(norm);
          if (isPaEnabled()) preloadAnnouncerVoice(norm).catch(() => {});
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [venueId]);

  const loadAiTelemetry = useCallback(async (signal) => {
    if (!venueId) return;
    setLoadingAi(true);
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const [gsResult, wtResult] = await Promise.allSettled([
        commanderFetchJSON(`/api/commander/ai/game-start?venue_id=${encodeURIComponent(venueId)}`, opts),
        commanderFetchJSON(`/api/commander/ai/wait-time/${encodeURIComponent(venueId)}`, opts),
      ]);

      if (gsResult.status === 'fulfilled' && gsResult.value) {
        const gsPayload = apiData(gsResult.value);
        setAiGameStarts(asArray(gsPayload.recommendations));
      }
      if (wtResult.status === 'fulfilled' && wtResult.value) {
        const wtPayload = apiData(wtResult.value);
        setAiWaitTimes(asArray(wtPayload.predictions));
      }
    } catch {
      // Gracefully degrade to computed fallbacks when AI telemetry is unavailable
    } finally {
      setLoadingAi(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    loadAiTelemetry(controller.signal);
    return () => {
      controller.abort();
    };
  }, [venueId, loadAiTelemetry]);

  // Build active open-table set by normalized gameType + stakes
  const openGameKeys = useMemo(() => {
    const keys = new Set();
    const types = new Set();
    asArray(tables).forEach((t) => {
      if (!t || t.is_active === false || t.status === 'maintenance') return;
      const games = asArray(t.commander_games);
      const activeGame = games.find((g) => g && g.status !== 'closed') || games[0];
      const hasOpenGame = Boolean(
        t.current_game_id ||
        games.some((g) => g && g.status !== 'closed') ||
        t.status === 'active' ||
        t.status === 'in_use'
      );
      if (!hasOpenGame) return;
      const gt = normGameType(t.game_type || t.current_game_type || activeGame?.game_type || '');
      const st = String(t.stakes || t.current_stakes || activeGame?.stakes || '').trim();
      if (!gt) return;
      keys.add(makeGameKey(gt, st));
      types.add(gt);
    });
    return { keys, types };
  }, [tables]);

  // Aggregate current waiting entries by game + stakes
  const waitingGroups = useMemo(() => {
    const map = new Map();
    asArray(waitlists).forEach((w) => {
      if (!w || w.status !== 'waiting') return;
      const gtRaw = String(w.game_type || 'NLH').trim().toUpperCase();
      const stRaw = String(w.stakes || '').trim();
      const key = makeGameKey(gtRaw, stRaw);
      if (!map.has(key)) {
        map.set(key, {
          key,
          gameType: gtRaw,
          stakes: stRaw,
          label: stRaw ? `${gtRaw} ${stRaw}` : gtRaw,
          count: 0,
          liveEta: 0,
        });
      }
      map.get(key).count += 1;
      const live = Number(w.live_wait_minutes);
      if (Number.isFinite(live) && live > map.get(key).liveEta) map.get(key).liveEta = live;
    });
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [waitlists]);

  // Map AI wait-time predictions by normalized key
  const aiWaitMap = useMemo(() => {
    const m = new Map();
    asArray(aiWaitTimes).forEach((p) => {
      if (!p) return;
      const key = makeGameKey(p.game_type, p.stakes);
      const mins = asNumber(p.estimated_minutes, -1);
      if (mins >= 0) m.set(key, Math.round(mins));
    });
    return m;
  }, [aiWaitTimes]);

  // Live Wait-Time ETA Pills
  const etaPills = useMemo(() => {
    const pills = [];
    const seen = new Set();

    waitingGroups.forEach((group) => {
      seen.add(group.key);
      // The room's measured pace from the list API, the same figure the TV
      // board and the player's own page show (2026-12-08). The AI figure only
      // fills in when the list carries no live wait.
      const liveEta = group.liveEta;
      const aiEta = aiWaitMap.get(group.key);
      const etaMinutes = liveEta > 0 ? liveEta : (typeof aiEta === 'number' && aiEta > 0 ? aiEta : Math.max(12, group.count * 12));
      pills.push({
        key: group.key,
        label: group.label,
        waitingCount: group.count,
        etaMinutes,
        source: liveEta > 0 ? 'Est' : (typeof aiEta === 'number' && aiEta > 0 ? 'AI' : 'Est'),
      });
    });

    asArray(aiWaitTimes).forEach((p) => {
      if (!p) return;
      const count = asNumber(p.current_waitlist, 0);
      if (count <= 0) return;
      const gt = String(p.game_type || 'NLH').trim().toUpperCase();
      const st = String(p.stakes || '').trim();
      const key = makeGameKey(gt, st);
      if (seen.has(key)) return;
      seen.add(key);
      const etaMinutes = Math.max(12, Math.round(asNumber(p.estimated_minutes, count * 12)));
      pills.push({
        key,
        label: st ? `${gt} ${st}` : gt,
        waitingCount: count,
        etaMinutes,
        source: 'AI',
      });
    });

    return pills.slice(0, 6);
  }, [waitingGroups, aiWaitMap, aiWaitTimes]);

  // AI Game-Start Radar items: >=4 waiting with no open table OR recommended by /api/commander/ai/game-start
  const radarItems = useMemo(() => {
    const items = [];
    const seen = new Set();

    waitingGroups.forEach((group) => {
      if (group.count >= 4 && !openGameKeys.keys.has(group.key)) {
        seen.add(group.key);
        items.push({
          key: group.key,
          gameType: group.gameType,
          stakes: group.stakes,
          label: group.label,
          waitingCount: group.count,
          badge: 'Ready To Open',
        });
      }
    });

    asArray(aiGameStarts).forEach((rec) => {
      if (!rec) return;
      const isRecommended = rec.action === 'open_now' || rec.action === 'open_soon';
      const recCount = asNumber(rec.waitlist_count, 0);
      const recTables = asNumber(rec.active_tables, 0);
      if (!isRecommended && !(recCount >= 4 && recTables === 0)) return;

      const gt = String(rec.game_type || '').trim().toUpperCase();
      if (!gt) return;
      // The AI recommendation is per game type only. Attach it to the largest
      // waiting list of that type that has NO game running, and show that
      // list's own count: a game-type total pinned to a list that is already
      // dealing told the desk to open a game it already had (QA 2026-12-07).
      const matchedGroup = waitingGroups.find(
        (g) => normGameType(g.gameType) === normGameType(gt) && !openGameKeys.keys.has(g.key)
      );
      if (!matchedGroup) return;
      const key = matchedGroup.key;
      if (seen.has(key)) return;
      seen.add(key);

      items.push({
        key,
        gameType: matchedGroup.gameType,
        stakes: matchedGroup.stakes,
        label: matchedGroup.label,
        waitingCount: matchedGroup.count,
        badge: 'Ready To Open',
      });
    });

    return items.slice(0, 3);
  }, [waitingGroups, openGameKeys, aiGameStarts]);

  const handleTogglePa = () => {
    const next = togglePaEnabled();
    setPaOn(next);
    if (typeof onToast === 'function') {
      onToast({
        type: 'success',
        text: next ? 'PA Voice Paging Enabled' : 'PA Voice Paging Disabled',
      });
    }
  };

  const handleTestPa = () => {
    const spoken = announceCustom(
      'Attention Poker Players. Club Commander Room Paging Is Online.',
      { force: true, clipKey: 'seats_open', voiceId: announcerVoice }
    );
    if (typeof onToast === 'function') {
      onToast({
        type: 'success',
        text: spoken ? 'Test PA Announcement Sent' : 'Test PA Chime Played',
      });
    }
  };

  const handleRefreshAll = () => {
    loadAiTelemetry();
    if (typeof onRefresh === 'function') onRefresh();
  };

  return (
    <section
      aria-label="Desk Power Panel"
      style={{
        background: '#0A1829',
        borderBottom: '1px solid #2A4560',
        padding: '8px 16px',
        color: '#F2F7FF',
      }}
    >
      {/* Compact Header Row */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '12px',
              fontWeight: 800,
              color: '#F2F7FF',
              letterSpacing: '0.4px',
              textTransform: 'uppercase',
            }}
          >
            <Radio size={14} color="#F2F7FF" />
            Desk Power Bar
          </span>

          {/* PA Voice Paging Toggle */}
          <button
            type="button"
            onClick={handleTogglePa}
            aria-pressed={paOn}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '5px 10px',
              borderRadius: '6px',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
              background: paOn ? 'rgba(16, 84, 174,0.2)' : '#132A42',
              border: `1px solid ${paOn ? '#1054AE' : '#445E77'}`,
              color: paOn ? '#F2F7FF' : '#BDD0E2',
            }}
          >
            {paOn ? <Volume2 size={14} /> : <VolumeX size={14} />}
            {paOn ? 'PA Voice On' : 'PA Voice Off'}
          </button>

          {paOn && audioLockState === 'locked' && (
            <SatinButton
              type="button"
              variant="primary"
              size="sm"
              onClick={() => {
                armRoomAudio(announcerVoice);
                setAudioLockState(getAudioUnlockState());
                onToast?.({ type: 'success', text: 'Room Audio Armed.' });
              }}
              className="min-h-[44px] sm:min-h-[30px]"
              style={{ padding: '4px 10px', fontSize: '11px', fontWeight: 700 }}
            >
              Tap To Arm Audio
            </SatinButton>
          )}

          {/* Announcer Voice Selector */}
          <select
            aria-label="Announcer Voice"
            value={announcerVoice}
            onChange={(e) => {
              const nextVoice = setSelectedAnnouncerVoice(e.target.value);
              setAnnouncerVoice(nextVoice);
              preloadAnnouncerVoice(nextVoice).catch(() => {});
            }}
            style={{
              padding: '5px 8px',
              borderRadius: '6px',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
              background: '#132A42',
              border: '1px solid #2A4560',
              color: '#F2F7FF',
            }}
          >
            {ANNOUNCER_VOICES.map((v) => (
              <option key={v.id} value={v.id}>{v.label}</option>
            ))}
          </select>

          {/* 1-Tap Test PA */}
          <button
            type="button"
            onClick={handleTestPa}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '5px 10px',
              borderRadius: '6px',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
              background: '#132A42',
              border: '1px solid #1054AE',
              color: '#F2F7FF',
            }}
          >
            <Volume2 size={13} />
            Test PA
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={loadingAi}
            aria-label="Refresh Live Telemetry"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '5px 9px',
              borderRadius: '6px',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
              background: '#132A42',
              border: '1px solid #2A4560',
              color: '#BDD0E2',
              opacity: loadingAi ? 0.65 : 1,
            }}
          >
            <RefreshCw size={13} className={loadingAi ? 'animate-spin' : ''} />
            Sync
          </button>

          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expand Desk Power Panel' : 'Collapse Desk Power Panel'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '5px 9px',
              borderRadius: '6px',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
              background: '#132A42',
              border: '1px solid #2A4560',
              color: '#F2F7FF',
            }}
          >
            {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            {collapsed ? 'Show Radar' : 'Hide Radar'}
          </button>
        </div>
      </div>

      {/* Collapsible Telemetry & AI Radar Body */}
      {!collapsed && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            marginTop: '8px',
            paddingTop: '8px',
            borderTop: '1px solid #132A42',
          }}
        >
          {/* Live Wait-Time ETA Pills */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                fontSize: '12px',
                fontWeight: 700,
                color: '#9FB3C8',
                marginRight: '2px',
              }}
            >
              <Clock size={13} color="#F2F7FF" />
              Wait ETA:
            </span>

            {etaPills.length === 0 ? (
              <span style={{ fontSize: '12px', color: '#9FB3C8', fontWeight: 600 }}>
                No Active Waitlist Queues
              </span>
            ) : (
              etaPills.map((pill) => (
                <span
                  key={pill.key}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '4px 10px',
                    borderRadius: '999px',
                    background: '#132A42',
                    border: '1px solid #2A4560',
                    fontSize: '12px',
                    fontWeight: 700,
                    color: '#F2F7FF',
                  }}
                >
                  <span style={{ color: '#F2F7FF' }}>{pill.label}</span>
                  <span style={{ color: '#9FB3C8' }}>
                    {pill.waitingCount} Waiting
                  </span>
                  <span style={{ color: '#F2F7FF' }}>
                    ~{pill.etaMinutes} Min
                  </span>
                </span>
              ))
            )}
          </div>

          {/* AI Game-Start Radar Banner */}
          {radarItems.length > 0 && (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: '8px',
                padding: '8px 10px',
                borderRadius: '8px',
                background: 'rgba(16, 84, 174,0.12)',
                border: '1px solid #1054AE',
              }}
            >
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  fontSize: '12px',
                  fontWeight: 800,
                  color: '#F2F7FF',
                  letterSpacing: '0.3px',
                }}
              >
                <Sparkles size={14} color="#F2F7FF" />
                Game-Start Radar
              </span>

              {radarItems.map((item) => (
                <div
                  key={item.key}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '4px 8px',
                    borderRadius: '6px',
                    background: '#040D18',
                    border: '1px solid #2A4560',
                  }}
                >
                  <span
                    style={{
                      padding: '2px 7px',
                      borderRadius: '4px',
                      background: 'rgba(16, 84, 174,0.18)',
                      border: '1px solid #1054AE',
                      color: '#F2F7FF',
                      fontSize: '12px',
                      fontWeight: 800,
                    }}
                  >
                    {item.badge}
                  </span>
                  <span style={{ fontSize: '12px', fontWeight: 700, color: '#F2F7FF' }}>
                    {item.label} ({item.waitingCount} Waiting)
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof onOpenGamePrompt === 'function') {
                        onOpenGamePrompt(item.gameType, item.stakes);
                      }
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '4px 10px',
                      borderRadius: '6px',
                      background: '#1054AE',
                      border: '1px solid #1054AE',
                      color: '#F2F7FF',
                      fontSize: '12px',
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    <PlusCircle size={13} />
                    Open Game
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
