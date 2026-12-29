export function createSignedRsvpToken(params?: Record<string, any>): string;
export function verifySignedRsvpToken(token: string): any;
export function buildRsvpDeepLink(token: string): string;
export function createDualSignedRsvpLinks(params?: Record<string, any>): any;
export function consumeSignedRsvpNonce(supabase: any, verifiedToken: any): Promise<any>;
export function formatSmsPhoneE164(rawPhone: unknown): string;
export function isWithinSmsQuietHours(...args: any[]): boolean;
export function deliverFreerollNotifications(supabase: any, rows: any[], opts?: Record<string, any>): Promise<any>;
