/**
 * Zero-Install 1920x1080 OBS / vMix Transparent RFID Table Broadcast Overlay
 * /commander/displays/stream-overlay/[tableId] (Phase 3 Wave 2 - Item #14)
 *
 * Headerless 1920x1080 broadcast Browser-Source HUD:
 *  - Transparent background (`rgba(0,0,0,0)`) by default or `?bg=chroma` (`#0000FF`)
 *  - Polls `/api/commander/streaming/[tableId]/overlay-state` using staff session
 *    or read-only HMAC `overlay_key`
 *  - Displays delay-cleared player seats, masked (`??`) vs revealed hole cards,
 *    community board, pot/blinds, embargo shield badge, and Smarter.Poker watermark
 */
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { Radio, ShieldCheck, Lock } from 'lucide-react';
import SEOHead from '../../../../src/components/seo/SEOHead';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { apiData, asArray, asNumber, asObject, readJson } from '../../../../src/lib/commander/apiShape';

function fmtChips(val) {
  return Math.max(0, Math.round(asNumber(val, 0))).toLocaleString('en-US');
}

function formatCardBadge(cardCode) {
  if (!cardCode || cardCode === '??') {
    return { label: '??', isMasked: true, isRedSuit: false };
  }
  const str = String(cardCode).trim();
  const suitChar = str.slice(-1).toLowerCase();
  const rank = str.slice(0, -1).toUpperCase();
  const suitMap = { s: '♠', h: '♥', d: '♦', c: '♣' };
  return {
    label: `${rank}${suitMap[suitChar] || suitChar}`,
    isMasked: false,
    isRedSuit: suitChar === 'h' || suitChar === 'd',
  };
}

export default function TableRfidStreamOverlayPage() {
  const router = useRouter();
  const { tableId, venue_id: venueId, overlay_key: overlayKey, bg } = router.query;

  const [state, setState] = useState(null);
  const [statusError, setStatusError] = useState('');

  const fetchOverlayState = useCallback(async (signal) => {
    if (!tableId) return;
    const qs = new URLSearchParams();
    if (venueId) qs.set('venue_id', String(venueId));
    if (overlayKey) qs.set('overlay_key', String(overlayKey));
    const url = `/api/commander/streaming/${encodeURIComponent(String(tableId))}/overlay-state${qs.toString() ? `?${qs.toString()}` : ''}`;

    try {
      const res = await commanderFetch(url, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!res.ok || !json?.success) {
        setStatusError(json?.error?.message || 'Awaiting Authorized Stream Feed');
        return;
      }
      setState(asObject(apiData(json)));
      setStatusError('');
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setStatusError('Reconnecting To Broadcast Feed...');
      }
    }
  }, [tableId, venueId, overlayKey]);

  useEffect(() => {
    if (!router.isReady || !tableId) return undefined;
    const ctrl = new AbortController();
    fetchOverlayState(ctrl.signal);
    const interval = setInterval(() => fetchOverlayState(ctrl.signal), 3000);
    return () => {
      ctrl.abort();
      clearInterval(interval);
    };
  }, [router.isReady, tableId, fetchOverlayState]);

  const isChroma = String(bg || '').toLowerCase() === 'chroma';
  const tableInfo = asObject(state?.table);
  const handInfo = asObject(state?.hand);
  const clockInfo = asObject(state?.clock);
  const seats = asArray(state?.seats);
  const board = asArray(handInfo?.board);
  const embargoed = state?.hole_cards_embargoed !== false;

  return (
    <>
      <SEOHead
        title="Smarter.Poker RFID Stream Overlay"
        description="1920x1080 Broadcast Browser-Source HUD For OBS Studio And vMix."
        noindex={true}
      />
      <main
        aria-label="RFID Table Broadcast Overlay"
        data-testid="obs-rfid-table-stream-overlay"
        style={{
          width: 1920,
          height: 1080,
          position: 'relative',
          overflow: 'hidden',
          backgroundColor: isChroma ? '#0000FF' : 'transparent',
          color: '#F2F7FF',
          fontFamily: 'Inter, system-ui, sans-serif',
        }}
      >
        {/* Top-Left Broadcast Bug & Delay Embargo Shield */}
        <div
          style={{
            position: 'absolute',
            top: 28,
            left: 36,
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            padding: '10px 18px',
            borderRadius: 14,
            backgroundColor: 'rgba(10, 24, 41, 0.92)',
            border: '1.5px solid #1E3A5F',
          }}
        >
          <Radio size={18} color="#EF4444" />
          <div>
            <div style={{ fontSize: 15, fontWeight: 800, letterSpacing: '0.03em' }}>
              TABLE {tableInfo.table_number ?? tableId} · {String(tableInfo.game_type || 'NLH').toUpperCase()} {tableInfo.stakes || ''}
            </div>
            <div style={{ fontSize: 12, color: '#BDD0E2', display: 'flex', alignItems: 'center', gap: 6 }}>
              {embargoed ? <Lock size={12} color="#EF4444" /> : <ShieldCheck size={12} color="#F2F7FF" />}
              {embargoed
                ? `RFID Delay Embargo Active (${asNumber(state?.delay_minutes, 15)}m Security Shield)`
                : `Delay Cleared (${asNumber(state?.delay_minutes, 15)}m Broadcast Feed)`}
            </div>
          </div>
        </div>

        {/* Top-Right Smarter.Poker Watermark + Optional Tournament Blinds */}
        <div
          style={{
            position: 'absolute',
            top: 28,
            right: 36,
            padding: '10px 20px',
            borderRadius: 14,
            backgroundColor: 'rgba(10, 24, 41, 0.92)',
            border: '1.5px solid #1054AE',
            textAlign: 'right',
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 900, letterSpacing: '0.06em', color: '#F2F7FF' }}>
            SMARTER.POKER LIVE
          </div>
          <div style={{ fontSize: 12, color: '#BDD0E2' }}>
            {clockInfo.small_blind && clockInfo.big_blind
              ? `LVL ${clockInfo.current_level} · ${fmtChips(clockInfo.small_blind)}/${fmtChips(clockInfo.big_blind)}`
              : handInfo.hand_number
                ? `Hand #${handInfo.hand_number}`
                : statusError || 'RFID Broadcast HUD'}
          </div>
        </div>

        {/* Center-Top Community Board & Pot Strip */}
        {(board.length > 0 || asNumber(handInfo.pot_size, 0) > 0) && (
          <div
            style={{
              position: 'absolute',
              top: 28,
              left: '50%',
              transform: 'translateX(-50%)',
              display: 'flex',
              alignItems: 'center',
              gap: 16,
              padding: '10px 22px',
              borderRadius: 16,
              backgroundColor: 'rgba(4, 13, 24, 0.94)',
              border: '2px solid #1054AE',
            }}
          >
            <div style={{ display: 'flex', gap: 8 }}>
              {board.map((c, idx) => {
                const badge = formatCardBadge(c);
                return (
                  <div
                    key={`${c}-${idx}`}
                    style={{
                      minWidth: 44,
                      height: 54,
                      padding: '0 8px',
                      borderRadius: 8,
                      backgroundColor: '#F2F7FF',
                      color: badge.isRedSuit ? '#DC2626' : '#040D18',
                      fontWeight: 900,
                      fontSize: 20,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {badge.label}
                  </div>
                );
              })}
            </div>
            <div style={{ paddingLeft: 8, borderLeft: '1px solid #1E3A5F' }}>
              <div style={{ fontSize: 11, color: '#9FB3C8', fontWeight: 700 }}>TOTAL POT</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: '#F2F7FF' }}>
                {fmtChips(handInfo.pot_size)}
              </div>
            </div>
          </div>
        )}

        {/* Bottom Lower-Third Player Seat Strip */}
        {seats.length > 0 && (
          <div
            style={{
              position: 'absolute',
              left: 36,
              right: 36,
              bottom: 28,
              display: 'grid',
              gridTemplateColumns: `repeat(${Math.min(seats.length, 5)}, minmax(0, 1fr))`,
              gap: 12,
            }}
          >
            {seats.map((seat) => {
              const cards = asArray(seat.hole_cards);
              const folded = seat.status === 'folded';
              return (
                <div
                  key={seat.seat_number}
                  style={{
                    padding: '10px 14px',
                    borderRadius: 14,
                    backgroundColor: 'rgba(10, 24, 41, 0.94)',
                    border: `1.5px solid ${folded ? '#1E3A5F' : '#1054AE'}`,
                    opacity: folded ? 0.55 : 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 800, color: '#F2F7FF', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      S{seat.seat_number} · {seat.player_alias}
                      {seat.is_dealer_button ? ' (D)' : ''}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: '#BDD0E2' }}>
                      Stack {fmtChips(seat.stack_amount)}
                      {asNumber(seat.bet_amount, 0) > 0 ? ` · Bet ${fmtChips(seat.bet_amount)}` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                    {cards.map((c, idx) => {
                      const badge = formatCardBadge(c);
                      return (
                        <div
                          key={`${seat.seat_number}-${idx}`}
                          style={{
                            minWidth: 36,
                            height: 46,
                            padding: '0 6px',
                            borderRadius: 6,
                            backgroundColor: badge.isMasked ? '#132A42' : '#F2F7FF',
                            border: badge.isMasked ? '1px solid #445E77' : 'none',
                            color: badge.isMasked ? '#BDD0E2' : badge.isRedSuit ? '#DC2626' : '#040D18',
                            fontWeight: 900,
                            fontSize: 15,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          {badge.label}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>
    </>
  );
}
