export function readVenueAdjustmentsDelta(supabase: any, venueId: string | number, startDateKey: string, endDateKey?: string): Promise<any>;
export function summarizeDayCloseAdjustments(closeRows?: any[]): any;
export function computeDayPromotionsTieOut(supabase: any, venueId: string | number, dayKey: string, opts?: Record<string, any>): Promise<any>;
export function computeDayMoneySummary(supabase: any, venueId: string | number, dayKey: string, opts?: Record<string, any>): Promise<any>;

declare const _default: Record<string, any>;
export default _default;
