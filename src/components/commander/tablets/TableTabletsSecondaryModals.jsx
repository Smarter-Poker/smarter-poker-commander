import { Battery, BatteryCharging, BatteryLow, Camera, CameraOff, Wifi, WifiOff } from 'lucide-react';
import FloorTableNumber from '../tables/FloorTableNumber';
import { SatinButton, SatinPanel } from '../shared/Satin';
import TabletQuickPairModal from './TabletQuickPairModal';
import TabletKioskEnhancementsModal from './TabletKioskEnhancementsModal';

export default function TableTabletsSecondaryModals(props) {
  const { section } = props;

  if (section === 'telemetryStrip') {
    const { tableNum, displayStatus, summarizeTableTelemetry } = props;
    const tel = summarizeTableTelemetry(displayStatus?.[tableNum]);
    if (!tel) return null;
    const camLabel = tel.cameraPermission === 'granted'
      ? 'Camera Ready'
      : tel.cameraPermission === 'denied'
        ? 'Camera Denied'
        : tel.cameraPermission === 'prompt'
          ? 'Camera Prompt'
          : tel.cameraPermission === 'unavailable'
            ? 'No Camera'
            : null;
    const camDanger = tel.cameraPermission === 'denied';
    return (
      <div
        data-testid={`table-card-telemetry-${tableNum}`}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          flexWrap: 'wrap',
          padding: '6px 12px',
          background: '#061321',
          borderTop: '1px solid #2A4560',
        }}
      >
        {tel.lowBattery ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 999, fontSize: 10, fontWeight: 800, background: 'rgba(239,68,68,0.2)', border: '1px solid rgba(248,113,113,0.65)', color: '#FCA5A5' }}>
            <BatteryLow size={11} aria-hidden="true" /> {tel.pct !== null ? `${tel.pct}% Low` : 'Low Battery'}
          </span>
        ) : tel.charging === true ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: 'rgba(16,84,174,0.18)', border: '1px solid rgba(16,84,174,0.5)', color: '#F2F7FF' }}>
            <BatteryCharging size={11} aria-hidden="true" /> {tel.pct !== null ? `${tel.pct}% Charging` : 'Charging'}
          </span>
        ) : tel.pct !== null ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: 'rgba(16,84,174,0.12)', border: '1px solid rgba(16,84,174,0.35)', color: '#BDD0E2' }}>
            <Battery size={11} aria-hidden="true" /> {tel.pct}%
          </span>
        ) : null}

        <span style={{
          display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 999, fontSize: 10, fontWeight: 700,
          background: tel.syncMode === 'live' ? 'rgba(16,84,174,0.18)' : 'rgba(239,68,68,0.16)',
          border: `1px solid ${tel.syncMode === 'live' ? 'rgba(16,84,174,0.5)' : 'rgba(248,113,113,0.55)'}`,
          color: tel.syncMode === 'live' ? '#F2F7FF' : '#FCA5A5',
        }}>
          {tel.syncMode === 'offline' ? <WifiOff size={10} aria-hidden="true" /> : <Wifi size={10} aria-hidden="true" />}
          {tel.syncMode === 'live' ? 'Live' : tel.syncMode === 'polling' ? 'Polling' : 'Offline'}
        </span>

        {camLabel && (
          <span style={{
            display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 999, fontSize: 10, fontWeight: 700,
            background: camDanger ? 'rgba(239,68,68,0.18)' : 'rgba(16,84,174,0.12)',
            border: `1px solid ${camDanger ? 'rgba(248,113,113,0.6)' : 'rgba(16,84,174,0.35)'}`,
            color: camDanger ? '#FCA5A5' : '#BDD0E2',
          }}>
            {camDanger || tel.cameraPermission === 'unavailable' ? <CameraOff size={10} aria-hidden="true" /> : <Camera size={10} aria-hidden="true" />}
            {camLabel}
          </span>
        )}
      </div>
    );
  }

  if (section === 'emptyTables') {
    const { onGoToTables } = props;
    return (
      <SatinPanel depth="raised" style={{ padding: 40, textAlign: 'center' }}>
        <p style={{ color: '#9FB3C8', marginBottom: 16 }}>No Tables Configured</p>
        <SatinButton
          variant="primary"
          size="lg"
          onClick={onGoToTables}
          style={{ minHeight: 44 }}
        >
          Go To Tables &amp; Floor
        </SatinButton>
      </SatinPanel>
    );
  }

  if (section === 'idleGrid') {
    const {
      idleTables,
      statusBadgeMap,
      displayStatus,
      summarizeTableTelemetry,
      openTableFullscreen,
    } = props;
    if (!Array.isArray(idleTables) || idleTables.length === 0) return null;
    return (
      <>
        <h2 style={{ fontSize: 14, fontWeight: 700, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 1, margin: '0 0 12px', display: 'flex', alignItems: 'center', gap: 8 }}>
          Available Tables ({idleTables.length})
        </h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(215px, 100%), 1fr))', gap: 8 }}>
          {idleTables.map((table) => {
            const tNum = table.table_number || table.number;
            const maxSeats = table.max_seats || 9;
            const statusCfg = statusBadgeMap[table.status] || statusBadgeMap.available;
            const tel = summarizeTableTelemetry(displayStatus?.[tNum]);
            return (
              <SatinButton
                variant="card"
                key={table.id || tNum}
                onClick={() => openTableFullscreen(table)}
                style={{
                  width: '100%', minHeight: 44, padding: '14px 12px', textAlign: 'left',
                  display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'stretch',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                  <FloorTableNumber number={tNum} />
                  <span style={{
                    fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 6,
                    background: `${statusCfg.bg}20`, color: statusCfg.bg,
                  }}>
                    {statusCfg.label}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#9FB3C8' }}>
                  {maxSeats} Seats
                  {table.table_name && table.table_name !== `Table ${tNum}` && (
                    <span>- {table.table_name}</span>
                  )}
                </div>
                {tel && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                    {tel.lowBattery ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 6px', borderRadius: 999, fontSize: 10, fontWeight: 800, background: 'rgba(239,68,68,0.2)', border: '1px solid rgba(248,113,113,0.65)', color: '#FCA5A5' }}>
                        <BatteryLow size={10} aria-hidden="true" /> {tel.pct !== null ? `${tel.pct}% Low` : 'Low'}
                      </span>
                    ) : tel.pct !== null ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: 'rgba(16,84,174,0.14)', border: '1px solid rgba(16,84,174,0.4)', color: '#BDD0E2' }}>
                        {tel.charging ? <BatteryCharging size={10} aria-hidden="true" /> : <Battery size={10} aria-hidden="true" />}
                        {tel.charging ? `${tel.pct}% Charging` : `${tel.pct}%`}
                      </span>
                    ) : null}
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: tel.syncMode === 'live' ? 'rgba(16,84,174,0.16)' : 'rgba(239,68,68,0.16)', border: `1px solid ${tel.syncMode === 'live' ? 'rgba(16,84,174,0.45)' : 'rgba(248,113,113,0.55)'}`, color: tel.syncMode === 'live' ? '#F2F7FF' : '#FCA5A5' }}>
                      {tel.syncMode === 'live' ? 'Live' : tel.syncMode === 'polling' ? 'Polling' : 'Offline'}
                    </span>
                  </div>
                )}
                <span style={{ color: '#F2F7FF', fontSize: 12, fontWeight: 650 }}>Open Tablet Controls ›</span>
              </SatinButton>
            );
          })}
        </div>
      </>
    );
  }

  if (section === 'quickPair') {
    const {
      quickPairMode,
      tables,
      venueId,
      venueName,
      displayStatus,
      registryError,
      claimingTable,
      onClaimTable,
      onTakeoverOfflineTable,
      onReplaceActiveTable,
      onRedeemQrPairing,
      onRefreshStatus,
      onClose,
    } = props;
    if (quickPairMode === null) return null;
    return (
      <TabletQuickPairModal
        open={quickPairMode !== null}
        initialMode={quickPairMode}
        tables={tables}
        venueId={venueId}
        venueName={venueName}
        displayStatus={displayStatus}
        registryError={registryError}
        claimingTable={claimingTable}
        onClaimTable={onClaimTable}
        onTakeoverOfflineTable={onTakeoverOfflineTable}
        onReplaceActiveTable={onReplaceActiveTable}
        onRedeemQrPairing={onRedeemQrPairing}
        onRefreshStatus={onRefreshStatus}
        onClose={onClose}
      />
    );
  }

  if (section === 'TabletKioskEnhancementsModal') {
    const {
      fleetToolsTab,
      venueId,
      venueName,
      tables,
      displayStatus,
      fleetAlerts,
      assetTags,
      dimSchedule,
      onPingTable,
      onRefreshStatus,
      onResyncFleet,
      onClose,
    } = props;
    if (fleetToolsTab === null) return null;
    return (
      <TabletKioskEnhancementsModal
        open={fleetToolsTab !== null}
        initialTab={fleetToolsTab}
        venueId={venueId}
        venueName={venueName}
        tables={tables}
        displayStatus={displayStatus}
        fleetAlerts={fleetAlerts}
        assetTags={assetTags}
        dimSchedule={dimSchedule}
        onPingTable={onPingTable}
        onRefreshStatus={onRefreshStatus}
        onResyncFleet={onResyncFleet}
        onClose={onClose}
      />
    );
  }

  return null;
}
