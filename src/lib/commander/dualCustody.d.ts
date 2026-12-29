export declare const DEFAULT_DUAL_CUSTODY_THRESHOLD: number;
export function isSameStaffIdentity(a: any, b: any): boolean;
export function resolveApprovingStaff(req: any, terminalStaff: any): Promise<{ staff?: any; overrideUsed?: boolean; error?: { status: number; message: string } }>;
export function checkSoloOwnerException(supabase: any, venueId: unknown, actorStaff: any): Promise<any>;
export function refuseWithoutDualCustody(supabase: any, res: any, opts?: Record<string, any>): Promise<boolean>;
export function verifyDualCustody(supabase: any, options?: Record<string, any>): Promise<any>;
