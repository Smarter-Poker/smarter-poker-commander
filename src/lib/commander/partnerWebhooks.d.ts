export declare const WEBHOOK_KEY_ENV: string;
export declare const WEBHOOK_KEY_PREVIOUS_ENV: string;
export declare const MAX_WEBHOOK_ATTEMPTS: number;
export declare const RETRY_BACKOFF_DELAYS_MS: readonly number[];
export declare const SUPPORTED_WEBHOOK_EVENTS: readonly string[];

export class PartnerWebhookError extends Error {
  code: string;
  constructor(code: string, message?: string);
}

export function validateWebhookUrl(rawUrl: unknown):
  | { valid: true; normalizedUrl: string }
  | { valid: false; code: string; error: string };

export function signWebhookPayload(secret: string, timestampSec: number, bodyString: unknown): string;

export function verifyWebhookSignature(
  secret: string,
  headerValue: string,
  bodyString: unknown,
  options?: { nowSec?: number; toleranceSec?: number },
): { valid: true; timestampSec: number } | { valid: false; code: string };

export function computeRetryDelayMs(attempt: number): number | null;
export function getWebhookRetryDisposition(attempt: number): {
  attempt: number;
  status: 'dead_letter' | 'retry_scheduled';
  delayMs: number | null;
};
export function generateWebhookSigningSecret(): string;
export function encryptWebhookSecret(
  plaintextSecret: string,
  binding?: { venueId?: number | string; webhookId?: string },
  env?: Record<string, string | undefined>,
): string;
export function decryptWebhookSecret(
  ciphertext: string,
  binding?: { venueId?: number | string; webhookId?: string },
  env?: Record<string, string | undefined>,
): string;
export function sanitizeWebhookRow(row: unknown): Record<string, unknown> | null;
