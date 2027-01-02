/**
 * Lazy-Loaded Secondary Drawers, Banners, Filters & Idle Grid for /commander/tables
 *
 * Loaded via next/dynamic(..., { ssr: false }) to reclaim First-Load JS
 * headroom on /commander/tables (keeping it comfortably below its 209.48 kB CI
 * limit) while adding:
 *  - Open Maintenance Issues Summary Banner
 *  - `online` / `offline` Auto-Reconcile Banner
 *  - Filter & Search Bar + TestDataFilter + Pagination
 *  - Idle Tables Grid with Per-Table Maintenance Log & History Triggers
 *  - TableMaintenanceModal + TableHistoryPanel Drawer + ConfirmDialog Host
 */
import { useEffect, useState } from 'react';
import { Wrench, Search, Wifi, WifiOff, RefreshCw, History, X, AlertTriangle } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import TestDataFilter from '../shared/TestDataFilter';
import Pagination from '../shared/Pagination';
import { useConfirmAction } from '../shared/ConfirmModal';
import FloorTableNumber from './FloorTableNumber';
import TableMaintenanceModal, { formatMaintenanceCategory } from './TableMaintenanceModal';
import TableHistoryPanel from './TableHistoryPanel';
import LoadError from '../shared/LoadError';
import TableRuleTagsDrawer from './TableRuleTagsDrawer';

const C_BLUE = '#1054AE';
const BG_BLUE = 'rgba(16, 84, 174,0.15)';
const DEFAULT_STATUS_COLORS = {
  available: { bg: BG_BLUE, border: C_BLUE, text: C_BLUE, label: 'Available' },
  in_use: { bg: BG_BLUE, border: C_BLUE, text: C_BLUE, label: 'In Use' },
  reserved: { bg: BG_BLUE, border: C_BLUE, text: C_BLUE, label: 'Reserved' },
  maintenance: { bg: 'rgba(239,68,68,0.15)', border: '#EF4444', text: '#EF4444', label: 'Maintenance' },
};
const DEFAULT_PURPOSE_COLORS = {
  cash_game: { bg: BG_BLUE, border: C_BLUE, text: C_BLUE, label: 'Cash Game' },
  tournament: { bg: BG_BLUE, border: C_BLUE, text: C_BLUE, label: 'Tournament' },
};

export function getOpenMaintenanceTables(tables) {
  return (Array.isArray(tables) ? tables : []).filter((t) => {
    const issue = t?.features?.maintenance_issue;
    return t?.status === 'maintenance' || Boolean(issue && typeof issue === 'object' && !issue.resolved_at);
  });
}

function OnlineAutoReconcileBanner({ onReconnect }) {
  const [status, setStatus] = useState('online'); // 'online' | 'offline' | 'reconciling' | 'reconciled'

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setStatus('offline');
    }

    let clearTimer = null;
    const handleOffline = () => {
      if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
      setStatus('offline');
    };
    const handleOnline = () => {
      setStatus('reconciling');
      Promise.resolve(typeof onReconnect === 'function' ? onReconnect() : null)
        .catch(() => {})
        .finally(() => {
          setStatus('reconciled');
          clearTimer = setTimeout(() => setStatus('online'), 4000);
        });
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      if (clearTimer) clearTimeout(clearTimer);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [onReconnect]);

  if (status === 'online') return null;

  const isOffline = status === 'offline';
  return (
    <SatinPanel
      depth="inset"
      role="status"
      data-online-reconcile-banner={status}
      className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
      style={{
        borderColor: isOffline ? 'rgba(239,68,68,0.55)' : 'rgba(16, 84, 174,0.55)',
      }}
    >
      <div className="flex items-center gap-2 font-semibold text-white">
        {isOffline ? (
          <WifiOff className="h-4 w-4 shrink-0 text-[#EF4444]" aria-hidden="true" />
        ) : (
          <Wifi className="h-4 w-4 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
        )}
        <span>
          {isOffline
            ? 'Connection Offline. Live Table Updates Will Reconcile Automatically When Reconnected.'
            : status === 'reconciling'
              ? 'Connection Restored. Reconciling Room Tables And Live Seats...'
              : 'Connection Restored. Room Tables Reconciled.'}
        </span>
      </div>
      {!isOffline && (
        <SatinButton
          variant="secondary"
          onClick={() => { if (typeof onReconnect === 'function') onReconnect(); }}
          style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Reconcile Now
        </SatinButton>
      )}
    </SatinPanel>
  );
}

function MaintenanceSummaryBanner({ tables, onOpenMaintenance, onFilterMaintenance }) {
  const openTables = getOpenMaintenanceTables(tables);
  if (openTables.length === 0) return null;

  return (
    <SatinPanel
      depth="inset"
      role="region"
      aria-label="Open Maintenance Issues"
      data-maintenance-banner=""
      className="mb-4 rounded-xl border border-[#EF4444]/45 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 text-[#EF4444]" aria-hidden="true" />
          <span className="text-sm font-bold text-white">
            {openTables.length} Open Maintenance {openTables.length === 1 ? 'Issue' : 'Issues'}
          </span>
        </div>
        <SatinButton
          variant="secondary"
          onClick={onFilterMaintenance}
          style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}
        >
          Filter Maintenance
        </SatinButton>
      </div>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {openTables.map((t) => {
          const issue = t.features?.maintenance_issue;
          const catLabel = issue?.category_label || (issue?.category ? formatMaintenanceCategory(issue.category) : 'Maintenance');
          return (
            <SatinChip
              key={t.id}
              tone="danger"
              selected
              onClick={() => onOpenMaintenance(t)}
              style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
            >
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              Table {t.table_number} · {catLabel}
            </SatinChip>
          );
        })}
      </div>
    </SatinPanel>
  );
}

function FilterAndSearchBar({
  tablesCount,
  allActiveCount,
  filterMode,
  onFilterMode,
  testData,
  onTestData,
  searchQuery,
  onSearchQuery,
  searchInputRef,
}) {
  if (tablesCount <= 0) return null;
  const modes = [
    { key: 'all', label: 'All' },
    { key: 'live', label: `Live (${allActiveCount})` },
    { key: 'idle', label: `Idle (${tablesCount - allActiveCount})` },
    { key: 'tournament', label: 'Tournament' },
  ];

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {modes.map((f) => (
          <SatinButton
            key={f.key}
            variant="secondary"
            pressed={filterMode === f.key}
            onClick={() => onFilterMode(f.key)}
            style={{
              minHeight: 44,
              padding: '0 14px',
              color: filterMode === f.key ? '#fff' : '#BDD0E2',
              fontSize: 12,
              fontWeight: 700,
            }}
          >
            {f.label}
          </SatinButton>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', flex: '1 1 320px', justifyContent: 'flex-end' }}>
        <TestDataFilter value={testData} onChange={onTestData} />
        <div style={{ position: 'relative', minWidth: 220, flex: '0 1 280px' }}>
          <Search size={15} color="#9FB3C8" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchQuery(e.target.value)}
            placeholder="Search Table, Game, Or Player"
            aria-label="Search Table, Game, Or Player"
            style={{
              width: '100%',
              minHeight: 44,
              padding: '0 12px 0 36px',
              background: 'var(--sd-field-bg, #0A1829)',
              border: '1px solid var(--sd-line, #2A4560)',
              borderRadius: 8,
              color: 'var(--sd-text, #F2F7FF)',
              fontSize: 13,
              outline: 'none',
            }}
          />
        </div>
      </div>
    </div>
  );
}

function IdleTablesGrid({
  idleTables,
  selectedTableId,
  statusColors = DEFAULT_STATUS_COLORS,
  purposeColors = DEFAULT_PURPOSE_COLORS,
  onSelectTable,
  onOpenMaintenance,
  onOpenHistory,
  children,
}) {
  if (!idleTables.length) return null;
  return (
    <div>
      <h2 style={{ color: '#BDD0E2', fontSize: 14, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 12 }}>
        Idle Tables ({idleTables.length})
      </h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '12px' }}>
        {idleTables.map((table) => {
          const sc = statusColors[table.status] || statusColors.available;
          const isSelected = selectedTableId === table.id;
          const openIssue = table.features?.maintenance_issue && !table.features.maintenance_issue.resolved_at
            ? table.features.maintenance_issue
            : null;
          const tableMode = table.mode || table.table_purpose || 'cash';
          const isTournament = tableMode === 'tournament';
          const isInactive = tableMode === 'inactive';
          const pc = isTournament ? purposeColors.tournament : purposeColors.cash_game;
          const modeLabel = isInactive ? 'INACTIVE' : isTournament ? 'TOURNAMENT' : 'CASH GAME';

          return (
            <SatinPanel
              key={table.id}
              depth="raised"
              className="rounded-xl p-3 flex flex-col gap-2"
              style={{
                border: `2px solid ${openIssue || table.status === 'maintenance' ? '#EF4444' : isSelected ? '#1054AE' : '#2A4560'}`,
              }}
            >
              <SatinButton
                variant="card"
                pressed={isSelected}
                onClick={() => onSelectTable(isSelected ? null : table.id)}
                style={{ width: '100%', textAlign: 'left', padding: '10px 12px', minHeight: 44 }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '6px', gap: 8 }}>
                  <div>
                    <div style={{ color: '#fff', fontWeight: 700, fontSize: '15px' }}>
                      <FloorTableNumber number={table.table_number} />
                    </div>
                    {table.table_name && table.table_name !== `Table ${table.table_number}` && (
                      <div style={{ color: '#BDD0E2', fontSize: '12px', marginTop: '2px' }}>{table.table_name}</div>
                    )}
                  </div>
                  <span style={{
                    padding: '3px 8px', fontSize: '11px', fontWeight: 600, borderRadius: '6px',
                    background: sc.bg, color: sc.text, border: `1px solid ${sc.border}40`,
                  }}>
                    {sc.label}
                  </span>
                </div>
                <div style={{ marginTop: '6px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ color: '#BDD0E2', fontSize: '12px' }}>{table.max_seats || 9} Seats</span>
                  <span style={{
                    fontSize: '10px', fontWeight: 700, padding: '2px 8px', borderRadius: '4px',
                    background: isInactive ? '#132A42' : pc.bg,
                    color: isInactive ? '#BDD0E2' : pc.text,
                    border: `1px solid ${isInactive ? '#2A4560' : pc.border + '40'}`,
                    textTransform: 'uppercase',
                  }}>{modeLabel}</span>
                </div>
                {openIssue && (
                  <div className="mt-2 rounded-md border border-[#EF4444]/40 bg-[#EF4444]/15 px-2 py-1 text-xs font-semibold text-[#EF4444]">
                    {openIssue.category_label || formatMaintenanceCategory(openIssue.category)}
                  </div>
                )}
              </SatinButton>

              <div className="flex items-center gap-1.5">
                {(openIssue || table.status === 'maintenance') && (
                  <SatinButton
                    variant="danger"
                    onClick={() => onOpenMaintenance(table)}
                    aria-label={`Resolve Maintenance For Table ${table.table_number}`}
                    style={{ flex: 1, minHeight: 44, padding: '0 10px', gap: 5, fontSize: 12, fontWeight: 700 }}
                  >
                    <Wrench className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    Resolve Issue
                  </SatinButton>
                )}
                <SatinButton
                  variant="ghost"
                  onClick={() => onOpenHistory(table)}
                  aria-label={`History For Table ${table.table_number}`}
                  style={{ flex: (openIssue || table.status === 'maintenance') ? undefined : 1, minWidth: 44, minHeight: 44, padding: '0 10px', gap: 6, fontSize: 12, fontWeight: 600 }}
                >
                  <History className="h-4 w-4 text-[#F2F7FF]" aria-hidden="true" />
                  {!(openIssue || table.status === 'maintenance') && <span>Table History</span>}
                </SatinButton>
              </div>
            </SatinPanel>
          );
        })}
      </div>
      {children}
    </div>
  );
}

function TableHistoryDrawerOverlay({ table, venueName, onClose }) {
  useEffect(() => {
    if (!table) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [table, onClose]);

  if (!table) return null;
  return (
    <div
      className="fixed inset-0 z-[105] flex items-center justify-center bg-[#040D18]/80 p-4 backdrop-blur-xs"
      onClick={onClose}
      data-table-history-drawer=""
    >
      <SatinPanel
        depth="raised"
        aria-label={`Table ${table.table_number} History Drawer`}
        className="w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-2xl border border-[#445E77] p-5 text-[#F2F7FF]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between gap-3 border-b border-[#2A4560] pb-3">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-[#F2F7FF]" aria-hidden="true" />
            <h2 className="text-base font-bold text-white">Table {table.table_number} History &amp; Dispute Log</h2>
          </div>
          <SatinButton
            variant="ghost"
            onClick={onClose}
            aria-label="Close Table History"
            style={{ minWidth: 44, minHeight: 44, padding: 0 }}
          >
            <X className="h-5 w-5 text-[#BDD0E2]" aria-hidden="true" />
          </SatinButton>
        </div>
        <TableHistoryPanel table={table} venueName={venueName} />
      </SatinPanel>
    </div>
  );
}

function TablesConfirmAndModalsHost({
  confirmRef,
  venueId,
  venueName,
  maintenanceTable,
  onCloseMaintenance,
  historyTable,
  onCloseHistory,
  onSuccess,
  onError,
  toast,
  onDismissToast,
}) {
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => {
    if (confirmRef) {
      confirmRef.current = requestConfirm;
    }
    return () => {
      if (confirmRef && confirmRef.current === requestConfirm) {
        confirmRef.current = null;
      }
    };
  }, [confirmRef, requestConfirm]);

  useEffect(() => {
    if (!toast || typeof onDismissToast !== 'function') return undefined;
    const t = setTimeout(onDismissToast, 4000);
    return () => clearTimeout(t);
  }, [toast, onDismissToast]);

  return (
    <>
      {maintenanceTable && (
        <TableMaintenanceModal
          open={true}
          table={maintenanceTable}
          venueId={venueId}
          onClose={onCloseMaintenance}
          onSuccess={onSuccess}
          onError={onError}
        />
      )}

      {historyTable && (
        <TableHistoryDrawerOverlay
          table={historyTable}
          venueName={venueName}
          onClose={onCloseHistory}
        />
      )}

      {toast && (
        <div
          role={toast.type === 'error' ? 'alert' : 'status'}
          style={{
            position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
            padding: '12px 20px', borderRadius: 12,
            background: toast.type === 'success' ? '#1054AE' : '#DC2626',
            color: '#fff', fontSize: 13, fontWeight: 600,
            boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
            display: 'flex', alignItems: 'center', gap: 8,
            maxWidth: 360,
          }}
        >
          <span>{toast.text}</span>
          <SatinButton
            variant="ghost"
            onClick={onDismissToast}
            aria-label="Dismiss Notification"
            style={{ minWidth: 44, minHeight: 44, padding: 0, marginLeft: 4 }}
          >
            <X size={16} color="#fff" />
          </SatinButton>
        </div>
      )}

      <ConfirmDialog />
    </>
  );
}

export default function TablesSecondaryDrawers(props) {
  if (props.section === 'loadError') {
    return <LoadError message={props.message} onRetry={props.onRetry} />;
  }
  if (props.section === 'ruleTags') {
    if (!props.open || !props.venueId) return null;
    return <TableRuleTagsDrawer open={props.open} onClose={props.onClose} venueId={props.venueId} />;
  }
  if (props.section === 'empty') {
    if (props.tablesCount === 0) {
      return (
        <div style={{ background: '#0A1829', border: '1px solid #2A4560', borderRadius: '12px', padding: '48px', textAlign: 'center' }}>
          <h2 style={{ fontSize: '18px', fontWeight: 600, color: '#fff', marginBottom: '8px' }}>No Tables Yet</h2>
          <p style={{ color: '#BDD0E2', marginBottom: '16px' }}>Add Tables To Start Managing Your Poker Room</p>
          <SatinButton
            variant="primary"
            onClick={props.onAddFirstTable}
            style={{ padding: '10px 24px', minHeight: 44, fontWeight: 600 }}
          >
            Add First Table
          </SatinButton>
        </div>
      );
    }
    return (
      <div style={{ background: '#0A1829', border: '1px solid #2A4560', borderRadius: 12, padding: 32, textAlign: 'center', color: '#BDD0E2' }}>
        No Tables Match This Filter
      </div>
    );
  }
  if (props.section === 'banners') {
    return (
      <>
        <OnlineAutoReconcileBanner onReconnect={props.onReconnect} />
        <MaintenanceSummaryBanner
          tables={props.tables}
          onOpenMaintenance={props.onOpenMaintenance}
          onFilterMaintenance={props.onFilterMaintenance}
        />
      </>
    );
  }
  if (props.section === 'filters') {
    return (
      <FilterAndSearchBar
        tablesCount={props.tablesCount}
        allActiveCount={props.allActiveCount}
        maintenanceCount={props.maintenanceCount}
        filterMode={props.filterMode}
        onFilterMode={props.onFilterMode}
        testData={props.testData}
        onTestData={props.onTestData}
        searchQuery={props.searchQuery}
        onSearchQuery={props.onSearchQuery}
        searchInputRef={props.searchInputRef}
      />
    );
  }
  if (props.section === 'idleGrid') {
    return (
      <IdleTablesGrid
        idleTables={props.idleTables}
        selectedTableId={props.selectedTableId}
        statusColors={props.statusColors}
        purposeColors={props.purposeColors}
        onSelectTable={props.onSelectTable}
        onOpenMaintenance={props.onOpenMaintenance}
        onOpenHistory={props.onOpenHistory}
      >
        {props.children}
      </IdleTablesGrid>
    );
  }
  if (props.section === 'pagination') {
    if (props.totalItems <= props.itemsPerPage) return null;
    return (
      <Pagination
        className="mt-8"
        currentPage={props.currentPage}
        totalPages={Math.ceil(props.totalItems / props.itemsPerPage)}
        onPageChange={props.onPageChange}
      />
    );
  }
  if (props.section === 'host') {
    return (
      <TablesConfirmAndModalsHost
        confirmRef={props.confirmRef}
        venueId={props.venueId}
        venueName={props.venueName}
        maintenanceTable={props.maintenanceTable}
        onCloseMaintenance={props.onCloseMaintenance}
        historyTable={props.historyTable}
        onCloseHistory={props.onCloseHistory}
        onSuccess={props.onSuccess}
        onError={props.onError}
        toast={props.toast}
        onDismissToast={props.onDismissToast}
      />
    );
  }
  return null;
}
