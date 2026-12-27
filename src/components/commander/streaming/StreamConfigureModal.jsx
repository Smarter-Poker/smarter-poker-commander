/**
 * Lazy-loaded Feature Table Stream Configuration Modal (built on SatinDialog).
 */
import { useState, useEffect } from 'react';
import {
  Youtube,
  Twitch,
  Facebook,
  X,
  Copy,
  Check,
  Shield,
  ShieldAlert,
  Loader2,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { asArray } from '../../../lib/commander/apiShape';
import { streamDelayError, canDisableHoleCardLock } from '../../../lib/commander/streamSettings';
import {
  DELAY_PRESETS,
  OVERLAY_THEME_OPTIONS,
  mergeOverlayConfig,
  buildObsOverlayUrl,
  buildRfidStreamOverlayUrl,
  validateObsWsUrl,
} from './streamOverlayUtils';

const PLATFORMS = [
  { id: 'youtube', label: 'YouTube', icon: Youtube, color: '#EF4444' },
  { id: 'twitch', label: 'Twitch', icon: Twitch, color: '#F2F7FF' },
  { id: 'facebook', label: 'Facebook', icon: Facebook, color: '#F2F7FF' },
];

export default function StreamConfigureModal({
  stream,
  venueId,
  origin,
  staffRole,
  onSave,
  onClose,
  onCopyUrl,
}) {
  const initialOverlay = mergeOverlayConfig(stream.overlay_config);
  const [config, setConfig] = useState({
    platforms: asArray(stream.platforms),
    delay_minutes: stream.delay_minutes ?? 15,
    overlay_config: initialOverlay,
  });
  const [customDelayInput, setCustomDelayInput] = useState(String(stream.delay_minutes ?? 15));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedRfidKey, setCopiedRfidKey] = useState(false);

  useEffect(() => {
    function handleKeyDown(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const rfidActive = config.overlay_config.showHoleCards || config.overlay_config.rfidEnabled;
  const securityViolation = rfidActive && config.overlay_config.holeCardSecurityLock && Number(config.delay_minutes) < 15;
  const delayError = streamDelayError(customDelayInput, rfidActive && config.overlay_config.holeCardSecurityLock);
  const lockToggleBlocked = config.overlay_config.holeCardSecurityLock && !canDisableHoleCardLock(staffRole);
  const obsUrl = buildObsOverlayUrl(origin, venueId, stream, config);
  const rfidObsUrl = buildRfidStreamOverlayUrl({
    baseUrl: origin,
    tableId: stream.table_id,
    venueId,
    overlayKey: stream.obs_overlay_key || null,
  });

  function togglePlatform(platformId) {
    setConfig((prev) => ({
      ...prev,
      platforms: prev.platforms.includes(platformId)
        ? prev.platforms.filter((p) => p !== platformId)
        : [...prev.platforms, platformId],
    }));
  }

  function setDelay(mins) {
    const safeMins = Math.max(0, Math.min(120, Number(mins) || 0));
    setFormError(null);
    setConfig((prev) => ({ ...prev, delay_minutes: safeMins }));
    setCustomDelayInput(String(safeMins));
  }

  function updateOverlayField(key, value) {
    setFormError(null);
    setConfig((prev) => {
      const nextOverlay = { ...prev.overlay_config, [key]: value };
      if (key === 'obsWsUrl') nextOverlay.obs_ws_url = value;
      if (key === 'overlayTheme') nextOverlay.overlay_theme = value;
      let nextDelay = prev.delay_minutes;
      if ((key === 'showHoleCards' || key === 'rfidEnabled' || key === 'holeCardSecurityLock') && value === true) {
        const willBeRfid = nextOverlay.showHoleCards || nextOverlay.rfidEnabled;
        if (willBeRfid && nextOverlay.holeCardSecurityLock && Number(nextDelay) < 15) {
          nextDelay = 15;
          setCustomDelayInput('15');
        }
      }
      return { ...prev, delay_minutes: nextDelay, overlay_config: nextOverlay };
    });
  }

  async function handleSave() {
    if (saving) return;
    if (securityViolation) {
      setFormError('Hole-Card Security Lock Requires At Least 15 Minutes Delay.');
      return;
    }
    if (delayError) {
      setFormError(delayError);
      return;
    }
    const wsCheck = validateObsWsUrl(config.overlay_config.obsWsUrl);
    if (!wsCheck.ok) {
      setFormError(wsCheck.error);
      return;
    }
    setSaving(true);
    setFormError(null);
    const payload = {
      ...config,
      overlay_config: {
        ...config.overlay_config,
        obsWsUrl: wsCheck.value,
        obs_ws_url: wsCheck.value,
        overlay_theme: config.overlay_config.overlayTheme,
      },
    };
    const errMsg = await onSave(stream.table_id, payload);
    if (errMsg) {
      setFormError(errMsg);
    }
    setSaving(false);
  }

  function handleCopyObsInline() {
    onCopyUrl(obsUrl, stream.table_number);
    setCopiedKey(true);
    setTimeout(() => setCopiedKey(false), 2000);
  }

  function handleCopyRfidObsInline() {
    onCopyUrl(rfidObsUrl, stream.table_number);
    setCopiedRfidKey(true);
    setTimeout(() => setCopiedRfidKey(false), 2000);
  }

  return (
    <SatinDialog
      id="stream-configure"
      open={true}
      onDismiss={onClose}
      label={`Stream Settings For Table ${stream.table_number}`}
      sheetClassName="w-full max-w-lg p-6 max-h-[90vh] overflow-y-auto"
    >
      <div className="flex items-center justify-between mb-5">
        <div>
          <h2 className="text-xl font-bold text-white">Table {stream.table_number} Stream Settings</h2>
          <p className="text-xs text-[#93A9C0] mt-0.5">{stream.game_info || 'Feature Table Configuration'}</p>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={onClose}
          aria-label="Close Stream Settings"
          className="min-h-[44px] min-w-[44px] px-2 flex items-center justify-center"
        >
          <X className="w-5 h-5 text-[#BDD0E2]" />
        </SatinButton>
      </div>

      {formError && (
        <div className="mb-4 p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-sm text-[#EF4444] font-medium">
          {formError}
        </div>
      )}

      <div className="space-y-5">
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
              Broadcast Title
            </label>
            <input
              type="text"
              value={config.overlay_config.streamTitle}
              onChange={(e) => updateOverlayField('streamTitle', e.target.value)}
              placeholder="Friday High-Stakes Feature Table"
              className="cmd-input w-full text-sm min-h-[44px]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
              Public Watch URL
            </label>
            <input
              type="url"
              value={config.overlay_config.watchUrl}
              onChange={(e) => updateOverlayField('watchUrl', e.target.value)}
              placeholder="https://youtube.com/@club"
              className="cmd-input w-full text-sm min-h-[44px]"
            />
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
              RTMP Ingest Endpoint (Note For Your Crew)
            </label>
            <input
              type="text"
              value={config.overlay_config.rtmpIngestUrl}
              onChange={(e) => updateOverlayField('rtmpIngestUrl', e.target.value)}
              placeholder="rtmp://a.rtmp.youtube.com/live2"
              className="cmd-input w-full text-sm font-mono min-h-[44px]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-1.5">
              Overlay Theme Preset
            </label>
            <select
              value={config.overlay_config.overlayTheme}
              onChange={(e) => updateOverlayField('overlayTheme', e.target.value)}
              aria-label="Overlay Theme Preset"
              className="cmd-input w-full text-sm min-h-[44px]"
            >
              {OVERLAY_THEME_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
            Broadcast Platforms (Notes Only)
          </label>
          <p className="text-xs text-[#93A9C0] mb-2">
            Commander Does Not Send Video To These. Set Up Each Destination In OBS Or vMix.
          </p>
          <div className="flex gap-2">
            {PLATFORMS.map((platform) => {
              const Icon = platform.icon;
              const isSelected = config.platforms.includes(platform.id);
              return (
                <SatinButton
                  key={platform.id}
                  variant="card"
                  pressed={isSelected}
                  onClick={() => togglePlatform(platform.id)}
                  className="flex-1 min-h-[56px] py-2.5 flex flex-col items-center justify-center gap-1"
                >
                  <Icon className="w-5 h-5" style={{ color: isSelected ? platform.color : '#BDD0E2' }} />
                  <span className="text-xs font-semibold" style={{ color: isSelected ? platform.color : '#BDD0E2' }}>
                    {platform.label}
                  </span>
                </SatinButton>
              );
            })}
          </div>
        </div>

        <SatinPanel depth="inset" className="p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {securityViolation ? (
                <ShieldAlert className="w-5 h-5 text-[#EF4444]" />
              ) : (
                <Shield className="w-5 h-5 text-[#F2F7FF]" />
              )}
              <span className="text-sm font-semibold text-white">RFID / Hole-Card Security Lock</span>
            </div>
            <input
              type="checkbox"
              checked={config.overlay_config.holeCardSecurityLock}
              onChange={(e) => updateOverlayField('holeCardSecurityLock', e.target.checked)}
              disabled={lockToggleBlocked}
              aria-label="Enable Hole-Card Security Lock"
              className="w-5 h-5 rounded border-[#445E77] text-[#F2F7FF] disabled:opacity-50"
            />
          </div>
          {lockToggleBlocked && (
            <p className="text-xs text-[#93A9C0]">Only An Owner Or Manager Can Turn The Security Lock Off.</p>
          )}

          <label className="flex items-center justify-between text-sm text-[#BDD0E2]">
            <span>RFID Reader / Show Hole Cards</span>
            <input
              type="checkbox"
              checked={config.overlay_config.showHoleCards}
              onChange={(e) => {
                updateOverlayField('showHoleCards', e.target.checked);
                updateOverlayField('rfidEnabled', e.target.checked);
              }}
              className="w-5 h-5 rounded border-[#445E77] text-[#F2F7FF]"
            />
          </label>

          <div>
            <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
              Stream Delay (Minutes)
            </label>
            <div className="grid grid-cols-5 gap-1.5 mb-2">
              {DELAY_PRESETS.map((preset) => {
                const blocked = rfidActive && config.overlay_config.holeCardSecurityLock && preset.minutes < 15;
                return (
                  <SatinChip
                    key={preset.minutes}
                    selected={Number(config.delay_minutes) === preset.minutes}
                    disabled={blocked}
                    onClick={() => setDelay(preset.minutes)}
                    className="px-1.5 min-h-[44px] justify-center text-xs font-semibold"
                  >
                    {preset.label}
                  </SatinChip>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-[#93A9C0]">Custom Minutes:</span>
              <input
                type="number"
                min={rfidActive && config.overlay_config.holeCardSecurityLock ? 15 : 0}
                max={120}
                value={customDelayInput}
                onChange={(e) => {
                  setCustomDelayInput(e.target.value);
                  const n = parseInt(e.target.value, 10);
                  if (Number.isFinite(n)) setConfig((prev) => ({ ...prev, delay_minutes: n }));
                }}
                className="cmd-input w-24 text-sm text-center min-h-[44px]"
              />
              <span className="text-xs text-[#93A9C0]">(0 - 120m)</span>
            </div>
            {delayError && (
              <p className="text-xs text-[#EF4444] mt-1.5">{delayError}</p>
            )}
          </div>

          {rfidActive && config.overlay_config.holeCardSecurityLock && (
            <p className="text-xs text-[#F2F7FF]">
              Security Lock Active: Minimum 15-Minute Delay Enforced While Hole Cards Are Broadcast.
            </p>
          )}
        </SatinPanel>

        <SatinPanel depth="inset" className="p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#F2F7FF] uppercase tracking-wide">
              OBS / vMix Browser-Source Overlay URL
            </span>
            <SatinButton
              variant="primary"
              size="sm"
              onClick={handleCopyObsInline}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey ? 'Copied' : 'Copy URL'}
            </SatinButton>
          </div>
          <p className="text-xs font-mono text-[#BDD0E2] break-all bg-[#0A1829] p-2 rounded border border-[#2A4560]">
            {obsUrl}
          </p>
        </SatinPanel>

        <SatinPanel depth="inset" className="p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#F2F7FF] uppercase tracking-wide">
              Signed 1920x1080 RFID OBS Broadcast HUD URL
            </span>
            <SatinButton
              variant="primary"
              size="sm"
              onClick={handleCopyRfidObsInline}
              data-testid="modal-copy-rfid-obs-url-btn"
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              {copiedRfidKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedRfidKey ? 'Copied' : 'Copy 1920x1080 RFID OBS URL'}
            </SatinButton>
          </div>
          <p className="text-xs font-mono text-[#BDD0E2] break-all bg-[#0A1829] p-2 rounded border border-[#2A4560]">
            {rfidObsUrl}
          </p>
        </SatinPanel>

        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] uppercase tracking-wide mb-2">
            Overlay Graphics Layers
          </label>
          <div className="grid sm:grid-cols-2 gap-2">
            {[
              { key: 'showPotSize', label: 'Show Pot Size' },
              { key: 'showPlayerNames', label: 'Show Player Names' },
              { key: 'showChipCounts', label: 'Show Chip Counts' },
              { key: 'showBlinds', label: 'Show Blinds & Stakes' },
              { key: 'showClubLogo', label: 'Show Club Logo' },
              { key: 'showHighHandTicker', label: 'Show High-Hand Ticker' },
            ].map((option) => (
              <label
                key={option.key}
                className="flex items-center justify-between p-3 min-h-[44px] bg-[#040D18] border border-[#2A4560] rounded-lg cursor-pointer"
              >
                <span className="text-sm text-white">{option.label}</span>
                <input
                  type="checkbox"
                  checked={Boolean(config.overlay_config[option.key])}
                  onChange={(e) => updateOverlayField(option.key, e.target.checked)}
                  className="w-5 h-5 rounded border-[#445E77] text-[#F2F7FF]"
                />
              </label>
            ))}
          </div>
        </div>

        <div className="flex gap-3 pt-1">
          <SatinButton
            variant="secondary"
            onClick={onClose}
            className="flex-1 min-h-[48px] justify-center"
          >
            Cancel
          </SatinButton>
          <SatinButton
            variant="primary"
            onClick={handleSave}
            disabled={saving || securityViolation || Boolean(delayError)}
            className="flex-1 min-h-[48px] flex items-center justify-center gap-2"
          >
            {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Save Settings'}
          </SatinButton>
        </div>
      </div>
    </SatinDialog>
  );
}
