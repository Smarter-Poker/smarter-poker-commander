/**
 * Type declarations for vendored @smarter-poker/commander-shared subpaths
 * consumed by strict-checked Commander server and financial modules (P4-07).
 */
declare module '@smarter-poker/commander-shared/lib/commander/roleAccess' {
  export const DEFAULT_PERMISSIONS: Record<string, Record<string, boolean>>;
  export const ROLE_ROUTE_ACCESS: Record<string, string[]>;
}

declare module '@smarter-poker/commander-shared/lib/commander/playerApiContracts' {
  export function formatWaitlistEtaLabel(band: {
    min_minutes: number;
    max_minutes: number;
  }): string;
  export function normalizePlayerLocale(locale?: unknown): string;
}

declare module '@smarter-poker/commander-shared/lib/apiErrorHandler' {
  export function reportApiError(err: unknown, req?: unknown, context?: Record<string, unknown>): void;
  const _default: {
    reportApiError: (err: unknown, req?: unknown, context?: Record<string, unknown>) => void;
  };
  export default _default;
}

declare module '@smarter-poker/commander-shared/lib/commander/twilio' {
  export function isTwilioConfigured(): boolean;
  export function sendSms(params: Record<string, unknown>): Promise<Record<string, unknown>>;
}

declare module '@smarter-poker/commander-shared/lib/commander/audit' {
  export function logAudit(params: Record<string, unknown>): Promise<unknown>;
  export function logAction(auditAction: Record<string, unknown>, params: Record<string, unknown>): Promise<unknown>;
  export function calculateChanges(oldObj: unknown, newObj: unknown, fields?: string[] | null): Record<string, unknown>;
  export const AUDIT_ACTIONS: Record<string, Record<string, string>>;
}

declare module '@smarter-poker/commander-shared/lib/commander/businessDate' {
  export const DEFAULT_TIME_ZONE: string;
  export const US_STATE_TIME_ZONES: Readonly<Record<string, string>>;
  export const REPORT_RANGE_DAYS: Readonly<{ today: number; week: number; month: number; quarter: number; [key: string]: number }>;

  export interface ZonedDateParts {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
    [key: string]: number;
  }

  export function isValidTimeZone(tz: unknown): boolean;
  export function stateTimeZone(state: unknown): string | null;
  export function venueTimeZone(venue: unknown, fallback?: string): string;
  export function browserTimeZone(): string;
  export function zonedParts(date: Date | string | number, timeZone?: string): ZonedDateParts | null;
  export function isDateKey(value: unknown): boolean;
  export function normalizeRolloverHour(hour: unknown): number;
  export function businessDateKey(date?: Date | string | number, timeZone?: string, rolloverHour?: number): string | null;
  export function addDaysToKey(key: string | null | undefined, n: number): string | null;
  export function diffDaysKeys(a: string | null | undefined, b: string | null | undefined): number;
  export function dayOfWeekOfKey(key: string | null | undefined): number;
  export function startOfWeekKey(key: string | null | undefined, weekStartsOn?: number): string | null;
  export function endOfMonthKey(key: string | null | undefined): string | null;
  export function endOfYearKey(key: string | null | undefined): string | null;
  export function yearOfKey(value: unknown): number;
  export function parseDateKey(key: string | null | undefined): Date | null;
  export function formatDateKey(key: string | null | undefined, options?: Intl.DateTimeFormatOptions, locale?: string): string;
  export function zonedTimeToDate(key: string | null | undefined, timeZone?: string, hours?: number, minutes?: number): Date | null;
  export function zonedDayStart(key: string | null | undefined, timeZone?: string, rolloverHour?: number): Date | null;
  export function businessDayRange(key: string | null | undefined, timeZone?: string, rolloverHour?: number): { start: string; end: string } | null;
  export function businessDayStartISO(date?: Date | string | number, timeZone?: string, rolloverHour?: number): string | null;
  export function toDateTimeLocalValue(value: unknown): string;
  export function reportRangeStartISO(range: string, timeZone?: string, now?: Date, rolloverHour?: number): string | null;
}

declare module '@smarter-poker/commander-shared/lib/commander/venueRealtimePulse' {
  export const VENUE_PULSE_TOPIC_PREFIX: string;
  export const VENUE_PULSE_EVENT: string;
  export function buildVenuePulseTopic(venueId: unknown): string;
  export function normalizePulsePayload(payload?: unknown): Record<string, unknown>;
  export function emitServerVenuePulse(venueId: unknown, payload?: unknown, options?: Record<string, unknown>): Promise<boolean>;
  export function emitServerVenuePulses(venueIds: unknown[], payload?: unknown, options?: Record<string, unknown>): Promise<number>;
  export function fireServerVenuePulse(venueId: unknown, payload?: unknown, options?: Record<string, unknown>): void;
}

declare module '@smarter-poker/commander-shared/lib/commander/audit.js' {
  export const AuditActions: Record<string, any>;
  export function calculateChanges(oldData: unknown, newData: unknown): Record<string, any> | null;
  export function logAudit(params?: Record<string, any>): Promise<any>;
  export function logAction(auditAction: unknown, params?: Record<string, any>): Promise<any>;
}

declare module '@smarter-poker/commander-shared/lib/commander/audit' {
  export const AuditActions: Record<string, any>;
  export function calculateChanges(oldData: unknown, newData: unknown): Record<string, any> | null;
  export function logAudit(params?: Record<string, any>): Promise<any>;
  export function logAction(auditAction: unknown, params?: Record<string, any>): Promise<any>;
}

declare module '@smarter-poker/commander-shared/lib/parseBlindStructure' {
  export function parseBlindStructure(raw: unknown): any[];
  export function parsePayoutStructure(raw: unknown): any[];
  export function displayPlayLevelNumber(blindStructure: unknown, currentLevelIdx: unknown): number;
  export function isWithinConfiguredRegistrationWindow(tournament: any): boolean;
  const _default: {
    parseBlindStructure: typeof parseBlindStructure;
    parsePayoutStructure: typeof parsePayoutStructure;
    displayPlayLevelNumber: typeof displayPlayLevelNumber;
    isWithinConfiguredRegistrationWindow: typeof isWithinConfiguredRegistrationWindow;
  };
  export default _default;
}

declare module '@smarter-poker/commander-shared/lib/commander/tournamentAnalytics' {
  export const SUPPORTED_CURRENCIES: any[];
  export const DEFAULT_TDA_RULES: Record<string, any>;
  export const MIXED_GAME_ROTATIONS: Record<string, any[]>;
  export const PAYOUT_CURVE_PRESETS: any[];
  export function getCurrencySymbol(currency?: string): string;
  export function formatTournamentCurrency(amount: unknown, currency?: string, opts?: Record<string, any>): string;
  export function getDefaultTableMax(gameVariant?: string, tournamentType?: string): number;
  export function getDefaultRedrawLevels(tableMax?: number): number[];
  export function getActiveMixedGame(gameVariant?: string, levelOrOrbitIndex?: number): any;
  export function getDefaultPayoutPreset(template?: Record<string, any>): string;
  export function computePayoutPreset(presetId?: string, fieldSize?: number, prizePool?: number, opts?: Record<string, any>): any;
  export function formatMinutesReadable(totalMinutes: unknown): string;
  export function simulateTournamentRun(opts?: Record<string, any>): any;
  export function calculateChipsetBreakdown(opts?: Record<string, any>): any;
  export function calculateTournamentEconomics(opts?: Record<string, any>): any;
  export function attachLimitStudFields(row: any, gameVariant?: string): any;
  export function generateReverseStructure(opts?: Record<string, any>): any;
  export function parseImportedStructure(input: unknown, opts?: Record<string, any>): any;
  export function estimateAlternateWaitMinutes(opts?: Record<string, any>): any;
}
