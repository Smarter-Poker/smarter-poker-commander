export declare const DEVICE_CREDENTIAL_HEADER: string;
export function deviceCredentialVersionOf(settingsRow: unknown): number;
export function invalidateDeviceRevocationCache(venueId?: number | string | null): void;
export function checkDeviceCredential(token: unknown, getSupabase?: unknown, options?: unknown): Promise<any>;
export function verifyDeviceCredential(req: unknown, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
