/**
 * Venue-Wide Default Announcer Voice, Voice Routing, Custom PA Clips,
 * Tournament Auto-Pause Guardrails & Stream Deck Token Panel.
 * Dynamically loaded (ssr: false) on pages/commander/settings.js to preserve
 * /commander/settings first-load JS budget headroom.
 */
import { useState } from 'react';
import { Volume2, Pause, Plus, Trash2, KeyRound, Copy, Radio, Sliders, Download, Clock } from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import { apiData } from '../../../lib/commander/apiShape';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import {
  ANNOUNCER_VOICES,
  DEFAULT_ANNOUNCER_VOICE,
  previewAnnouncerVoice,
} from '../../../lib/commander/announcementVoices';
import { buildStreamDeckProfile } from '../../../lib/commander/streamDeckProfile';

const PA_CHIME_PRESETS = [
  { value: 'none', label: 'None (Voice Only)' },
  { value: 'classic_chime', label: 'Classic Chime' },
  { value: 'wsop_bell', label: 'Tournament Bell' },
  { value: 'soft_gong', label: 'Soft Gong' },
];

const PA_EQ_PRESETS = [
  { value: 'standard', label: 'Standard Room' },
  { value: 'crowded_room', label: 'Crowded Room (Voice Clarity Boost)' },
  { value: 'large_hall', label: 'Large Hall (De-Boom + Presence)' },
];

const PANEL_VOICES = ANNOUNCER_VOICES.some((v) => v.id === 'mateo')
  ? ANNOUNCER_VOICES
  : [
      ...ANNOUNCER_VOICES,
      {
        id: 'mateo',
        label: 'Mateo',
        tagline: 'Bilingual Spanish Floor Host',
      },
    ];

const VALID_VOICE_SET = new Set(['gideon', 'helena', 'fraser', 'mateo']);

const TOURNAMENT_TYPE_ROWS = [
  { key: 'main_event', label: 'Main Event' },
  { key: 'turbo', label: 'Turbo' },
  { key: 'bounty', label: 'Bounty' },
  { key: 'freeroll', label: 'Freeroll' },
  { key: 'satellite', label: 'Satellite' },
  { key: 'high_roller', label: 'High Roller' },
];

const REDRAW_PRESETS = [27, 18, 9];
const CUSTOM_CLIP_URL_RE = /^(?:https:\/\/[^\s"'<>]+|\/audio\/[A-Za-z0-9/_.-]+)\.(?:mp3|wav|ogg|m4a)$/i;

function normalizePanelVoice(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  return VALID_VOICE_SET.has(clean) ? clean : DEFAULT_ANNOUNCER_VOICE;
}

function buildNormalizedRules(rules) {
  const src = rules && typeof rules === 'object' && !Array.isArray(rules) ? rules : {};
  const redraw = Array.isArray(src.redraw_at_players)
    ? [...new Set(src.redraw_at_players.map(Number).filter((n) => Number.isInteger(n) && n >= 2 && n <= 99))]
        .sort((a, b) => b - a)
        .slice(0, 6)
    : [];
  const pct = Number(src.stop_at_players_pct);
  const lvl = Number(src.stop_at_level);
  return {
    on_final_table: Boolean(src.on_final_table),
    on_final_level_end: Boolean(src.on_final_level_end),
    on_emergency: Boolean(src.on_emergency),
    on_late_reg_close: Boolean(src.on_late_reg_close),
    on_bubble: Boolean(src.on_bubble),
    redraw_at_players: redraw,
    stop_at_players_pct: Number.isFinite(pct) && pct >= 1 && pct <= 50 ? Math.round(pct * 100) / 100 : 0,
    stop_at_level: Number.isInteger(lvl) && lvl >= 1 && lvl <= 100 ? lvl : 0,
  };
}

export default function AnnouncerClockSettingsPanel({
  settings = {},
  controlsDisabled = false,
  onChange,
  onError,
  onSuccess,
  onStreamDeckRotated,
}) {
  const voiceId = normalizePanelVoice(settings.default_announcer_voice || DEFAULT_ANNOUNCER_VOICE);
  const rules = buildNormalizedRules(settings.auto_pause_rules);
  const voiceByType = settings.voice_by_tournament_type && typeof settings.voice_by_tournament_type === 'object'
    ? settings.voice_by_tournament_type
    : {};
  const voiceByZone = settings.voice_by_zone && typeof settings.voice_by_zone === 'object'
    ? settings.voice_by_zone
    : {};
  const customClips = Array.isArray(settings.custom_pa_clips) ? settings.custom_pa_clips : [];
  const paChimePreset = PA_CHIME_PRESETS.some((p) => p.value === settings.pa_chime_preset)
    ? settings.pa_chime_preset
    : 'classic_chime';
  const paEqPreset = PA_EQ_PRESETS.some((p) => p.value === settings.pa_eq_preset)
    ? settings.pa_eq_preset
    : 'standard';
  const shotClockCouplePause = Boolean(settings.shot_clock_couple_pause);
  const scheduledAnnouncements = Array.isArray(settings.pa_schedule)
    ? settings.pa_schedule
    : (Array.isArray(settings.pa_scheduled_announcements) ? settings.pa_scheduled_announcements : []);

  const [newZoneName, setNewZoneName] = useState('');
  const [newZoneVoice, setNewZoneVoice] = useState('helena');
  const [newClipLabel, setNewClipLabel] = useState('');
  const [newClipUrl, setNewClipUrl] = useState('');
  const [newSchedLabel, setNewSchedLabel] = useState('');
  const [newSchedTime, setNewSchedTime] = useState('19:00');
  const [newSchedMessage, setNewSchedMessage] = useState('');
  const [customRedrawCount, setCustomRedrawCount] = useState('');
  const [rotatingToken, setRotatingToken] = useState(false);
  const [issuedStreamDeckToken, setIssuedStreamDeckToken] = useState(null);

  const updateRule = (key, value) => {
    onChange?.('auto_pause_rules', buildNormalizedRules({
      ...rules,
      [key]: value,
    }));
  };

  const toggleRedrawCount = (count) => {
    const exists = rules.redraw_at_players.includes(count);
    const nextList = exists
      ? rules.redraw_at_players.filter((n) => n !== count)
      : [...rules.redraw_at_players, count];
    if (!exists && nextList.length > 6) {
      onError?.('Up To 6 Table Redraw Player Counts Can Be Configured.');
      return;
    }
    updateRule('redraw_at_players', nextList);
  };

  const handleAddCustomRedraw = () => {
    const parsed = Number(customRedrawCount);
    if (!Number.isInteger(parsed) || parsed < 2 || parsed > 99) {
      onError?.('Enter A Player Count Between 2 And 99.');
      return;
    }
    if (!rules.redraw_at_players.includes(parsed) && rules.redraw_at_players.length >= 6) {
      onError?.('Up To 6 Table Redraw Player Counts Can Be Configured.');
      return;
    }
    updateRule('redraw_at_players', [...rules.redraw_at_players, parsed]);
    setCustomRedrawCount('');
  };

  const handleTypeVoiceChange = (typeKey, selectedVoice) => {
    const next = { ...voiceByType };
    if (!selectedVoice) {
      delete next[typeKey];
    } else {
      next[typeKey] = normalizePanelVoice(selectedVoice);
    }
    onChange?.('voice_by_tournament_type', next);
  };

  const handleAddZoneVoice = () => {
    const cleanZone = newZoneName.trim().slice(0, 60);
    if (!cleanZone) {
      onError?.('Enter A TV Zone Name Before Adding A Voice Override.');
      return;
    }
    const next = {
      ...voiceByZone,
      [cleanZone]: normalizePanelVoice(newZoneVoice),
    };
    onChange?.('voice_by_zone', next);
    setNewZoneName('');
  };

  const handleRemoveZoneVoice = (zoneKey) => {
    const next = { ...voiceByZone };
    delete next[zoneKey];
    onChange?.('voice_by_zone', next);
  };

  const handleAddCustomClip = () => {
    if (customClips.length >= 8) {
      onError?.('Maximum Of 8 Custom PA Audio Clips Reached.');
      return;
    }
    const cleanLabel = newClipLabel.trim().slice(0, 80);
    const cleanUrl = newClipUrl.trim();
    if (!cleanLabel) {
      onError?.('Enter A Label For The Custom PA Audio Clip.');
      return;
    }
    if (!cleanUrl || cleanUrl.length > 500 || cleanUrl.includes('..') || !CUSTOM_CLIP_URL_RE.test(cleanUrl)) {
      onError?.('Clip URL Must Start With https:// Or /audio/ And End In .mp3, .wav, .ogg, Or .m4a.');
      return;
    }
    const slugBase = cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'clip';
    let candidateId = slugBase;
    let suffix = 2;
    const existingIds = new Set(customClips.map((c) => String(c.id)));
    while (existingIds.has(candidateId)) {
      candidateId = `${slugBase}_${suffix}`;
      suffix += 1;
    }
    onChange?.('custom_pa_clips', [
      ...customClips,
      { id: candidateId, label: cleanLabel, url: cleanUrl },
    ]);
    setNewClipLabel('');
    setNewClipUrl('');
  };

  const handleRemoveCustomClip = (clipId) => {
    onChange?.('custom_pa_clips', customClips.filter((c) => String(c.id) !== String(clipId)));
  };

  const handleRotateStreamDeckToken = async () => {
    if (controlsDisabled || rotatingToken) return;
    setRotatingToken(true);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rotate_stream_deck_token' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success || !json?.data?.token) {
        const msg = typeof json?.error === 'string'
          ? json.error
          : (json?.error?.message || 'Failed To Rotate Stream Deck Token.');
        onError?.(msg);
        return;
      }
      const issued = apiData(json);
      setIssuedStreamDeckToken(issued?.token || '');
      onStreamDeckRotated?.();
      onSuccess?.('New Stream Deck Token Generated. Copy It Now, It Is Shown Only Once.');
    } catch {
      onError?.('Network Error Rotating Stream Deck Token.');
    } finally {
      setRotatingToken(false);
    }
  };

  const handleCopyStreamDeckToken = async () => {
    if (!issuedStreamDeckToken) return;
    try {
      await navigator.clipboard.writeText(issuedStreamDeckToken);
      onSuccess?.('Stream Deck Token Copied To Clipboard.');
    } catch {
      onError?.('Clipboard Unavailable. Copy The Token Manually.');
    }
  };

  const handleDownloadStreamDeckProfile = () => {
    try {
      const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
      const profile = buildStreamDeckProfile({
        baseUrl: origin,
        venueId: settings.venue_id || '',
        venueName: settings.venue_name || 'Club Commander',
        token: issuedStreamDeckToken || 'YOUR_STREAM_DECK_TOKEN',
        customClips,
      });
      const jsonText = typeof profile === 'string' ? profile : JSON.stringify(profile, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'club-commander-stream-deck-profile.json';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      onSuccess?.('Stream Deck Profile Downloaded.');
    } catch {
      onError?.('Unable To Generate Stream Deck Profile.');
    }
  };

  const handleAddScheduledAnnouncement = () => {
    if (scheduledAnnouncements.length >= 16) {
      onError?.('Maximum Of 16 Scheduled PA Announcements Reached.');
      return;
    }
    const cleanLabel = newSchedLabel.trim().slice(0, 60);
    const cleanTime = newSchedTime.trim();
    const cleanMessage = newSchedMessage.trim().slice(0, 240);
    if (!cleanLabel) {
      onError?.('Enter A Label For The Scheduled PA Announcement.');
      return;
    }
    if (!/^\d{2}:\d{2}$/.test(cleanTime)) {
      onError?.('Enter Time In HH:MM 24-Hour Format.');
      return;
    }
    if (!cleanMessage) {
      onError?.('Enter The Spoken Message For The Scheduled PA Announcement.');
      return;
    }
    const id = `pa_sched_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    onChange?.('pa_schedule', [
      ...scheduledAnnouncements,
      { id, label: cleanLabel, time_hhmm: cleanTime, message: cleanMessage, enabled: true },
    ]);
    setNewSchedLabel('');
    setNewSchedMessage('');
  };

  const handleToggleScheduledAnnouncement = (schedId) => {
    onChange?.(
      'pa_schedule',
      scheduledAnnouncements.map((item) => (
        String(item.id) === String(schedId) ? { ...item, enabled: item.enabled === false } : item
      ))
    );
  };

  const handleRemoveScheduledAnnouncement = (schedId) => {
    onChange?.(
      'pa_schedule',
      scheduledAnnouncements.filter((item) => String(item.id) !== String(schedId))
    );
  };

  return (
    <div className="p-4 pt-4 border-t border-[#445E77]/60 space-y-5" data-testid="announcer-clock-settings-panel">
      <div>
        <h3 className="text-sm font-semibold text-white flex items-center gap-2">
          <Volume2 className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          Room Announcer Voice
        </h3>
        <p className="text-xs text-[#BDD0E2] mt-0.5">
          Default Studio Human Voice Inherited By Tournament Clocks, TD Tablets, And Brush Desks.
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <select
            aria-label="Room Default Announcer Voice"
            value={voiceId}
            disabled={controlsDisabled}
            onChange={(e) => {
              const nextVoice = normalizePanelVoice(e.target.value);
              onChange?.('default_announcer_voice', nextVoice);
            }}
            className="flex-1 min-w-[220px] min-h-[42px] px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77] text-sm font-semibold text-[#F2F7FF] disabled:opacity-50"
          >
            {PANEL_VOICES.map((v) => (
              <option key={v.id} value={v.id}>{v.label} - {v.tagline}</option>
            ))}
          </select>
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              const ok = previewAnnouncerVoice(voiceId);
              if (!ok) onError?.('Audio Playback Unavailable In This Browser.');
            }}
            className="min-h-[44px] sm:min-h-[42px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
          >
            <Volume2 className="w-4 h-4" aria-hidden="true" />
            Preview
          </SatinButton>
        </div>
      </div>

      {/* Voice Routing By Tournament Type & TV Zone */}
      <div className="pt-3 border-t border-[#445E77]/40 space-y-3">
        <h3 className="text-sm font-semibold text-white flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          Voice Routing By Event Type &amp; Zone
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {TOURNAMENT_TYPE_ROWS.map((row) => (
            <div key={row.key} className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#040D18] border border-[#2A4560]">
              <span className="text-xs font-semibold text-[#F2F7FF]">{row.label}</span>
              <select
                aria-label={`${row.label} Announcer Voice`}
                value={voiceByType[row.key] || ''}
                disabled={controlsDisabled}
                onChange={(e) => handleTypeVoiceChange(row.key, e.target.value)}
                className="min-h-[34px] px-2.5 py-1 rounded bg-[#0A1829] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] disabled:opacity-50"
              >
                <option value="">Room Default</option>
                {PANEL_VOICES.map((v) => (
                  <option key={v.id} value={v.id}>{v.label}</option>
                ))}
              </select>
            </div>
          ))}
        </div>

        <div className="space-y-2">
          <p className="text-xs font-semibold text-[#BDD0E2]">TV Zone Voice Overrides</p>
          {Object.keys(voiceByZone).length > 0 && (
            <div className="flex flex-wrap gap-2">
              {Object.entries(voiceByZone).map(([zoneKey, zVoice]) => {
                const vMeta = PANEL_VOICES.find((v) => v.id === zVoice);
                return (
                  <div
                    key={zoneKey}
                    className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF]"
                  >
                    <span className="font-semibold">{zoneKey}: {vMeta ? vMeta.label : zVoice}</span>
                    {!controlsDisabled && (
                      <SatinButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove ${zoneKey} Voice Override`}
                        onClick={() => handleRemoveZoneVoice(zoneKey)}
                        className="px-1.5 py-0.5 text-xs"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </SatinButton>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={newZoneName}
              disabled={controlsDisabled}
              onChange={(e) => setNewZoneName(e.target.value)}
              placeholder="TV Zone Name (Example: High Limit)"
              aria-label="TV Zone Name For Voice Routing"
              maxLength={60}
              className="flex-1 min-w-[180px] min-h-[38px] px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF] placeholder-[#9FB3C8] disabled:opacity-50"
            />
            <select
              aria-label="Zone Override Voice"
              value={newZoneVoice}
              disabled={controlsDisabled}
              onChange={(e) => setNewZoneVoice(normalizePanelVoice(e.target.value))}
              className="min-h-[38px] px-2.5 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] disabled:opacity-50"
            >
              {PANEL_VOICES.map((v) => (
                <option key={v.id} value={v.id}>{v.label}</option>
              ))}
            </select>
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              disabled={controlsDisabled}
              onClick={handleAddZoneVoice}
              className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-semibold inline-flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Add Zone Voice
            </SatinButton>
          </div>
        </div>
      </div>

      {/* Custom PA Clips */}
      <div className="pt-3 border-t border-[#445E77]/40 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Radio className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            Custom PA Audio Clips
          </h3>
          <span className="text-xs text-[#9FB3C8]">{customClips.length}/8 Clips</span>
        </div>
        <p className="text-xs text-[#BDD0E2]">
          Register Up To 8 Room Audio Clips (https:// Or /audio/ Ending In .mp3, .wav, .ogg, Or .m4a) For TD &amp; Stream Deck Broadcasts.
        </p>
        {customClips.length > 0 && (
          <div className="space-y-1.5">
            {customClips.map((clip) => (
              <div
                key={clip.id}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#040D18] border border-[#2A4560] text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-[#F2F7FF] truncate">{clip.label}</div>
                  <div className="text-[#9FB3C8] truncate">{clip.id} · {clip.url}</div>
                </div>
                {!controlsDisabled && (
                  <SatinButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${clip.label}`}
                    onClick={() => handleRemoveCustomClip(clip.id)}
                    className="px-2 py-1 text-xs shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </SatinButton>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={newClipLabel}
            disabled={controlsDisabled || customClips.length >= 8}
            onChange={(e) => setNewClipLabel(e.target.value)}
            placeholder="Clip Label (Example: Dinner Break Bell)"
            aria-label="Custom PA Clip Label"
            maxLength={80}
            className="flex-1 min-w-[160px] min-h-[38px] px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF] placeholder-[#9FB3C8] disabled:opacity-50"
          />
          <input
            type="text"
            value={newClipUrl}
            disabled={controlsDisabled || customClips.length >= 8}
            onChange={(e) => setNewClipUrl(e.target.value)}
            placeholder="https://... Or /audio/custom.mp3"
            aria-label="Custom PA Clip Audio URL"
            maxLength={500}
            className="flex-1 min-w-[200px] min-h-[38px] px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF] placeholder-[#9FB3C8] disabled:opacity-50"
          />
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            disabled={controlsDisabled || customClips.length >= 8}
            onClick={handleAddCustomClip}
            className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-semibold inline-flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Add Clip
          </SatinButton>
        </div>
      </div>

      {/* Tournament Auto-Pause Guardrails */}
      <div className="pt-3 border-t border-[#445E77]/40 space-y-2.5">
        <h3 className="text-sm font-semibold text-white flex items-center gap-2">
          <Pause className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          Tournament Auto-Pause Guardrails
        </h3>
        <label className="flex items-center gap-2.5 text-sm text-[#F2F7FF] cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(rules.on_final_table)}
            disabled={controlsDisabled}
            onChange={(e) => updateRule('on_final_table', e.target.checked)}
            className="w-4 h-4 accent-[#1054AE]"
          />
          <span>Auto-Pause Clock When Final Table Redraw Begins</span>
        </label>
        <label className="flex items-center gap-2.5 text-sm text-[#F2F7FF] cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(rules.on_final_level_end)}
            disabled={controlsDisabled}
            onChange={(e) => updateRule('on_final_level_end', e.target.checked)}
            className="w-4 h-4 accent-[#1054AE]"
          />
          <span>Auto-Pause Clock When Final Scheduled Level Reaches Zero</span>
        </label>
        <label className="flex items-center gap-2.5 text-sm text-[#F2F7FF] cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(rules.on_emergency)}
            disabled={controlsDisabled}
            onChange={(e) => updateRule('on_emergency', e.target.checked)}
            className="w-4 h-4 accent-[#1054AE]"
          />
          <span>Auto-Pause Clock When Room Emergency Alert Triggers</span>
        </label>
        <label className="flex items-center gap-2.5 text-sm text-[#F2F7FF] cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(rules.on_late_reg_close)}
            disabled={controlsDisabled}
            onChange={(e) => updateRule('on_late_reg_close', e.target.checked)}
            className="w-4 h-4 accent-[#1054AE]"
          />
          <span>Auto-Pause Clock When Late Registration Closes For Prize Pool Verification</span>
        </label>
        <label className="flex items-center gap-2.5 text-sm text-[#F2F7FF] cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(rules.on_bubble)}
            disabled={controlsDisabled}
            onChange={(e) => updateRule('on_bubble', e.target.checked)}
            className="w-4 h-4 accent-[#1054AE]"
          />
          <span>Auto-Pause Clock &amp; Activate Hand-For-Hand On Stone Bubble</span>
        </label>

        <div className="pt-2 space-y-2">
          <p className="text-xs font-semibold text-[#BDD0E2]">Auto-Pause At Table Redraw Player Counts (2 To 99 Players)</p>
          <div className="flex flex-wrap items-center gap-2">
            {REDRAW_PRESETS.map((presetCount) => (
              <SatinChip
                key={presetCount}
                selected={rules.redraw_at_players.includes(presetCount)}
                disabled={controlsDisabled}
                onClick={() => toggleRedrawCount(presetCount)}
                className="px-3 py-1.5 text-xs font-semibold"
              >
                {presetCount} Players
              </SatinChip>
            ))}
            {rules.redraw_at_players
              .filter((c) => !REDRAW_PRESETS.includes(c))
              .map((customCount) => (
                <SatinChip
                  key={customCount}
                  selected={true}
                  disabled={controlsDisabled}
                  onClick={() => toggleRedrawCount(customCount)}
                  className="px-3 py-1.5 text-xs font-semibold"
                >
                  {customCount} Players
                </SatinChip>
              ))}
            <input
              type="number"
              min={2}
              max={99}
              value={customRedrawCount}
              disabled={controlsDisabled}
              onChange={(e) => setCustomRedrawCount(e.target.value)}
              placeholder="Count"
              aria-label="Custom Redraw Player Count"
              className="w-24 min-h-[34px] px-2.5 py-1 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-center text-[#F2F7FF] placeholder-[#9FB3C8] disabled:opacity-50"
            />
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              disabled={controlsDisabled}
              onClick={handleAddCustomRedraw}
              className="min-h-[44px] sm:min-h-[34px] px-2.5 text-xs font-semibold"
            >
              Add Count
            </SatinButton>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#040D18] border border-[#2A4560]">
            <div>
              <p className="text-xs font-semibold text-[#F2F7FF]">Day 1 Stop At % Of Field</p>
              <p className="text-xs text-[#9FB3C8]">0 For Off, Or 1 To 50%</p>
            </div>
            <input
              type="number"
              min={0}
              max={50}
              value={rules.stop_at_players_pct}
              disabled={controlsDisabled}
              aria-label="Day 1 Stop Player Percentage"
              onChange={(e) => {
                const raw = e.target.value === '' ? 0 : Number(e.target.value);
                const clamped = Number.isFinite(raw) && raw >= 1 ? Math.min(50, raw) : 0;
                updateRule('stop_at_players_pct', clamped);
              }}
              className="w-20 min-h-[36px] px-2 py-1 rounded bg-[#0A1829] border border-[#445E77] text-xs text-center font-semibold text-[#F2F7FF] disabled:opacity-50"
            />
          </div>
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#040D18] border border-[#2A4560]">
            <div>
              <p className="text-xs font-semibold text-[#F2F7FF]">Day 1 Stop After Level</p>
              <p className="text-xs text-[#9FB3C8]">0 For Off, Or Level 1 To 100</p>
            </div>
            <input
              type="number"
              min={0}
              max={100}
              step={1}
              value={rules.stop_at_level}
              disabled={controlsDisabled}
              aria-label="Day 1 Stop Playing Level"
              onChange={(e) => {
                const raw = e.target.value === '' ? 0 : Math.round(Number(e.target.value));
                const clamped = Number.isInteger(raw) && raw >= 1 ? Math.min(100, raw) : 0;
                updateRule('stop_at_level', clamped);
              }}
              className="w-20 min-h-[36px] px-2 py-1 rounded bg-[#0A1829] border border-[#445E77] text-xs text-center font-semibold text-[#F2F7FF] disabled:opacity-50"
            />
          </div>
        </div>
      </div>

      {/* Pre-Announcement Chime, Room Acoustics EQ & Shot-Clock Coupling */}
      <div className="pt-3 border-t border-[#445E77]/40 space-y-3">
        <h3 className="text-sm font-semibold text-white flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          Room PA Chime, Acoustics EQ &amp; Shot-Clock Coupling
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="pa-chime-preset-select" className="block text-xs font-semibold text-[#BDD0E2]">
              Pre-Announcement Chime
            </label>
            <select
              id="pa-chime-preset-select"
              data-testid="settings-pa-chime-preset"
              value={paChimePreset}
              disabled={controlsDisabled}
              onChange={(e) => onChange?.('pa_chime_preset', e.target.value)}
              className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] disabled:opacity-50"
            >
              {PA_CHIME_PRESETS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="pa-eq-preset-select" className="block text-xs font-semibold text-[#BDD0E2]">
              Room Acoustics EQ
            </label>
            <select
              id="pa-eq-preset-select"
              data-testid="settings-pa-eq-preset"
              value={paEqPreset}
              disabled={controlsDisabled}
              onChange={(e) => onChange?.('pa_eq_preset', e.target.value)}
              className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] disabled:opacity-50"
            >
              {PA_EQ_PRESETS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>
        </div>
        <label className="flex items-center gap-2.5 text-sm text-[#F2F7FF] cursor-pointer">
          <input
            type="checkbox"
            data-testid="settings-shot-clock-couple-pause"
            checked={shotClockCouplePause}
            disabled={controlsDisabled}
            onChange={(e) => onChange?.('shot_clock_couple_pause', e.target.checked)}
            className="w-4 h-4 accent-[#1054AE]"
          />
          <span>Couple Table Shot-Clocks To Tournament Pause</span>
        </label>
      </div>

      {/* Room PA Scheduler */}
      <div className="pt-3 border-t border-[#445E77]/40 space-y-2.5" data-testid="settings-pa-scheduler">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            Room PA Scheduler
          </h3>
          <span className="text-xs text-[#9FB3C8]">{scheduledAnnouncements.length}/16 Scheduled</span>
        </div>
        <p className="text-xs text-[#BDD0E2]">
          Schedule Daily Non-Clock Announcements (Promotions, High Hand Reminders, Or Kitchen Last Call) On The Primary PA TV.
        </p>
        {scheduledAnnouncements.length > 0 && (
          <div className="space-y-1.5">
            {scheduledAnnouncements.map((item) => {
              const enabled = item.enabled !== false;
              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#040D18] border border-[#2A4560] text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-[#F2F7FF] truncate">
                      <span className="font-mono text-[#BDD0E2] mr-2">{item.time_hhmm || item.time}</span>
                      {item.label}
                    </div>
                    <div className="text-[#9FB3C8] truncate">{item.message}</div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <SatinChip
                      selected={enabled}
                      disabled={controlsDisabled}
                      onClick={() => handleToggleScheduledAnnouncement(item.id)}
                      className="px-2.5 py-1 text-[11px] font-bold"
                    >
                      {enabled ? 'Active' : 'Paused'}
                    </SatinChip>
                    {!controlsDisabled && (
                      <SatinButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove ${item.label}`}
                        onClick={() => handleRemoveScheduledAnnouncement(item.id)}
                        className="px-1.5 py-1 text-xs"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </SatinButton>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={newSchedLabel}
            disabled={controlsDisabled || scheduledAnnouncements.length >= 16}
            onChange={(e) => setNewSchedLabel(e.target.value)}
            placeholder="Label (Example: High Hand)"
            aria-label="Scheduled PA Label"
            maxLength={60}
            className="flex-1 min-w-[140px] min-h-[38px] px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF] placeholder-[#9FB3C8] disabled:opacity-50"
          />
          <input
            type="time"
            value={newSchedTime}
            disabled={controlsDisabled || scheduledAnnouncements.length >= 16}
            onChange={(e) => setNewSchedTime(e.target.value)}
            aria-label="Scheduled PA Time"
            className="w-28 min-h-[38px] px-2.5 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs font-mono text-[#F2F7FF] disabled:opacity-50"
          />
          <input
            type="text"
            value={newSchedMessage}
            disabled={controlsDisabled || scheduledAnnouncements.length >= 16}
            onChange={(e) => setNewSchedMessage(e.target.value)}
            placeholder="Spoken Announcement Message"
            aria-label="Scheduled PA Message"
            maxLength={240}
            className="flex-[2] min-w-[200px] min-h-[38px] px-3 py-1.5 rounded-lg bg-[#040D18] border border-[#445E77] text-xs text-[#F2F7FF] placeholder-[#9FB3C8] disabled:opacity-50"
          />
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            disabled={controlsDisabled || scheduledAnnouncements.length >= 16}
            data-testid="settings-pa-scheduler-add"
            onClick={handleAddScheduledAnnouncement}
            className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-semibold inline-flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Add Schedule
          </SatinButton>
        </div>
      </div>

      {/* Physical Stream Deck / Bitfocus Companion Webhook */}
      <div className="pt-3 border-t border-[#445E77]/40 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
              Stream Deck &amp; Companion Webhook
            </h3>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              Hardware Token For Physical Stream Deck Buttons (Pause, Resume, Final Hands, And Room PA Clips).
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
            {settings.has_stream_deck_token ? 'Token Active' : 'No Token Configured'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            disabled={controlsDisabled || rotatingToken}
            onClick={handleRotateStreamDeckToken}
            className="min-h-[44px] sm:min-h-[38px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
          >
            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
            {rotatingToken
              ? 'Generating...'
              : (settings.has_stream_deck_token ? 'Rotate Stream Deck Token' : 'Generate Stream Deck Token')}
          </SatinButton>
          <SatinButton
            type="button"
            variant="primary"
            size="sm"
            data-testid="settings-download-stream-deck-profile"
            onClick={handleDownloadStreamDeckProfile}
            className="min-h-[44px] sm:min-h-[38px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Download Stream Deck Profile
          </SatinButton>
        </div>
        {issuedStreamDeckToken && (
          <div className="p-3 rounded-lg bg-[#040D18] border border-[#1054AE]/50 space-y-2">
            <p className="text-xs font-semibold text-[#F2F7FF]">
              One-Time Stream Deck Token (Copy Now, Never Shown Again):
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded bg-[#0A1829] border border-[#445E77] text-xs text-[#F2F7FF] break-all">
                {issuedStreamDeckToken}
              </code>
              <SatinButton
                type="button"
                variant="primary"
                size="sm"
                onClick={handleCopyStreamDeckToken}
                className="min-h-[44px] sm:min-h-[34px] px-3 text-xs font-bold inline-flex items-center gap-1"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                Copy Token
              </SatinButton>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
