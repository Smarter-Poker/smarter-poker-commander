export function isIdExpired(idExpiry: unknown, todayKey: unknown): boolean;
export function withIdExpired<T extends Record<string, any>>(row: T, todayKey: unknown): T & { id_expired: boolean };
export function venueTodayKey(client: any, venueId: unknown, now?: Date): Promise<string>;
declare const _default: {
  isIdExpired: typeof isIdExpired;
  withIdExpired: typeof withIdExpired;
  venueTodayKey: typeof venueTodayKey;
};
export default _default;
