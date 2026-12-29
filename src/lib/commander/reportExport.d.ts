export declare const CARD_TIME_CSV_HEADERS: string[];

export function escapeCsvCell(value: unknown): string;
export function buildCsvString(params?: Record<string, any>): string;
export function downloadCsv(params?: Record<string, any>): void;
export function escapeHtml(value: unknown): string;
export function buildPrintReportHtml(params?: Record<string, any>): string;
export function openPrintReport(options?: Record<string, any>): void;
export function isVoidCashTransaction(tx: any): boolean;
export function computeZReportCashier(transactions: any[]): any;
export function buildW2GPrintHtml(w2g: any): string;
export function buildCardTimeAdjustmentsCsv(receipts: any[], timeZone?: string): string;
export function buildCardTimeReportPrintHtml(params?: Record<string, any>): string;
export function printCardTimeReportHtml(html: string, delayMs?: number): void;

declare const _default: Record<string, any>;
export default _default;
