/**
 * Lazy-Loaded Dealer Rotation Modals & Previews
 *
 * Extracted from `pages/commander/dealer-rotation.js` via `next/dynamic({ ssr: false })`
 * to keep the initial Dealer Rotation bundle compact:
 *  - Undo Last Push Preview panel
 *  - Swap Two Dealers modal sheet
 *  - Pre-Push Certification Preview modal sheet with one-tap certified swap/relief actions
 */
import { ArrowRight, ArrowRightLeft, CheckCircle2, ShieldAlert, Undo2, UserCheck, X } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { asArray } from '../../../lib/commander/apiShape';
import { formatDealerGameLabel } from '../../../lib/commander/dealerPushPreview';

export default function DealerRotationModals({
  // Undo Last Push Preview
  showUndoPreview = false,
  undoInfo = null,
  undoLoading = false,
  onCloseUndoPreview,
  onExecuteUndoPush,

  // Swap Two Dealers Modal
  showSwapPanel = false,
  swappableTables = [],
  swapTableA = '',
  swapTableB = '',
  swapEntryA = null,
  swapEntryB = null,
  swapOverrideCert = false,
  swapCertWarnings = [],
  swapLoading = false,
  onChangeSwapTableA,
  onChangeSwapTableB,
  onChangeSwapOverrideCert,
  onExecuteSwapDealers,
  onCloseSwapPanel,

  // Pre-Push Certification Preview Modal
  showCertPreview = false,
  pushCertEvaluation = null,
  pushCertAdjustments = [],
  certActionLoading = false,
  onApplyCertAdjustment,
  onOpenPrefilledSwap,
  onCloseCertPreview,
}) {
  return (
    <>
      {/* Undo Last Push Preview Panel */}
      {showUndoPreview && undoInfo?.eligible && (
        <div style={{ padding: '16px 16px 0 16px' }}>
          <SatinPanel as="section" depth="raised" aria-label="Undo Last Push Preview" style={{ padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 800, color: '#86DAFF' }}>
                <Undo2 size={16} />
                <span>Undo Last Push Preview</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#22D3EE' }}>
                  ({Math.max(1, Math.ceil((undoInfo.seconds_remaining || 0) / 60))}m Left In 5-Min Window)
                </span>
              </div>
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={onCloseUndoPreview}
                className="min-h-[44px] px-3 text-xs font-bold"
              >
                Cancel
              </SatinButton>
            </div>
            <p style={{ fontSize: 12, color: '#BDD0E2', margin: '0 0 10px' }}>
              Reverting The Last Push Will Restore These Exact Dealer Assignments:
            </p>
            {asArray(undoInfo.preview_moves).length > 0 ? (
              <ul style={{ margin: '0 0 12px', paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, color: '#F2F7FF', fontWeight: 600 }}>
                {asArray(undoInfo.preview_moves).map((mv, idx) => (
                  <li key={`${mv.dealer_id || idx}-${mv.table_number || idx}`}>{mv.label}</li>
                ))}
              </ul>
            ) : (
              <p style={{ fontSize: 12, color: '#9FB3C8', margin: '0 0 12px' }}>No Assignments Listed To Restore.</p>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <SatinButton
                variant="danger"
                onClick={onExecuteUndoPush}
                disabled={undoLoading}
                className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Undo2 size={14} />
                {undoLoading ? 'Undoing Push...' : 'Confirm Undo Push'}
              </SatinButton>
              <SatinButton
                variant="secondary"
                onClick={onCloseUndoPreview}
                disabled={undoLoading}
                className="min-h-[44px] px-4 text-xs font-bold"
              >
                Keep Current Rotation
              </SatinButton>
            </div>
          </SatinPanel>
        </div>
      )}

      {/* Swap Two Dealers Modal Sheet */}
      {showSwapPanel && (
        <div
          onClick={() => !swapLoading && onCloseSwapPanel && onCloseSwapPanel()}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9000,
            background: 'rgba(4, 13, 24, 0.78)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <SatinPanel
            as="section"
            depth="raised"
            role="region"
            aria-label="Swap Two Dealers"
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: 480, padding: 20 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 16, fontWeight: 800, color: '#F2F7FF' }}>
                <ArrowRightLeft size={18} color="#86DAFF" />
                <span>Swap Two Dealers</span>
              </div>
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={onCloseSwapPanel}
                disabled={swapLoading}
                aria-label="Close Swap Dealers Modal"
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
              >
                <X size={16} />
              </SatinButton>
            </div>

            {swappableTables.length < 2 ? (
              <p style={{ fontSize: 13, color: '#9FB3C8', margin: '0 0 14px' }}>
                At Least Two Active Tables With Assigned Dealers Are Needed To Swap.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <label htmlFor="swap-table-a" style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginBottom: 6 }}>
                    Table A
                  </label>
                  <select
                    id="swap-table-a"
                    value={swapTableA}
                    onChange={(e) => onChangeSwapTableA && onChangeSwapTableA(e.target.value)}
                    style={{
                      width: '100%',
                      minHeight: 44,
                      padding: '0 12px',
                      borderRadius: 8,
                      background: '#040D18',
                      border: '1px solid #3A5873',
                      color: '#F2F7FF',
                      fontSize: 13,
                      fontWeight: 600,
                    }}
                  >
                    {swappableTables.map((item) => (
                      <option key={item.table.id} value={item.table.id}>
                        Table {item.table.table_number} - {item.dealer.name}{item.gameType ? ` (${formatDealerGameLabel(item.gameType)})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="swap-table-b" style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginBottom: 6 }}>
                    Table B
                  </label>
                  <select
                    id="swap-table-b"
                    value={swapTableB}
                    onChange={(e) => onChangeSwapTableB && onChangeSwapTableB(e.target.value)}
                    style={{
                      width: '100%',
                      minHeight: 44,
                      padding: '0 12px',
                      borderRadius: 8,
                      background: '#040D18',
                      border: '1px solid #3A5873',
                      color: '#F2F7FF',
                      fontSize: 13,
                      fontWeight: 600,
                    }}
                  >
                    {swappableTables.map((item) => (
                      <option key={item.table.id} value={item.table.id}>
                        Table {item.table.table_number} - {item.dealer.name}{item.gameType ? ` (${formatDealerGameLabel(item.gameType)})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                {swapEntryA && swapEntryB && swapEntryA.table.id !== swapEntryB.table.id && (
                  <SatinPanel depth="inset" style={{ padding: 12 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: '#9FB3C8', marginBottom: 6, textTransform: 'uppercase' }}>
                      Swap Preview
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF', lineHeight: 1.7 }}>
                      <div>{swapEntryA.dealer.name} (T{swapEntryA.table.table_number}) → Table {swapEntryB.table.table_number}</div>
                      <div>{swapEntryB.dealer.name} (T{swapEntryB.table.table_number}) → Table {swapEntryA.table.table_number}</div>
                    </div>
                  </SatinPanel>
                )}

                {swapEntryA && swapEntryB && swapEntryA.table.id === swapEntryB.table.id && (
                  <div style={{ fontSize: 12, fontWeight: 600, color: '#F87171' }}>
                    Choose Two Different Tables To Swap.
                  </div>
                )}

                {swapCertWarnings.length > 0 && (
                  <div
                    role="alert"
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: 'rgba(239,68,68,0.12)',
                      border: '1px solid rgba(239,68,68,0.45)',
                      fontSize: 12,
                      color: '#FCA5A5',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, marginBottom: 6 }}>
                      <ShieldAlert size={14} /> Certification Warning
                    </div>
                    <ul style={{ margin: '0 0 8px', paddingLeft: 18 }}>
                      {swapCertWarnings.map((w, idx) => (
                        <li key={idx}>{w.message}</li>
                      ))}
                    </ul>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', minHeight: 44, color: '#F2F7FF', fontWeight: 700 }}>
                      <input
                        type="checkbox"
                        checked={swapOverrideCert}
                        onChange={(e) => onChangeSwapOverrideCert && onChangeSwapOverrideCert(e.target.checked)}
                        style={{ width: 18, height: 18 }}
                      />
                      <span>Override Game Certification As Supervisor</span>
                    </label>
                  </div>
                )}

                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <SatinButton
                    variant="primary"
                    onClick={onExecuteSwapDealers}
                    disabled={
                      swapLoading
                      || !swapEntryA
                      || !swapEntryB
                      || swapEntryA.table.id === swapEntryB.table.id
                      || (swapCertWarnings.length > 0 && !swapOverrideCert)
                    }
                    className="flex-1 min-h-[44px] px-4 text-xs font-bold inline-flex items-center justify-center gap-1.5"
                  >
                    <ArrowRightLeft size={14} />
                    {swapLoading ? 'Swapping...' : 'Confirm Dealer Swap'}
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    onClick={onCloseSwapPanel}
                    disabled={swapLoading}
                    className="min-h-[44px] px-4 text-xs font-bold"
                  >
                    Cancel
                  </SatinButton>
                </div>
              </div>
            )}
          </SatinPanel>
        </div>
      )}

      {/* Pre-Push Certification Preview Modal Sheet */}
      {showCertPreview && pushCertEvaluation && (
        <div
          onClick={() => !certActionLoading && onCloseCertPreview && onCloseCertPreview()}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9050,
            background: 'rgba(4, 13, 24, 0.78)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <SatinPanel
            as="section"
            depth="raised"
            role="region"
            aria-label="Pre-Push Certification Preview"
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: 560, maxHeight: '85vh', overflowY: 'auto', padding: 20 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 16, fontWeight: 800, color: '#F2F7FF' }}>
                <ShieldAlert size={18} color={pushCertEvaluation.hasMismatches ? '#22D3EE' : '#5AA9FF'} />
                <span>Pre-Push Certification Preview</span>
              </div>
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={onCloseCertPreview}
                disabled={certActionLoading}
                aria-label="Close Certification Preview"
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
              >
                <X size={16} />
              </SatinButton>
            </div>

            {pushCertEvaluation.hasMismatches ? (
              <div
                role="alert"
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: 'rgba(239,68,68,0.12)',
                  border: '1px solid rgba(239,68,68,0.45)',
                  marginBottom: 14,
                  fontSize: 12,
                  color: '#FCA5A5',
                }}
              >
                <div style={{ fontWeight: 800, marginBottom: 6 }}>
                  {pushCertEvaluation.mismatchCount} Certification {pushCertEvaluation.mismatchCount === 1 ? 'Mismatch' : 'Mismatches'} On Next Push
                </div>
                <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {pushCertEvaluation.mismatches.map((m, idx) => (
                    <li key={`${m.targetTableId || idx}-${m.dealerId || idx}`} style={{ color: '#F2F7FF', fontWeight: 600 }}>
                      {m.message}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div
                role="status"
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: 'rgba(90,169,255,0.12)',
                  border: '1px solid rgba(90,169,255,0.4)',
                  marginBottom: 14,
                  fontSize: 12,
                  fontWeight: 700,
                  color: '#86DAFF',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <CheckCircle2 size={16} />
                <span>Every Dealer On The Next Push Is Certified For Their Destination Table</span>
              </div>
            )}

            {/* Recommended One-Tap Fixes */}
            {asArray(pushCertAdjustments).length > 0 && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: '#22D3EE', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 8 }}>
                  Suggested Certified Adjustments
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {pushCertAdjustments.map((adj, idx) => (
                    <SatinPanel key={`${adj.type}-${idx}`} depth="row" style={{ padding: 12 }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF', marginBottom: 8 }}>
                        {adj.summary}
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <SatinButton
                          variant="primary"
                          size="sm"
                          disabled={certActionLoading}
                          onClick={() => onApplyCertAdjustment && onApplyCertAdjustment(adj)}
                          className="min-h-[44px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
                        >
                          {adj.type === 'swap_tables' ? <ArrowRightLeft size={14} /> : <UserCheck size={14} />}
                          <span>{certActionLoading ? 'Applying...' : adj.buttonLabel}</span>
                        </SatinButton>
                        {adj.type === 'swap_tables' && onOpenPrefilledSwap && (
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            disabled={certActionLoading}
                            onClick={() => onOpenPrefilledSwap(adj)}
                            className="min-h-[44px] px-3 text-xs font-bold"
                          >
                            Review Swap
                          </SatinButton>
                        )}
                      </div>
                    </SatinPanel>
                  ))}
                </div>
              </div>
            )}

            {/* Next Push Step-By-Step Matrix */}
            <div style={{ fontSize: 11, fontWeight: 800, color: '#9FB3C8', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 8 }}>
              Next Push Assignments
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 16 }}>
              {asArray(pushCertEvaluation.steps).map((step) => (
                <div
                  key={`step-${step.stepIndex}-${step.toTableId || step.toTableNumber}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: step.certified ? '#061220' : 'rgba(239,68,68,0.12)',
                    border: `1px solid ${step.certified ? '#2A4560' : 'rgba(239,68,68,0.5)'}`,
                    fontSize: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', color: '#F2F7FF', fontWeight: 700 }}>
                    <span>{step.dealerName || 'Open Slot'}</span>
                    <span style={{ color: '#9FB3C8', fontWeight: 600 }}>
                      ({step.isFromOnDeck ? 'On Deck' : `T${step.fromTableNumber}`})
                    </span>
                    <ArrowRight size={13} color="#86DAFF" />
                    <span style={{ color: '#86DAFF' }}>
                      Table {step.toTableNumber}{step.gameType ? ` (${step.gameType})` : ''}
                    </span>
                  </div>
                  <span style={{ fontSize: 11, fontWeight: 800, color: step.certified ? '#5AA9FF' : '#FCA5A5', flexShrink: 0 }}>
                    {step.certified ? 'Certified' : 'Mismatch'}
                  </span>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <SatinButton
                variant="secondary"
                onClick={onCloseCertPreview}
                disabled={certActionLoading}
                className="min-h-[44px] px-4 text-xs font-bold"
              >
                Close Preview
              </SatinButton>
            </div>
          </SatinPanel>
        </div>
      )}
    </>
  );
}
