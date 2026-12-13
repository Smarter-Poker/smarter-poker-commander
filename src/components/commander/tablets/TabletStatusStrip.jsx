/**
 * TabletStatusStrip (Wave 4)
 *
 * Lightweight, zero-extra-query status bar & lazy kiosk overlays shared by
 * `/commander/tablet/[tableNumber]`, `/commander/dealer/[tableNumber]`, and
 * `/commander/player/[tableNumber]`:
 *  - Default mode (`mode="strip"`):
 *    * Connection & Sync pill: `Live` (Broadcast), `Polling` (fallback), or `Offline - N Queued`
 *      + `Last Synced {age}` when data is older than 60s
 *    * High Hand To Beat pill on cash tables from `data.high_hand_ticker`
 *    * Instant `EN / ES` language toggle pill persisted in `localStorage` (`commander_tablet_lang`)
 *    * Optional Dealer Handoff Banner & Outgoing Move-Order Banner with one-tap Print Move Slip
 *  - Overlay mode (`mode="overlays"`):
 *    * Runs `useTabletKioskGuard` (idle auto-update + overnight burn-in dim overlay)
 *    * Renders Instant Remote Revoke Wipe recovery screen (Zero PII)
 */
import { useState, useEffect } from 'react';
import { Trophy, Wifi, WifiOff, Radio, Languages, ArrowRightLeft, Printer, ShieldOff, X } from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import { useTabletKioskGuard } from '../../../lib/commander/tabletKioskGuard';

export const TABLET_LANG_STORAGE_KEY = 'commander_tablet_lang';

export const TABLET_STRINGS = {
  en: {
    sitPlayer: 'Sit Player',
    verify: 'Verify',
    service: 'Service',
    callFloor: 'Call Floor',
    open: 'Open',
    pendingVerify: 'Pending Verify',
    pendingVerification: 'Pending Verification',
    active: 'Active',
    verifyRoster: 'Verify Roster',
    syncing: 'Syncing...',
    live: 'Live',
    polling: 'Polling',
    offline: 'Offline',
    queued: 'Queued',
    highHand: 'High Hand',
    foodAndDrink: 'Food & Drink',
    chipRunner: 'Chip Runner',
    tableService: 'Table Service',
    dealerMode: 'Dealer Mode',
    orderService: 'Order Service',
    sendRequest: 'Send Request',
    close: 'Close',
    waiting: 'Waiting',
    noDealerAssigned: 'No Dealer Assigned',
    tableSideConcierge: 'Table-Side QR Concierge',
    sendConciergeRequest: 'Send Concierge Request',
    incomingMove: 'Incoming Move',
    blindedOff: 'Blinded Off',
    audit: 'Audit',
    breakChipCount: 'Break Chip Count',
    arrived: 'Arrived',
    release: 'Release',
    holdExpired: 'Hold Expired',
  },
  es: {
    sitPlayer: 'Sentar Jugador',
    verify: 'Verificar',
    service: 'Servicio',
    callFloor: 'Llamar Piso',
    open: 'Libre',
    pendingVerify: 'Verificación Pendiente',
    pendingVerification: 'Verificación Pendiente',
    active: 'Activo',
    verifyRoster: 'Verificar Lista',
    syncing: 'Sincronizando...',
    live: 'En Vivo',
    polling: 'Sondeo',
    offline: 'Sin Conexión',
    queued: 'En Cola',
    highHand: 'Mano Alta',
    foodAndDrink: 'Comida Y Bebida',
    chipRunner: 'Corredor De Fichas',
    tableService: 'Servicio De Mesa',
    dealerMode: 'Modo Distribuidor',
    orderService: 'Pedir Servicio',
    sendRequest: 'Enviar Solicitud',
    close: 'Cerrar',
    waiting: 'En Espera',
    noDealerAssigned: 'Sin Distribuidor Asignado',
    tableSideConcierge: 'Conserje QR De Mesa',
    sendConciergeRequest: 'Enviar Solicitud De Conserje',
    incomingMove: 'Movimiento Entrante',
    blindedOff: 'En Ciegas',
    audit: 'Auditoría',
    breakChipCount: 'Conteo De Fichas',
    arrived: 'Llegó',
    release: 'Liberar',
    holdExpired: 'Reserva Expirada',
  },
};

export function normalizeTabletLang(raw, fallback = 'en') {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'es' || s.startsWith('es-')) return 'es';
  if (s === 'en' || s.startsWith('en-')) return 'en';
  return fallback === 'es' ? 'es' : 'en';
}

export function readStoredTabletLang(defaultLang = 'en') {
  if (typeof window === 'undefined' || !window.localStorage) {
    return normalizeTabletLang(defaultLang, 'en');
  }
  try {
    const stored = window.localStorage.getItem(TABLET_LANG_STORAGE_KEY);
    if (stored) return normalizeTabletLang(stored, defaultLang);
  } catch {
    /* ignore storage errors */
  }
  return normalizeTabletLang(defaultLang, 'en');
}

export function writeStoredTabletLang(lang) {
  const normalized = normalizeTabletLang(lang, 'en');
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(TABLET_LANG_STORAGE_KEY, normalized);
    } catch {
      /* ignore storage errors */
    }
  }
  return normalized;
}

export function getTabletCopy(lang = 'en') {
  return TABLET_STRINGS[normalizeTabletLang(lang)] || TABLET_STRINGS.en;
}

export function formatSyncAge(lastSyncedAtMs, nowMs) {
  if (!Number.isFinite(lastSyncedAtMs) || !Number.isFinite(nowMs) || lastSyncedAtMs <= 0) {
    return '';
  }
  const sec = Math.max(0, Math.floor((nowMs - lastSyncedAtMs) / 1000));
  if (sec < 60) return '';
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m Ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h Ago`;
}

function TabletKioskOverlays({
  tableNum,
  venueName,
  nowMs,
  nextTournament,
  preview,
  tableStatus,
  playerCount,
  idleDimMinutes,
  powerModeCommand,
  remoteRevoked,
  revokedAlreadyOpen,
  onBootVersion,
  onOpenManagerPin,
  onRePairTablet,
}) {
  const { dimmed, wake, driftOffset, bootVersion } = useTabletKioskGuard({
    tableStatus,
    playerCount,
    preview,
    idleDimMinutes,
    powerModeCommand,
  });

  useEffect(() => {
    if (bootVersion && typeof onBootVersion === 'function') {
      onBootVersion(bootVersion);
    }
  }, [bootVersion, onBootVersion]);

  if (preview) return null;

  return (
    <>
      {remoteRevoked && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label="Tablet Unpaired - Scan Or Enter Manager PIN"
          data-testid="tablet-remote-revoked-screen"
          data-dark-surface="true"
          style={{
            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 55,
            background: '#040D18',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
          }}
        >
          <div style={{
            width: '100%', maxWidth: 460, borderRadius: 20, padding: 32,
            background: '#0A1829', border: '2px solid #EF4444', textAlign: 'center',
            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14,
          }}>
            <ShieldOff size={52} color="#FCA5A5" aria-hidden="true" />
            <h2 style={{ margin: 0, fontSize: 22, fontWeight: 900, color: '#F2F7FF' }}>
              Tablet Unpaired - Scan Or Enter Manager PIN
            </h2>
            <p style={{ margin: 0, fontSize: 14, color: '#BDD0E2' }}>
              {remoteRevoked.reason || 'Tablet Unpaired - Scan Or Enter Manager PIN'}
            </p>
            <div style={{ display: 'flex', gap: 10, width: '100%', marginTop: 8 }}>
              <SatinButton
                variant="primary"
                size="lg"
                onClick={onOpenManagerPin}
                style={{ flex: 1, minHeight: 48 }}
              >
                Enter Manager PIN
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="lg"
                onClick={onRePairTablet}
                style={{ flex: 1, minHeight: 48 }}
              >
                Re-Pair Tablet
              </SatinButton>
            </div>
          </div>
        </div>
      )}

      {dimmed && !remoteRevoked && !revokedAlreadyOpen && (
        <div
          role="button"
          tabIndex={0}
          aria-label="Wake Dimmed Tablet Display"
          data-testid="tablet-kiosk-dim-overlay"
          data-dark-surface="true"
          onClick={wake}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') wake(); }}
          style={{
            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 52,
            background: 'rgba(4,13,24,0.96)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <div style={{
            transform: `translate(${driftOffset.x}px, ${driftOffset.y}px)`,
            transition: 'transform 1.2s ease-in-out',
            textAlign: 'center',
            padding: 24,
            maxWidth: 480,
          }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: '#9FB3C8', letterSpacing: 2, textTransform: 'uppercase' }}>
              {venueName || 'Poker Room'} · Table {tableNum}
            </div>
            <div style={{ fontSize: 54, fontWeight: 900, fontFamily: 'monospace', color: '#BDD0E2', marginTop: 10 }}>
              {nowMs ? new Date(nowMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '--:--'}
            </div>
            {nextTournament && (
              <div style={{
                marginTop: 18, padding: '10px 18px', borderRadius: 12,
                background: 'rgba(10,24,41,0.85)', border: '1px solid #445E77',
                color: '#BDD0E2', fontSize: 14, fontWeight: 700,
              }}>
                Next Event: {nextTournament.name || 'Tournament'}
                {nextTournament.scheduled_start
                  ? ` · ${new Date(nextTournament.scheduled_start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
                  : ''}
              </div>
            )}
            <p style={{ marginTop: 16, fontSize: 12, color: '#93A9C0' }}>Tap Anywhere To Wake Display</p>
          </div>
        </div>
      )}
    </>
  );
}

export default function TabletStatusStrip({
  mode = 'strip',
  syncStatus = 'polling',
  isOnline = true,
  queuedCount = 0,
  lastSyncedAtMs = 0,
  nowMs = null,
  highHandTicker = null,
  isTournamentTable = false,
  lang = 'en',
  onChangeLang = null,
  compact = false,
  dealerHandoffBanner = null,
  onDismissDealerHandoff = null,
  outgoingMoveOrders = [],
  venueName = '',
  venueLogoUrl,
  tableNum = 0,
  onNotify = null,
  // Overlay mode props
  nextTournament = null,
  preview = false,
  tableStatus = '',
  playerCount = 0,
  idleDimMinutes = 15,
  powerModeCommand = null,
  remoteRevoked = null,
  revokedAlreadyOpen = false,
  onBootVersion = null,
  onOpenManagerPin = null,
  onRePairTablet = null,
}) {
  const [dismissedMoveIds, setDismissedMoveIds] = useState({});
  const [printingMoveId, setPrintingMoveId] = useState('');

  if (mode === 'overlays') {
    return (
      <TabletKioskOverlays
        tableNum={tableNum}
        venueName={venueName}
        nowMs={nowMs}
        nextTournament={nextTournament}
        preview={preview}
        tableStatus={tableStatus}
        playerCount={playerCount}
        idleDimMinutes={idleDimMinutes}
        powerModeCommand={powerModeCommand}
        remoteRevoked={remoteRevoked}
        revokedAlreadyOpen={revokedAlreadyOpen}
        onBootVersion={onBootVersion}
        onOpenManagerPin={onOpenManagerPin}
        onRePairTablet={onRePairTablet}
      />
    );
  }

  const copy = getTabletCopy(lang);
  const effectiveStatus = !isOnline ? 'offline' : (syncStatus === 'live' ? 'live' : 'polling');
  const syncAge = formatSyncAge(lastSyncedAtMs, nowMs);
  const tickerRank = highHandTicker?.hand_rank || highHandTicker?.hand_description || highHandTicker?.notes || highHandTicker?.cards || '';
  const tickerPlayer = highHandTicker?.player_name || '';
  const showHighHand = !isTournamentTable && Boolean(highHandTicker && (tickerRank || tickerPlayer));

  const statusText = effectiveStatus === 'offline'
    ? (queuedCount > 0 ? `${copy.offline} - ${queuedCount} ${copy.queued}` : copy.offline)
    : effectiveStatus === 'live'
      ? (queuedCount > 0 ? `${copy.live} - ${queuedCount} ${copy.queued}` : copy.live)
      : (queuedCount > 0 ? `${copy.polling} - ${queuedCount} ${copy.queued}` : copy.polling);

  const isOfflineTone = effectiveStatus === 'offline';
  const isLiveTone = effectiveStatus === 'live';

  const visibleMoves = (Array.isArray(outgoingMoveOrders) ? outgoingMoveOrders : []).filter((o) => {
    const key = String(o?.id || `${o?.from_seat}-${o?.to_table}-${o?.to_seat}`);
    return o && !dismissedMoveIds[key];
  });

  const handlePrintMoveSlip = async (order) => {
    if (!order || printingMoveId) return;
    const orderKey = String(order.id || `${order.from_seat}-${order.to_table}-${order.to_seat}`);
    setPrintingMoveId(orderKey);
    try {
      const receiptConfig = {
        venueName: venueName || 'Club Commander',
        venueLogoUrl,
        title: 'TABLE MOVE SLIP',
        highlightBoxes: [
          { label: 'TO TABLE', value: String(order.to_table ?? '--') },
          { label: 'SEAT', value: String(order.to_seat ?? '--') },
        ],
        lines: [
          { label: 'Player', value: order.player_name || 'Player' },
          { label: 'From', value: `Table ${order.from_table || tableNum} Seat ${order.from_seat}` },
          { label: 'Destination', value: `Table ${order.to_table} Seat ${order.to_seat}` },
          { label: 'Printed', value: new Date().toLocaleTimeString() },
        ],
        footer: ['Present Slip To Destination Dealer'],
      };
      const [printerMod, templateMod] = await Promise.all([
        import('../../../lib/commander/escposPrinter'),
        import('../../../lib/commander/receiptTemplates'),
      ]);
      const verifyUrl = templateMod.resolveSeatSlipVerificationUrl(order.seat_slip_reference);
      const bytes = printerMod.buildEscPosReceipt({
        ...receiptConfig,
        ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: 'Staff: Scan To Check Current Seat' } : {}),
      });
      if (!printerMod.isThermalPrinterConnected()) {
        await printerMod.tryReconnectThermalPrinter?.();
      }
      const printRes = printerMod.isThermalPrinterConnected()
        ? await printerMod.printEscPosReceipt(bytes)
        : { printed: false };
      if (printRes?.printed) {
        onNotify?.({ type: 'success', text: `Move Slip Printed For ${order.player_name || 'Player'}` });
      } else if (typeof templateMod.printSeatChangeCards === 'function') {
        templateMod.printSeatChangeCards([{
          venue_name: venueName || 'Club Commander',
          venue_logo_url: venueLogoUrl,
          player_name: order.player_name || 'Player',
          from_table: order.from_table || tableNum,
          from_seat: order.from_seat,
          to_table: order.to_table,
          to_seat: order.to_seat,
          seat_slip_reference: order.seat_slip_reference,
        }]);
        onNotify?.({ type: 'success', text: 'Move Slip Sent To Printer' });
      } else if (typeof window !== 'undefined' && typeof window.print === 'function') {
        window.print();
      }
    } catch {
      if (typeof window !== 'undefined' && typeof window.print === 'function') {
        try { window.print(); } catch { /* ignore */ }
      }
      onNotify?.({ type: 'error', text: 'Could Not Print Move Slip' });
    } finally {
      setPrintingMoveId('');
    }
  };

  return (
    <>
      <div
        data-testid="tablet-status-strip"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          padding: compact ? '4px 12px' : '6px 14px',
          background: '#0A1829',
          borderBottom: '1px solid rgba(68,94,119,0.55)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
          <span
            role="status"
            aria-live="polite"
            data-testid="tablet-sync-pill"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '3px 9px',
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 800,
              background: isOfflineTone
                ? 'rgba(239,68,68,0.18)'
                : isLiveTone
                  ? 'rgba(16,84,174,0.22)'
                  : 'rgba(19,42,66,0.9)',
              border: `1px solid ${isOfflineTone ? '#EF4444' : isLiveTone ? '#1054AE' : '#445E77'}`,
              color: isOfflineTone ? '#FCA5A5' : '#F2F7FF',
              whiteSpace: 'nowrap',
            }}
          >
            {isOfflineTone ? (
              <WifiOff size={12} aria-hidden="true" />
            ) : isLiveTone ? (
              <Radio size={12} aria-hidden="true" />
            ) : (
              <Wifi size={12} aria-hidden="true" />
            )}
            <span>{statusText}</span>
            {syncAge && (
              <span style={{ color: '#BDD0E2', fontWeight: 700 }}>
                · Last Synced {syncAge}
              </span>
            )}
          </span>

          {showHighHand && (
            <span
              data-testid="tablet-high-hand-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '3px 10px',
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 800,
                background: 'rgba(16,84,174,0.18)',
                border: '1px solid #1054AE',
                color: '#F2F7FF',
                maxWidth: 320,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              <Trophy size={12} aria-hidden="true" style={{ flexShrink: 0 }} />
              <span>
                {copy.highHand}: {tickerRank || 'Active'}{tickerPlayer ? ` - ${tickerPlayer}` : ''}
              </span>
            </span>
          )}
        </div>

        {typeof onChangeLang === 'function' && (
          <div
            role="group"
            aria-label="Tablet Language"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, color: '#BDD0E2' }}
          >
            <Languages size={13} color="currentColor" aria-hidden="true" />
            <SatinChip
              selected={normalizeTabletLang(lang) === 'en'}
              onClick={(e) => {
                e.stopPropagation();
                writeStoredTabletLang('en');
                onChangeLang('en');
              }}
              aria-label="Switch Language To English"
              style={{ minWidth: 44, minHeight: 44, padding: '2px 10px', fontSize: 11, fontWeight: 800 }}
            >
              EN
            </SatinChip>
            <SatinChip
              selected={normalizeTabletLang(lang) === 'es'}
              onClick={(e) => {
                e.stopPropagation();
                writeStoredTabletLang('es');
                onChangeLang('es');
              }}
              aria-label="Switch Language To Spanish"
              style={{ minWidth: 44, minHeight: 44, padding: '2px 10px', fontSize: 11, fontWeight: 800 }}
            >
              ES
            </SatinChip>
          </div>
        )}
      </div>

      {dealerHandoffBanner && (
        <div
          role="status"
          data-testid="dealer-handoff-banner"
          style={{
            padding: '10px 16px',
            background: 'rgba(16,84,174,0.26)',
            borderBottom: '2px solid #1054AE',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 14, fontWeight: 900, color: '#F2F7FF' }}>
              Welcome, {dealerHandoffBanner.dealerName} - Down #{dealerHandoffBanner.downNumber}
            </span>
            <span style={{ fontSize: 12, fontWeight: 700, color: '#BDD0E2' }}>
              {dealerHandoffBanner.mealBreaks} Meal Breaks · {dealerHandoffBanner.pendingVerifyCount} Pending Verify · {dealerHandoffBanner.openFloorCalls} Floor Calls · {dealerHandoffBanner.incomingHolds} Holds
            </span>
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={onDismissDealerHandoff}
            aria-label="Dismiss Dealer Handoff Banner"
            style={{ minWidth: 44, minHeight: 44, padding: '4px 8px' }}
          >
            <X size={14} />
          </SatinButton>
        </div>
      )}

      {visibleMoves.length > 0 && (
        <div
          role="region"
          aria-label="Outgoing Move Orders"
          data-testid="tablet-move-order-banner"
          style={{
            padding: '8px 16px',
            background: 'rgba(10,24,41,0.98)',
            borderBottom: '2px solid #1054AE',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          {visibleMoves.map((order) => {
            const orderKey = String(order.id || `${order.from_seat}-${order.to_table}-${order.to_seat}`);
            return (
              <div
                key={orderKey}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                  padding: '8px 12px',
                  borderRadius: 10,
                  background: 'rgba(16,84,174,0.2)',
                  border: '1px solid #1054AE',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 800, color: '#F2F7FF' }}>
                  <ArrowRightLeft size={16} color="currentColor" aria-hidden="true" />
                  <span>
                    Move Order: Seat {order.from_seat} - {order.player_name || 'Player'} -&gt; Table {order.to_table} Seat {order.to_seat}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <SatinButton
                    variant="primary"
                    size="sm"
                    disabled={printingMoveId === orderKey}
                    onClick={() => handlePrintMoveSlip(order)}
                    style={{ minHeight: 44, padding: '4px 12px', fontSize: 12, fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  >
                    <Printer size={13} aria-hidden="true" /> Print Move Slip
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => setDismissedMoveIds((prev) => ({ ...prev, [orderKey]: true }))}
                    aria-label="Dismiss Move Order"
                    style={{ minWidth: 44, minHeight: 44, padding: '4px 8px' }}
                  >
                    <X size={14} />
                  </SatinButton>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
