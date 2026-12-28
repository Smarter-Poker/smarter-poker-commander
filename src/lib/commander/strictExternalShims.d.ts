/**
 * Type declarations for vendored @smarter-poker/commander-shared subpaths
 * consumed by strict-checked Commander server and financial modules (P4-07).
 */
declare module '@smarter-poker/commander-shared/lib/commander/roleAccess' {
  export const DEFAULT_PERMISSIONS: Record<string, Record<string, boolean>>;
  export const ROLE_ROUTE_ACCESS: Record<string, string[]>;
}

declare module '@smarter-poker/commander-shared/lib/commander/playerApiContracts' {
  export function formatWaitlistEtaLabel(band: {
    min_minutes: number;
    max_minutes: number;
  }): string;
}

declare module '@smarter-poker/commander-shared/lib/apiErrorHandler' {
  export function reportApiError(err: unknown, req?: unknown, context?: Record<string, unknown>): void;
  const _default: {
    reportApiError: (err: unknown, req?: unknown, context?: Record<string, unknown>) => void;
  };
  export default _default;
}

declare module '@smarter-poker/commander-shared/lib/commander/twilio' {
  export function isTwilioConfigured(): boolean;
  export function sendSms(params: Record<string, unknown>): Promise<Record<string, unknown>>;
}
