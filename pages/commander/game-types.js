/**
 * Game Types Configuration Page
 * /commander/game-types
 * Full Create / Edit / Archive / Restore / Delete / Reorder CRUD with default min/max buy-in,
 * rake/time structure, max seats, and Table Captain house rules tags.
 */
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Plus, Edit2, Trash2, X, Loader2, Save, DollarSign, Users, Percent, Clock,
  ToggleLeft, ToggleRight, ArrowUp, ArrowDown, Archive, RotateCcw, Search, Check, AlertTriangle,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import SdSwatchPicker from '../../src/components/commander/shared/SdSwatchPicker';
import { normalizeSdColor } from '../../src/lib/commander/sdPalette';
import { apiData, apiError, asArray, readJson } from '../../src/lib/commander/apiShape';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';

const PRESET_GAMES = [
  { name: "No Limit Hold'em", short_code: 'NLH', stakes: '$1/$3', min_buyin: 100, max_buyin: 500, max_players: 9, color: '#F2F7FF' },
  { name: 'Pot Limit Omaha', short_code: 'PLO', stakes: '$1/$2', min_buyin: 200, max_buyin: 1000, max_players: 9, color: '#F2F7FF' },
  { name: 'Omaha Hi-Lo', short_code: 'PLO8', stakes: '$2/$4', min_buyin: 200, max_buyin: 1000, max_players: 9, color: '#EF4444' },
  { name: "Limit Hold'em", short_code: 'LHE', stakes: '$4/$8', min_buyin: 100, max_buyin: 0, max_players: 10, color: '#F2F7FF' },
  { name: '5-Card PLO', short_code: 'PLO5', stakes: '$2/$5', min_buyin: 300, max_buyin: 1500, max_players: 8, color: '#F2F7FF' },
  { name: '7-Card Stud', short_code: 'STUD', stakes: '$3/$6', min_buyin: 100, max_buyin: 0, max_players: 8, color: '#F2F7FF' },
  { name: 'Mixed Game', short_code: 'MIXED', stakes: '$4/$8', min_buyin: 200, max_buyin: 0, max_players: 8, color: '#F2F7FF' },
  { name: 'Big O', short_code: 'BIGO', stakes: '$1/$2', min_buyin: 200, max_buyin: 1000, max_players: 8, color: '#F2F7FF' },
  { name: 'Short Deck', short_code: 'SD', stakes: '$2/$5', min_buyin: 300, max_buyin: 0, max_players: 9, color: '#0C55C0' },
];

const HOUSE_RULE_CHIPS = [
  'Straddle Allowed',
  'Bomb Pot On Dealer Change',
  'Half Kill',
  'Promo Drop $2',
  'Must-Move Default',
  'Match The Stack',
];

function extractErrorMessage(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

const EMPTY_FORM = {
  name: '',
  short_code: '',
  stakes: '',
  min_buyin: 100,
  max_buyin: 0,
  max_players: 9,
  rake_type: 'pot',
  rake_percent: 5,
  rake_cap: 15,
  time_rate: 0,
  color: '#F2F7FF',
  notes: '',
};

export default function GameTypesPage() {
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-game-types'); }, []);

  const [gameTypes, setGameTypes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [toast, setToast] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // all | active | archived
  const [searchQuery, setSearchQuery] = useState('');
  const [form, setForm] = useState(EMPTY_FORM);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const s = JSON.parse(stored);
      if (!s || !s.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(s);
      setVenueId(s.venue_id);
      setVenueName(s.venue_name || '');
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  const fetchGameTypes = useCallback(async (signal) => {
    if (!venueId) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    try {
      const fetchOpts = validSignal ? { signal: validSignal } : {};
      const res = await commanderFetch('/api/commander/game-types?include_inactive=true', fetchOpts);
      const raw = await readJson(res);
      if (validSignal?.aborted) return;
      if (!res.ok || !raw?.success) {
        setLoadError(apiError(res, raw, 'Game Types'));
        setToast({ type: 'error', text: extractErrorMessage(raw, `Failed To Load Game Types (${res.status})`) });
        return;
      }
      setLoadError(null);
      // Saved colours are read through normalizeSdColor (#SMARTERDESIGN).
      const json = { data: Array.isArray(raw.data) ? raw.data : asArray(apiData(raw).game_types) };
      setGameTypes((json.data || []).map(gt => ({ ...gt, color: normalizeSdColor(gt.color, '#1054AE') })));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn(err);
        setLoadError('Could Not Load Game Types');
        setToast({ type: 'error', text: 'Failed To Load Game Types' });
      }
    } finally {
      if (!validSignal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    const controller = new AbortController();
    fetchGameTypes(controller.signal);
    return () => controller.abort();
  }, [fetchGameTypes]);

  useCommanderSync(venueId, () => fetchGameTypes(), { entities: ['games'] });

  function resetForm() {
    setForm(EMPTY_FORM);
    setEditingId(null);
    setShowForm(false);
  }

  function startEdit(gt) {
    setForm({
      name: gt.name || '',
      short_code: gt.short_code || '',
      stakes: gt.stakes || '',
      min_buyin: gt.min_buyin ?? 100,
      max_buyin: gt.max_buyin ?? 0,
      max_players: gt.max_players ?? 9,
      rake_type: gt.rake_type || 'pot',
      rake_percent: gt.rake_percent ?? 5,
      rake_cap: gt.rake_cap ?? 15,
      time_rate: gt.time_rate ?? 0,
      color: normalizeSdColor(gt.color, '#1054AE'),
      notes: gt.notes || '',
    });
    setEditingId(gt.id);
    setShowForm(true);
  }

  function applyPreset(preset) {
    setForm(prev => ({
      ...prev,
      name: preset.name,
      short_code: preset.short_code,
      stakes: prev.stakes || preset.stakes,
      min_buyin: preset.min_buyin ?? prev.min_buyin,
      max_buyin: preset.max_buyin ?? prev.max_buyin,
      max_players: preset.max_players,
      color: preset.color,
    }));
  }

  function toggleRuleChip(chip) {
    setForm(prev => {
      const current = String(prev.notes || '').trim();
      const parts = current ? current.split(' · ').map(s => s.trim()).filter(Boolean) : [];
      const exists = parts.includes(chip);
      const next = exists ? parts.filter(p => p !== chip) : [...parts, chip];
      return { ...prev, notes: next.join(' · ') };
    });
  }

  async function handleSave() {
    const cleanName = String(form.name || '').trim();
    const cleanCode = String(form.short_code || '').trim().toUpperCase();
    const cleanStakes = String(form.stakes || '').trim();

    if (!cleanName || !cleanCode || !cleanStakes) {
      setToast({ type: 'error', text: 'Name, Short Code, And Stakes Are Required' });
      return;
    }
    if (form.min_buyin < 0 || form.max_buyin < 0) {
      setToast({ type: 'error', text: 'Buy-In Values Must Be Zero Or Greater' });
      return;
    }
    if (form.max_buyin > 0 && form.min_buyin > 0 && form.max_buyin < form.min_buyin) {
      setToast({ type: 'error', text: 'Max Buy-In Must Be At Least Min Buy-In' });
      return;
    }
    const maxPlayersVal = Number(form.max_players);
    if (form.max_players === '' || !Number.isInteger(maxPlayersVal) || maxPlayersVal < 2 || maxPlayersVal > 10) {
      setToast({ type: 'error', text: 'Max Seats Must Be Between 2 And 10' });
      return;
    }
    if (form.rake_percent < 0 || form.rake_percent > 100 || form.rake_cap < 0 || form.time_rate < 0) {
      setToast({ type: 'error', text: 'Rake And Time Values Must Be Valid Non-Negative Numbers' });
      return;
    }

    setSaving(true);
    try {
      const url = editingId
        ? `/api/commander/game-types?id=${editingId}`
        : '/api/commander/game-types';
      const payload = {
        ...form,
        max_players: maxPlayersVal,
        name: cleanName,
        short_code: cleanCode,
        stakes: cleanStakes,
        ...(editingId ? {} : { sort_order: gameTypes.length }),
      };

      const res = await commanderFetch(url, {
        method: editingId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setToast({ type: 'error', text: extractErrorMessage(json, `Failed To Save Game Type (${res.status})`) });
        return;
      }

      broadcastChange('games');
      setToast({ type: 'success', text: editingId ? 'Game Type Updated' : 'Game Type Created' });
      resetForm();
      await fetchGameTypes();
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Failed To Save Game Type' });
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(gt) {
    try {
      const nextActive = !gt.is_active;
      const res = await commanderFetch(`/api/commander/game-types?id=${gt.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: nextActive }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setToast({ type: 'error', text: extractErrorMessage(json, 'Failed To Update Game Type Status') });
        return;
      }
      broadcastChange('games');
      setToast({ type: 'success', text: nextActive ? `${gt.short_code} ${gt.stakes} Restored` : `${gt.short_code} ${gt.stakes} Archived` });
      await fetchGameTypes();
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
    }
  }

  function handleArchiveOrDelete(gt, hard = false) {
    const label = `${gt.name} ${gt.stakes}`;
    const message = hard
      ? `Permanently Delete "${label}" From The Catalog? This Cannot Be Undone.`
      : `Archive "${label}"? It Will Be Hidden From Active Menus Until Restored.`;

    requestConfirm(
      message,
      async () => {
        try {
          const url = hard
            ? `/api/commander/game-types?id=${gt.id}&hard=true`
            : `/api/commander/game-types?id=${gt.id}`;
          const res = await commanderFetch(url, { method: 'DELETE' });
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json.success) {
            setToast({ type: 'error', text: extractErrorMessage(json, 'Failed To Remove Game Type') });
            return;
          }
          broadcastChange('games');
          setToast({ type: 'success', text: hard ? `${gt.short_code} ${gt.stakes} Deleted` : `${gt.short_code} ${gt.stakes} Archived` });
          await fetchGameTypes();
        } catch (err) {
          console.warn(err);
          setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
        }
      },
      {
        confirmLabel: hard ? 'Delete Permanently' : 'Archive Game',
        cancelLabel: 'Cancel',
        variant: hard ? 'danger' : 'warning',
      }
    );
  }

  async function handleMoveOrder(index, direction) {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= gameTypes.length || reordering) return;

    const nextList = [...gameTypes];
    const [moved] = nextList.splice(index, 1);
    nextList.splice(targetIndex, 0, moved);
    const updatedOrder = nextList.map((item, idx) => ({ ...item, sort_order: idx }));

    setGameTypes(updatedOrder);
    setReordering(true);
    try {
      const res = await commanderFetch('/api/commander/game-types', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reorder',
          order: updatedOrder.map(item => ({ id: item.id, sort_order: item.sort_order })),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setToast({ type: 'error', text: extractErrorMessage(json, 'Failed To Save Order') });
        await fetchGameTypes();
        return;
      }
      broadcastChange('games');
      setToast({ type: 'success', text: 'Catalog Order Saved' });
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Failed To Save Order' });
      await fetchGameTypes();
    } finally {
      setReordering(false);
    }
  }

  const canManage = ['owner', 'manager', 'admin'].includes(String(staff?.role || '').toLowerCase());
  const activeCount = gameTypes.filter(g => g.is_active).length;
  const archivedCount = gameTypes.filter(g => !g.is_active).length;

  const filteredGameTypes = gameTypes.filter(gt => {
    if (statusFilter === 'active' && !gt.is_active) return false;
    if (statusFilter === 'archived' && gt.is_active) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const hay = `${gt.name || ''} ${gt.short_code || ''} ${gt.stakes || ''} ${gt.notes || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const canReorder = canManage && statusFilter === 'all' && !searchQuery.trim() && gameTypes.length > 1;

  return (
    <CommanderLayout title={`Game Types | ${venueName || 'Commander'}`} backHref="/commander/dashboard?card=floor">
      <SEOHead
        title="Commander - Game Types"
        description="Club Commander Poker Room Game Types Configuration."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Game Types"
          summary="The Games Your Room Spreads: Variant, Stakes, Buy-In Range, Rake Structure, Priority Order And Whether Each Is Active. Active Games Feed Open Game, Table Assignments, Waitlist And TV Displays."
          status={`${venueName ? `${venueName} - ` : ''}${activeCount} Active`}
          className="bg-[#0A1829] border-b border-[#445E77] sticky top-0 z-30 px-4 py-1.5"
          innerClassName="max-w-4xl mx-auto"
        >
          {canManage && (
            <SatinButton variant="primary"
              onClick={() => { resetForm(); setShowForm(true); }}
              className="flex items-center gap-2 px-4 min-h-[44px] text-white rounded-xl text-sm font-medium hover:bg-[#0A4AA8]"
            >
              <Plus className="w-4 h-4" /> Add Game
            </SatinButton>
          )}
        </PageBar>

        <main className="max-w-4xl mx-auto px-4 py-6 space-y-5">
          {loadError && (
            <LoadError message={loadError} onRetry={() => fetchGameTypes()} />
          )}
          {/* Filter + Search Bar */}
          {!loading && gameTypes.length > 0 && (
            <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
              <div className="flex gap-1.5 bg-[#0A1829] border border-[#445E77] p-1 rounded-xl">
                {[
                  { id: 'all', label: `All (${gameTypes.length})` },
                  { id: 'active', label: `Active (${activeCount})` },
                  { id: 'archived', label: `Archived (${archivedCount})` },
                ].map(tab => (
                  <SatinButton variant={statusFilter === tab.id ? 'primary' : 'secondary'}
                    key={tab.id}
                    onClick={() => setStatusFilter(tab.id)}
                    className={`px-3 py-2 rounded-lg text-xs font-semibold transition-colors ${
                      statusFilter === tab.id
                        ? 'text-white'
                        : 'text-[#BDD0E2] hover:bg-[#132A42]'
                    }`}
                  >
                    {tab.label}
                  </SatinButton>
                ))}
              </div>
              <div className="relative flex-1 max-w-xs">
                <Search className="w-4 h-4 text-[#93A9C0] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Search Games Or Stakes"
                  aria-label="Search Games Or Stakes"
                  className="w-full pl-9 pr-3 py-2.5 bg-[#0A1829] border border-[#445E77] rounded-xl text-sm text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                />
              </div>
            </div>
          )}

          {/* Add/Edit Form */}
          {showForm && (
            <div className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
              <div className="p-4 border-b border-[#445E77] flex items-center justify-between">
                <h2 className="font-semibold text-white">{editingId ? 'Edit Game Type' : 'New Game Type'}</h2>
                <button onClick={resetForm} aria-label="Close Form" className="p-2 hover:bg-[#132A42] rounded-lg">
                  <X className="w-5 h-5 text-[#BDD0E2]" />
                </button>
              </div>

              {!editingId && (
                <div className="p-4 border-b border-[#445E77]">
                  <p className="text-xs text-[#BDD0E2] uppercase mb-2">Quick Start Presets</p>
                  <div className="flex flex-wrap gap-2">
                    {PRESET_GAMES.map(p => (
                      <SatinChip
                        key={p.short_code}
                        selected={form.short_code === p.short_code && form.name === p.name}
                        tone={p.color === '#EF4444' ? 'danger' : 'default'}
                        onClick={() => applyPreset(p)}
                        className="px-3 py-2 text-xs font-semibold"
                      >
                        <span
                          className="w-2 h-2 rounded-full flex-shrink-0"
                          style={{ backgroundColor: p.color }}
                          aria-hidden="true"
                        />
                        {p.short_code} · {p.name}
                      </SatinChip>
                    ))}
                  </div>
                </div>
              )}

              <div className="p-4 space-y-4">
                <div className="grid grid-cols-12 gap-3">
                  <div className="col-span-12 sm:col-span-6">
                    <label className="text-xs text-[#BDD0E2] uppercase">Game Name *</label>
                    <input
                      value={form.name}
                      onChange={e => setForm(p => ({ ...p, name: e.target.value }))}
                      placeholder="No Limit Hold'em"
                      className="w-full mt-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div className="col-span-6 sm:col-span-3">
                    <label className="text-xs text-[#BDD0E2] uppercase">Short Code *</label>
                    <input
                      value={form.short_code}
                      onChange={e => setForm(p => ({ ...p, short_code: e.target.value.toUpperCase() }))}
                      placeholder="NLH"
                      maxLength={10}
                      className="w-full mt-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div className="col-span-6 sm:col-span-3">
                    <label className="text-xs text-[#BDD0E2] uppercase">Stakes *</label>
                    <input
                      value={form.stakes}
                      onChange={e => setForm(p => ({ ...p, stakes: e.target.value }))}
                      placeholder="$1/$3"
                      className="w-full mt-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                </div>

                <div>
                  <p className="text-xs text-[#BDD0E2] uppercase">Color</p>
                  <SdSwatchPicker label="Game" value={form.color} onChange={hex => setForm(p => ({ ...p, color: hex }))} />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="text-xs text-[#BDD0E2] uppercase flex items-center gap-1">
                      <DollarSign className="w-3 h-3" /> Min Buy-In
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={form.min_buyin}
                      onChange={e => setForm(p => ({ ...p, min_buyin: parseInt(e.target.value, 10) || 0 }))}
                      className="w-full mt-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] uppercase flex items-center gap-1">
                      <DollarSign className="w-3 h-3" /> Max Buy-In (0 = Uncapped)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={form.max_buyin}
                      onChange={e => setForm(p => ({ ...p, max_buyin: parseInt(e.target.value, 10) || 0 }))}
                      className="w-full mt-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-[#BDD0E2] uppercase flex items-center gap-1">
                      <Users className="w-3 h-3" /> Max Seats
                    </label>
                    <input
                      type="number"
                      min={2}
                      max={10}
                      value={form.max_players}
                      onChange={e => {
                        const raw = e.target.value;
                        if (raw === '') {
                          setForm(p => ({ ...p, max_players: '' }));
                          return;
                        }
                        const parsed = parseInt(raw, 10);
                        if (!Number.isNaN(parsed)) {
                          setForm(p => ({ ...p, max_players: parsed }));
                        }
                      }}
                      className="w-full mt-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:outline-none focus:border-[#1054AE]"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs text-[#BDD0E2] uppercase mb-2 block">Rake / Time Structure</label>
                  <div className="flex gap-2 mb-3">
                    {[
                      { v: 'pot', l: 'Pot Rake', icon: Percent },
                      { v: 'time', l: 'Time Collection', icon: Clock },
                      { v: 'none', l: 'No Rake', icon: X },
                    ].map(opt => (
                      <SatinButton variant={form.rake_type === opt.v ? 'primary' : 'secondary'}
                        key={opt.v}
                        type="button"
                        onClick={() => setForm(p => ({ ...p, rake_type: opt.v }))}
                        className={`flex-1 px-1.5 py-2.5 rounded-xl text-sm font-medium border transition-colors flex items-center justify-center gap-2 ${
                          form.rake_type === opt.v
                            ? 'border-[#1054AE] text-[#F2F7FF]'
                            : 'border-[#445E77] text-[#BDD0E2] hover:bg-[#132A42]'
                        }`}
                      >
                        <opt.icon className="w-4 h-4" /> {opt.l}
                      </SatinButton>
                    ))}
                  </div>
                  {form.rake_type === 'pot' && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs text-[#BDD0E2]">Rake Percent (%)</label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step="0.5"
                          value={form.rake_percent}
                          onChange={e => setForm(p => ({ ...p, rake_percent: parseFloat(e.target.value) || 0 }))}
                          className="w-full mt-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                      <div>
                        <label className="text-xs text-[#BDD0E2]">Rake Cap ($)</label>
                        <input
                          type="number"
                          min={0}
                          step="1"
                          value={form.rake_cap}
                          onChange={e => setForm(p => ({ ...p, rake_cap: parseFloat(e.target.value) || 0 }))}
                          className="w-full mt-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                    </div>
                  )}
                  {form.rake_type === 'time' && (
                    <div>
                      <label className="text-xs text-[#BDD0E2]">Hourly Rate ($/Hr)</label>
                      <input
                        type="number"
                        min={0}
                        step="1"
                        value={form.time_rate}
                        onChange={e => setForm(p => ({ ...p, time_rate: parseFloat(e.target.value) || 0 }))}
                        className="w-full mt-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:outline-none focus:border-[#1054AE]"
                      />
                    </div>
                  )}
                </div>

                <div>
                  <label className="text-xs text-[#BDD0E2] uppercase mb-1.5 block">House Rules & Notes (Optional)</label>
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {HOUSE_RULE_CHIPS.map(chip => {
                      const active = String(form.notes || '').includes(chip);
                      return (
                        <SatinButton variant={active ? 'primary' : 'secondary'}
                          key={chip}
                          type="button"
                          onClick={() => toggleRuleChip(chip)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                            active
                              ? 'border-[#1054AE] text-[#F2F7FF]'
                              : 'border-[#445E77] text-[#BDD0E2] hover:border-[#5A7590]'
                          }`}
                        >
                          {chip}
                        </SatinButton>
                      );
                    })}
                  </div>
                  <textarea
                    value={form.notes}
                    onChange={e => setForm(p => ({ ...p, notes: e.target.value }))}
                    rows={2}
                    placeholder="Special Rules, Straddle Rules, Promo Drop"
                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE] resize-none"
                  />
                </div>

                <div className="flex gap-3 pt-2">
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => handleSave()}
                    disabled={saving}
                    className="flex-1 py-3 min-h-[44px] text-white rounded-xl font-semibold text-sm flex items-center justify-center gap-2 hover:bg-[#0A4AA8] disabled:opacity-50"
                  >
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    {editingId ? 'Update Game Type' : 'Create Game Type'}
                  </SatinButton>
                  <SatinButton variant="secondary"
                    type="button"
                    onClick={resetForm}
                    className="px-6 py-3 min-h-[44px] text-[#BDD0E2] rounded-xl text-sm font-medium hover:bg-[#1B3753]"
                  >
                    Cancel
                  </SatinButton>
                </div>
              </div>
            </div>
          )}

          {/* Game Types List */}
          {loading ? (
            <div className="py-16 text-center">
              <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF] mx-auto" />
            </div>
          ) : filteredGameTypes.length === 0 ? (
            <div className="bg-[#0A1829] rounded-2xl border border-[#445E77] p-12 text-center">
              <DollarSign className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" />
              <h3 className="text-lg font-medium text-white mb-1">
                {gameTypes.length === 0 ? 'No Game Types Configured' : 'No Matching Game Types'}
              </h3>
              <p className="text-sm text-[#BDD0E2] mb-4">
                {gameTypes.length === 0
                  ? 'Add Your First Game Type To Populate Open Game And Table Assignments'
                  : 'Try Clearing Your Search Or Switching Filter Tabs'}
              </p>
              {canManage && gameTypes.length === 0 && (
                <SatinButton variant="primary"
                  onClick={() => { resetForm(); setShowForm(true); }}
                  className="px-6 py-2.5 min-h-[44px] text-white rounded-xl text-sm font-medium"
                >
                  <Plus className="w-4 h-4 inline mr-2" /> Add Game Type
                </SatinButton>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredGameTypes.map((gt, idx) => (
                <div
                  key={gt.id}
                  className={`bg-[#0A1829] rounded-2xl border overflow-hidden transition-all ${
                    gt.is_active ? 'border-[#445E77]' : 'border-[#445E77]/50 opacity-70'
                  }`}
                >
                  <div className="p-4 flex flex-wrap sm:flex-nowrap items-center gap-3 sm:gap-4">
                    {/* Priority Reorder Controls */}
                    {canReorder && (
                      <div className="flex flex-col gap-1">
                        <SatinButton variant="secondary"
                          type="button"
                          onClick={() => handleMoveOrder(idx, -1)}
                          disabled={idx === 0 || reordering}
                          aria-label={`Move ${gt.name} Up`}
                          className="min-h-[44px] min-w-[44px] grid place-items-center rounded-lg text-[#BDD0E2] hover:bg-[#1B3753] disabled:opacity-30"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </SatinButton>
                        <SatinButton variant="secondary"
                          type="button"
                          onClick={() => handleMoveOrder(idx, 1)}
                          disabled={idx === gameTypes.length - 1 || reordering}
                          aria-label={`Move ${gt.name} Down`}
                          className="min-h-[44px] min-w-[44px] grid place-items-center rounded-lg text-[#BDD0E2] hover:bg-[#1B3753] disabled:opacity-30"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </SatinButton>
                      </div>
                    )}

                    {/* Color Badge */}
                    <div
                      className="w-12 h-12 rounded-xl flex items-center justify-center text-xs font-bold flex-shrink-0"
                      style={{ backgroundColor: `${gt.color || '#1054AE'}20`, color: '#C7E8FF' }}
                    >
                      {gt.short_code}
                    </div>

                    {/* Info */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-semibold text-white break-words">{gt.name}</h3>
                        <span className="text-lg font-bold" style={{ color: gt.color || '#F2F7FF' }}>
                          {gt.stakes}
                        </span>
                        {!gt.is_active && (
                          <span className="px-2 py-0.5 rounded-full text-xs bg-[#132A42] text-[#BDD0E2] font-semibold">
                            Archived
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#BDD0E2] mt-1">
                        <span>Buy-In: ${gt.min_buyin}{gt.max_buyin > 0 ? `-$${gt.max_buyin}` : '+'}</span>
                        <span>{gt.max_players} Max Seats</span>
                        {gt.rake_type === 'pot' && <span>Rake: {gt.rake_percent}% / ${gt.rake_cap} Cap</span>}
                        {gt.rake_type === 'time' && <span>Time: ${gt.time_rate}/Hr</span>}
                        {gt.rake_type === 'none' && <span>No Rake</span>}
                      </div>
                    </div>

                    {/* Actions */}
                    {canManage && (
                      <div className="flex basis-full flex-wrap items-center justify-end gap-1.5 border-t border-[#445E77]/40 pt-2 sm:basis-auto sm:flex-nowrap sm:border-0 sm:pt-0 sm:ml-auto">
                        <button
                          type="button"
                          onClick={() => handleToggleActive(gt)}
                          className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-[#132A42] rounded-lg"
                          aria-label={gt.is_active ? `Archive ${gt.name}` : `Restore ${gt.name}`}
                          title={gt.is_active ? 'Archive Game Type' : 'Restore Game Type'}
                        >
                          {gt.is_active
                            ? <ToggleRight className="w-5 h-5 text-[#F2F7FF]" />
                            : <ToggleLeft className="w-5 h-5 text-[#BDD0E2]" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => startEdit(gt)}
                          className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-[#132A42] rounded-lg"
                          aria-label={`Edit ${gt.name}`}
                          title="Edit Game Type"
                        >
                          <Edit2 className="w-4 h-4 text-[#BDD0E2]" />
                        </button>
                        {gt.is_active ? (
                          <button
                            type="button"
                            onClick={() => handleArchiveOrDelete(gt, false)}
                            className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-[#1054AE]/10 rounded-lg"
                            aria-label={`Archive ${gt.name} ${gt.stakes}`}
                            title="Archive Game Type"
                          >
                            <Archive className="w-4 h-4 text-[#F2F7FF]" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleToggleActive(gt)}
                            className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-[#1054AE]/10 rounded-lg"
                            aria-label={`Restore ${gt.name} ${gt.stakes}`}
                            title="Restore Game Type"
                          >
                            <RotateCcw className="w-4 h-4 text-[#F2F7FF]" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleArchiveOrDelete(gt, true)}
                          className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-[#EF4444]/10 rounded-lg"
                          aria-label={`Delete ${gt.name} ${gt.stakes} Permanently`}
                          title="Delete Permanently"
                        >
                          <Trash2 className="w-4 h-4 text-[#EF4444]" />
                        </button>
                      </div>
                    )}
                  </div>
                  {gt.notes && (
                    <div className="px-4 pb-3 border-t border-[#445E77]/30 pt-2">
                      <p className="text-xs text-[#BDD0E2]">{gt.notes}</p>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </main>
      </div>

      {/* Fixed Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 max-w-sm border ${
            toast.type === 'success'
              ? 'bg-[#0A1829] border-[#1054AE] text-[#F2F7FF]'
              : 'bg-[#0A1829] border-[#EF4444] text-[#EF4444]'
          }`}
        >
          {toast.type === 'success'
            ? <Check className="w-4 h-4 flex-shrink-0" />
            : <AlertTriangle className="w-4 h-4 flex-shrink-0" />}
          <span className="text-xs font-semibold text-[#F2F7FF] flex-1">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            className="p-1 rounded hover:bg-[#132A42] text-[#BDD0E2]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <ConfirmDialog />
    </CommanderLayout>
  );
}
