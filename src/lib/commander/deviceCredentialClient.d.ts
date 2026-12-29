export declare const DEVICE_CREDENTIAL_HEADER: string;
export function deviceCredentialFetch(venueId?: any, tableNumber?: any, send?: any): (url: string, options?: Record<string, any>) => Promise<any>;
export function deviceCredentialHeaders(venueId?: any, deviceId?: any): Record<string, string>;
export function tvCredentialHeaders(deviceId?: any, venueId?: any): Record<string, string>;
export function getDeviceCredential(venueId?: any, deviceId?: any): any;
export function getTvCredential(deviceId?: any): any;
export function setTvCredential(cred?: Record<string, any>): void;
export function clearAllTvCredentials(): void;
