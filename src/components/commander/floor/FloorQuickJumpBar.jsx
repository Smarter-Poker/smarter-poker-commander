/**
 * Shared Lightweight Floor Quick Jump Bar (⌘K / Ctrl+K / /)
 *
 * Type a table number (e.g., "12") for instant 1-click links:
 *   Open On Floor Map, Table Assignments, Table Tablet, New Floor Call, Table History
 * Plus room-wide quick actions:
 *   Pit Boss Wallboard, Print Pit Sheet, Floor Audit Log, Open Cash Game,
 *   Dealer Rotation, Must-Move, Floor Map, Tables And Floor.
 *
 * Never hijacks typing inside <input>, <textarea>, <select>, or contentEditable.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import {
  Search,
  Map,
  Layers,
  Tablet,
  Bell,
  History,
  Monitor,
  Printer,
  ShieldCheck,
  Play,
  RefreshCw,
  ArrowRightLeft,
  Table2,
  Sun,
  X,
} from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { isHardwareWedgeBurstActive } from '../../../lib/commander/hardwareWedgeState';

export function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return false;
}

export function parseTableJumpNumber(rawQuery) {
  const cleaned = String(rawQuery || '').trim().toLowerCase();
  if (!cleaned) return null;
  const match = cleaned.match(/^(?:table\s*|t|#)?(\d{1,3})$/);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function buildQuickJumpActions(rawQuery = '', { tables = [] } = {}) {
  const q = String(rawQuery || '').trim();
  const qLower = q.toLowerCase();
  const tableNum = parseTableJumpNumber(q);
  const actions = [];

  if (tableNum !== null) {
    const matched = (Array.isArray(tables) ? tables : []).find(
      (t) => Number(t?.table_number ?? t?.number) === tableNum,
    );
    const idParam = matched?.id ? `tableId=${encodeURIComponent(matched.id)}` : `table=${tableNum}`;
    actions.push(
      {
        id: `table-map-${tableNum}`,
        group: `Table ${tableNum}`,
        label: `Open Table ${tableNum} On Floor Map`,
        subtitle: 'Jump Directly To Spatial Floor Map',
        icon: 'map',
        href: `/commander/floor?${idParam}`,
      },
      {
        id: `table-assign-${tableNum}`,
        group: `Table ${tableNum}`,
        label: `Table ${tableNum} Assignments`,
        subtitle: 'Assign Cash Game, Tournament, Or Release',
        icon: 'layers',
        href: matched?.id ? `/commander/table-assignments?tableId=${encodeURIComponent(matched.id)}` : '/commander/table-assignments',
      },
      {
        id: `table-tablet-${tableNum}`,
        group: `Table ${tableNum}`,
        label: `Table ${tableNum} Tablet`,
        subtitle: 'Open Live Table Tablet View',
        icon: 'tablet',
        href: `/commander/tablet/${tableNum}`,
      },
      {
        id: `table-call-${tableNum}`,
        group: `Table ${tableNum}`,
        label: `New Floor Call For Table ${tableNum}`,
        subtitle: 'Dispatch Floor Call Or Chip Fill',
        icon: 'bell',
        href: `/commander/floor-calls?table=${tableNum}`,
      },
      {
        id: `table-history-${tableNum}`,
        group: `Table ${tableNum}`,
        label: `Table ${tableNum} History`,
        subtitle: 'View Chronological Table Timeline',
        icon: 'history',
        href: matched?.id ? `/commander/table/${encodeURIComponent(matched.id)}?tab=history` : `/commander/tables?table=${tableNum}`,
      },
    );
  }

  const quickActions = [
    {
      id: 'wallboard',
      group: 'Quick Actions',
      label: 'Pit Boss Wallboard',
      subtitle: 'Live Room Overview Display',
      icon: 'monitor',
      href: '/commander/displays/floor-wallboard?preview=1',
      keywords: 'wallboard display tv command pit boss',
    },
    {
      id: 'pit-sheet',
      group: 'Quick Actions',
      label: 'Print Pit Sheet',
      subtitle: 'Offline Paper Backup Snapshot',
      icon: 'printer',
      action: 'print_pit_sheet',
      keywords: 'print pit sheet paper backup offline',
    },
    {
      id: 'floor-audit',
      group: 'Quick Actions',
      label: 'Floor Audit Log',
      subtitle: 'Room-Wide Audit Trail & CSV Export',
      icon: 'shield',
      action: 'open_audit',
      keywords: 'audit log csv trail history staff',
    },
    {
      id: 'open-game',
      group: 'Quick Actions',
      label: 'Open Cash Game',
      subtitle: 'Launch New Cash Table & Call Waitlist',
      icon: 'play',
      href: '/commander/open-game',
      keywords: 'open cash game launch new table waitlist',
    },
    {
      id: 'dealer-rotation',
      group: 'Quick Actions',
      label: 'Dealer Rotation',
      subtitle: 'Manage Push Strings & Dealer Downs',
      icon: 'refresh',
      href: '/commander/dealer-rotation',
      keywords: 'dealer rotation push swap break',
    },
    {
      id: 'must-move',
      group: 'Quick Actions',
      label: 'Must-Move',
      subtitle: 'Feeder Chains & Table-Change Queue',
      icon: 'arrows',
      href: '/commander/must-move',
      keywords: 'must move balance feeder table change queue',
    },
    {
      id: 'floor-map',
      group: 'Quick Actions',
      label: 'Floor Map',
      subtitle: 'Interactive Spatial Floor Canvas',
      icon: 'map',
      href: '/commander/floor',
      keywords: 'floor map layout canvas zones landmarks',
    },
    {
      id: 'tables-floor',
      group: 'Quick Actions',
      label: 'Tables And Floor',
      subtitle: 'Live Oval Table Grid & Seat Controls',
      icon: 'table',
      href: '/commander/tables',
      keywords: 'tables floor seats ovals cash',
    },
    {
      id: 'toggle-theme',
      group: 'Appearance',
      label: 'Toggle Light / Dark Mode',
      subtitle: 'Switch Appearance Immediately (Alt+Shift+T)',
      icon: 'sun',
      action: 'toggle_theme',
      keywords: 'light dark mode theme appearance bright silver',
    },
  ];

  const matchingQuick = !qLower || tableNum !== null
    ? quickActions
    : quickActions.filter(
        (item) =>
          item.label.toLowerCase().includes(qLower)
          || item.subtitle.toLowerCase().includes(qLower)
          || item.keywords.includes(qLower),
      );

  return [...actions, ...matchingQuick];
}

function renderActionIcon(iconKey) {
  const props = { size: 16, className: 'text-current shrink-0', 'aria-hidden': true };
  switch (iconKey) {
    case 'map': return <Map {...props} />;
    case 'layers': return <Layers {...props} />;
    case 'tablet': return <Tablet {...props} />;
    case 'bell': return <Bell {...props} />;
    case 'history': return <History {...props} />;
    case 'monitor': return <Monitor {...props} />;
    case 'printer': return <Printer {...props} />;
    case 'shield': return <ShieldCheck {...props} />;
    case 'play': return <Play {...props} />;
    case 'refresh': return <RefreshCw {...props} />;
    case 'arrows': return <ArrowRightLeft {...props} />;
    case 'sun': return <Sun {...props} />;
    default: return <Table2 {...props} />;
  }
}

export default function FloorQuickJumpBar({
  open: controlledOpen,
  onOpenChange,
  tables = [],
  onPrintPitSheet,
  onOpenAuditLog,
  disableSlashShortcut = false,
}) {
  const router = useRouter();
  const [internalOpen, setInternalOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef(null);

  const isControlled = typeof controlledOpen === 'boolean';
  const isOpen = isControlled ? controlledOpen : internalOpen;

  const setOpen = useCallback((next) => {
    const value = typeof next === 'function' ? next(isOpen) : Boolean(next);
    if (!isControlled) setInternalOpen(value);
    onOpenChange?.(value);
    if (value) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [isControlled, isOpen, onOpenChange]);

  const actions = useMemo(() => buildQuickJumpActions(query, { tables }), [query, tables]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (isOpen) {
      const id = setTimeout(() => inputRef.current?.focus(), 20);
      return () => clearTimeout(id);
    }
    return undefined;
  }, [isOpen]);

  // Global ⌘K / Ctrl+K / / shortcut listener (never hijacks inputs/textareas/selects)
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && isOpen) {
        e.preventDefault();
        setOpen(false);
        return;
      }
      if (isEditableTarget(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && String(e.key || '').toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(!isOpen);
        return;
      }
      if (!disableSlashShortcut && !mod && !e.altKey && e.key === '/' && !isOpen && !isHardwareWedgeBurstActive()) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, setOpen, disableSlashShortcut]);

  const runAction = useCallback((item) => {
    if (!item) return;
    setOpen(false);
    if (item.action === 'print_pit_sheet') {
      if (typeof onPrintPitSheet === 'function') {
        onPrintPitSheet();
      } else {
        router.push('/commander/tables?pitSheet=1').catch(() => {});
      }
      return;
    }
    if (item.action === 'open_audit') {
      if (typeof onOpenAuditLog === 'function') {
        onOpenAuditLog();
      } else {
        router.push('/commander/tables?audit=1').catch(() => {});
      }
      return;
    }
    if (item.action === 'toggle_theme') {
      import('@smarter-poker/commander-shared/lib/commander/themeMode')
        .then((m) => {
          const cur = typeof document !== 'undefined' && document.documentElement.dataset.sdTheme === 'light' ? 'light' : 'dark';
          m.triggerThemeTransition();
          m.writeStoredThemeMode(cur === 'light' ? 'dark' : 'light');
          m.syncCurrentDocumentTheme();
        })
        .catch(() => {});
      return;
    }
    if (item.href) {
      router.push(item.href).catch(() => {});
    }
  }, [setOpen, onPrintPitSheet, onOpenAuditLog, router]);

  if (!isOpen) return null;

  return (
    <SatinDialog
      id="floor-quick-jump"
      open
      onDismiss={() => setOpen(false)}
      label="Quick Floor Jump"
      className="fixed inset-0 z-50 bg-black/75 flex items-start justify-center p-4 pt-16 sm:pt-24"
      sheetClassName="w-full max-w-xl rounded-2xl border border-[#445E77] bg-[#0A1829] overflow-hidden"
    >
        {/* Search Header */}
        <div className="px-4 py-3 border-b border-[#2A4560] bg-[#0D192E] flex items-center gap-2.5">
          <Search size={18} className="text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => Math.min(actions.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && actions[activeIndex]) {
                e.preventDefault();
                runAction(actions[activeIndex]);
              }
            }}
            placeholder="Type A Table Number (E.g. 12) Or Action..."
            aria-label="Quick Floor Jump Input"
            className="flex-1 min-h-11 bg-transparent text-sm text-white placeholder-[#9FB3C8] focus:outline-none"
          />
          <SatinButton
            variant="ghost"
            onClick={() => setOpen(false)}
            aria-label="Close Quick Jump"
            style={{ minWidth: 44, minHeight: 44, padding: 0 }}
          >
            <X size={16} className="text-[#BDD0E2]" aria-hidden="true" />
          </SatinButton>
        </div>

        {/* Results */}
        <div className="max-h-[60vh] overflow-y-auto p-2.5 space-y-1.5">
          {actions.length === 0 ? (
            <p className="py-8 text-center text-xs text-[#9FB3C8]">No Matching Floor Destination Or Action.</p>
          ) : (
            actions.map((item, idx) => {
              const highlighted = idx === activeIndex;
              return (
                <SatinButton
                  key={item.id}
                  variant={highlighted ? 'primary' : 'secondary'}
                  onClick={() => runAction(item)}
                  style={{
                    width: '100%',
                    minHeight: 48,
                    padding: '8px 12px',
                    justifyContent: 'space-between',
                    textAlign: 'left',
                    gap: 10,
                  }}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {renderActionIcon(item.icon)}
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-white truncate">{item.label}</p>
                      <p className="text-[11px] text-[#BDD0E2] truncate">{item.subtitle}</p>
                    </div>
                  </div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#F2F7FF] shrink-0">
                    {item.group}
                  </span>
                </SatinButton>
              );
            })
          )}
        </div>
    </SatinDialog>
  );
}
