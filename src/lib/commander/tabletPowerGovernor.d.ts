export type TabletPowerMode = 'active' | 'eco_idle' | 'deep_sleep';

export interface TabletPowerProfileInput {
  seatedCount?: number | null;
  tableStatus?: string | null;
  lastInteractionMs?: number | null;
  nowMs?: number;
  idleThresholdMs?: number;
}

export interface TabletPowerProfile {
  mode: TabletPowerMode;
  pollIntervalMs: number;
  dimOpacity: number;
  pauseAnimations: boolean;
  throttleTimers: boolean;
  idleElapsedMs: number;
}

export function computeTabletPowerProfile(input?: TabletPowerProfileInput): TabletPowerProfile;
