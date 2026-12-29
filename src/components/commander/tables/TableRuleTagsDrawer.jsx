/**
 * TableRuleTagsDrawer
 *
 * One-tap operator drawer for setting curated + custom unconstrained poker room
 * table rule tags (Bomb Pot, Double Board, Mississippi Straddle, Stand-Up, 7-2,
 * Stream Table, etc.) on any table - propagated immediately to Waitlist Desk,
 * Wall TV Displays, and World Hub live club pages.
 */
import { useState, useEffect, useCallback } from 'react';
import { Tag, X, Plus, Check, Loader2 } from 'lucide-react';
import { SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { CURATED_TABLE_RULE_TAGS, normalizeRuleTagList } from '../../../lib/commander/tableRuleTags';

function extractDrawerError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error;
  if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message;
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

export default function TableRuleTagsDrawer({ open, onClose, venueId, initialTableId = null, onSaved }) {
  const [tables, setTables] = useState([]);
  const [selectedTableId, setSelectedTableId] = useState(initialTableId);
  const [selectedLabels, setSelectedLabels] = useState([]);
  const [customInput, setCustomInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const loadTables = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    try {
      const q = venueId ? `?venue_id=${encodeURIComponent(venueId)}` : '';
      const res = await commanderFetch(`/api/commander/tables/tags${q}`);
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const payload = apiData(json);
        const list = asArray(payload?.tables);
        if (list.length > 0 || Array.isArray(payload?.tables)) {
          setTables(list);
          const picked = (initialTableId && list.find((t) => String(t.table_id) === String(initialTableId))) || list[0];
          if (picked) {
            setSelectedTableId(picked.table_id);
            setSelectedLabels((picked.tags || []).map((t) => t.label));
          }
        }
      } else {
        setStatusMsg(extractDrawerError(json, 'Unable To Load Table Rule Tags'));
      }
    } catch {
      setStatusMsg('Connection Error - Unable To Load Table Rule Tags');
    } finally {
      setLoading(false);
    }
  }, [open, venueId, initialTableId]);

  useEffect(() => {
    loadTables();
  }, [loadTables]);

  if (!open) return null;

  const handleSelectTable = (tableId) => {
    setSelectedTableId(tableId);
    const found = tables.find((t) => String(t.table_id) === String(tableId));
    setSelectedLabels((found?.tags || []).map((t) => t.label));
    setStatusMsg('');
  };

  const toggleLabel = (label) => {
    setSelectedLabels((prev) =>
      prev.some((l) => l.toLowerCase() === label.toLowerCase())
        ? prev.filter((l) => l.toLowerCase() !== label.toLowerCase())
        : [...prev, label]
    );
  };

  const addCustomTag = () => {
    const cleaned = customInput.trim();
    if (!cleaned) return;
    const normalized = normalizeRuleTagList([...selectedLabels, cleaned]);
    setSelectedLabels(normalized.map((t) => t.label));
    setCustomInput('');
  };

  const handleSave = async () => {
    if (!selectedTableId) return;
    setSaving(true);
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/tables/tags', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId || undefined,
          table_id: selectedTableId,
          tags: selectedLabels,
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const saved = apiData(json);
        setStatusMsg('Rule Tags Saved To Floor, Wall TVs & Live Hub');
        setTables((prev) =>
          prev.map((t) =>
            String(t.table_id) === String(selectedTableId)
              ? { ...t, tags: saved?.tags || [] }
              : t
          )
        );
        if (typeof onSaved === 'function') onSaved(saved);
        broadcastChange('tables');
      } else {
        setStatusMsg(extractDrawerError(json, 'Failed To Save Rule Tags'));
      }
    } catch {
      setStatusMsg('Connection Error - Failed To Save Rule Tags');
    } finally {
      setSaving(false);
    }
  };

  const activeTable = tables.find((t) => String(t.table_id) === String(selectedTableId));

  return (
    <SatinDialog
      id="tables-table-rule-tags-drawer"
      open={Boolean(open)}
      onDismiss={onClose}
      label="Table Rule Tags Editor"
      className="!items-stretch !justify-end !p-0"
      sheetClassName="w-full !max-w-md h-full !max-h-none !rounded-none border-l border-[#445E77] !p-5 flex flex-col overflow-y-auto"
    >
        <div className="flex items-center justify-between pb-3 border-b border-[#445E77]">
          <div className="flex items-center gap-2">
            <Tag className="w-5 h-5 text-[#F2F7FF]" />
            <h2 className="text-base font-bold text-[#F2F7FF]">Table Rule Tags</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-[#BDD0E2] hover:bg-[#132A42]"
            aria-label="Close Table Rule Tags"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-[#BDD0E2] mt-3 mb-3">
          Tag Any Table With Bomb Pots, Double Board, Straddles, Stand-Up, Or Custom House Rules.
          Tags Appear Live On The Desk, Wall TVs, And Smarter.Poker.
        </p>

        {loading ? (
          <div className="flex items-center gap-2 text-xs text-[#BDD0E2] py-8">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading Tables...
          </div>
        ) : (
          <>
            <label className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5">
              Select Table
            </label>
            <select
              value={selectedTableId || ''}
              onChange={(e) => handleSelectTable(e.target.value)}
              className="w-full mb-4 px-3 py-2.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF]"
            >
              {tables.map((t) => (
                <option key={t.table_id} value={t.table_id}>
                  Table {t.table_number} {t.stakes ? `- ${t.stakes} ${t.game_type || ''}` : ''} ({(t.tags || []).length} Tags)
                </option>
              ))}
            </select>

            <div className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
              Quick Poker Room Rules
            </div>
            <div className="flex flex-wrap gap-2 mb-4">
              {CURATED_TABLE_RULE_TAGS.map((tag) => {
                const active = selectedLabels.some((l) => l.toLowerCase() === tag.label.toLowerCase());
                return (
                  <button
                    key={tag.id}
                    type="button"
                    onClick={() => toggleLabel(tag.label)}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                      active
                        ? 'bg-[#1054AE] text-white border-[#1054AE]'
                        : 'bg-[#0A1829] text-[#F2F7FF] border-[#445E77] hover:border-[#BDD0E2]'
                    }`}
                  >
                    {active ? '✓ ' : '+ '}
                    {tag.label}
                  </button>
                );
              })}
            </div>

            <div className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5">
              Custom House Rule Tag
            </div>
            <div className="flex gap-2 mb-4">
              <input
                type="text"
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addCustomTag();
                  }
                }}
                maxLength={36}
                placeholder="e.g. Every Orbit PLO Bomb Pot"
                className="flex-1 px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-[#F2F7FF]"
              />
              <button
                type="button"
                onClick={addCustomTag}
                className="px-3 py-2 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-sm font-semibold text-[#F2F7FF] inline-flex items-center gap-1"
              >
                <Plus className="w-4 h-4" />
                Add
              </button>
            </div>

            {selectedLabels.length > 0 && (
              <div className="mb-4">
                <div className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-1.5">
                  Active On Table {activeTable?.table_number ?? ''} ({selectedLabels.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selectedLabels.map((lbl) => (
                    <span
                      key={lbl}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-[#0C55C0]/20 text-[#F2F7FF] border border-[#1054AE]/40"
                    >
                      {lbl}
                      <button
                        type="button"
                        onClick={() => toggleLabel(lbl)}
                        className="hover:text-white"
                        aria-label={`Remove ${lbl}`}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {statusMsg && (
              <div className="mb-3 px-3 py-2 rounded-lg bg-[#0C55C0]/20 border border-[#1054AE]/40 text-xs text-[#F2F7FF]">
                {statusMsg}
              </div>
            )}

            <div className="mt-auto pt-3 border-t border-[#445E77] flex gap-2">
              <button
                type="button"
                onClick={() => setSelectedLabels([])}
                className="px-3 py-2.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs font-semibold text-[#BDD0E2] hover:text-white"
              >
                Clear All
              </button>
              <button
                type="button"
                disabled={saving || !selectedTableId}
                onClick={handleSave}
                className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-[#0C55C0] hover:bg-[#166FE5] text-sm font-bold text-white disabled:opacity-50"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                Save Rule Tags
              </button>
            </div>
          </>
        )}
    </SatinDialog>
  );
}
