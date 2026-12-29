export declare const MEMBER_TAG_PATTERN: RegExp;
export declare const CLASSIFYING_NOTE_PREFIXES: readonly string[];
export declare const MEMBER_CASH_TAG_RPC: string;
export function normalizeMemberId(value: unknown): string | null;
export function memberTagFor(memberId: unknown): string;
export function isMemberTag(value: unknown): boolean;
export function memberTagOf(notes: unknown): string | null;
export function stripMemberTags(notes: unknown): string;
export function noteBody(notes: unknown): string;
export function tagGoesLast(text: unknown): boolean;
export function noteRoomBesideTag(tag: unknown, maxLength: number): number;
export function placeMemberTag(notes: unknown, tag: unknown, opts?: { maxLength?: number | null }): string;
export function resolveMemberCashTag(
  supabase: any,
  venueId: unknown,
  opts?: { memberId?: unknown; playerId?: unknown }
): Promise<string>;
