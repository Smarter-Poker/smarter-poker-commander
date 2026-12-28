export function createClient(url: string, key?: string, options?: Record<string, unknown>): any;
export function withSupabaseFetchTimeout(fetchImpl?: typeof fetch, timeoutMs?: number): typeof fetch;
