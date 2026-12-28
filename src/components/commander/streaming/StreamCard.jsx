/**
 * Lazy-loaded Feature Table Card for the Streaming Tracker.
 */
import { useState } from 'react';
import {
  Video,
  Clock,
  Wifi,
  Youtube,
  Twitch,
  Facebook,
  ExternalLink,
  Shield,
  Copy,
  Check,
} from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { asArray } from '../../../lib/commander/apiShape';
import {
  mergeOverlayConfig,
  formatDurationClock,
  buildObsOverlayUrl,
  buildRfidStreamOverlayUrl,
} from './streamOverlayUtils';

const PLATFORMS = [
  { id: 'youtube', label: 'YouTube', icon: Youtube, color: '#EF4444' },
  { id: 'twitch', label: 'Twitch', icon: Twitch, color: '#F2F7FF' },
  { id: 'facebook', label: 'Facebook', icon: Facebook, color: '#F2F7FF' },
];

export default function StreamCard({
  stream,
  venueId,
  origin,
  nowMs,
  isSelected,
  onSelect,
  renderCopyAction,
  renderPrimaryActions,
}) {
  const [copiedRfid, setCopiedRfid] = useState(false);
  const [copiedObsGfx, setCopiedObsGfx] = useState(false);
  const isLive = stream.status === 'live';
  const overlay = mergeOverlayConfig(stream.overlay_config);
  const roster = asArray(stream.seated_players);
  const delayMinutes = stream.delay_minutes ?? 15;
  const securityLocked = (overlay.showHoleCards || overlay.rfidEnabled) && overlay.holeCardSecurityLock;
  const obsUrl = buildObsOverlayUrl(origin, venueId, stream);
  const rfidObsUrl = buildRfidStreamOverlayUrl({
    baseUrl: origin,
    tableId: stream.table_id,
    venueId,
    overlayKey: stream.obs_overlay_key || null,
  });
  const tableRouteKey = stream.table_id || stream.table_number;
  const venueQuery = venueId ? `?venue_id=${encodeURIComponent(String(venueId))}` : '';
  const commentatorBoothHref = `/commander/streaming/${encodeURIComponent(String(tableRouteKey))}/commentator${venueQuery}`;
  const resolvedOrigin = String(origin || (typeof window !== 'undefined' ? window.location.origin : 'https://commander.smarter.poker')).replace(/\/+$/, '');
  const obsGfxUrl = `${resolvedOrigin}/commander/streaming/${encodeURIComponent(String(tableRouteKey))}/obs-gfx${venueQuery}`;

  const handleCopyRfidObsUrl = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(rfidObsUrl);
        setCopiedRfid(true);
        setTimeout(() => setCopiedRfid(false), 2000);
      }
    } catch {
      /* clipboard blocked */
    }
  };

  const handleCopyObsGfxUrl = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(obsGfxUrl);
        setCopiedObsGfx(true);
        setTimeout(() => setCopiedObsGfx(false), 2000);
      }
    } catch {
      /* clipboard blocked */
    }
  };

  return (
    <SatinPanel
      depth="raised"
      className={`overflow-hidden border transition-colors ${isSelected ? 'border-[#1054AE]' : 'border-[#2A4560]'}`}
    >
      <div
        onClick={() => onSelect(stream.table_id)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(stream.table_id); } }}
        className={`h-36 px-4 flex flex-col items-center justify-center relative cursor-pointer ${
          isLive ? 'bg-[#0A1829]' : 'bg-[#0D1E31]'
        }`}
      >
        <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2">
          <span className="px-2.5 py-1 rounded-md bg-[#040D18]/90 border border-[#2A4560] text-xs font-semibold text-[#F2F7FF]">
            {roster.length}/{stream.max_seats || 9} Seated
          </span>
          {securityLocked && (
            <span className="px-2.5 py-1 rounded-md bg-[#1054AE]/15 border border-[#1054AE]/40 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1">
              <Shield className="w-3.5 h-3.5" />
              RFID {delayMinutes}m Lock
            </span>
          )}
        </div>

        {isLive ? (
          <div className="text-center mt-3">
            <div className="flex items-center justify-center gap-2 text-[#EF4444] font-bold text-sm mb-1">
              <span className="w-2.5 h-2.5 bg-[#EF4444] rounded-full animate-pulse" />
              On Air
              {stream.started_at && (
                <span className="font-mono text-xs px-2 py-0.5 rounded bg-[#EF4444]/15 text-[#F2F7FF]">
                  {formatDurationClock(stream.started_at, nowMs)}
                </span>
              )}
            </div>
            {overlay.streamTitle && (
              <p className="text-xs text-[#BDD0E2] mt-0.5 truncate max-w-[260px]">{overlay.streamTitle}</p>
            )}
          </div>
        ) : (
          <div className="text-center mt-3">
            <Video className="w-10 h-10 text-[#7F97B0] mx-auto mb-1" />
            <p className="text-xs text-[#93A9C0]">
              {overlay.streamTitle || 'Off Air Feature Table'}
            </p>
          </div>
        )}
      </div>

      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="font-semibold text-white text-base">Table {stream.table_number}</h3>
            <p className="text-sm text-[#BDD0E2] truncate">{stream.game_info || 'No Active Game'}</p>
          </div>
          {isLive ? (
            <span className="px-2.5 py-1 bg-[#EF4444]/15 text-[#EF4444] text-xs font-semibold rounded-md flex items-center gap-1 shrink-0">
              <Wifi className="w-3.5 h-3.5" />
              On Air
            </span>
          ) : (
            <span className="px-2.5 py-1 bg-[#132A42] text-[#93A9C0] text-xs font-semibold rounded-md shrink-0">
              Off Air
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {asArray(stream.platforms).map((platformId) => {
            const platform = PLATFORMS.find((p) => p.id === platformId);
            if (!platform) return null;
            const Icon = platform.icon;
            return (
              <span
                key={platformId}
                className="px-2 py-1 rounded-md text-xs font-medium flex items-center gap-1.5"
                style={{ backgroundColor: `${platform.color}18`, color: platform.color }}
              >
                <Icon className="w-3.5 h-3.5" />
                {platform.label}
              </span>
            );
          })}
          <span className="px-2 py-1 rounded-md bg-[#040D18] border border-[#2A4560] text-xs text-[#BDD0E2] flex items-center gap-1">
            <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" />
            {delayMinutes === 0 ? 'No Delay' : `${delayMinutes}m Delay`}
          </span>
        </div>

        <div className="flex items-center gap-2 pt-1">
          {renderCopyAction(obsUrl)}
          <a
            href={obsUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Preview Overlay For Table ${stream.table_number}`}
            className="min-h-[44px] min-w-[44px] px-3 rounded-lg bg-[#040D18] border border-[#2A4560] hover:border-[#1054AE] text-[#BDD0E2] hover:text-white flex items-center justify-center transition-colors"
          >
            <ExternalLink className="w-4 h-4" />
          </a>
        </div>

        <SatinButton
          variant="secondary"
          size="sm"
          onClick={handleCopyRfidObsUrl}
          data-testid={`copy-rfid-obs-url-${stream.table_id}`}
          className="w-full min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1.5"
        >
          {copiedRfid ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          {copiedRfid ? 'Copied 1920x1080 RFID OBS URL' : 'Copy 1920x1080 RFID OBS URL'}
        </SatinButton>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <a
            href={commentatorBoothHref}
            target="_blank"
            rel="noopener noreferrer"
            data-testid={`open-commentator-booth-${tableRouteKey}`}
            className="min-h-[44px] px-3 rounded-lg bg-[#132A42] border border-[#2A4560] hover:border-[#1054AE] text-[#F2F7FF] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
          >
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            Open Commentator Booth
          </a>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleCopyObsGfxUrl}
            data-testid={`copy-obs-gfx-url-${tableRouteKey}`}
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1.5"
          >
            {copiedObsGfx ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
            {copiedObsGfx ? 'Copied 60fps OBS GFX URL' : 'Copy 60fps OBS GFX URL'}
          </SatinButton>
        </div>

        <div className="flex gap-2">
          {renderPrimaryActions()}
        </div>
      </div>
    </SatinPanel>
  );
}
