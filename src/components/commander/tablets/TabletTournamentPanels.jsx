import { AlertTriangle, Hand, Loader2, CheckCircle2 } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { asArray } from '../../../lib/commander/apiShape';
import { tabletTournamentTitle } from '../../../lib/commander/tabletTournamentTitle';

// Tournament-only presentation. The route retains clocks, authorization and every action.
export default function TabletTournamentPanels({
  isTournamentTable,
  venueName,
  tableNum,
  tableTournament,
  tournamentName,
  unverifiedCount,
  batchVerifiableCount,
  preview,
  setBatchVerifyOpen,
  copy,
  isBreakLevel,
  levelLabel,
  blindsLabel,
  levelRemaining,
  formatTime,
  isTabletH4hActive,
  h4hState,
  h4hBusy,
  toggleTabletHandForHand,
}) {
  return (
    <>
      {/* ── Tournament header (tournament tables only) ─────────── */}
      {isTournamentTable && (
          <div className="tt-level" style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              gap: 16, padding: '10px 24px',
              background: 'rgba(10,24,41,0.95)', borderBottom: '1px solid rgba(16, 84, 174,0.25)',
              flexShrink: 0, zIndex: 10
          }}>
              <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 2 }}>
                      {venueName || 'Poker Room'} · Table {tableNum}
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 900, color: '#F2F7FF', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {tabletTournamentTitle(tableTournament, tournamentName)}
                  </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 24, flexShrink: 0 }}>
                  {unverifiedCount > 0 && (
                      <span
                          data-testid="tablet-awaiting-verification-badge"
                          style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '6px 12px',
                              borderRadius: 999,
                              background: 'rgba(239,68,68,0.16)',
                              border: '1px solid #EF4444',
                              color: '#FCA5A5',
                              fontSize: 12,
                              fontWeight: 800,
                              whiteSpace: 'nowrap',
                          }}
                      >
                          <AlertTriangle size={14} color="#EF4444" aria-hidden="true" />
                          Awaiting Verification ({unverifiedCount})
                      </span>
                  )}
                  {batchVerifiableCount >= 1 && (
                      <SatinButton
                          variant="primary"
                          size="sm"
                          disabled={preview}
                          onClick={() => setBatchVerifyOpen(true)}
                          data-testid="tablet-verify-roster-btn"
                          style={{ padding: '6px 12px', fontSize: 12, fontWeight: 800, whiteSpace: 'nowrap' }}
                      >
                          {copy.verifyRoster} ({batchVerifiableCount})
                      </SatinButton>
                  )}
                  <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 1.5 }}>
                          {isBreakLevel ? 'Status' : 'Level'}
                      </div>
                      <div style={{ fontSize: 20, fontWeight: 800, color: '#F2F7FF' }}>{levelLabel}</div>
                  </div>
                  {!isBreakLevel && blindsLabel && (
                      <div style={{ textAlign: 'center' }}>
                          <div style={{ fontSize: 12, fontWeight: 600, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 1.5 }}>Blinds</div>
                          <div style={{ fontSize: 20, fontWeight: 800, color: '#F2F7FF' }}>{blindsLabel}</div>
                      </div>
                  )}
                  <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 1.5 }}>Time Left</div>
                      <div style={{ fontSize: 22, fontWeight: 900, color: '#F2F7FF', fontFamily: 'monospace' }}>
                          {levelRemaining === null ? '--:--' : formatTime(levelRemaining)}
                      </div>
                  </div>
              </div>
          </div>
      )}

      {/* ── Synchronized Hand-For-Hand Giant Tap Control (tournament H4H mode) ── */}
      {isTabletH4hActive && (() => {
          const completedTables = asArray(h4hState?.completed_tables).map((t) => Number(t));
          const isThisTableComplete = completedTables.includes(tableNum);
          const completedCount = h4hState?.completed_count ?? completedTables.length;
          const totalTables = h4hState?.total_tables ?? asArray(h4hState?.active_tables).length;
          const allTablesComplete = Boolean(h4hState?.all_tables_complete);
          const roundNumber = Math.max(1, Number(h4hState?.round_number) || 1);
          return (
              <div style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  gap: 16, padding: '10px 24px',
                  background: 'rgba(10,24,41,0.96)',
                  borderBottom: '2px solid rgba(16, 84, 174,0.55)',
                  flexShrink: 0, zIndex: 26, flexWrap: 'wrap'
              }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <Hand size={20} color="#1054AE" />
                          <span style={{ fontSize: 14, fontWeight: 800, color: '#F2F7FF', textTransform: 'uppercase', letterSpacing: 1 }}>
                              Hand-For-Hand · Round #{roundNumber}
                          </span>
                      </div>
                      <span style={{
                          padding: '5px 12px', borderRadius: 999,
                          background: allTablesComplete ? 'rgba(16, 84, 174,0.2)' : '#132A42',
                          border: `1px solid ${allTablesComplete ? '#1054AE' : '#445E77'}`,
                          color: '#F2F7FF',
                          fontSize: 13, fontWeight: 800
                      }}>
                          {completedCount} Of {totalTables} Tables Complete
                      </span>
                  </div>
                  <SatinButton variant="primary"
                      type="button"
                      disabled={preview || h4hBusy}
                      onClick={toggleTabletHandForHand}
                      style={{ minHeight: 64, minWidth: 260, padding: '12px 24px', borderRadius: 16, cursor: h4hBusy ? 'wait' : 'pointer', border: `2px solid ${isThisTableComplete ? '#F2F7FF' : '#1054AE'}`, color: '#FFFFFF', fontSize: 18, fontWeight: 900, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, opacity: h4hBusy ? 0.65 : 1, boxShadow: '0 6px 20px rgba(0,0,0,0.4)' }}
                  >
                      {h4hBusy ? (
                          <Loader2 size={22} />
                      ) : isThisTableComplete ? (
                          <CheckCircle2 size={22} />
                      ) : (
                          <Hand size={22} />
                      )}
                      <div style={{ textAlign: 'left' }}>
                          <div style={{ lineHeight: 1.1 }}>
                              {isThisTableComplete ? 'Hand Complete' : 'Hand In Progress'}
                          </div>
                          <div style={{ fontSize: 11, fontWeight: 600, opacity: 0.9 }}>
                              {isThisTableComplete
                                  ? (allTablesComplete ? 'All Tables Complete - Wait For Floor' : 'Tap To Revert To Hand In Progress')
                                  : 'Tap When Hand Is Complete'}
                          </div>
                      </div>
                  </SatinButton>
              </div>
          );
      })()}
    </>
  );
}
