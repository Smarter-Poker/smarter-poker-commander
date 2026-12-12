/**
 * Lazy-Loaded Floor Map Edit Panels:
 *  - Multi-Select Align & Distribute Toolbar (Align Left, Align Top, Align Row,
 *    Align Column, Distribute Horizontal, Distribute Vertical) pushing onto undoStack
 *  - Room Landmarks Manager (Cage, Brush Desk, Entrance, Stage, Bar, Restrooms)
 *  - Named Pit Zones Manager (create/edit/delete pit zones + table assignment)
 *
 * Loaded via next/dynamic(..., { ssr: false }) inside /commander/floor.
 */
import { useState } from 'react';
import {
  AlignStartVertical,
  AlignStartHorizontal,
  AlignCenterHorizontal,
  AlignCenterVertical,
  ArrowLeftRight,
  ArrowUpDown,
  MapPin,
  Layers,
  Plus,
  Trash2,
  Save,
  X,
  CheckSquare,
  Square,
  Edit3,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';

export const LANDMARK_KIND_OPTIONS = Object.freeze([
  { kind: 'cage', label: 'Cage', defaultLabel: 'Cashier Cage', color: '#1054AE' },
  { kind: 'brush', label: 'Brush Desk', defaultLabel: 'Brush Desk', color: '#0C55C0' },
  { kind: 'entrance', label: 'Entrance', defaultLabel: 'Main Entrance', color: '#22558D' },
  { kind: 'stage', label: 'Stage', defaultLabel: 'Feature Stage', color: '#445E77' },
  { kind: 'bar', label: 'Bar', defaultLabel: 'Bar', color: '#BDD0E2' },
  { kind: 'restrooms', label: 'Restrooms', defaultLabel: 'Restrooms', color: '#BDD0E2' },
]);

export const ZONE_COLOR_OPTIONS = Object.freeze([
  { value: '#1054AE', label: 'Royal Blue' },
  { value: '#0C55C0', label: 'Cobalt' },
  { value: '#22558D', label: 'Steel Blue' },
  { value: '#445E77', label: 'Slate' },
  { value: '#BDD0E2', label: 'Silver' },
  { value: '#0C55C0', label: 'Deep Blue' },
]);

export const ALIGN_OPERATIONS = Object.freeze([
  { key: 'align_left', label: 'Align Left' },
  { key: 'align_top', label: 'Align Top' },
  { key: 'align_row', label: 'Align Row' },
  { key: 'align_column', label: 'Align Column' },
  { key: 'distribute_horizontal', label: 'Distribute Horizontal' },
  { key: 'distribute_vertical', label: 'Distribute Vertical' },
]);

function snapCoord(val, snapToGrid, gridPx = 20) {
  const clamped = Math.max(0, Number(val) || 0);
  if (!snapToGrid) return Math.round(clamped);
  return Math.round(clamped / gridPx) * gridPx;
}

/**
 * Pure multi-select alignment & distribution engine for Floor Map tables.
 * Requires >= 2 selected table IDs; returns updated positions map and list of changed IDs.
 */
export function computeMultiSelectAlignment(operation, selectedIds = [], positions = {}, { snapToGrid = false, gridPx = 20 } = {}) {
  const ids = Array.from(new Set(Array.isArray(selectedIds) ? selectedIds : []))
    .filter((id) => positions && positions[id] && Number.isFinite(Number(positions[id].x)) && Number.isFinite(Number(positions[id].y)));

  if (ids.length < 2) {
    return { nextPositions: { ...positions }, changedIds: [] };
  }

  const nextPositions = { ...positions };
  const items = ids.map((id) => ({
    id,
    x: Number(positions[id].x),
    y: Number(positions[id].y),
  }));

  if (operation === 'align_left') {
    const minX = snapCoord(Math.min(...items.map((it) => it.x)), snapToGrid, gridPx);
    for (const it of items) {
      nextPositions[it.id] = { x: minX, y: it.y };
    }
  } else if (operation === 'align_top') {
    const minY = snapCoord(Math.min(...items.map((it) => it.y)), snapToGrid, gridPx);
    for (const it of items) {
      nextPositions[it.id] = { x: it.x, y: minY };
    }
  } else if (operation === 'align_row') {
    const avgY = items.reduce((s, it) => s + it.y, 0) / items.length;
    const rowY = snapCoord(avgY, snapToGrid, gridPx);
    for (const it of items) {
      nextPositions[it.id] = { x: it.x, y: rowY };
    }
  } else if (operation === 'align_column') {
    const avgX = items.reduce((s, it) => s + it.x, 0) / items.length;
    const colX = snapCoord(avgX, snapToGrid, gridPx);
    for (const it of items) {
      nextPositions[it.id] = { x: colX, y: it.y };
    }
  } else if (operation === 'distribute_horizontal') {
    const sorted = [...items].sort((a, b) => a.x - b.x || a.y - b.y);
    const minX = sorted[0].x;
    const maxX = sorted[sorted.length - 1].x;
    const span = maxX - minX;
    const step = sorted.length > 1 ? (span > 0 ? span / (sorted.length - 1) : 200) : 0;
    sorted.forEach((it, idx) => {
      const targetX = idx === 0
        ? minX
        : idx === sorted.length - 1 && span > 0
          ? maxX
          : snapCoord(minX + step * idx, snapToGrid, gridPx);
      nextPositions[it.id] = { x: Math.round(targetX), y: it.y };
    });
  } else if (operation === 'distribute_vertical') {
    const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
    const minY = sorted[0].y;
    const maxY = sorted[sorted.length - 1].y;
    const span = maxY - minY;
    const step = sorted.length > 1 ? (span > 0 ? span / (sorted.length - 1) : 160) : 0;
    sorted.forEach((it, idx) => {
      const targetY = idx === 0
        ? minY
        : idx === sorted.length - 1 && span > 0
          ? maxY
          : snapCoord(minY + step * idx, snapToGrid, gridPx);
      nextPositions[it.id] = { x: it.x, y: Math.round(targetY) };
    });
  } else {
    return { nextPositions: { ...positions }, changedIds: [] };
  }

  const changedIds = items
    .filter((it) => {
      const n = nextPositions[it.id];
      return Math.round(n.x) !== Math.round(it.x) || Math.round(n.y) !== Math.round(it.y);
    })
    .map((it) => it.id);

  return { nextPositions, changedIds };
}

/**
 * Pure pit zone filter shared across Floor Map, Tables, and Table Assignments.
 */
export function filterTablesByZone(tables = [], zones = [], activeZoneId = 'all') {
  const list = Array.isArray(tables) ? tables : [];
  if (!activeZoneId || activeZoneId === 'all') return list;
  const zoneList = Array.isArray(zones) ? zones : [];
  if (activeZoneId === 'unassigned') {
    const assigned = new Set();
    for (const z of zoneList) {
      for (const n of Array.isArray(z?.table_numbers) ? z.table_numbers : []) {
        assigned.add(Number(n));
      }
    }
    return list.filter((t) => !assigned.has(Number(t?.table_number ?? t?.number)));
  }
  const zone = zoneList.find((z) => String(z?.id) === String(activeZoneId));
  if (!zone) return list;
  const allowed = new Set((Array.isArray(zone.table_numbers) ? zone.table_numbers : []).map(Number));
  return list.filter((t) => allowed.has(Number(t?.table_number ?? t?.number)));
}

export default function FloorMapEditPanels({
  tables = [],
  landmarks = [],
  zones = [],
  multiSelectMode = false,
  selectedTableIds = [],
  onToggleMultiSelect,
  onClearMultiSelect,
  onSelectAllTables,
  onApplyAlignment,
  onSaveAnnotations,
  savingAnnotations = false,
  activeTab = 'align', // 'align' | 'landmarks' | 'zones'
  onTabChange,
  onClose,
}) {
  const [landmarkKind, setLandmarkKind] = useState('cage');
  const [landmarkLabel, setLandmarkLabel] = useState('Cashier Cage');
  const [landmarkX, setLandmarkX] = useState('60');
  const [landmarkY, setLandmarkY] = useState('60');

  const [editingZoneId, setEditingZoneId] = useState(null);
  const [zoneName, setZoneName] = useState('');
  const [zoneColor, setZoneColor] = useState('#1054AE');
  const [zoneTables, setZoneTables] = useState([]);

  const tableNumbers = Array.from(
    new Set(
      (Array.isArray(tables) ? tables : [])
        .map((t) => Number(t?.table_number ?? t?.number))
        .filter((n) => Number.isInteger(n) && n > 0),
    ),
  ).sort((a, b) => a - b);

  const handleKindChange = (nextKind) => {
    setLandmarkKind(nextKind);
    const opt = LANDMARK_KIND_OPTIONS.find((o) => o.kind === nextKind);
    if (opt) setLandmarkLabel(opt.defaultLabel);
  };

  const handleAddLandmark = (e) => {
    e.preventDefault();
    if (savingAnnotations || landmarks.length >= 24) return;
    const cleanLabel = landmarkLabel.trim() || (LANDMARK_KIND_OPTIONS.find((o) => o.kind === landmarkKind)?.defaultLabel || 'Landmark');
    const x = Math.max(0, Math.min(20000, Math.round(Number(landmarkX) || 60)));
    const y = Math.max(0, Math.min(20000, Math.round(Number(landmarkY) || 60)));
    const nextLandmarks = [
      ...landmarks,
      {
        id: `lm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: landmarkKind,
        label: cleanLabel.slice(0, 60),
        x,
        y,
      },
    ];
    onSaveAnnotations?.({ landmarks: nextLandmarks, zones });
  };

  const handleRemoveLandmark = (id) => {
    if (savingAnnotations) return;
    const nextLandmarks = landmarks.filter((l) => l.id !== id);
    onSaveAnnotations?.({ landmarks: nextLandmarks, zones });
  };

  const handleNudgeLandmark = (id, dx, dy) => {
    if (savingAnnotations) return;
    const nextLandmarks = landmarks.map((l) =>
      l.id === id
        ? { ...l, x: Math.max(0, Math.min(20000, (Number(l.x) || 0) + dx)), y: Math.max(0, Math.min(20000, (Number(l.y) || 0) + dy)) }
        : l,
    );
    onSaveAnnotations?.({ landmarks: nextLandmarks, zones });
  };

  const startEditZone = (zone) => {
    setEditingZoneId(zone.id);
    setZoneName(zone.name || '');
    setZoneColor(zone.color || '#1054AE');
    setZoneTables(Array.isArray(zone.table_numbers) ? [...zone.table_numbers] : []);
  };

  const resetZoneForm = () => {
    setEditingZoneId(null);
    setZoneName('');
    setZoneColor('#1054AE');
    setZoneTables([]);
  };

  const toggleZoneTable = (num) => {
    setZoneTables((prev) => (prev.includes(num) ? prev.filter((n) => n !== num) : [...prev, num].sort((a, b) => a - b)));
  };

  const handleSaveZone = (e) => {
    e.preventDefault();
    if (savingAnnotations) return;
    const cleanName = zoneName.trim().slice(0, 60);
    if (!cleanName) return;
    if (!editingZoneId && zones.length >= 12) return;
    const record = {
      id: editingZoneId || `zone-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      color: zoneColor,
      table_numbers: [...zoneTables].sort((a, b) => a - b),
    };
    const nextZones = editingZoneId
      ? zones.map((z) => (z.id === editingZoneId ? record : z))
      : [...zones, record];
    onSaveAnnotations?.({ landmarks, zones: nextZones });
    resetZoneForm();
  };

  const handleDeleteZone = (id) => {
    if (savingAnnotations) return;
    const nextZones = zones.filter((z) => z.id !== id);
    if (editingZoneId === id) resetZoneForm();
    onSaveAnnotations?.({ landmarks, zones: nextZones });
  };

  const selectedCount = selectedTableIds.length;
  const alignDisabled = selectedCount < 2;

  return (
    <div style={{ padding: '10px 16px', background: '#040D18', borderBottom: '1px solid #2A4560', flexShrink: 0 }}>
      <SatinPanel depth="raised" aria-label="Floor Map Layout Tools" className="rounded-2xl border border-[#445E77] p-3.5 space-y-3">
        {/* Header & Section Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Floor Layout Tool Sections">
            <SatinChip
              role="tab"
              aria-selected={activeTab === 'align'}
              selected={activeTab === 'align'}
              onClick={() => onTabChange?.('align')}
              style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
            >
              <CheckSquare size={14} aria-hidden="true" />
              Align &amp; Distribute ({selectedCount})
            </SatinChip>
            <SatinChip
              role="tab"
              aria-selected={activeTab === 'landmarks'}
              selected={activeTab === 'landmarks'}
              onClick={() => onTabChange?.('landmarks')}
              style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
            >
              <MapPin size={14} aria-hidden="true" />
              Room Landmarks ({landmarks.length}/24)
            </SatinChip>
            <SatinChip
              role="tab"
              aria-selected={activeTab === 'zones'}
              selected={activeTab === 'zones'}
              onClick={() => onTabChange?.('zones')}
              style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
            >
              <Layers size={14} aria-hidden="true" />
              Pit Zones ({zones.length}/12)
            </SatinChip>
          </div>
          {onClose && (
            <SatinButton
              variant="ghost"
              onClick={onClose}
              aria-label="Close Floor Map Tools"
              style={{ minWidth: 44, minHeight: 44, padding: 0 }}
            >
              <X size={16} color="#BDD0E2" aria-hidden="true" />
            </SatinButton>
          )}
        </div>

        {/* Multi-Select Align & Distribute Tab */}
        {activeTab === 'align' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <SatinButton
                  variant={multiSelectMode ? 'primary' : 'secondary'}
                  pressed={multiSelectMode}
                  onClick={onToggleMultiSelect}
                  style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
                >
                  {multiSelectMode ? <CheckSquare size={14} aria-hidden="true" /> : <Square size={14} aria-hidden="true" />}
                  {multiSelectMode ? 'Multi-Select Active' : 'Select Multiple'}
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  onClick={onSelectAllTables}
                  disabled={!tables.length}
                  style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}
                >
                  Select All
                </SatinButton>
                <SatinButton
                  variant="ghost"
                  onClick={onClearMultiSelect}
                  disabled={selectedCount === 0}
                  style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700, color: '#BDD0E2' }}
                >
                  Clear Selection
                </SatinButton>
              </div>
              <span className="text-xs font-semibold text-[#F2F7FF]">
                {selectedCount >= 2
                  ? `${selectedCount} Tables Selected - Ready To Align Or Distribute`
                  : 'Select 2 Or More Tables (Shift+Click Or Toggle Select Multiple)'}
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              <SatinButton
                variant="secondary"
                disabled={alignDisabled}
                onClick={() => onApplyAlignment?.('align_left')}
                style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
              >
                <AlignStartVertical size={14} aria-hidden="true" /> Align Left
              </SatinButton>
              <SatinButton
                variant="secondary"
                disabled={alignDisabled}
                onClick={() => onApplyAlignment?.('align_top')}
                style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
              >
                <AlignStartHorizontal size={14} aria-hidden="true" /> Align Top
              </SatinButton>
              <SatinButton
                variant="secondary"
                disabled={alignDisabled}
                onClick={() => onApplyAlignment?.('align_row')}
                style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
              >
                <AlignCenterHorizontal size={14} aria-hidden="true" /> Align Row
              </SatinButton>
              <SatinButton
                variant="secondary"
                disabled={alignDisabled}
                onClick={() => onApplyAlignment?.('align_column')}
                style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
              >
                <AlignCenterVertical size={14} aria-hidden="true" /> Align Column
              </SatinButton>
              <SatinButton
                variant="secondary"
                disabled={alignDisabled}
                onClick={() => onApplyAlignment?.('distribute_horizontal')}
                style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
              >
                <ArrowLeftRight size={14} aria-hidden="true" /> Distribute Horizontal
              </SatinButton>
              <SatinButton
                variant="secondary"
                disabled={alignDisabled}
                onClick={() => onApplyAlignment?.('distribute_vertical')}
                style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700 }}
              >
                <ArrowUpDown size={14} aria-hidden="true" /> Distribute Vertical
              </SatinButton>
            </div>
          </div>
        )}

        {/* Room Landmarks Tab */}
        {activeTab === 'landmarks' && (
          <div className="space-y-3">
            <form onSubmit={handleAddLandmark} className="flex flex-wrap items-end gap-2.5">
              <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1 min-w-[140px]">
                Landmark Type
                <select
                  value={landmarkKind}
                  onChange={(e) => handleKindChange(e.target.value)}
                  className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-sm text-white"
                >
                  {LANDMARK_KIND_OPTIONS.map((opt) => (
                    <option key={opt.kind} value={opt.kind}>{opt.label}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1 flex-1 min-w-[160px]">
                Label
                <input
                  type="text"
                  maxLength={60}
                  required
                  value={landmarkLabel}
                  onChange={(e) => setLandmarkLabel(e.target.value)}
                  placeholder="Cashier Cage"
                  className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-sm text-white"
                />
              </label>
              <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1 w-24">
                X Position
                <input
                  type="number"
                  min={0}
                  max={20000}
                  value={landmarkX}
                  onChange={(e) => setLandmarkX(e.target.value)}
                  className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-sm text-white"
                />
              </label>
              <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1 w-24">
                Y Position
                <input
                  type="number"
                  min={0}
                  max={20000}
                  value={landmarkY}
                  onChange={(e) => setLandmarkY(e.target.value)}
                  className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-sm text-white"
                />
              </label>
              <SatinButton
                type="submit"
                variant="primary"
                disabled={savingAnnotations || landmarks.length >= 24}
                style={{ minHeight: 44, padding: '0 14px', gap: 6, fontSize: 12, fontWeight: 700 }}
              >
                <Plus size={14} aria-hidden="true" /> Add Landmark
              </SatinButton>
            </form>

            {landmarks.length === 0 ? (
              <p className="text-xs text-[#9FB3C8]">No Room Landmarks Placed Yet. Add Cage, Brush Desk, Entrance, Stage, Bar, Or Restrooms Above.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {landmarks.map((lm) => (
                  <SatinPanel key={lm.id} depth="row" className="rounded-xl border border-[#2A4560] px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white truncate">{lm.label}</p>
                      <p className="text-[11px] text-[#F2F7FF]">
                        {LANDMARK_KIND_OPTIONS.find((o) => o.kind === lm.kind)?.label || lm.kind} · X {lm.x}, Y {lm.y}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <SatinButton
                        variant="ghost"
                        disabled={savingAnnotations}
                        onClick={() => handleNudgeLandmark(lm.id, 40, 0)}
                        aria-label={`Move ${lm.label} Right`}
                        style={{ minWidth: 44, minHeight: 44, padding: 0, fontSize: 11, fontWeight: 700 }}
                      >
                        +X
                      </SatinButton>
                      <SatinButton
                        variant="ghost"
                        disabled={savingAnnotations}
                        onClick={() => handleNudgeLandmark(lm.id, 0, 40)}
                        aria-label={`Move ${lm.label} Down`}
                        style={{ minWidth: 44, minHeight: 44, padding: 0, fontSize: 11, fontWeight: 700 }}
                      >
                        +Y
                      </SatinButton>
                      <SatinButton
                        variant="ghost"
                        disabled={savingAnnotations}
                        onClick={() => handleRemoveLandmark(lm.id)}
                        aria-label={`Remove ${lm.label}`}
                        style={{ minWidth: 44, minHeight: 44, padding: 0 }}
                      >
                        <Trash2 size={14} color="#EF4444" aria-hidden="true" />
                      </SatinButton>
                    </div>
                  </SatinPanel>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Named Pit Zones Tab */}
        {activeTab === 'zones' && (
          <div className="space-y-3">
            <form onSubmit={handleSaveZone} className="space-y-2.5">
              <div className="flex flex-wrap items-end gap-2.5">
                <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1 flex-1 min-w-[180px]">
                  Pit Zone Name
                  <input
                    type="text"
                    maxLength={60}
                    required
                    value={zoneName}
                    onChange={(e) => setZoneName(e.target.value)}
                    placeholder="High Limit Pit"
                    className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-sm text-white"
                  />
                </label>
                <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] gap-1 min-w-[140px]">
                  Zone Accent
                  <select
                    value={zoneColor}
                    onChange={(e) => setZoneColor(e.target.value)}
                    className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-sm text-white"
                  >
                    {ZONE_COLOR_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>{c.label}</option>
                    ))}
                  </select>
                </label>
                <SatinButton
                  type="submit"
                  variant="primary"
                  disabled={savingAnnotations || (!editingZoneId && zones.length >= 12)}
                  style={{ minHeight: 44, padding: '0 14px', gap: 6, fontSize: 12, fontWeight: 700 }}
                >
                  <Save size={14} aria-hidden="true" />
                  {editingZoneId ? 'Update Zone' : 'Save Pit Zone'}
                </SatinButton>
                {editingZoneId && (
                  <SatinButton
                    variant="secondary"
                    onClick={resetZoneForm}
                    style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
                  >
                    Cancel Edit
                  </SatinButton>
                )}
              </div>

              {tableNumbers.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-[#9FB3C8]">Assign Tables To Zone</p>
                  <div className="flex flex-wrap gap-1.5">
                    {tableNumbers.map((num) => {
                      const picked = zoneTables.includes(num);
                      return (
                        <SatinChip
                          key={num}
                          selected={picked}
                          onClick={() => toggleZoneTable(num)}
                          style={{ minHeight: 44, minWidth: 44, padding: '0 10px', fontSize: 12, fontWeight: 700 }}
                        >
                          T{num}
                        </SatinChip>
                      );
                    })}
                  </div>
                </div>
              )}
            </form>

            {zones.length === 0 ? (
              <p className="text-xs text-[#9FB3C8]">No Named Pit Zones Created Yet. Group Tables Into Main Pit, High Limit, Or Tournament Section Above.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {zones.map((z) => (
                  <SatinPanel key={z.id} depth="row" className="rounded-xl border border-[#2A4560] px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: z.color || '#1054AE' }} />
                        <p className="text-xs font-bold text-white truncate">{z.name}</p>
                      </div>
                      <p className="text-[11px] text-[#F2F7FF] mt-0.5 truncate">
                        {Array.isArray(z.table_numbers) && z.table_numbers.length > 0
                          ? `Tables: ${z.table_numbers.map((n) => `T${n}`).join(', ')}`
                          : 'No Tables Assigned'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <SatinButton
                        variant="ghost"
                        disabled={savingAnnotations}
                        onClick={() => startEditZone(z)}
                        aria-label={`Edit Zone ${z.name}`}
                        style={{ minWidth: 44, minHeight: 44, padding: 0 }}
                      >
                        <Edit3 size={14} color="#F2F7FF" aria-hidden="true" />
                      </SatinButton>
                      <SatinButton
                        variant="ghost"
                        disabled={savingAnnotations}
                        onClick={() => handleDeleteZone(z.id)}
                        aria-label={`Delete Zone ${z.name}`}
                        style={{ minWidth: 44, minHeight: 44, padding: 0 }}
                      >
                        <Trash2 size={14} color="#EF4444" aria-hidden="true" />
                      </SatinButton>
                    </div>
                  </SatinPanel>
                ))}
              </div>
            )}
          </div>
        )}
      </SatinPanel>
    </div>
  );
}
