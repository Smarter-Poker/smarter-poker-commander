export declare const READ_PAGE_SIZE: number;
export declare const EXPORT_ROW_LIMIT: number;

export function readAllPages(buildQuery: () => any, opts?: Record<string, any>): Promise<{ rows: any[]; pages?: number; truncated?: boolean }>;
export function readAllOffsetPages(buildQuery: () => any, opts?: Record<string, any>): Promise<{ rows: any[]; pages?: number; truncated?: boolean }>;
export function sortRows(rows: any[], keys: Array<[string, string]>): any[];
