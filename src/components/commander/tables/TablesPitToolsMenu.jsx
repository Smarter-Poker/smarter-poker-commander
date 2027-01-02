/**
 * Lazy-loaded Pit Tools dropdown menu for /commander/tables.
 * Keeps secondary menu items out of /commander/tables First-Load JS bundle.
 */
import { useEffect } from 'react';
import { SatinButton } from '../shared/Satin';

export default function TablesPitToolsMenu({
  onClose,
  containerRef,
  opsToolsRef,
  onOpenAiBalance,
  onOpenBreakSolver,
}) {
  useEffect(() => {
    const onOutsideClick = (e) => {
      if (containerRef?.current && !containerRef.current.contains(e.target)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', onOutsideClick);
    return () => document.removeEventListener('mousedown', onOutsideClick);
  }, [containerRef, onClose]);
  return (
    <div
      role="menu"
      aria-label="Pit Tools"
      style={{
        position: 'absolute',
        right: 0,
        top: 'calc(100% + 6px)',
        minWidth: 220,
        padding: 6,
        borderRadius: 12,
        background: '#0A1829',
        border: '1px solid #445E77',
        boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)',
        zIndex: 60,
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
      }}
    >
      <SatinButton
        variant="ghost"
        role="menuitem"
        onClick={() => { onClose(); opsToolsRef.current?.openQuickJump?.(); }}
        style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
      >
        Quick Jump (Cmd+K)
      </SatinButton>
      <SatinButton
        variant="ghost"
        role="menuitem"
        onClick={() => { onClose(); opsToolsRef.current?.openAuditLog?.(); }}
        style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
      >
        Floor Audit Log
      </SatinButton>
      <SatinButton
        variant="ghost"
        role="menuitem"
        onClick={() => { onClose(); opsToolsRef.current?.printPitSheet?.(); }}
        style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
      >
        Print Pit Sheet
      </SatinButton>
      <SatinButton
        variant="ghost"
        role="menuitem"
        onClick={() => { onClose(); opsToolsRef.current?.openWallboard?.(); }}
        style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
      >
        Pit Boss Wallboard
      </SatinButton>
      <SatinButton
        variant="ghost"
        role="menuitem"
        data-testid="floor-tv-remote-btn"
        onClick={() => { onClose(); opsToolsRef.current?.openTvRemote?.(); }}
        style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
      >
        TV Remote
      </SatinButton>
      <SatinButton
        variant="ghost"
        role="menuitem"
        data-testid="tables-open-ai-balance-menu-btn"
        onClick={() => { onClose(); onOpenAiBalance(); }}
        style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
      >
        AI Table Balance
      </SatinButton>
      <SatinButton
        variant="ghost"
        role="menuitem"
        data-testid="tables-open-break-solver-menu-btn"
        onClick={() => { onClose(); onOpenBreakSolver(); }}
        style={{ width: '100%', justifyContent: 'flex-start', minHeight: 44, padding: '0 12px', fontSize: 13, fontWeight: 600, color: '#F2F7FF' }}
      >
        BB-Fair Table-Break Solver
      </SatinButton>
    </div>
  );
}
