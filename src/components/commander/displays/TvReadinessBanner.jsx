/**
 * Pre-Shift TV Wall Readiness Banner & Proactive Open-Room Offline/HDMI Alert
 *
 * Rolls up every actionable room TV blocker (offline TVs, HDMI disconnected,
 * uncommissioned screens, audio-locked PA TVs, outdated web builds, and behind
 * Fire TV Kiosk APKs) with one-click jump/fix triggers.
 */
import { useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  RotateCw,
  ShieldAlert,
  Trash2,
  VolumeX,
  WifiOff,
  Wrench,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { computeTvReadinessSummary } from '../../../lib/commander/tvFleetCleanup';

export default function TvReadinessBanner({
  devices = [],
  serverVersion = '',
  roomOpen = true,
  canBulkRemove = false,
  reloadingOutdated = false,
  onFilterStatus,
  onOpenBulkRemove,
  onReloadOutdated,
  onCommissionNext,
  onFocusDevice,
  onScrollToApkGuide,
}) {
  const summary = useMemo(
    () => computeTvReadinessSummary(devices, { serverVersion, roomOpen }),
    [devices, serverVersion, roomOpen]
  );

  if (summary.totalTvs === 0) return null;

  return (
    <div className="space-y-2 mb-3" data-testid="tv-readiness-banner">
      {summary.urgentOpenRoomAlert && (
        <div
          role="alert"
          data-testid="tv-open-room-offline-alert"
          className="rounded-xl border-2 border-[#EF4444]/80 bg-[#2A0A0A] px-4 py-3 flex flex-wrap items-center justify-between gap-2.5"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <ShieldAlert className="w-5 h-5 text-[#EF4444] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-xs font-bold text-[#FFFFFF]">
                Room Open TV Alert
                {summary.commissionedOfflineWhileOpen.length > 0
                  ? ` · ${summary.commissionedOfflineWhileOpen.length} Commissioned ${summary.commissionedOfflineWhileOpen.length === 1 ? 'TV Is' : 'TVs Are'} Offline`
                  : ''}
                {summary.hdmiDisconnectedTvs.length > 0
                  ? ` · ${summary.hdmiDisconnectedTvs.length} HDMI Disconnected`
                  : ''}
              </p>
              <p className="text-[11px] text-[#F2F7FF]/90 mt-0.5">
                {[...summary.commissionedOfflineWhileOpen, ...summary.hdmiDisconnectedTvs]
                  .filter((d, i, arr) => arr.findIndex((x) => x.device_id === d.device_id) === i)
                  .slice(0, 4)
                  .map((d) => d.device_name || d.device_id)
                  .join(', ')}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(summary.commissionedOfflineWhileOpen[0] || summary.hdmiDisconnectedTvs[0]) && (
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => onFocusDevice?.((summary.commissionedOfflineWhileOpen[0] || summary.hdmiDisconnectedTvs[0]).device_id)}
                className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold"
              >
                Inspect TV
              </SatinButton>
            )}
          </div>
        </div>
      )}

      {summary.allReady ? (
        <div
          role="status"
          data-testid="tv-readiness-all-ready"
          className="rounded-xl border border-[#1054AE]/50 bg-[#0A1829] px-4 py-2.5 flex items-center gap-2 text-xs font-semibold text-[#F2F7FF]"
        >
          <CheckCircle2 className="w-4 h-4 text-[#1054AE] shrink-0" aria-hidden="true" />
          <span>
            Pre-Shift TV Readiness: All {summary.totalTvs} Room {summary.totalTvs === 1 ? 'TV Is' : 'TVs Are'} Online, Commissioned, And Current.
          </span>
        </div>
      ) : (
        <div
          role="status"
          data-testid="tv-readiness-checklist"
          className="rounded-xl border border-[#445E77] bg-[#0A1829] px-4 py-3 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] inline-flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-[#1054AE]" aria-hidden="true" />
              Pre-Shift TV Wall Readiness ({summary.onlineTvs}/{summary.totalTvs} Online)
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {summary.offlineTvs.length > 0 && (
              <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#040D18] border border-[#EF4444]/50 px-2.5 py-1.5">
                <WifiOff className="w-3.5 h-3.5 text-[#EF4444]" aria-hidden="true" />
                <span className="text-xs font-semibold text-[#F2F7FF]">
                  {summary.offlineTvs.length} Offline
                </span>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => onFilterStatus?.('offline')}
                  className="min-h-[44px] sm:min-h-[28px] px-2 text-[11px] font-semibold"
                >
                  Filter
                </SatinButton>
                {canBulkRemove && (
                  <SatinButton
                    variant="danger"
                    size="sm"
                    data-testid="readiness-remove-offline-btn"
                    onClick={() => onOpenBulkRemove?.()}
                    className="min-h-[44px] sm:min-h-[28px] px-2 text-[11px] font-semibold inline-flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                    Clean Up
                  </SatinButton>
                )}
              </div>
            )}

            {summary.hdmiDisconnectedTvs.length > 0 && (
              <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#040D18] border border-[#EF4444]/50 px-2.5 py-1.5">
                <span className="text-xs font-semibold text-[#EF4444]">
                  {summary.hdmiDisconnectedTvs.length} HDMI Off
                </span>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => onFocusDevice?.(summary.hdmiDisconnectedTvs[0].device_id)}
                  className="min-h-[44px] sm:min-h-[28px] px-2 text-[11px] font-semibold"
                >
                  Inspect
                </SatinButton>
              </div>
            )}

            {summary.audioLockedTvs.length > 0 && (
              <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#040D18] border border-[#1054AE]/60 px-2.5 py-1.5">
                <VolumeX className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                <span className="text-xs font-semibold text-[#F2F7FF]">
                  {summary.audioLockedTvs.length} Audio Locked
                </span>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => onFocusDevice?.(summary.audioLockedTvs[0].device_id)}
                  className="min-h-[44px] sm:min-h-[28px] px-2 text-[11px] font-semibold"
                >
                  Fix Audio
                </SatinButton>
              </div>
            )}

            {summary.uncommissionedTvs.length > 0 && (
              <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#040D18] border border-[#445E77] px-2.5 py-1.5">
                <Wrench className="w-3.5 h-3.5 text-[#BDD0E2]" aria-hidden="true" />
                <span className="text-xs font-semibold text-[#BDD0E2]">
                  {summary.uncommissionedTvs.length} Uncommissioned
                </span>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => onCommissionNext?.(summary.uncommissionedTvs[0])}
                  className="min-h-[44px] sm:min-h-[28px] px-2 text-[11px] font-semibold"
                >
                  Commission Next
                </SatinButton>
              </div>
            )}

            {summary.webOutdatedTvs.length > 0 && (
              <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#040D18] border border-[#1054AE]/60 px-2.5 py-1.5">
                <RotateCw className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                <span className="text-xs font-semibold text-[#F2F7FF]">
                  {summary.webOutdatedTvs.length} Web Reload Needed
                </span>
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={reloadingOutdated}
                  onClick={() => onReloadOutdated?.()}
                  className="min-h-[44px] sm:min-h-[28px] px-2 text-[11px] font-semibold"
                >
                  {reloadingOutdated ? 'Reloading...' : 'Reload All'}
                </SatinButton>
              </div>
            )}

            {summary.apkOutdatedTvs.length > 0 && (
              <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#040D18] border border-[#1054AE]/60 px-2.5 py-1.5">
                <span className="text-xs font-semibold text-[#F2F7FF]">
                  {summary.apkOutdatedTvs.length} Kiosk APK Behind
                </span>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => onScrollToApkGuide?.()}
                  className="min-h-[44px] sm:min-h-[28px] px-2 text-[11px] font-semibold"
                >
                  APK Guide
                </SatinButton>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
