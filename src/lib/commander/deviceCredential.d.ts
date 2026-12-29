export function deviceCredentialVersionOf(settingsRow: unknown): number;
export function invalidateDeviceRevocationCache(venueId?: number | string | null): void;
export function verifyDeviceCredential(req: unknown, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
