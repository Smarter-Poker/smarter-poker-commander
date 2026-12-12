/**
 * The Promotions tab: Bad Beat Jackpot pools and the promotion list. Moved out of pages/commander/promotions.js on 2026-12-11
 * (lane 3) so each tab loads with next/dynamic when it is first opened. The
 * page keeps the state and the handlers and passes them in `ctx`; nothing in
 * the tab's behaviour changed.
 */
import {
  ArrowDown, ArrowUp, Check, CheckSquare, Flame, Gift, GripVertical, Loader2, Plus, RefreshCw, Search, Square, Trash2,
} from 'lucide-react';
import LoadError from '../../shared/LoadError';
import { SatinButton } from '../../shared/Satin';
import PromotionCard from '../PromotionCard';
import { reasonFor } from '../../../../lib/commander/promotionRoles';
import { TYPE_FILTER_OPTIONS, isPromoActive } from './promotionsShared';

export default function PromotionsTab({ ctx }) {
  const {
    backupJackpotMap = {}, bulkBusy, bulkDelete, bulkToggle, canAddJackpotDrop = true,
    canCloseJackpot = true, canDeletePromos = true, canEditPromos = true, canManageJackpots = true,
    canManagePromos = true, canPayoutJackpot = true, canRecordAward = true, clearSelection,
    dragOverId, draggedId, dropInputs, fetchJackpots, filter, filteredPromos, handleAddJackpotDrop,
    handleCloseJackpot, handleCreateJackpot, handleDelete, handleDragEnd, handleDuplicate, handleEdit,
    handleMoveOrder, handleToggle, handleViewAwards, jackpotBusy, jackpots, jackpotsError, loading,
    newJackpotForm, openComplianceSettings, searchQuery, selectAll, selectedIds, selectedVisibleIds,
    setDragOverId, setDraggedId, setDropInputs, setFilter, setNewJackpotForm, setPayoutJackpot,
    setSearchQuery, setShowCreateJackpot, setShowCreateModal, setSplashForm, setSplashPromo,
    setTypeFilter, setUseWizard, showCreateJackpot, toggleSelect, typeFilter,
  } = ctx;

  const describeBackupPool = (backupId) => {
    if (!backupId) return '';
    if (backupId === 'backup_bbj') return 'Backup Seed Pool';
    if (backupId === 'high_hand_pool') return 'High Hand Fund';
    if (backupId === 'splash_pot_pool') return 'Splash Pot Fund';
    const found = jackpots.find((j) => String(j.id) === String(backupId));
    return found ? found.name : String(backupId);
  };
  return (
      <>
        {/* PR-P1-1: Progressive Bad Beat Jackpot (BBJ) Manager */}
        <section style={{
          background: '#0A1829', border: '1px solid #2A4560', borderRadius: 14,
          padding: 16, marginBottom: 20,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: jackpots.length > 0 || showCreateJackpot ? 14 : 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{
                width: 38, height: 38, borderRadius: 10,
                background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <Flame size={20} color="#EF4444" />
              </div>
              <div>
                <h2 style={{ fontSize: 15, fontWeight: 700, color: '#F2F7FF', margin: 0 }}>
                  Progressive Bad Beat Jackpot (BBJ)
                </h2>
                <p style={{ fontSize: 12, color: '#9FB3C8', margin: 0 }}>
                  Track Live Jackpot Pools, Log Daily Drops, And Calculate Table Splits
                </p>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {openComplianceSettings && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={openComplianceSettings}
                  data-testid="configure-backup-seed-btn"
                  className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  Backup Auto-Seed
                </SatinButton>
              )}
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={!canManageJackpots}
                title={canManageJackpots ? undefined : reasonFor('jackpot.manage')}
                onClick={() => setShowCreateJackpot(v => !v)}
                className="min-h-[44px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Plus size={14} aria-hidden="true" />
                New Jackpot Pool
              </SatinButton>
            </div>
          </div>

          {showCreateJackpot && canManageJackpots && (
            <div style={{
              background: '#040D18', border: '1px solid #2A4560', borderRadius: 10,
              padding: 14, marginBottom: 14,
              display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, alignItems: 'end',
            }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, color: '#BDD0E2', marginBottom: 4 }}>Jackpot Name</label>
                <input
                  type="text"
                  value={newJackpotForm.name}
                  onChange={e => setNewJackpotForm(f => ({ ...f, name: e.target.value }))}
                  className="cmd-input w-full text-sm"
                  placeholder="Bad Beat Jackpot"
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, color: '#BDD0E2', marginBottom: 4 }}>Current Pool ($)</label>
                <input
                  type="number"
                  value={newJackpotForm.current_amount}
                  onChange={e => setNewJackpotForm(f => ({ ...f, current_amount: e.target.value }))}
                  className="cmd-input w-full text-sm"
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, color: '#BDD0E2', marginBottom: 4 }}>Seed Reset ($)</label>
                <input
                  type="number"
                  value={newJackpotForm.seed_amount}
                  onChange={e => setNewJackpotForm(f => ({ ...f, seed_amount: e.target.value }))}
                  className="cmd-input w-full text-sm"
                />
              </div>
              <button
                type="button"
                disabled={jackpotBusy}
                onClick={handleCreateJackpot}
                className="cmd-btn cmd-btn-primary min-h-[44px] px-4 text-sm font-bold"
              >
                Save Pool
              </button>
            </div>
          )}

          {jackpotsError && (
            <div style={{ marginTop: jackpots.length > 0 || showCreateJackpot ? 0 : 14, marginBottom: 14 }}>
              <LoadError message={`Jackpot Pools Did Not Load: ${jackpotsError}`} onRetry={() => fetchJackpots()} />
            </div>
          )}

          {jackpots.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 12 }}>
              {jackpots.map(jp => (
                <div key={jp.id} style={{
                  background: '#040D18', border: '1px solid #2A4560', borderRadius: 12, padding: 14,
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>{jp.name}</span>
                    <span style={{ fontSize: 12, color: '#9FB3C8' }}>
                      Seed: ${Number(jp.seed_amount || 0).toLocaleString()}
                    </span>
                  </div>
                  <div style={{ fontSize: 26, fontWeight: 800, color: '#F2F7FF', marginBottom: 6, fontFamily: 'monospace' }}>
                    ${Number(jp.current_amount || 0).toLocaleString()}
                  </div>
                  {backupJackpotMap[String(jp.id)] && (
                    <div
                      data-testid={`backup-badge-${jp.id}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        fontSize: 11,
                        fontWeight: 700,
                        color: '#F2F7FF',
                        background: 'rgba(16, 84, 174,0.14)',
                        border: '1px solid rgba(16, 84, 174,0.35)',
                        borderRadius: 999,
                        padding: '2px 8px',
                        marginBottom: 8,
                      }}
                    >
                      <RefreshCw size={11} aria-hidden="true" />
                      {`Auto-Seed: ${describeBackupPool(backupJackpotMap[String(jp.id)])}`}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                    <input
                      type="number"
                      disabled={jackpotBusy || !canAddJackpotDrop}
                      value={dropInputs[jp.id] || ''}
                      onChange={e => setDropInputs(prev => ({ ...prev, [jp.id]: e.target.value }))}
                      placeholder="Daily Drop $"
                      style={{
                        flex: 1, minHeight: 38, padding: '6px 10px', borderRadius: 8,
                        background: '#0A1829', border: '1px solid #2A4560', color: '#F2F7FF', fontSize: 13,
                        opacity: !canAddJackpotDrop ? 0.5 : 1,
                      }}
                    />
                    <button
                      type="button"
                      disabled={jackpotBusy || !canAddJackpotDrop}
                      title={canAddJackpotDrop ? undefined : reasonFor('jackpot.drop')}
                      onClick={() => handleAddJackpotDrop(jp)}
                      style={{
                        minHeight: 38, padding: '0 12px', borderRadius: 8,
                        background: '#0C55C0', color: '#fff', border: 'none',
                        fontSize: 12, fontWeight: 700, cursor: canAddJackpotDrop ? 'pointer' : 'not-allowed',
                        opacity: !canAddJackpotDrop ? 0.5 : 1,
                      }}
                    >
                      + Drop
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {[100, 250, 500].map(preset => (
                      <button
                        key={preset}
                        type="button"
                        disabled={jackpotBusy || !canAddJackpotDrop}
                        title={canAddJackpotDrop ? undefined : reasonFor('jackpot.drop')}
                        onClick={() => handleAddJackpotDrop(jp, preset)}
                        style={{
                          padding: '5px 10px', borderRadius: 6,
                          background: '#132A42', color: '#F2F7FF',
                          border: '1px solid #2A4560', fontSize: 12, fontWeight: 600,
                          cursor: canAddJackpotDrop ? 'pointer' : 'not-allowed',
                          opacity: !canAddJackpotDrop ? 0.5 : 1,
                        }}
                      >
                        +${preset}
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={jackpotBusy || !canPayoutJackpot}
                      title={canPayoutJackpot ? undefined : reasonFor('jackpot.payout')}
                      onClick={() => setPayoutJackpot(jp)}
                      style={{
                        marginLeft: 'auto', padding: '5px 12px', borderRadius: 6,
                        background: 'rgba(239,68,68,0.15)', color: '#EF4444',
                        border: '1px solid rgba(239,68,68,0.4)', fontSize: 12, fontWeight: 700,
                        cursor: canPayoutJackpot ? 'pointer' : 'not-allowed',
                        opacity: !canPayoutJackpot ? 0.5 : 1,
                      }}
                    >
                      Pay Out BBJ
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={jackpotBusy || !canCloseJackpot}
                    title={canCloseJackpot ? undefined : reasonFor('jackpot.close')}
                    onClick={() => handleCloseJackpot(jp)}
                    style={{
                      marginTop: 10, padding: 0, background: 'none', border: 'none',
                      color: '#9FB3C8', fontSize: 12, fontWeight: 600,
                      cursor: canCloseJackpot ? 'pointer' : 'not-allowed',
                      opacity: !canCloseJackpot ? 0.5 : 1,
                      textDecoration: 'underline',
                    }}
                  >
                    Close This Pool
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Search, Status Filter Pills & Promotion Type Chips */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 12 }}>
          <div style={{ position: 'relative', flex: '1 1 220px' }}>
            <Search size={15} color="#9FB3C8" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)' }} />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search Promotions..."
              style={{
                width: '100%', minHeight: 40, padding: '8px 12px 8px 34px', borderRadius: 8,
                background: '#0A1829', border: '1px solid #2A4560', color: '#F2F7FF', fontSize: 13,
              }}
            />
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {['All', 'Active', 'Inactive'].map((f) => {
              const filterVal = f.toLowerCase();
              const isActive = filter === filterVal;
              return (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(filterVal)}
                  style={{
                    padding: '8px 16px', borderRadius: 8, minHeight: 40,
                    fontSize: 13, fontWeight: 600, cursor: 'pointer',
                    background: isActive ? '#1054AE' : '#132A42',
                    color: isActive ? '#fff' : '#BDD0E2',
                    border: isActive ? '1px solid #1054AE' : '1px solid #2A4560',
                  }}
                >
                  {f}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 16 }}>
          {TYPE_FILTER_OPTIONS.map(opt => {
            const selected = typeFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setTypeFilter(opt.value)}
                style={{
                  padding: '6px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  background: selected ? 'rgba(16, 84, 174,0.18)' : '#0A1829',
                  color: selected ? '#F2F7FF' : '#9FB3C8',
                  border: `1px solid ${selected ? '#1054AE' : '#2A4560'}`,
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Bulk Action Toolbar */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
          <button
            type="button"
            onClick={selectAll}
            style={{
              display: 'flex', alignItems: 'center', gap: 6,
              padding: '7px 12px', borderRadius: 8, minHeight: 36,
              background: selectedVisibleIds.length > 0 ? 'rgba(16, 84, 174,0.15)' : '#132A42',
              color: selectedVisibleIds.length > 0 ? '#F2F7FF' : '#BDD0E2',
              border: `1px solid ${selectedVisibleIds.length > 0 ? 'rgba(16, 84, 174,0.4)' : '#2A4560'}`,
              fontSize: 12, fontWeight: 600, cursor: 'pointer',
            }}
          >
            {selectedVisibleIds.length > 0 ? <CheckSquare size={14} /> : <Square size={14} />}
            {selectedVisibleIds.length > 0 ? `${selectedVisibleIds.length} Selected` : 'Select All'}
          </button>
          {selectedVisibleIds.length > 0 && (
            <>
              <button
                type="button"
                disabled={bulkBusy || !canEditPromos}
                title={canEditPromos ? undefined : reasonFor('promotion.edit')}
                onClick={() => bulkToggle(true)}
                style={{ padding: '7px 12px', borderRadius: 8, background: 'rgba(16, 84, 174,0.15)', color: '#F2F7FF', border: '1px solid rgba(16, 84, 174,0.35)', fontSize: 12, fontWeight: 600, cursor: canEditPromos ? 'pointer' : 'not-allowed', opacity: !canEditPromos ? 0.5 : 1 }}
              >
                Activate Selected
              </button>
              <button
                type="button"
                disabled={bulkBusy || !canEditPromos}
                title={canEditPromos ? undefined : reasonFor('promotion.edit')}
                onClick={() => bulkToggle(false)}
                style={{ padding: '7px 12px', borderRadius: 8, background: 'rgba(16, 84, 174,0.15)', color: '#F2F7FF', border: '1px solid rgba(16, 84, 174,0.35)', fontSize: 12, fontWeight: 600, cursor: canEditPromos ? 'pointer' : 'not-allowed', opacity: !canEditPromos ? 0.5 : 1 }}
              >
                Pause Selected
              </button>
              <button
                type="button"
                disabled={bulkBusy || !canDeletePromos}
                title={canDeletePromos ? undefined : reasonFor('promotion.delete')}
                onClick={bulkDelete}
                style={{ padding: '7px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.15)', color: '#EF4444', border: '1px solid rgba(239,68,68,0.35)', fontSize: 12, fontWeight: 600, cursor: canDeletePromos ? 'pointer' : 'not-allowed', opacity: !canDeletePromos ? 0.5 : 1 }}
              >
                <Trash2 size={13} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 4 }} />
                Delete Selected
              </button>
              <button
                type="button"
                onClick={clearSelection}
                style={{ padding: '7px 12px', borderRadius: 8, background: '#132A42', color: '#BDD0E2', border: '1px solid #2A4560', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
              >
                Cancel
              </button>
            </>
          )}
        </div>

        {loading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '60px 0' }}>
            <Loader2 size={32} color="#1054AE" className="animate-spin" />
          </div>
        ) : filteredPromos.length === 0 ? (
          <div style={{
            background: '#0A1829', border: '1px solid #2A4560', borderRadius: 14,
            padding: '48px 24px', textAlign: 'center',
          }}>
            <Gift size={48} color="#2A4560" style={{ margin: '0 auto 12px' }} />
            <p style={{ color: '#BDD0E2', fontSize: 15, fontWeight: 500, marginBottom: 12 }}>
              {filter !== 'all' || typeFilter !== 'all' || searchQuery ? 'No Matching Promotions Found' : 'No Promotions Yet'}
            </p>
            {(filter !== 'all' || typeFilter !== 'all' || searchQuery) && (
              <button
                type="button"
                onClick={() => { setFilter('all'); setTypeFilter('all'); setSearchQuery(''); }}
                style={{
                  padding: '9px 20px', borderRadius: 8,
                  background: '#2A4560', color: '#F2F7FF',
                  border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer', marginRight: 8,
                }}
              >
                Clear Filters
              </button>
            )}
            <button
              type="button"
              disabled={!canManagePromos}
              title={canManagePromos ? undefined : reasonFor('promotion.create')}
              onClick={() => { setUseWizard(false); setShowCreateModal(true); }}
              style={{
                padding: '9px 20px', borderRadius: 8,
                background: '#1054AE', color: '#fff',
                border: 'none', fontSize: 13, fontWeight: 600,
                cursor: canManagePromos ? 'pointer' : 'not-allowed',
                opacity: !canManagePromos ? 0.5 : 1,
              }}
            >
              Create Promotion
            </button>
          </div>
        ) : (
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
            gap: 16,
          }}>
            {filteredPromos.map((promo, idx) => {
              const active = isPromoActive(promo);
              return (
                <div
                  key={promo.id}
                  style={{
                    position: 'relative',
                    opacity: draggedId === promo.id ? 0.4 : 1,
                    border: dragOverId === promo.id ? '2px dashed #1054AE' : '1px solid #2A4560',
                    borderRadius: 14,
                    background: '#0A1829',
                    overflow: 'hidden',
                  }}
                  draggable={canEditPromos}
                  onDragStart={(e) => { if (!canEditPromos) return; setDraggedId(promo.id); e.dataTransfer.effectAllowed = 'move'; }}
                  onDragOver={(e) => { if (!canEditPromos) return; e.preventDefault(); setDragOverId(promo.id); }}
                  onDragLeave={() => setDragOverId(null)}
                  onDrop={(e) => { if (!canEditPromos) return; e.preventDefault(); handleDragEnd(); }}
                  onDragEnd={() => { setDraggedId(null); setDragOverId(null); }}
                >
                  {/* Quick Control Strip (Selection, Reorder, Toggle, Splash Pot, Delete) */}
                  <div style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
                    padding: '6px 12px', background: '#040D18', borderBottom: '1px solid #2A4560',
                  }}>
                    <div
                      style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                      title={canEditPromos ? undefined : reasonFor('promotion.edit')}
                    >
                      <span style={{ cursor: canEditPromos ? 'grab' : 'not-allowed', color: '#9FB3C8', display: 'inline-flex', opacity: canEditPromos ? 1 : 0.4 }} title="Drag To Reorder">
                        <GripVertical size={16} />
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleSelect(promo.id)}
                        aria-label="Select Promotion"
                        title="Select For Bulk Pause, Resume Or Delete"
                        style={{
                          background: selectedIds.has(promo.id) ? '#1054AE' : '#132A42',
                          border: '1px solid #3A5873', borderRadius: 6, width: 24, height: 24,
                          display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                        }}
                      >
                        {selectedIds.has(promo.id) && <Check size={14} color="#fff" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMoveOrder(idx, -1)}
                        disabled={idx === 0 || !canEditPromos}
                        aria-label="Move Promotion Up"
                        title="Show This Promotion Earlier On The TVs"
                        style={{
                          width: 28, height: 28, borderRadius: 6, background: '#132A42',
                          border: '1px solid #2A4560', color: '#BDD0E2',
                          cursor: (idx === 0 || !canEditPromos) ? 'not-allowed' : 'pointer',
                          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                          opacity: (idx === 0 || !canEditPromos) ? 0.35 : 1,
                        }}
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMoveOrder(idx, 1)}
                        disabled={idx === filteredPromos.length - 1 || !canEditPromos}
                        aria-label="Move Promotion Down"
                        title="Show This Promotion Later On The TVs"
                        style={{
                          width: 28, height: 28, borderRadius: 6, background: '#132A42',
                          border: '1px solid #2A4560', color: '#BDD0E2',
                          cursor: (idx === filteredPromos.length - 1 || !canEditPromos) ? 'not-allowed' : 'pointer',
                          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                          opacity: (idx === filteredPromos.length - 1 || !canEditPromos) ? 0.35 : 1,
                        }}
                      >
                        <ArrowDown size={13} />
                      </button>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {promo.promotion_type === 'splash_pot' && active && (
                        <button
                          type="button"
                          disabled={!canRecordAward}
                          title={canRecordAward ? undefined : reasonFor('award.record')}
                          onClick={() => {
                            setSplashPromo(promo);
                            setSplashForm({
                              table_number: '',
                              amount: promo.prize_value ? String(promo.prize_value) : '100',
                              player_name: 'Table Splash',
                            });
                          }}
                          style={{
                            padding: '4px 10px', borderRadius: 6,
                            background: 'rgba(16, 84, 174,0.18)', color: '#F2F7FF',
                            border: '1px solid rgba(16, 84, 174,0.4)',
                            fontSize: 12, fontWeight: 700,
                            cursor: canRecordAward ? 'pointer' : 'not-allowed',
                            opacity: !canRecordAward ? 0.5 : 1,
                          }}
                        >
                          Splash Pot Now
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!canEditPromos}
                        title={canEditPromos ? undefined : reasonFor('promotion.edit')}
                        onClick={() => handleToggle(promo)}
                        style={{
                          padding: '4px 10px', borderRadius: 6,
                          background: active ? 'rgba(16, 84, 174,0.12)' : 'rgba(16, 84, 174,0.12)',
                          color: active ? '#F2F7FF' : '#F2F7FF',
                          border: `1px solid ${active ? 'rgba(16, 84, 174,0.35)' : 'rgba(16, 84, 174,0.35)'}`,
                          fontSize: 12, fontWeight: 600,
                          cursor: canEditPromos ? 'pointer' : 'not-allowed',
                          opacity: !canEditPromos ? 0.5 : 1,
                        }}
                      >
                        {active ? 'Pause' : 'Activate'}
                      </button>
                      <button
                        type="button"
                        disabled={!canDeletePromos}
                        title={canDeletePromos ? undefined : reasonFor('promotion.delete')}
                        onClick={() => handleDelete(promo)}
                        aria-label={`Delete ${promo.name}`}
                        style={{
                          width: 30, height: 30, borderRadius: 6,
                          background: 'rgba(239,68,68,0.12)', color: '#EF4444',
                          border: '1px solid rgba(239,68,68,0.35)',
                          cursor: canDeletePromos ? 'pointer' : 'not-allowed',
                          opacity: !canDeletePromos ? 0.5 : 1,
                          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  <PromotionCard
                    promotion={promo}
                    onEdit={canEditPromos ? handleEdit : undefined}
                    onViewAwards={handleViewAwards}
                    onDuplicate={canManagePromos ? handleDuplicate : undefined}
                  />
                </div>
              );
            })}
          </div>
        )}
      </>
  );
}
