/**
 * Print New Member Card Modal
 * Lazy-loaded via next/dynamic on /commander/cashier.
 *
 * C-P0-1 FIX:
 * - Hydrates member record via GET /api/commander/members/[id] when qr_code is absent
 * - Strictly encodes `member.qr_code || member.member_number` (NEVER `member.id` UUID)
 * - HTML-escapes all fields before writing to print window
 */
import { useState, useEffect } from 'react';
import { Printer, Search, Loader2, Users, AlertTriangle } from 'lucide-react';
import useDebounce from '../../../hooks/useDebounce';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { getMemberCardQrPayload, buildMemberCardHtml } from './cashierUtils';

export default function PrintMemberCardModal({
  venueId,
  venueName = '',
  initialPlayer = null,
  onClose,
  onNotify,
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [selectedMember, setSelectedMember] = useState(initialPlayer);
  const [hydrating, setHydrating] = useState(false);
  const debouncedQuery = useDebounce(searchQuery, 300);

  // Hydrate qr_code & member_number from authoritative member detail endpoint when missing
  useEffect(() => {
    if (!selectedMember?.id || !venueId) return;
    if (String(selectedMember.id).startsWith('wl-')) return;
    if (selectedMember.qr_code) return;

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
          if (full && (full.qr_code || full.member_number)) {
            setSelectedMember(prev => prev && prev.id === selectedMember.id
              ? {
                  ...prev,
                  qr_code: full.qr_code || prev.qr_code || null,
                  member_number: full.member_number || prev.member_number || null,
                  membership_tier: full.membership_tier || prev.membership_tier || null,
                  phone: full.phone || prev.phone || null,
                }
              : prev
            );
          }
        }
      } catch { /* keep existing member fields */ }
      finally {
        if (!cancelled) setHydrating(false);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedMember?.id, selectedMember?.qr_code, venueId]);

  useEffect(() => {
    if (!venueId) return;
    if (debouncedQuery.trim().length < 2) {
      setSearchResults([]);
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
        if (!cancelled) setSearchResults(asArray(json?.data));
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearchLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [debouncedQuery, venueId]);

  const qrPayload = getMemberCardQrPayload(selectedMember);

  const handlePrint = async () => {
    if (!selectedMember) return;
    const html = buildMemberCardHtml(selectedMember, venueName || 'SMARTER.POKER');
    if (!html) {
      if (onNotify) {
        onNotify({ type: 'error', text: 'Member QR Code Unavailable, Refresh Member Profile' });
      }
      return;
    }
    const w = window.open('', '_blank', 'width=500,height=400');
    if (!w) {
      if (onNotify) {
        onNotify({ type: 'error', text: 'Pop-Up Blocked, Allow Pop-Ups To Print' });
      }
      return;
    }
    w.document.write(html);
    w.document.close();
    try {
      await w.document.querySelector('.qr img').decode();
      w.print();
    } catch {
      onNotify?.({ type: 'error', text: 'Could Not Prepare Member Card For Printing' });
    }
  };

  return (
    <div className="fixed inset-0 bg-black/90 z-50 flex flex-col" onClick={onClose}>
      <div className="bg-[#0A1829] w-full h-full overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-[#F2F7FF] flex items-center gap-2">
            <Printer className="w-5 h-5 text-[#00D4FF]" aria-hidden="true" /> Print New Card
          </h3>
          <button type="button" onClick={onClose} aria-label="Close Print Card Modal" className="text-[#BDD0E2] text-2xl leading-none">
            &times;
          </button>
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
                placeholder="Search By Name Or Phone..."
                aria-label="Search For Player"
                autoFocus
                className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl pl-10 pr-4 py-3 text-[#F2F7FF] text-base font-medium outline-none focus:border-[#1981EC] placeholder:text-[#7F97B0]"
              />
              {searchLoading && (
                <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#86DAFF] animate-spin" aria-hidden="true" />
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
                        <span className="text-sm font-bold text-[#86DAFF]">{(name[0] || '?').toUpperCase()}</span>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-bold text-[#F2F7FF] truncate">{name || 'Unknown'}</p>
                        <p className="text-[10px] text-[#BDD0E2]">
                          {m.phone || 'No Phone'}
                          {m.membership_tier && ` • ${m.membership_tier.charAt(0).toUpperCase() + m.membership_tier.slice(1)} Member`}
                        </p>
                      </div>
                      <Printer className="w-4 h-4 text-[#00D4FF] shrink-0" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            )}

            {searchQuery.length >= 2 && searchResults.length === 0 && !searchLoading && (
              <div className="text-center py-6">
                <p className="text-sm text-[#BDD0E2]">No Players Found For &quot;{searchQuery}&quot;</p>
              </div>
            )}

            {searchQuery.length < 2 && (
              <div className="text-center py-6">
                <Printer className="w-8 h-8 text-[#7F97B0] mx-auto mb-2" aria-hidden="true" />
                <p className="text-sm text-[#BDD0E2]">Type A Name Or Phone Number To Find Player</p>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="bg-[#0C55C0]/10 border border-[#1981EC]/30 rounded-xl p-4 mb-4">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-full bg-[#0C55C0]/20 flex items-center justify-center">
                    <Users className="w-6 h-6 text-[#86DAFF]" aria-hidden="true" />
                  </div>
                  <div>
                    <p className="text-base font-bold text-[#F2F7FF]">
                      {selectedMember.player_name || selectedMember.name || `${selectedMember.first_name || ''} ${selectedMember.last_name || ''}`.trim()}
                    </p>
                    <p className="text-xs text-[#BDD0E2]">
                      {selectedMember.phone || 'No Phone'}
                      {selectedMember.membership_tier && ` • ${selectedMember.membership_tier.charAt(0).toUpperCase() + selectedMember.membership_tier.slice(1)}`}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedMember(null)}
                  className="text-xs text-[#BDD0E2] px-2 py-1 rounded-lg active:bg-[#132A42]"
                >
                  Change
                </button>
              </div>

              {hydrating ? (
                <div className="flex items-center gap-2 text-xs text-[#86DAFF]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> Loading Member QR Code...
                </div>
              ) : qrPayload ? (
                <div className="space-y-1 text-xs text-[#BDD0E2]">
                  {selectedMember.member_number && (
                    <p>Member #: <span className="text-[#F2F7FF] font-medium">{selectedMember.member_number}</span></p>
                  )}
                  <p>Card QR Code: <span className="text-[#00D4FF] font-mono font-semibold">{qrPayload}</span></p>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-xs text-[#EF4444] mt-1">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>No Scannable QR Code Or Member Number On File</span>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handlePrint}
              disabled={hydrating || !qrPayload}
              className="w-full py-4 rounded-xl text-base font-bold flex items-center justify-center gap-2 text-white active:opacity-80 disabled:opacity-50"
              style={{ background: 'linear-gradient(135deg, #0C55C0 0%, #1981EC 100%)' }}
            >
              <Printer className="w-5 h-5" aria-hidden="true" /> Print Member Card
            </button>

            <button
              type="button"
              onClick={() => setSelectedMember(null)}
              className="w-full mt-2 py-3 rounded-xl bg-[#132A42] text-[#BDD0E2] text-sm font-medium active:bg-[#1B3753]"
            >
              Search Another Player
            </button>
          </>
        )}
      </div>
    </div>
  );
}
