export declare const CTR_FILING_WINDOW_DAYS: number;
export declare const CTR_WARNING_LEAD_DAYS: number;

export function classifyCtrDeadline(dueDate: string | null | undefined, filedAt: string | null | undefined, now?: Date | string, ctx?: Record<string, any>): any;
export function ctrEscalationTag(filingId: string | number, escalationStatus: string): string;
export function validateCtrBatchFilings(filings?: any[]): any;
export function buildFincenCtrCsv(filings?: any[], venue?: Record<string, any>, options?: Record<string, any>): string;

declare const _default: Record<string, any>;
export default _default;
