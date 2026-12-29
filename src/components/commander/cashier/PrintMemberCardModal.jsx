/**
 * Print / Reprint Member Card Modal
 * Lazy-loaded via next/dynamic on /commander/cashier.
 *
 * Features:
 * - Hydrates member record via GET /api/commander/members/[id] when qr_code is absent
 * - Strictly encodes `member.qr_code || member.member_number` (NEVER `member.id` UUID)
 * - Redesigned centered-QR preview & printout (large QR in the middle)
 * - "Set Once" persistent format & printer setup (80mm Thermal / CR80 Card / Star TSP100III)
 * - Zero tiny popups: dispatches through `autoPrintMemberCard` (direct Star TSP100III -> hidden iframe)
 */
import { useState, useEffect, useMemo, useRef } from 'react';
import { Printer, Search, Loader2, Users, AlertTriangle, CheckCircle2, Smartphone, ScanLine } from 'lucide-react';
import useDebounce from '../../../hooks/useDebounce';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { hasRole, PRINT_QUEUE_ROLES, MANAGER_ROLES } from '../../../lib/commander/roleGuard';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { qrImageUrl } from '../../../lib/commander/qrSymbol';
import { resolveEffectiveCardTheme, hydrateMemberCardPrefsFromSettings } from '../../../lib/commander/memberCardPrint';
import { invalidateMemberScanCache } from '../../../lib/commander/scanCache';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import {
  getMemberCardQrPayload,
  autoPrintMemberCard,
  getMemberCardPrintPrefs,
  setMemberCardPrintPrefs,
  getCardCr80PhotoPref,
  setCardCr80PhotoPref,
  resolvePrintableCardPhotoUrl,
} from './cashierUtils';
import { SatinDialog } from '../shared/Satin';
import dlg from './CashierDialogs.module.css';

function splitClubLines(venueName) {
  const words = String(venueName || 'Club Commander').trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return words.length ? words : ['CLUB'];
  if (words.length <= 3) return words;
  return [words[0], words.slice(1, -1).join(' '), words[words.length - 1]];
}

export default function PrintMemberCardModal({
  venueId,
  venueName = '',
  showClubFeatures = true,
  staffRole = null,
  initialPlayer = null,
  onClose,
  onNotify,
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchError, setSearchError] = useState(false);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [searchLoading, setSearchLoading] = useState(false);
  const [selectedMember, setSelectedMember] = useState(initialPlayer);
  const [hydrating, setHydrating] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [printPrefs, setPrintPrefs] = useState(() => getMemberCardPrintPrefs());
  const [includeCr80Photo, setIncludeCr80Photo] = useState(() => getCardCr80PhotoPref());
  const [printerConnected, setPrinterConnected] = useState(false);
  const [printerName, setPrinterName] = useState('');
  const [verifyScanOpen, setVerifyScanOpen] = useState(false);
  const [verifyScanInput, setVerifyScanInput] = useState('');
  const [verifyScanStatus, setVerifyScanStatus] = useState(null); // null | 'ok' | 'mismatch'
  const [copyingPass, setCopyingPass] = useState(false);
  const [reissuingCard, setReissuingCard] = useState(false);

  const handleRevokeAndReissueCard = async () => {
    if (!selectedMember?.id || String(selectedMember.id).startsWith('wl-') || reissuingCard) return;
    setReissuingCard(true);
    try {
      const oldQr = selectedMember.qr_code || '';
      const res = await commanderFetch(`/api/commander/members/${encodeURIComponent(selectedMember.id)}/rotate-qr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'lost_card_reissue' }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        onNotify?.({ type: 'error', text: apiError(json, 'Could Not Revoke And Reissue Card') });
        return;
      }
      const d = apiData(json);
      const updatedMember = d.member || { ...selectedMember, qr_code: d.new_qr || null, card_version: d.card_version ?? ((selectedMember.card_version || 1) + 1) };
      if (oldQr) invalidateMemberScanCache(venueId, oldQr);
      invalidateMemberScanCache(venueId, updatedMember.qr_code);
      // The details loaded earlier carry the revoked code; left in place they were put back on the card.
      hydratedMembersRef.current.delete(updatedMember.id);
      setSelectedMember(updatedMember);
      broadcastChange('members');
      onNotify?.({ type: 'success', text: 'Old Card Revoked Instantly - Ready To Print New Card' });
    } catch {
      onNotify?.({ type: 'error', text: 'Network Error Revoking Card' });
    } finally {
      setReissuingCard(false);
    }
  };
  const hydratedMembersRef = useRef(new Map());
  const debouncedQuery = useDebounce(searchQuery, 300);

  const canQueuePrintStation = useMemo(() => {
    try {
      const staffObj = staffRole ? { role: staffRole } : getStaffData();
      return hasRole(staffObj, PRINT_QUEUE_ROLES);
    } catch {
      return false;
    }
  }, [staffRole]);

  const canSaveVenueCardSettings = useMemo(() => {
    try {
      const staffObj = staffRole ? { role: staffRole } : getStaffData();
      return hasRole(staffObj, MANAGER_ROLES);
    } catch {
      return false;
    }
  }, [staffRole]);

  // Check once-paired direct thermal printer & hydrate venue's saved card sticker theme on mount
  useEffect(() => {
    let active = true;
    commanderFetch('/api/commander/settings')
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .then((json) => {
        const d = json?.data;
        if (active && d) {
          setPrintPrefs(hydrateMemberCardPrefsFromSettings(d));
        }
      })
      .catch(() => {});
    import('../../../lib/commander/escposPrinter')
      .then((mod) => {
        if (!active) return;
        const info = mod.getConnectedPrinterInfo();
        if (info?.connected) {
          setPrinterConnected(true);
          setPrinterName(info.name || 'Thermal Printer');
        } else {
          mod.tryReconnectThermalPrinter().then((res) => {
            if (active && res?.connected) {
              setPrinterConnected(true);
              setPrinterName(res.printer?.name || 'Thermal Printer');
            }
          }).catch(() => {});
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  // Hydrate qr_code, member_number, and effective_photo_url / linked_profile from authoritative member detail endpoint.
  useEffect(() => {
    if (!selectedMember?.id || !venueId) return;
    if (String(selectedMember.id).startsWith('wl-')) return;
    const needsQr = !selectedMember.qr_code;
    const needsPhoto = selectedMember.effective_photo_url === undefined;
    const needsEarned = selectedMember.earned_tier_label === undefined;
    if (!needsQr && !needsPhoto && !needsEarned) return;

    const cached = hydratedMembersRef.current.get(selectedMember.id);
    if (cached && (!needsQr || cached.qr_code) && (!needsEarned || cached.earned_tier_label !== undefined)) {
      setSelectedMember((prev) => (prev && prev.id === selectedMember.id
        ? {
            ...prev,
            ...cached,
          }
        : prev));
      return;
    }

    let cancelled = false;
    (async () => {
      setHydrating(true);
      try {
        const res = await commanderFetch(
          `/api/commander/members/${encodeURIComponent(selectedMember.id)}?venue_id=${venueId}`,
          {}
        );
        if (!res.ok) return;
        const json = await readJson(res);
        if (!cancelled && json?.success) {
          const payload = apiData(json);
          const full = payload.member || payload;
          if (full) {
            const hydratedPatch = {
              qr_code: full.qr_code || selectedMember.qr_code || null,
              member_number: full.member_number || selectedMember.member_number || null,
              membership_tier: full.membership_tier || selectedMember.membership_tier || null,
              earned_tier_label: full.earned_tier_label || payload.earned_rewards?.tier_label || null,
              phone: full.phone || selectedMember.phone || null,
              photo_url: full.photo_url ?? selectedMember.photo_url ?? null,
              effective_photo_url: full.effective_photo_url ?? null,
              ...(payload.linked_profile ? { linked_profile: payload.linked_profile } : {}),
              created_at: full.created_at || selectedMember.created_at || null,
            };
            hydratedMembersRef.current.set(selectedMember.id, hydratedPatch);
            setSelectedMember((prev) => (prev && prev.id === selectedMember.id
              ? {
                  ...prev,
                  ...hydratedPatch,
                }
              : prev));
          }
        }
      } catch { /* keep existing member fields */ }
      finally {
        if (!cancelled) setHydrating(false);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedMember?.id, selectedMember?.qr_code, selectedMember?.effective_photo_url, selectedMember?.earned_tier_label, venueId]);

  useEffect(() => {
    if (!venueId) return;
    if (debouncedQuery.trim().length < 2) {
      setSearchResults([]);
      setSearchError(false);
      return;
    }
    let cancelled = false;
    (async () => {
      setSearchLoading(true);
      try {
        const res = await commanderFetch(
          `/api/commander/members/search?q=${encodeURIComponent(debouncedQuery.trim())}&venue_id=${venueId}&limit=15`,
          {}
        );
        const json = await readJson(res);
        if (cancelled) return;
        // A refused or failed search is an error with a retry, never "No Players Found".
        if (apiFailed(res, json)) {
          setSearchResults([]);
          setSearchError(true);
          return;
        }
        setSearchResults(asArray(json?.data));
        setSearchError(false);
      } catch {
        if (!cancelled) { setSearchResults([]); setSearchError(true); }
      } finally {
        if (!cancelled) setSearchLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [debouncedQuery, venueId, searchAttempt]);

  const qrPayload = getMemberCardQrPayload(selectedMember);
  const resolvedPreviewTheme = useMemo(
    () => resolveEffectiveCardTheme(selectedMember, printPrefs.theme),
    [selectedMember, printPrefs.theme]
  );
  const previewQrUrl = useMemo(() => {
    if (!qrPayload) return '';
    try { return qrImageUrl(qrPayload, { quietZone: resolvedPreviewTheme === 'dark' ? 2 : 1 }); } catch { return ''; }
  }, [qrPayload, resolvedPreviewTheme]);

  const updateFormat = (format) => {
    const next = setMemberCardPrintPrefs({ format });
    setPrintPrefs(next);
  };

  const updateTheme = (theme) => {
    const next = setMemberCardPrintPrefs({ theme });
    setPrintPrefs(next);
    if (canSaveVenueCardSettings) {
      commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ member_card_theme: theme }),
      })
        .then((res) => {
          if (!res.ok) {
            onNotify?.({ type: 'warning', text: 'Card Theme Saved Locally Only' });
          }
        })
        .catch(() => {});
    }
  };

  const updateCopies = (copies) => {
    const next = setMemberCardPrintPrefs({ copies });
    setPrintPrefs(next);
    if (canSaveVenueCardSettings && (copies === 1 || copies === 2)) {
      commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ member_card_default_copies: copies }),
      })
        .then((res) => {
          if (!res.ok) {
            onNotify?.({ type: 'warning', text: 'Default Copies Saved Locally Only' });
          }
        })
        .catch(() => {});
    }
  };

  const toggleCr80Photo = () => {
    const next = setCardCr80PhotoPref(!includeCr80Photo);
    setIncludeCr80Photo(next);
  };

  const portraitPreviewUrl = useMemo(() => {
    if (!selectedMember || printPrefs.format !== 'cr80' || !includeCr80Photo) return null;
    return resolvePrintableCardPhotoUrl(selectedMember);
  }, [selectedMember, printPrefs.format, includeCr80Photo]);

  const handleCopyDigitalPass = async () => {
    if (!selectedMember?.id || copyingPass) return;
    setCopyingPass(true);
    try {
      const res = await commanderFetch(`/api/commander/members/wallet-pass?memberId=${encodeURIComponent(selectedMember.id)}`);
      const json = await readJson(res);
      const url = json?.data?.pass_url;
      if (!res.ok || !url) {
        onNotify?.({ type: 'error', text: apiError(json, 'Could Not Generate Digital Member Pass') });
        return;
      }
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      }
      onNotify?.({ type: 'success', text: 'Digital Member Pass Link Copied - Send To Player Phone' });
    } catch {
      onNotify?.({ type: 'error', text: 'Could Not Copy Digital Member Pass' });
    } finally {
      setCopyingPass(false);
    }
  };

  const handleVerifyStickerScan = (e) => {
    e.preventDefault();
    const raw = verifyScanInput.trim();
    if (!raw || !qrPayload) return;
    const normalized = raw.replace(/^.*\/check-in\//i, '').trim().toLowerCase();
    const expectedQr = String(qrPayload).trim().toLowerCase();
    const expectedNum = String(selectedMember?.member_number || '').trim().toLowerCase();
    if (normalized === expectedQr || (expectedNum && normalized === expectedNum)) {
      setVerifyScanStatus('ok');
      onNotify?.({ type: 'success', text: 'Card Scan Verified - Crisp & Ready For Desk, Tables & Tournaments' });
    } else {
      setVerifyScanStatus('mismatch');
      onNotify?.({ type: 'error', text: 'Scanned Code Does Not Match This Member - Reprint Sticker' });
    }
    setVerifyScanInput('');
  };
  const handleConnectThermal = async () => {
    try {
      const mod = await import('../../../lib/commander/escposPrinter');
      const conn = await mod.connectThermalPrinter();
      if (conn?.connected) {
        setPrinterConnected(true);
        setPrinterName(conn.printer?.name || 'Star TSP100III');
        onNotify?.({ type: 'success', text: `${conn.printer?.name || 'Thermal Printer'} Saved For Auto-Print` });
      } else if (conn?.error) {
        onNotify?.({ type: 'warning', text: conn.error });
      }
    } catch {
      onNotify?.({ type: 'error', text: 'Could Not Connect Thermal Printer' });
    }
  };

  const handlePrint = async () => {
    if (!selectedMember || printing) return;
    if (!qrPayload) {
      onNotify?.({ type: 'error', text: 'Member QR Code Unavailable, Refresh Member Profile' });
      return;
    }
    setPrinting(true);
    try {
      const earnedBadge = String(selectedMember.earned_tier_label || '').trim().replace(/_/g, ' ');
      const res = await autoPrintMemberCard(selectedMember, {
        venueName: venueName || 'Smarter.Poker',
        format: printPrefs.format,
        mode: printPrefs.mode,
        theme: printPrefs.theme,
        density: printPrefs.density,
        copies: printPrefs.copies,
        includePhoto: includeCr80Photo,
        // The shared dispatcher forwards this badge to HTML, thermal, native
        // Brother and queued cards, keeping each output aligned with the preview.
        ...(!showClubFeatures ? { badgeLabel: earnedBadge || 'PLAYER', earnedTierLabel: earnedBadge } : {}),
        queueFn: canQueuePrintStation && venueId ? async (receipt) => {
          const qRes = await commanderFetch('/api/commander/print-jobs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              venue_id: venueId,
              job_type: 'custom',
              title: `Member Card - ${receipt.member_name}`,
              source: 'cashier',
              receipts: [receipt],
            }),
          });
          const qJson = await readJson(qRes);
          return Boolean(qRes.ok && qJson?.success);
        } : undefined,
      });
      if (res?.printed) {
        setVerifyScanOpen(true);
        setVerifyScanStatus(null);
        if (selectedMember?.id && !String(selectedMember.id).startsWith('wl-')) {
          commanderFetch(`/api/commander/members/${encodeURIComponent(selectedMember.id)}/card-actions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'record_print',
              copies: printPrefs.copies || 1,
              theme: res.theme || printPrefs.theme,
              format: printPrefs.format,
              method: res.method || '',
            }),
          })
            .then((auditRes) => {
              if (!auditRes.ok) {
                console.warn('[PrintMemberCardModal] card print audit log returned status', auditRes.status);
              }
            })
            .catch(() => {});
        }
        const printedCopies = printPrefs.copies || 1;
        onNotify?.({
          type: 'success',
          text: res.method === 'direct' || res.method === 'brother-ql-raster'
            ? `Member Card Auto-Printed (${printedCopies} ${printedCopies === 1 ? 'Copy' : 'Copies'})`
            : res.method === 'print_station'
              ? 'Member Card Sent To Print Station'
              : 'Member Card Sent To Printer',
        });
      } else {
        onNotify?.({ type: 'error', text: res?.error || 'Could Not Prepare Member Card For Printing' });
      }
    } catch {
      onNotify?.({ type: 'error', text: 'Could Not Prepare Member Card For Printing' });
    } finally {
      setPrinting(false);
    }
  };

  const displayName = selectedMember
    ? (selectedMember.member_name || selectedMember.player_name || selectedMember.display_name || selectedMember.name || `${selectedMember.first_name || ''} ${selectedMember.last_name || ''}`.trim() || 'Member')
    : '';

  return (
    <SatinDialog
      id="cashier-print-member-card"
      onDismiss={onClose}
      disableEscape
      label="Reprint Or Print Member Card"
      className={`fixed inset-0 ${dlg.scrim} ${dlg.scrimCover}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetMedium}`}
    >
      <div className="p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-[#F2F7FF] flex items-center gap-2">
            <Printer className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" /> Reprint / Print Member Card
          </h3>
          <button type="button" onClick={onClose} aria-label="Close Print Card Modal" className="text-[#BDD0E2] text-2xl leading-none">
            &times;
          </button>
        </div>

        {/* Set-Once Print Format, Sticker Theme & Direct Auto-Print Bar */}
        <div className="bg-[#040D18] border border-[#445E77] rounded-xl p-3 mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-[#9FB3C8] uppercase tracking-wider mr-1">Sticker Style:</span>
            <button
              type="button"
              onClick={() => updateTheme('light')}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                printPrefs.theme === 'light'
                  ? 'bg-[#0C55C0] text-white'
                  : 'bg-[#132A42] text-[#BDD0E2]'
              }`}
            >
              White
            </button>
            <button
              type="button"
              onClick={() => updateTheme('dark')}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                printPrefs.theme === 'dark'
                  ? 'bg-[#0C55C0] text-white'
                  : 'bg-[#132A42] text-[#BDD0E2]'
              }`}
            >
              Black
            </button>
            <button
              type="button"
              onClick={() => updateTheme('by_tier')}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                printPrefs.theme === 'by_tier'
                  ? 'bg-[#0C55C0] text-white'
                  : 'bg-[#132A42] text-[#BDD0E2]'
              }`}
            >
              By Tier
            </button>
            <span className="text-[11px] font-semibold text-[#9FB3C8] uppercase tracking-wider ml-2 mr-1">Copies:</span>
            <button
              type="button"
              onClick={() => updateCopies(1)}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                Number(printPrefs.copies) !== 2
                  ? 'bg-[#0C55C0] text-white'
                  : 'bg-[#132A42] text-[#BDD0E2]'
              }`}
            >
              1x
            </button>
            <button
              type="button"
              onClick={() => updateCopies(2)}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                Number(printPrefs.copies) === 2
                  ? 'bg-[#0C55C0] text-white'
                  : 'bg-[#132A42] text-[#BDD0E2]'
              }`}
            >
              2x
            </button>
            <span className="text-[11px] font-semibold text-[#9FB3C8] uppercase tracking-wider ml-2 mr-1">Size:</span>
            <button
              type="button"
              onClick={() => updateFormat('80mm')}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                printPrefs.format === '80mm'
                  ? 'bg-[#0C55C0] text-white'
                  : 'bg-[#132A42] text-[#BDD0E2]'
              }`}
            >
              62x48mm Sticker
            </button>
            <button
              type="button"
              onClick={() => updateFormat('cr80')}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                printPrefs.format === 'cr80'
                  ? 'bg-[#0C55C0] text-white'
                  : 'bg-[#132A42] text-[#BDD0E2]'
              }`}
            >
              CR80 Card
            </button>
            <button
              type="button"
              onClick={toggleCr80Photo}
              aria-pressed={includeCr80Photo}
              data-testid="cr80-photo-toggle"
              title="Include Member Photo When Printing CR80 Card"
              className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                includeCr80Photo
                  ? 'bg-[#0C55C0] text-white'
                  : 'bg-[#132A42] text-[#BDD0E2]'
              } ${printPrefs.format === '80mm' ? 'opacity-60' : ''}`}
            >
              Include Member Photo
            </button>
          </div>
          {printPrefs.format === '80mm' && (
            <p className="w-full text-[11px] text-[#9FB3C8]">
              Member Photo Prints On CR80 Plastic Cards Only.
            </p>
          )}
          {printerConnected ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#F2F7FF]">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#1054AE]" aria-hidden="true" />
              Auto-Print Ready ({printerName})
            </span>
          ) : (
            <button
              type="button"
              onClick={handleConnectThermal}
              className="px-3 py-1 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-[#F2F7FF] text-xs font-semibold border border-[#445E77]"
            >
              Pair Star TSP100III Once
            </button>
          )}
        </div>

        {!selectedMember ? (
          <>
            <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">
              Search For Player
            </p>
            <div className="relative mb-3">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search By Name, Phone, Or Card QR..."
                aria-label="Search For Player"
                autoFocus
                className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl pl-10 pr-4 py-3 text-[#F2F7FF] text-base font-medium outline-none focus:border-[#1054AE] placeholder:text-[#7F97B0]"
              />
              {searchLoading && (
                <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#F2F7FF] animate-spin" aria-hidden="true" />
              )}
            </div>

            {searchResults.length > 0 && (
              <div className="space-y-2">
                {searchResults.map(m => {
                  const name = m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim();
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setSelectedMember(m)}
                      className="w-full bg-[#132A42]/50 border border-[#5A7590] rounded-xl p-3 flex items-center gap-3 text-left active:bg-[#1B3753]"
                    >
                      <div className="w-10 h-10 rounded-full bg-[#0C55C0]/20 flex items-center justify-center shrink-0">
                        <span className="text-sm font-bold text-[#F2F7FF]">{(name[0] || '?').toUpperCase()}</span>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-bold text-[#F2F7FF] truncate">{name || 'Unknown'}</p>
                        <p className="text-[10px] text-[#BDD0E2]">
                          {m.phone || 'No Phone'}
                          {showClubFeatures && m.membership_tier && ` • ${m.membership_tier.charAt(0).toUpperCase() + m.membership_tier.slice(1)} Member`}
                        </p>
                      </div>
                      <Printer className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            )}

            {searchError && searchQuery.length >= 2 && !searchLoading && (
              <div role="alert" data-testid="print-card-search-error" className="text-center py-6">
                <p className="text-sm font-semibold text-[#EF4444] mb-3">Could Not Search Players</p>
                <button
                  type="button"
                  onClick={() => setSearchAttempt((n) => n + 1)}
                  className="min-h-[44px] px-4 rounded-lg bg-[#0C55C0] text-white text-xs font-bold"
                >
                  Retry
                </button>
              </div>
            )}

            {!searchError && searchQuery.length >= 2 && searchResults.length === 0 && !searchLoading && (
              <div className="text-center py-6">
                <p className="text-sm text-[#BDD0E2]">No Players Found For &quot;{searchQuery}&quot;</p>
              </div>
            )}

            {searchQuery.length < 2 && (
              <div className="text-center py-6">
                <Printer className="w-8 h-8 text-[#7F97B0] mx-auto mb-2" aria-hidden="true" />
                <p className="text-sm text-[#BDD0E2]">Type A Name, Phone, Or Scan Card To Find Player</p>
              </div>
            )}
          </>
        ) : (() => {
          const effectiveTheme = resolveEffectiveCardTheme(selectedMember, printPrefs.theme);
          const isDarkSticker = effectiveTheme === 'dark';
          const stickerBg = isDarkSticker ? '#000000' : '#FFFFFF';
          const stickerFg = isDarkSticker ? '#FFFFFF' : '#000000';
          const clubLines = splitClubLines(venueName || 'Club Commander');
          const baseTier = showClubFeatures ? String(selectedMember.membership_tier || 'Member').replace(/_/g, ' ').toUpperCase() : 'PLAYER';
          const earnedLabel = String(selectedMember.earned_tier_label || '').trim();
          const earnedUpper = (showClubFeatures ? earnedLabel : earnedLabel.replace(/_/g, ' ')).toUpperCase();
          const tierText = earnedUpper
            ? (showClubFeatures && selectedMember.membership_tier && String(selectedMember.membership_tier).toLowerCase() !== 'standard' && baseTier !== earnedUpper
              ? `${baseTier} · ${earnedUpper}`
              : earnedUpper)
            : baseTier;
          return (
          <>
            <div className="mb-4 flex flex-col items-center max-w-sm mx-auto">
              {hydrating ? (
                <div className="my-8 flex items-center gap-2 text-xs text-[#F2F7FF]">
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Loading Member QR Code...
                </div>
              ) : previewQrUrl ? (
                <div
                  data-testid="cashier-wysiwyg-sticker"
                  data-card-theme={effectiveTheme}
                  className={`w-full ${printPrefs.format === 'cr80' ? 'aspect-[86/54]' : 'aspect-[62/48]'} rounded-xl overflow-hidden shadow-2xl border-2 border-[#445E77] px-3 py-3 flex flex-col justify-between text-center`}
                  style={{ background: stickerBg, color: stickerFg, fontFamily: 'Arial, Helvetica, sans-serif' }}
                >
                  <div
                    className="w-full text-[22px] font-black uppercase leading-none tracking-tight truncate pb-1.5"
                    style={{ borderBottom: `2px solid ${stickerFg}` }}
                  >
                    {displayName}
                  </div>
                  <div className="flex-1 min-h-0 w-full grid grid-cols-[1fr_auto_1fr] items-center justify-items-center gap-2 py-1.5">
                    <div className="w-full flex flex-col items-center justify-center text-center">
                      {portraitPreviewUrl ? (
                        <img
                          src={portraitPreviewUrl}
                          alt=""
                          className="w-[68px] h-[86px] object-cover rounded border border-[#445E77] bg-white shrink-0"
                        />
                      ) : clubLines.map((word, idx) => (
                        <div key={`${word}-${idx}`} className="text-[16px] font-black uppercase leading-tight tracking-tight">
                          {word}
                        </div>
                      ))}
                    </div>
                    <div
                      className="w-[122px] h-[122px] bg-white flex items-center justify-center shrink-0"
                      style={isDarkSticker ? { padding: '4px', borderRadius: '6px' } : undefined}
                    >
                      <img
                        src={previewQrUrl}
                        alt="Member QR Code"
                        className="w-full h-full block"
                        style={{ imageRendering: 'pixelated' }}
                      />
                    </div>
                    <div className="w-full flex flex-col items-center justify-center gap-1">
                      {portraitPreviewUrl && (
                        <div className="w-full flex flex-col items-center justify-center text-center">
                          {clubLines.map((word, idx) => (
                            <div key={`r-${word}-${idx}`} className="text-[10px] font-black uppercase leading-tight">
                              {word}
                            </div>
                          ))}
                        </div>
                      )}
                      <div
                        className="w-full text-[11px] font-black uppercase tracking-wide py-1.5 px-1 rounded text-center truncate"
                        style={{ border: `2px solid ${stickerFg}`, color: stickerFg }}
                      >
                        {tierText}
                      </div>
                    </div>
                  </div>
                  <div
                    className="w-full text-[17px] font-mono font-black leading-none tracking-wider truncate pt-1.5"
                    style={{ borderTop: `2px solid ${stickerFg}` }}
                  >
                    {selectedMember.member_number || qrPayload}
                  </div>
                </div>
              ) : (
                <div className="my-5 flex items-center gap-2 text-xs text-[#EF4444]">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>No Scannable QR Code Or Member Number On File</span>
                </div>
              )}

              {verifyScanOpen && qrPayload && (
                <form onSubmit={handleVerifyStickerScan} className="mt-3 w-full bg-[#040D18] border border-[#445E77] rounded-xl p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1.5">
                      <ScanLine className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                      Scan Fresh Sticker To Verify
                    </span>
                    {verifyScanStatus === 'ok' && (
                      <span className="text-xs font-bold text-[#F2F7FF] flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> Verified Crisp
                      </span>
                    )}
                    {verifyScanStatus === 'mismatch' && (
                      <span className="text-xs font-bold text-[#EF4444]">Mismatch - Reprint</span>
                    )}
                  </div>
                  <input
                    type="text"
                    value={verifyScanInput}
                    onChange={(e) => setVerifyScanInput(e.target.value)}
                    placeholder="Wave Printed Sticker Under Scanner..."
                    aria-label="Scan Printed Sticker To Verify"
                    autoFocus
                    className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-xs text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                  />
                </form>
              )}

              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => { setSelectedMember(null); setVerifyScanOpen(false); setVerifyScanStatus(null); }}
                  className="text-xs text-[#BDD0E2] px-3 py-1 rounded-lg active:bg-[#132A42]"
                >
                  Change Player
                </button>
                {selectedMember?.id && !String(selectedMember.id).startsWith('wl-') && (
                  <>
                    <button
                      type="button"
                      onClick={handleCopyDigitalPass}
                      disabled={copyingPass}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#F2F7FF] bg-[#132A42] border border-[#445E77] px-3 py-1 rounded-lg"
                    >
                      <Smartphone className="w-3.5 h-3.5" aria-hidden="true" />
                      {copyingPass ? 'Copying...' : 'Copy Digital Pass'}
                    </button>
                    <button
                      type="button"
                      onClick={handleRevokeAndReissueCard}
                      disabled={reissuingCard}
                      data-testid="revoke-reissue-lost-card-btn"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#F2F7FF] bg-[#EF4444]/15 border border-[#EF4444]/40 px-3 py-1 rounded-lg"
                    >
                      {reissuingCard ? 'Revoking...' : 'Revoke Lost & Reissue'}
                    </button>
                  </>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={handlePrint}
              disabled={hydrating || printing || !qrPayload}
              className="w-full py-4 rounded-xl text-base font-bold flex items-center justify-center gap-2 text-white active:opacity-80 disabled:opacity-50"
              style={{ background: 'var(--sd-cobalt, #1054AE)' }}
            >
              {printing ? (
                <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
              ) : (
                <Printer className="w-5 h-5" aria-hidden="true" />
              )}
              {printing ? 'Printing Card...' : `Print Member Card${Number(printPrefs.copies) === 2 ? ' (2 Copies)' : ''}`}
            </button>

            <button
              type="button"
              onClick={() => { setSelectedMember(null); setVerifyScanOpen(false); setVerifyScanStatus(null); }}
              className="w-full mt-2 py-3 rounded-xl bg-[#132A42] text-[#BDD0E2] text-sm font-medium active:bg-[#1B3753]"
            >
              Search Another Player
            </button>
          </>
          );
        })()}
      </div>
    </SatinDialog>
  );
}
