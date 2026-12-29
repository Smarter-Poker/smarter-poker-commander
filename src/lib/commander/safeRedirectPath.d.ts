export declare const ALLOWED_SMARTER_POKER_ORIGINS: readonly string[];

export interface SafeRedirectOptions {
  allowedPrefixes?: readonly string[];
  disallowPrefixes?: readonly string[];
  allowQuery?: boolean;
}

export function safeRedirectPath(
  candidate: string | null | undefined,
  fallback?: string,
  options?: SafeRedirectOptions
): string;

export function extractSafeRedirectParam(
  source: URLSearchParams | Record<string, string | string[] | undefined> | null | undefined,
  fallback?: string,
  options?: SafeRedirectOptions
): string;

export function safeAllowedOriginUrl(
  candidate: string | null | undefined,
  allowedOrigins: readonly string[],
  fallback?: string | null
): string | null;
