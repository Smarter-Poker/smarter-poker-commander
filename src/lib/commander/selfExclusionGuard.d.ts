export declare const EXCLUSION_CHECK_UNAVAILABLE_MESSAGE: string;

export function buildPhoneLookupVariants(rawPhone: unknown): string[];
export function buildSelfExclusionNoteTag(opts?: Record<string, any>): string;
export function stripSelfExclusionNoteTag(notes: unknown): string;
export function parseSelfExclusionNoteTag(notes: unknown): any;
export function exclusionAppliesToVenue(row: any, venueId: any): boolean;
export function evaluateMemberSelfExclusionNotes(member: any, nowMs?: number): any;
export function evaluateMemberExclusionRecord(opts?: Record<string, any>): any;
export function checkPlayerSelfExclusion(supabase: any, opts?: Record<string, any>): Promise<any>;
export function getExcludedPlayerIdsForVenue(supabase: any, venueId: any): Promise<any[]>;
export function filterExcludedPlayerIds(playerIds?: any[], excludedPlayerIds?: any[]): any[];

declare const _default: Record<string, any>;
export default _default;
