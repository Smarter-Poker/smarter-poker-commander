/**
 * Client-only dynamic bridge for `useDisplayHeartbeat` (Phase-5 P5-06).
 * Keeps the 45 kB heartbeat/device-config runtime out of `/commander/tournaments/[id]/clock-display`
 * First-Load JS while preserving identical telemetry and config updates on mount.
 */
import { useEffect } from 'react';
import useDisplayHeartbeat from '../../../hooks/useDisplayHeartbeat';

export default function DisplayHeartbeatBridge({
  venueId,
  currentScreen,
  tournamentId,
  disabled,
  screenReady,
  onHeartbeatState,
}) {
  const { deviceId, deviceConfig } = useDisplayHeartbeat({
    venueId,
    currentScreen,
    tournamentId,
    disabled,
    screenReady,
  });

  useEffect(() => {
    onHeartbeatState?.({ deviceId, deviceConfig });
  }, [deviceId, deviceConfig, onHeartbeatState]);

  return null;
}
