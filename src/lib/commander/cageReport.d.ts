export function roundMoney(value: unknown): number;
export function classifyCashTxType(tx: any): string;
export function buildCageZReport(rows: any[], openingBank?: number): any;
export function openingBankForDay(settingsRow: any, dayKey: string | null): number | null;
export function readSnapshotRows(queryForPage: () => any): Promise<any[]>;
export function readCageTransactions(client: any, venueId: string | number, range: { start: string; end: string } | null): Promise<any[]>;
