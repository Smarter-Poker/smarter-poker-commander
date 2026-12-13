import { useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { useFocusParam } from '../../../lib/commander/useFocusParam';

/**
 * Arriving on Tables from Needs Attention or Shift Handoff (2026-12-11):
 * ?tableId=&seat= opens that seat's drawer once, and ?focus=end-session lands
 * on its Unseat Player control (which ends the clock). Loaded after first
 * paint (next/dynamic) because it only matters for those links and the
 * Tables first-load budget has no room for it. Renders nothing.
 */
export default function TablesDeepLink({ tables, openSeat, selectTable }) {
  const router = useRouter();
  const opened = useRef(null);
  useEffect(() => {
    if (!router.isReady) return;
    const tableId = typeof router.query.tableId === 'string' ? router.query.tableId.trim() : null;
    const tableNumParam = typeof router.query.table === 'string' ? router.query.table.trim() : null;
    if (!tableId && !tableNumParam) return;
    const table = tableId
      ? (tables || []).find((t) => String(t.id) === tableId)
      : (tables || []).find((t) => String(t.table_number ?? t.number) === tableNumParam);
    if (!table) return;
    const resolvedTableId = String(table.id);
    const seatNumber = Number(router.query.seat);
    if (Number.isInteger(seatNumber) && seatNumber >= 1) {
      const key = `${resolvedTableId}:${seatNumber}`;
      if (opened.current === key) return;
      opened.current = key;
      openSeat({ tableId: table.id, seatNumber });
      return;
    }
    const key = `${resolvedTableId}:table`;
    if (opened.current === key) return;
    opened.current = key;
    if (typeof selectTable === 'function') selectTable(table.id);
  }, [router.isReady, router.query.tableId, router.query.table, router.query.seat, tables, openSeat, selectTable]);
  useFocusParam();
  return null;
}
