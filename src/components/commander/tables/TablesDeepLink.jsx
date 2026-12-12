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
export default function TablesDeepLink({ tables, openSeat }) {
  const router = useRouter();
  const opened = useRef(null);
  useEffect(() => {
    if (!router.isReady) return;
    const tableId = typeof router.query.tableId === 'string' ? router.query.tableId : null;
    const seatNumber = Number(router.query.seat);
    if (!tableId || !Number.isInteger(seatNumber) || seatNumber < 1) return;
    const key = `${tableId}:${seatNumber}`;
    const table = (tables || []).find((t) => String(t.id) === tableId);
    if (!table || opened.current === key) return;
    opened.current = key;
    openSeat({ tableId: table.id, seatNumber });
  }, [router.isReady, router.query.tableId, router.query.seat, tables, openSeat]);
  useFocusParam();
  return null;
}
