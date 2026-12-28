export interface RateLimitTier {
  max: number;
  windowMs: number;
  scope?: string;
}

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  reset: number;
  retryAfter?: number;
  headers: Record<string, string>;
}

export const LIMITS: {
  ai: RateLimitTier;
  upload: RateLimitTier;
  financial: RateLimitTier;
  auth: RateLimitTier;
  write: RateLimitTier;
  read: RateLimitTier;
  webhook: RateLimitTier;
  default: RateLimitTier;
  AI: RateLimitTier;
  UPLOAD: RateLimitTier;
  FINANCIAL: RateLimitTier;
  AUTH: RateLimitTier;
  WRITE: RateLimitTier;
  READ: RateLimitTier;
  WEBHOOK: RateLimitTier;
  DEFAULT: RateLimitTier;
};

export function rateLimit(req: unknown, opts?: Partial<RateLimitTier>): RateLimitResult;
export function applyRateLimit(
  req: unknown,
  res: unknown,
  opts?: Partial<RateLimitTier>,
  rateLimitFn?: typeof rateLimit
): boolean;
export function applyDurableRateLimit(req: unknown, res: unknown, opts?: Partial<RateLimitTier>): Promise<boolean>;
export function provenCallerKey(req: unknown): string | null;
export function verifiedAccountId(req: unknown, now?: number): string | null;
export function installSigningKeys(jwks: unknown): number;
export function resetSigningKeysForTest(): void;
