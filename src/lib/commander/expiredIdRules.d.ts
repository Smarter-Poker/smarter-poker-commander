export declare const ID_EXPIRED_STOP_CODE: string;
export declare const ID_EXPIRED_STOP_MESSAGE: string;
export declare const ID_EXPIRED_OVERRIDE_REASON_FIELD: string;
export declare const ID_EXPIRED_OVERRIDE_REASON_MIN: number;
export declare const ID_EXPIRED_OVERRIDE_REASON_MAX: number;
export declare const ID_EXPIRED_OVERRIDE_MARKER: string;
export function countsTowardTitle31(opts?: { type?: unknown; paymentMethods?: unknown; notes?: unknown }): boolean;
export function readIdExpiredOverrideReason(body: unknown): { supplied: boolean; valid: boolean; reason: string; error?: string };
export function decideExpiredIdStop(opts?: {
  counts?: boolean;
  memberId?: string | null;
  idExpired?: boolean;
  approvingStaff?: any;
  override?: any;
}): {
  action: 'allow' | 'override' | 'refuse';
  reason?: string;
  manager?: any;
  status?: number;
  code?: string;
  message?: string;
};
export function withIdExpiredOverrideMarker(notes: unknown, maxLength?: number | null): string;
