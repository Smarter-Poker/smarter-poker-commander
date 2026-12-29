export function logAudit(params: Record<string, unknown>): Promise<unknown>;
export function logAction(auditAction: Record<string, unknown>, params: Record<string, unknown>): Promise<unknown>;
export function calculateChanges(oldObj: unknown, newObj: unknown, fields?: string[] | null): Record<string, unknown>;
export declare const AUDIT_ACTIONS: Record<string, Record<string, string>>;
