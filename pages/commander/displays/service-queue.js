/**
 * Bar, Kitchen & Runner F&B Service Queue KDS Display (#23)
 * /commander/displays/service-queue
 *
 * Full-screen KDS display supporting either an active staff session OR paired TV
 * credential headers (`tvCredentialHeaders`), live SLA prep-timer countdowns,
 * opt-in audio chime on new `queued` order arrival, category filters
 * (`All`, `Beverages`, `Food`, `Bar`, `Runner`), and 1-tap `Start Prep`,
 * `Mark Ready`, and `Delivered & Settle Comp-First` controls built exclusively
 * with SatinButton / SatinChip / SatinBadge / SatinPanel and approved
 * #SMARTERDESIGN Cobalt palette tokens.
 */
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import {
  UtensilsCrossed,
  Clock,
  Volume2,
  VolumeX,
  CheckCircle2,
  ChefHat,
  BellRing,
  RefreshCw,
} from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import { apiData, asArray, asNumber } from '../../../src/lib/commander/apiShape';
import {
  SatinButton,
  SatinChip,
  SatinBadge,
  SatinPanel,
} from '../../../src/components/commander/shared/Satin';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import { getStaffData, getStaffSession, getVenueId } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { tvCredentialHeaders } from '../../../src/lib/commander/deviceCredentialClient';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import useClientNow, { formatClientTime } from '../../../src/hooks/useClientNow';
import useVisibilityPolling from '../../../src/hooks/useVisibilityPolling';
import { playToneSequence } from '../../../src/lib/commander/soundEngine';
import { extractServiceRequestRerouteBadge } from '../../../src/lib/commander/serviceRequestReroute';

export const KDS_CATEGORY_FILTERS = Object.freeze([
  'All',
  'Beverages',
  'Food',
  'Bar',
  'Runner',
]);

const KDS_CHIME_NOTES = Object.freeze([
  { freq: 659.25, delay: 0, duration: 0.13, type: 'sine', gain: 0.15 },
  { freq: 880, delay: 0.14, duration: 0.22, type: 'sine', gain: 0.17 },
]);

export function formatCentsUsd(cents) {
  const num = Math.max(0, Math.round(Number(cents) || 0));
  return `$${(num / 100).toFixed(2)}`;
}

export function resolveRequestTableSeat(reqRow) {
  const details = reqRow?.details && typeof reqRow.details === 'object' ? reqRow.details : {};
  const gameTable = reqRow?.commander_games?.commander_tables?.table_number;
  const tableNumber = reqRow?.table_number ?? details.table_number ?? gameTable ?? null;
  const seatNumber = reqRow?.seat_number ?? details.seat_number ?? reqRow?.commander_seats?.seat_number ?? null;
  return { tableNumber, seatNumber };
}

export function computeKdsSlaState(reqRow, nowMs = Date.now()) {
  const items = Array.isArray(reqRow?.menu_items) ? reqRow.menu_items : [];
  let targetMinutes = reqRow?.request_type === 'food' ? 12 : 5;
  if (items.length > 0) {
    const maxItemPrep = Math.max(
      ...items.map((it) => Math.max(1, Number(it?.prep_minutes) || 5))
    );
    targetMinutes = maxItemPrep;
  }

  const createdMs = Date.parse(String(reqRow?.created_at || ''));
  const anchorMs = Number.isFinite(createdMs) ? createdMs : nowMs;
  const elapsedSeconds = Math.max(0, Math.floor((nowMs - anchorMs) / 1000));
  const targetSeconds = targetMinutes * 60;
  const remainingSeconds = targetSeconds - elapsedSeconds;
  const isOverdue = remainingSeconds < 0 && reqRow?.kds_status !== 'delivered';

  const absSec = Math.abs(remainingSeconds);
  const mm = String(Math.floor(absSec / 60)).padStart(2, '0');
  const ss = String(absSec % 60).padStart(2, '0');
  const countdownLabel = isOverdue ? `-${mm}:${ss}` : `${mm}:${ss}`;

  return {
    targetMinutes,
    elapsedSeconds,
    remainingSeconds,
    isOverdue,
    countdownLabel,
  };
}

export function filterKdsRequests(requests, category = 'All') {
  const list = (Array.isArray(requests) ? requests : []).filter((r) => {
    if (!r) return false;
    const type = String(r.request_type || '').toLowerCase();
    const hasMenu = Array.isArray(r.menu_items) && r.menu_items.length > 0;
    if (!hasMenu && type !== 'food' && type !== 'drink') return false;
    const kds = String(r.kds_status || 'queued').toLowerCase();
    const st = String(r.status || 'pending').toLowerCase();
    if (kds === 'delivered' || kds === 'cancelled' || st === 'completed' || st === 'cancelled') {
      return false;
    }
    return true;
  });

  if (!category || category === 'All') return list;

  return list.filter((r) => {
    const items = Array.isArray(r.menu_items) ? r.menu_items : [];
    const cats = new Set(items.map((it) => String(it?.category || '').trim()));
    const type = String(r.request_type || '').toLowerCase();
    const kds = String(r.kds_status || 'queued').toLowerCase();

    if (category === 'Runner') {
      return kds === 'ready' || cats.has('Table Supplies') || cats.has('Merchandise');
    }
    if (category === 'Beverages') {
      return cats.has('Beverages') || (items.length === 0 && type === 'drink');
    }
    if (category === 'Food') {
      return cats.has('Food') || cats.has('Snacks') || (items.length === 0 && type === 'food');
    }
    if (category === 'Bar') {
      return cats.has('Bar') || cats.has('Beverages');
    }
    return true;
  });
}

function buildKdsAuthHeaders(deviceId, venueId) {
  const headers = {
    'Content-Type': 'application/json',
    ...tvCredentialHeaders(deviceId, venueId),
  };
  try {
    const staffSession = getStaffSession();
    if (staffSession) {
      headers['x-staff-session'] = typeof staffSession === 'string'
        ? staffSession
        : JSON.stringify(staffSession);
    }
  } catch { /* TV kiosk mode has no staff session */ }
  return headers;
}

export default function ServiceQueueKdsDisplay() {
  const router = useRouter();
  const isPreview = router.query.preview === '1';

  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('Poker Room KDS');
  const [orders, setOrders] = useState([]);
  const [category, setCategory] = useState('All');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [settlementReceipts, setSettlementReceipts] = useState({});
  const [now, setNow] = useClientNow();

  const { deviceId } = useDisplayHeartbeat({ venueId, currentScreen: 'service-queue' });
  const seenQueuedIdsRef = useRef(null);

  useEffect(() => {
    try {
      const staff = getStaffData();
      const resolvedVenue = router.query.venue_id || router.query.venue || staff?.venue_id || getVenueId() || null;
      if (resolvedVenue) setVenueId(resolvedVenue);
      if (staff?.venue_name) setVenueName(staff.venue_name);
    } catch { /* ignore */ }
  }, [router.query.venue_id, router.query.venue]);

  const fetchQueue = useCallback(async (signal) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    try {
      const headers = buildKdsAuthHeaders(deviceId, venueId);
      const res = await commanderFetch(
        `/api/commander/services?venue_id=${encodeURIComponent(String(venueId))}&status=pending,acknowledged,in_progress&limit=100`,
        { headers, ...(signal ? { signal } : {}) }
      );
      const json = await res.json().catch(() => null);
      if (signal?.aborted) return;

      if (!res.ok || !json?.success) {
        setErrorMsg(json?.error?.message || 'Unable To Load Service Queue');
        setLoading(false);
        return;
      }

      const incoming = asArray(apiData(json).requests);
      setOrders(incoming);
      setErrorMsg('');

      const activeQueuedIds = new Set(
        incoming
          .filter((r) => (r?.kds_status || 'queued') === 'queued')
          .map((r) => String(r.id))
      );
      if (seenQueuedIdsRef.current === null) {
        seenQueuedIdsRef.current = activeQueuedIds;
      } else {
        let hasBrandNewOrder = false;
        for (const id of activeQueuedIds) {
          if (!seenQueuedIdsRef.current.has(id)) {
            hasBrandNewOrder = true;
          }
          seenQueuedIdsRef.current.add(id);
        }
        if (hasBrandNewOrder && soundEnabled) {
          try {
            playToneSequence(KDS_CHIME_NOTES, { force: true });
          } catch { /* autoplay blocked */ }
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setErrorMsg('Connection Interrupted - Retrying');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, deviceId, soundEnabled]);

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    fetchQueue(controller.signal);
    const tick = setInterval(() => setNow(new Date()), 1000);
    return () => {
      controller.abort();
      clearInterval(tick);
    };
  }, [venueId, fetchQueue, setNow]);

  useVisibilityPolling(() => {
    fetchQueue();
  }, 8000, { enabled: Boolean(venueId) });

  useCommanderSync(venueId, () => fetchQueue(), { entities: ['services'] });

  const advanceKdsStatus = useCallback(async (orderId, nextKdsStatus) => {
    if (!venueId || !orderId) return;
    setBusyId(orderId);
    try {
      const headers = buildKdsAuthHeaders(deviceId, venueId);
      const res = await commanderFetch(`/api/commander/services/${encodeURIComponent(String(orderId))}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ kds_status: nextKdsStatus }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setErrorMsg(json?.error?.message || 'Failed To Update Ticket Status');
        return;
      }
      await fetchQueue();
    } catch {
      setErrorMsg('Network Error Updating Ticket');
    } finally {
      setBusyId(null);
    }
  }, [venueId, deviceId, fetchQueue]);

  const deliverAndSettleCompFirst = useCallback(async (order) => {
    if (!venueId || !order?.id) return;
    setBusyId(order.id);
    try {
      const headers = buildKdsAuthHeaders(deviceId, venueId);
      const subtotal = Number(order.subtotal_cents) || 0;
      const payload = subtotal > 0
        ? { action: 'settle_tab', mark_delivered: true, use_comps: true }
        : { kds_status: 'delivered' };

      const res = await commanderFetch(`/api/commander/services/${encodeURIComponent(String(order.id))}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setErrorMsg(json?.error?.message || 'Failed To Settle & Deliver Order');
        return;
      }

      const d = apiData(json);
      if (subtotal > 0 && Object.keys(d).length > 0) {
        setSettlementReceipts((prev) => ({
          ...prev,
          [order.id]: {
            tableSeat: resolveRequestTableSeat(order),
            subtotal_cents: asNumber(d.subtotal_cents, subtotal),
            comp_deducted_cents: asNumber(d.comp_deducted_cents, 0),
            cash_due_cents: asNumber(d.cash_due_cents, 0),
          },
        }));
      }
      await fetchQueue();
    } catch {
      setErrorMsg('Network Error Settling Order');
    } finally {
      setBusyId(null);
    }
  }, [venueId, deviceId, fetchQueue]);

  const visibleOrders = useMemo(() => {
    const filtered = filterKdsRequests(orders, category);
    return [...filtered].sort((a, b) => {
      const tA = Date.parse(String(a?.created_at || '')) || 0;
      const tB = Date.parse(String(b?.created_at || '')) || 0;
      return tA - tB;
    });
  }, [orders, category]);

  const nowMs = now instanceof Date ? now.getTime() : Date.now();
  const recentReceipts = Object.entries(settlementReceipts).slice(-3);

  return (
    <div
      style={{
        minHeight: '100vh',
        backgroundColor: '#040D18',
        color: '#F2F7FF',
        padding: '20px 24px',
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
      }}
    >
      <SEOHead title={`${venueName} - Bar, Kitchen & Runner KDS`} noindex />
      {isPreview ? <DisplayPreviewBackButton /> : null}

      <SatinPanel
        as="header"
        depth="raised"
        style={{
          padding: '16px 20px',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '16px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <UtensilsCrossed size={28} color="#BDD0E2" />
          <div>
            <h1 style={{ margin: 0, fontSize: '22px', fontWeight: 800, color: '#F2F7FF', letterSpacing: '0.02em' }}>
              {venueName} - F&amp;B Service Queue KDS
            </h1>
            <div style={{ fontSize: '13px', color: '#9FB3C8', marginTop: '2px' }}>
              Active Tickets: {visibleOrders.length} • Comp-First Settlement Active
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
          {KDS_CATEGORY_FILTERS.map((cat) => (
            <SatinChip
              key={cat}
              selected={category === cat}
              onClick={() => setCategory(cat)}
            >
              {cat}
            </SatinChip>
          ))}

          <SatinChip
            selected={soundEnabled}
            onClick={() => setSoundEnabled((v) => !v)}
            aria-label={soundEnabled ? 'Mute New Order Chime' : 'Enable New Order Chime'}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              {soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
              {soundEnabled ? 'Chime On' : 'Muted'}
            </span>
          </SatinChip>

          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => fetchQueue()}
            aria-label="Refresh Queue"
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <RefreshCw size={15} />
              Refresh
            </span>
          </SatinButton>

          <SatinBadge>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <Clock size={14} />
              {formatClientTime(now)}
            </span>
          </SatinBadge>
        </div>
      </SatinPanel>

      <main
        aria-label="F&B Service Queue Orders"
        style={{ display: 'flex', flexDirection: 'column', gap: '16px', flex: 1 }}
      >
      {errorMsg ? (
        <SatinPanel
          depth="inset"
          role="alert"
          style={{
            padding: '12px 16px',
            borderColor: '#EF4444',
            color: '#F2F7FF',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span>{errorMsg}</span>
          <SatinButton variant="secondary" size="sm" onClick={() => fetchQueue()}>
            Retry
          </SatinButton>
        </SatinPanel>
      ) : null}

      {recentReceipts.length > 0 ? (
        <SatinPanel
          depth="inset"
          style={{
            padding: '10px 16px',
            display: 'flex',
            flexWrap: 'wrap',
            gap: '12px',
            alignItems: 'center',
          }}
        >
          <span style={{ fontSize: '13px', fontWeight: 700, color: '#BDD0E2' }}>
            Recent Settlements:
          </span>
          {recentReceipts.map(([id, rec]) => (
            <SatinBadge key={id} tone={rec.cash_due_cents > 0 ? 'danger' : 'default'}>
              Table {rec.tableSeat.tableNumber ?? '-'} Seat {rec.tableSeat.seatNumber ?? '-'}: Comp -{formatCentsUsd(rec.comp_deducted_cents)} • Cash Due {formatCentsUsd(rec.cash_due_cents)}
            </SatinBadge>
          ))}
        </SatinPanel>
      ) : null}

      {loading ? (
        <SatinPanel depth="raised" style={{ padding: '48px 24px', textAlign: 'center', color: '#9FB3C8' }}>
          Loading Kitchen, Bar &amp; Runner Queue...
        </SatinPanel>
      ) : visibleOrders.length === 0 ? (
        <SatinPanel
          depth="raised"
          style={{
            flex: 1,
            padding: '64px 24px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '10px',
            textAlign: 'center',
          }}
        >
          <CheckCircle2 size={42} color="#BDD0E2" />
          <div style={{ fontSize: '20px', fontWeight: 700, color: '#F2F7FF' }}>
            All Caught Up - Zero Open {category === 'All' ? '' : `${category} `}Orders
          </div>
          <div style={{ fontSize: '14px', color: '#9FB3C8' }}>
            New In-Seat Orders Appear Automatically With Audio Chime &amp; SLA Countdown
          </div>
        </SatinPanel>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 330px), 1fr))',
            gap: '16px',
            alignItems: 'stretch',
          }}
        >
          {visibleOrders.map((order) => {
            const kds = String(order.kds_status || 'queued').toLowerCase();
            const { tableNumber, seatNumber } = resolveRequestTableSeat(order);
            const sla = computeKdsSlaState(order, nowMs);
            const menuItems = Array.isArray(order.menu_items) ? order.menu_items : [];
            const subtotalCents = Number(order.subtotal_cents) || 0;
            const noteText = order.notes || order.details?.notes || '';
            const isBusy = busyId === order.id;
            const rerouteBadge = extractServiceRequestRerouteBadge(order);

            return (
              <SatinPanel
                key={order.id}
                as="article"
                depth="raised"
                style={{
                  minWidth: 0,
                  padding: '18px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: '14px',
                  borderColor: sla.isOverdue ? '#EF4444' : '#1E3A5F',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <div>
                      <div style={{ fontSize: '20px', fontWeight: 800, color: '#F2F7FF' }}>
                        Table {tableNumber ?? '-'}{seatNumber != null ? ` • Seat ${seatNumber}` : ''}
                      </div>
                      <div style={{ fontSize: '12px', color: '#9FB3C8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                        {order.details?.player_name ? `${order.details.player_name} • ` : ''}
                        {String(order.request_type || 'service').toUpperCase()}
                      </div>
                      {rerouteBadge ? (
                        <div style={{ marginTop: '6px' }}>
                          <span
                            data-testid="service-request-rerouted-badge"
                            className="cmd-satin-chip cmd-satin-badge"
                            data-tone="default"
                            style={{ borderColor: '#1054AE', backgroundColor: 'rgba(12, 85, 192, 0.25)', color: '#F2F7FF', fontSize: '12px', fontWeight: 700 }}
                          >
                            {rerouteBadge}
                          </span>
                        </div>
                      ) : null}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
                      <SatinBadge tone={sla.isOverdue ? 'danger' : 'default'}>
                        {sla.isOverdue ? `OVERDUE ${sla.countdownLabel}` : `SLA ${sla.countdownLabel}`}
                      </SatinBadge>
                      <span style={{ fontSize: '11px', fontWeight: 700, color: '#BDD0E2', textTransform: 'uppercase' }}>
                        {kds === 'ready' ? 'READY FOR RUNNER' : kds === 'prepping' ? 'IN PREP' : 'QUEUED'}
                      </span>
                    </div>
                  </div>

                  {menuItems.length > 0 ? (
                    <SatinPanel depth="inset" style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      {menuItems.map((it, idx) => (
                        <div
                          key={`${it.menu_item_id || idx}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            fontSize: '14px',
                            color: '#F2F7FF',
                          }}
                        >
                          <span style={{ fontWeight: 700 }}>
                            {it.qty}x {it.name}
                            {it.comp_eligible === false ? (
                              <span style={{ color: '#9FB3C8', fontWeight: 500, fontSize: '12px' }}> (Cash Only)</span>
                            ) : null}
                          </span>
                          <span style={{ color: '#BDD0E2', fontVariantNumeric: 'tabular-nums' }}>
                            {formatCentsUsd(it.line_total_cents ?? ((Number(it.price_cents) || 0) * (Number(it.qty) || 1)))}
                          </span>
                        </div>
                      ))}
                      <div
                        style={{
                          borderTop: '1px solid #1E3A5F',
                          paddingTop: '6px',
                          marginTop: '2px',
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: '13px',
                          fontWeight: 700,
                          color: '#BDD0E2',
                        }}
                      >
                        <span>Tab Subtotal</span>
                        <span>{formatCentsUsd(subtotalCents)}</span>
                      </div>
                    </SatinPanel>
                  ) : noteText ? (
                    <SatinPanel depth="inset" style={{ padding: '10px 12px', fontSize: '14px', color: '#F2F7FF' }}>
                      {noteText}
                    </SatinPanel>
                  ) : null}

                  {menuItems.length > 0 && noteText && noteText !== menuItems.map((it) => `${it.qty}x ${it.name} (${formatCentsUsd(it.line_total_cents)})`).join(', ') ? (
                    <div style={{ fontSize: '13px', color: '#9FB3C8' }}>
                      Note: {noteText}
                    </div>
                  ) : null}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {kds === 'queued' ? (
                    <SatinButton
                      variant="primary"
                      size="md"
                      disabled={isBusy}
                      onClick={() => advanceKdsStatus(order.id, 'prepping')}
                      style={{ flex: 1 }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <ChefHat size={16} />
                        Start Prep
                      </span>
                    </SatinButton>
                  ) : null}

                  {kds === 'queued' || kds === 'prepping' ? (
                    <SatinButton
                      variant={kds === 'prepping' ? 'primary' : 'secondary'}
                      size="md"
                      disabled={isBusy}
                      onClick={() => advanceKdsStatus(order.id, 'ready')}
                      style={{ flex: 1 }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <BellRing size={16} />
                        Mark Ready
                      </span>
                    </SatinButton>
                  ) : null}

                  <SatinButton
                    variant={kds === 'ready' ? 'primary' : 'secondary'}
                    size="md"
                    disabled={isBusy}
                    onClick={() => deliverAndSettleCompFirst(order)}
                    style={{ width: '100%' }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                      <CheckCircle2 size={16} />
                      Delivered &amp; Settle Comp-First
                    </span>
                  </SatinButton>
                </div>
              </SatinPanel>
            );
          })}
        </div>
      )}
      </main>
    </div>
  );
}
