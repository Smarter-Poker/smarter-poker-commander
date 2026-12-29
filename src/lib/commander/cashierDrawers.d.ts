export function drawerNetCash(rows: any[], drawerId: string | number): number;
export function drawerMovesTotal(moves: any[]): number;
export function drawerExpectedCash(drawer: any, rows: any[], moves: any[]): number;
export function mainBankCash(params: { roomExpected: number; businessDate: string; drawers: any[] }): number;
