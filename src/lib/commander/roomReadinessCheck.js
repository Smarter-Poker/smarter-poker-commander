/**
 * Room Readiness Check & PA Health Evaluator
 *
 * Evaluates 5 pre-flight readiness gates before starting or resuming a tournament:
 *   1. primary_pa_tv
 *   2. failover_pa_tv
 *   3. table_tablets
 *   4. blind_structure
 *   5. payout_template
 */

const HEARTBEAT_ONLINE_WINDOW_MS = 3 * 60 * 1000;
const ROOM_TV_TYPES = new Set(['tv', 'monitor', 'projector', 'clock', 'display']);
const TABLET_TYPES = new Set(['tablet', 'table_tablet', 'dealer_tablet']);

function parseJsonArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return [];
    }
  }
  return [];
}

function isHeartbeatFresh(row, nowMs) {
  if (!row || typeof row !== 'object') return false;
  if (row.is_online === false) return false;
  if (row.last_heartbeat) {
    const hbMs = Date.parse(String(row.last_heartbeat));
    if (Number.isFinite(hbMs)) {
      return (nowMs - hbMs) <= HEARTBEAT_ONLINE_WINDOW_MS;
    }
  }
  return row.is_online === true;
}

function isRoomTvDisplay(row) {
  if (!row || typeof row !== 'object') return false;
  const deviceId = String(row.device_id || '');
  if (deviceId.startsWith('pair-code:') || deviceId.startsWith('pairing-')) return false;
  const dtype = String(row.device_type || 'tv').trim().toLowerCase();
  if (TABLET_TYPES.has(dtype) || dtype === 'kiosk') return false;
  return ROOM_TV_TYPES.has(dtype) || dtype === '';
}

function isTabletDisplay(row) {
  if (!row || typeof row !== 'object') return false;
  const dtype = String(row.device_type || '').trim().toLowerCase();
  return TABLET_TYPES.has(dtype);
}

function extractConfig(row) {
  return row?.config && typeof row.config === 'object' && !Array.isArray(row.config)
    ? row.config
    : {};
}

export function evaluateRoomReadiness({
  tournament = null,
  displays = [],
  tablets = null,
  nowMs = Date.now(),
} = {}) {
  const safeDisplays = Array.isArray(displays) ? displays : [];
  const roomTvs = safeDisplays.filter(isRoomTvDisplay);

  const tvList = roomTvs.map((row) => {
    const cfg = extractConfig(row);
    const telemetry = cfg.telemetry && typeof cfg.telemetry === 'object' ? cfg.telemetry : {};
    const online = isHeartbeatFresh(row, nowMs);
    const audioBlocked = cfg.audio_blocked === true || telemetry.audio_blocked === true;
    const rawDrift = cfg.drift_ms ?? telemetry.drift_ms ?? null;
    const driftMs = rawDrift !== null && rawDrift !== '' && Number.isFinite(Number(rawDrift))
      ? Math.round(Number(rawDrift))
      : null;
    const lastPaPlayedAt = typeof cfg.last_pa_played_at === 'string' && cfg.last_pa_played_at.trim()
      ? cfg.last_pa_played_at.trim()
      : (typeof telemetry.last_pa_played_at === 'string' && telemetry.last_pa_played_at.trim()
        ? telemetry.last_pa_played_at.trim()
        : null);
    const paVolume = Number.isFinite(Number(cfg.pa_volume))
      ? Math.min(100, Math.max(0, Math.round(Number(cfg.pa_volume))))
      : 100;

    return {
      device_id: row.device_id || row.id || null,
      device_name: row.device_name || row.device_id || 'Room TV',
      is_online: online,
      primary_audio: cfg.primary_audio === true,
      pa_volume: paVolume,
      pa_muted: cfg.pa_muted === true,
      pa_eq_preset: typeof cfg.pa_eq_preset === 'string' && cfg.pa_eq_preset.trim()
        ? cfg.pa_eq_preset.trim()
        : 'standard',
      pa_chime_preset: typeof cfg.pa_chime_preset === 'string' && cfg.pa_chime_preset.trim()
        ? cfg.pa_chime_preset.trim()
        : 'classic_chime',
      audio_blocked: audioBlocked,
      drift_ms: driftMs,
      last_pa_played_at: lastPaPlayedAt,
    };
  });

  const onlineTvs = tvList.filter((tv) => tv.is_online);
  const configuredPrimaryTvs = tvList.filter((tv) => tv.primary_audio);
  const onlinePrimaryTv = configuredPrimaryTvs.find((tv) => tv.is_online) || null;
  const fallbackSpeakerTv = !onlinePrimaryTv
    ? (onlineTvs.find((tv) => !tv.pa_muted && !tv.audio_blocked) || onlineTvs[0] || null)
    : null;
  const activeSpeakerTv = onlinePrimaryTv || fallbackSpeakerTv;
  const failoverActive = Boolean(
    configuredPrimaryTvs.length > 0 && !onlinePrimaryTv && fallbackSpeakerTv
  );

  // 1. Primary PA TV check
  const primaryTvOnlineAndUnblocked = Boolean(
    activeSpeakerTv && activeSpeakerTv.is_online && !activeSpeakerTv.audio_blocked && !activeSpeakerTv.pa_muted
  );
  const primaryPaCheck = {
    id: 'primary_pa_tv',
    label: 'Primary PA TV Ready',
    passed: primaryTvOnlineAndUnblocked,
    status: primaryTvOnlineAndUnblocked ? 'pass' : 'fail',
    detail: !activeSpeakerTv
      ? 'No Online PA TV Detected Within The Last 3 Minutes'
      : activeSpeakerTv.audio_blocked
        ? `${activeSpeakerTv.device_name} Browser Audio Is Blocked`
        : activeSpeakerTv.pa_muted
          ? `${activeSpeakerTv.device_name} PA Audio Is Muted`
          : failoverActive
            ? `Failover Active On ${activeSpeakerTv.device_name}`
            : `${activeSpeakerTv.device_name} Online And Audio Ready`,
  };

  // 2. Failover PA TV check
  const additionalOnlineTvs = activeSpeakerTv
    ? onlineTvs.filter((tv) => tv.device_id !== activeSpeakerTv.device_id)
    : [];
  const hasFailoverTv = additionalOnlineTvs.length >= 1;
  const failoverPaCheck = {
    id: 'failover_pa_tv',
    label: 'Failover PA TV Available',
    passed: hasFailoverTv,
    status: hasFailoverTv ? 'pass' : 'warn',
    detail: hasFailoverTv
      ? `${additionalOnlineTvs.length} Backup Room TV${additionalOnlineTvs.length === 1 ? '' : 's'} Online For Failover`
      : 'No Secondary Online Room TV Available For Automatic Failover',
  };

  // 3. Table Tablets check
  // A caller that names the event's tablets gets exactly those, even when there
  // are none; the whole room is judged only when nobody named any.
  const pairedTablets = Array.isArray(tablets) ? tablets : safeDisplays.filter(isTabletDisplay);
  const onlineTablets = pairedTablets.filter((t) => isHeartbeatFresh(t, nowMs));
  const tabletsPassed = pairedTablets.length === 0 || onlineTablets.length === pairedTablets.length;
  const tableTabletsCheck = {
    id: 'table_tablets',
    label: 'Table Tablets Online',
    passed: tabletsPassed,
    status: tabletsPassed ? 'pass' : 'fail',
    detail: pairedTablets.length === 0
      ? 'No Paired Table Tablets Required'
      : tabletsPassed
        ? `All ${pairedTablets.length} Paired Table Tablet${pairedTablets.length === 1 ? '' : 's'} Online`
        : `${onlineTablets.length} Of ${pairedTablets.length} Paired Table Tablets Online`,
  };

  // 4. Blind Structure check
  const blindStructure = parseJsonArray(tournament?.blind_structure);
  const zeroMinuteNonBreaks = blindStructure.filter((row) => {
    if (!row || row.is_break) return false;
    const mins = Number(row.duration ?? row.duration_minutes ?? 0);
    return !Number.isFinite(mins) || mins <= 0;
  });
  const blindStructureValid = blindStructure.length >= 1 && zeroMinuteNonBreaks.length === 0;
  const blindStructureCheck = {
    id: 'blind_structure',
    label: 'Blind Structure Valid',
    passed: blindStructureValid,
    status: blindStructureValid ? 'pass' : 'fail',
    detail: blindStructure.length === 0
      ? 'Blind Structure Has No Levels Configured'
      : zeroMinuteNonBreaks.length > 0
        ? `${zeroMinuteNonBreaks.length} Playing Level${zeroMinuteNonBreaks.length === 1 ? '' : 's'} Have 0 Minutes Duration`
        : `${blindStructure.length} Blind Level${blindStructure.length === 1 ? '' : 's'} Validated`,
  };

  // 5. Payout Template check
  const payoutRaw = tournament?.payout_structure;
  const hasPayoutArray = Array.isArray(payoutRaw) && payoutRaw.length > 0;
  const hasPayoutObj = Boolean(
    payoutRaw && typeof payoutRaw === 'object' && !Array.isArray(payoutRaw) && Object.keys(payoutRaw).length > 0
  );
  const hasGuaranteeOrBuyin = Number(tournament?.guaranteed_pool) > 0 || Number(tournament?.buyin_amount) > 0;
  const payoutReady = hasPayoutArray || hasPayoutObj || hasGuaranteeOrBuyin;
  const payoutTemplateCheck = {
    id: 'payout_template',
    label: 'Payout Template Configured',
    passed: payoutReady,
    status: payoutReady ? 'pass' : 'fail',
    detail: hasPayoutArray || hasPayoutObj
      ? 'Payout Structure Configured'
      : hasGuaranteeOrBuyin
        ? 'Buy-In Or Guaranteed Prize Pool Configured'
        : 'Configure Payout Structure, Buy-In, Or Guarantee Before Start',
  };

  const checks = [
    primaryPaCheck,
    failoverPaCheck,
    tableTabletsCheck,
    blindStructureCheck,
    payoutTemplateCheck,
  ];
  const passCount = checks.filter((c) => c.passed).length;
  const totalCount = checks.length;
  const ready = passCount === totalCount;

  const driftValues = tvList
    .map((tv) => tv.drift_ms)
    .filter((d) => d !== null && Number.isFinite(d))
    .map((d) => Math.abs(d));
  const maxDriftMs = driftValues.length > 0 ? Math.max(...driftValues) : null;

  let lastPaPlayedAt = null;
  let lastPaMs = -Infinity;
  for (const tv of tvList) {
    if (!tv.last_pa_played_at) continue;
    const ms = Date.parse(tv.last_pa_played_at);
    if (Number.isFinite(ms) && ms > lastPaMs) {
      lastPaMs = ms;
      lastPaPlayedAt = tv.last_pa_played_at;
    }
  }

  const paHealth = {
    primaryDeviceId: activeSpeakerTv?.device_id || null,
    primaryDeviceName: activeSpeakerTv?.device_name || null,
    failoverActive,
    audioBlocked: Boolean(activeSpeakerTv?.audio_blocked),
    maxDriftMs,
    lastPaPlayedAt,
    tvList,
  };

  return {
    ready,
    passCount,
    totalCount,
    checks,
    paHealth,
    devices: {
      tablets_paired: pairedTablets.length,
      tablets_online: onlineTablets.length,
      room_tvs: tvList.length,
      room_tvs_online: onlineTvs.length,
    },
  };
}
