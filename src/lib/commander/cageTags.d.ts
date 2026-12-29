export declare const PROMO_PAYOUT_PREFIX: string;
export function isPromoPayout(tx: any): boolean;
export function stripInternalTags(notes: unknown): string;
export function recordPromoPayout(supabase: any, opts?: Record<string, any>): Promise<any>;
export function recordAwardCagePayout(supabase: any, award: any): Promise<any>;
