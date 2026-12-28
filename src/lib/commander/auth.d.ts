export interface CommanderStaffIdentity {
  id: string | number;
  venue_id: number | string;
  role: string;
  display_name?: string | null;
  user_id?: string | null;
  linked_user_id?: string | null;
  permissions?: Record<string, boolean> | null;
  training_only?: boolean;
  [key: string]: unknown;
}

export function guardStaff(req: unknown, res: unknown): Promise<CommanderStaffIdentity | null>;
export function guardWriteStaff(req: unknown, res: unknown): Promise<CommanderStaffIdentity | null>;
export function guardManager(req: unknown, res: unknown): Promise<CommanderStaffIdentity | null>;
export function guardOwnerStaff(req: unknown, res: unknown): Promise<CommanderStaffIdentity | null>;
export function guardUser(req: unknown, res: unknown): Promise<{ id: string; email?: string | null; [key: string]: unknown } | null>;
export function getUser(req: unknown, res?: unknown): Promise<{ id: string; email?: string | null; [key: string]: unknown } | null>;
export function verifyStaffSession(req: unknown): Promise<{ staff?: CommanderStaffIdentity | null; error?: { status?: number; code?: string; message?: string } | null }>;
export function signStaffSession(payload: Record<string, unknown>): Record<string, unknown> & { sig: string; session_ts: number };
export function signWaitlistSelfToken(waitlistId: string): string;
export function verifyWaitlistSelfToken(waitlistId: string, token: string): boolean;
export function extractCommanderApiKey(req: unknown): string | null;
export function verifyCommanderApiKey(req: unknown, requiredScope?: string): Promise<{ staff?: CommanderStaffIdentity | null; error?: { status?: number; code?: string; message?: string } | null }>;
export function deriveSessionSubkey(purpose: string): Buffer;
export function clearCommanderStaffCacheForTests(): void;
export function invalidateCommanderStaffCache(filter?: { staffId?: unknown; userId?: unknown; venueId?: unknown }): void;
