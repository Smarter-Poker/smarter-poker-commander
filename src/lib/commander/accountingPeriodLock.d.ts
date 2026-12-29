export declare const DEFAULT_VARIANCE_THRESHOLD_USD: number;
export declare const MAX_VARIANCE_THRESHOLD_USD: number;
export declare const MIN_ADJUSTMENT_REASON_LENGTH: number;
export declare const MAX_ADJUSTMENT_REASON_LENGTH: number;
export declare const MAX_ADJUSTMENT_DELTA_USD: number;
export declare const ADJUSTMENT_CATEGORIES: readonly string[];

export function resolveServerVarianceThreshold(venueSettingsRow: any): number;
export function isUncountedCloseAllowed(venueSettingsRow: any): boolean;
export function summarizeDayCloseAdjustments(closeRows?: any[]): any;
export function readVenueAdjustmentsDelta(supabase: any, venueId: string | number, startDateKey: string, endDateKey?: string): Promise<any>;
export function computeCageReconciliation(params?: Record<string, any>): any;
export function assertBusinessDateUnlocked(supabase: any, venueId: string | number, businessDate: string): Promise<any>;
export function isBusinessDateLocked(supabase: any, venueId: string | number, businessDate: string): Promise<boolean>;
export function validateAdjustingEntry(input?: Record<string, any>): any;

declare const _default: Record<string, any>;
export default _default;
