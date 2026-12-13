/**
 * ScanResultHud - Live Face-Match, Compliance Alert, and Scan Audio HUD
 *
 * Lazily mounted inside CommanderPowerHost whenever a hardware QR / AAMVA ID
 * scan occurs. Displays the member's photo (or initials), name, action status,
 * high-visibility compliance/balance badges (ID Expired, Low Time, Comps Ready,
 * VIP, Banned/Self-Excluded), and a quick sound toggle.
 */
import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  QrCode,
  ShieldAlert,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import {
  evaluateMemberScanAlerts,
  isScanSoundEnabled,
  SCAN_SOUND_CHANGE_EVENT,
  setScanSoundEnabled,
} from '../../../lib/commander/scanFeedback';

function initialsFor(member, title) {
  const first = String(member?.first_name || '').trim();
  const last = String(member?.last_name || '').trim();
  if (first || last) return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase() || 'M';
  return String(title || 'QR').trim().slice(0, 2).toUpperCase();
}

export default function ScanResultHud({ hud, onDismiss, onAction, onSecondaryAction }) {
  const [soundOn, setSoundOn] = useState(() => isScanSoundEnabled());
  useEffect(() => {
    const syncSound = () => setSoundOn(isScanSoundEnabled());
    window.addEventListener(SCAN_SOUND_CHANGE_EVENT, syncSound);
    window.addEventListener('storage', syncSound);
    return () => {
      window.removeEventListener(SCAN_SOUND_CHANGE_EVENT, syncSound);
      window.removeEventListener('storage', syncSound);
    };
  }, []);
  if (!hud) return null;

  const member = hud.member || null;
  const alerts = Array.isArray(hud.alerts)
    ? hud.alerts
    : (member ? evaluateMemberScanAlerts(member) : []);
  const isError = hud.tone === 'error';
  const isDuplicate = hud.tone === 'duplicate';
  const photoUrl = member?.effective_photo_url || member?.photo_url || member?.avatar_url || null;
  const memberNumber = member?.member_number || member?.qr_code || '';

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    setScanSoundEnabled(next);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="commander-scan-result-hud"
      className="fixed bottom-5 right-5 z-[85] w-[min(420px,calc(100vw-2rem))] rounded-2xl border bg-[#0A1829]/95 shadow-2xl backdrop-blur-md p-4 text-[#F2F7FF]"
      style={{
        borderColor: isError ? '#EF4444' : isDuplicate ? '#445E77' : '#1054AE',
      }}
    >
      <div className="flex items-start gap-3">
        {/* Member Face-Match Avatar or Status Icon */}
        <div
          className="w-12 h-12 rounded-xl border shrink-0 overflow-hidden flex items-center justify-center bg-[#132A42]"
          style={{ borderColor: isError ? '#EF4444' : '#2A4560' }}
        >
          {photoUrl ? (
            <img
              src={photoUrl}
              alt={hud.title || 'Scanned Member'}
              className="w-full h-full object-cover"
            />
          ) : isError ? (
            <ShieldAlert className="w-6 h-6 text-[#EF4444]" />
          ) : member ? (
            <span className="text-sm font-extrabold tracking-wide text-[#F2F7FF]">
              {initialsFor(member, hud.title)}
            </span>
          ) : (
            <QrCode className="w-6 h-6 text-[#F2F7FF]" />
          )}
        </div>

        {/* Title, Subtitle, Compliance & Balance Alert Badges */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {isError ? (
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] shrink-0" />
            )}
            <p className="text-sm font-bold text-[#F2F7FF] truncate">
              {hud.title || 'Scanner Event'}
            </p>
          </div>
          {hud.subtitle && (
            <p className="text-xs text-[#BDD0E2] mt-0.5 leading-snug">
              {hud.subtitle}
            </p>
          )}
          {memberNumber && (
            <p className="text-[11px] font-mono text-[#9FB3C8] mt-0.5 truncate">
              {memberNumber}
            </p>
          )}
          {hud.offlineSnapshot && (
            <p data-testid="scan-hud-offline-snapshot" className="text-[11px] font-semibold text-[#BDD0E2] mt-0.5">
              Offline Emergency Cache Active
            </p>
          )}

          {alerts.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-2">
              {alerts.map((al) => (
                <span
                  key={al.code}
                  data-scan-alert={al.code}
                  className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold border"
                  style={
                    al.severity === 'danger'
                      ? {
                          backgroundColor: 'rgba(239, 68, 68, 0.18)',
                          borderColor: 'rgba(239, 68, 68, 0.55)',
                          color: '#F2F7FF',
                        }
                      : al.severity === 'warn'
                        ? {
                            backgroundColor: 'rgba(16, 84, 174, 0.25)',
                            borderColor: '#1054AE',
                            color: '#F2F7FF',
                          }
                        : {
                            backgroundColor: '#132A42',
                            borderColor: '#445E77',
                            color: '#BDD0E2',
                          }
                  }
                >
                  {al.label}
                </span>
              ))}
            </div>
          )}

          {(hud.actionLabel || hud.secondaryActionLabel) && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {hud.actionLabel && typeof onAction === 'function' && (
                <SatinButton
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => onAction(hud)}
                >
                  {hud.actionLabel}
                </SatinButton>
              )}
              {hud.secondaryActionLabel && typeof onSecondaryAction === 'function' && (
                <SatinButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => onSecondaryAction(hud)}
                >
                  {hud.secondaryActionLabel}
                </SatinButton>
              )}
            </div>
          )}
        </div>

        {/* Sound Mute & Dismiss Controls */}
        <div className="flex items-center gap-1 shrink-0">
          <SatinButton
            type="button"
            variant="ghost"
            size="sm"
            onClick={toggleSound}
            aria-label={soundOn ? 'Mute Scanner Chime' : 'Enable Scanner Chime'}
            title={soundOn ? 'Mute Scanner Chime' : 'Enable Scanner Chime'}
            className="w-8 h-8 p-0 flex items-center justify-center"
          >
            {soundOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </SatinButton>
          <SatinButton
            type="button"
            variant="ghost"
            size="sm"
            onClick={onDismiss}
            aria-label="Dismiss Scan Notice"
            title="Dismiss Scan Notice"
            className="w-8 h-8 p-0 flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </SatinButton>
        </div>
      </div>
    </div>
  );
}
