export declare const W2G_NET_WIN_THRESHOLD: number;
export declare const TITLE31_MTL_THRESHOLD: number;
export declare const TITLE31_CTR_THRESHOLD: number;
export declare const TITLE31_STRUCTURING_MIN: number;
export declare const BACKUP_WITHHOLDING_RATE: number;
export declare const TITLE31_CASH_IN_TYPES: readonly string[];
export declare const TITLE31_CASH_OUT_TYPES: readonly string[];
export declare const TITLE31_CTR_DUE_DAYS: number;

export function evaluateW2GTournamentPayout(params?: Record<string, any>): any;
export function evaluateTournamentPayoutCompliance(payoutRows?: any[], defaultBuyIn?: number): any;
export function title31EffectiveType(tx: any): string;
export function classifyTitle31Flags(params?: Record<string, any>): any;
export function ctrDueDate(businessDate: string | null | undefined): string | null;
export function evaluateTitle31DailyCash(transactions?: any[]): any;
export function buildComplianceSummary(params?: Record<string, any>): any;

declare const _default: Record<string, any>;
export default _default;
