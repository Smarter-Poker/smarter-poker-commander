/**
 * 60fps Transparent OBS / vMix Feature-Table Broadcast GFX Overlay (P3-18)
 * Route: /commander/streaming/[tableId]/obs-gfx?venue_id=<venueId>
 *
 * Security & Integrity Guarantees:
 *  - Standalone zero-chrome 1920x1080 transparent canvas (`background: transparent`)
 *    designed for direct OBS Studio / vMix Browser Source compositing at 60fps.
 *  - Polls EXCLUSIVELY `/api/commander/public/stream-table?table_id=${tableId}&venue_id=${venueId}`,
 *    which reads ONLY delay-released `commander_stream_hand_buffer` rows via
 *    `commander_read_released_stream_hands` (NEVER raw live RFID hands).
 *  - Uses GPU-composited `transform: translate3d(...)` and `will-change: transform, opacity`
 *    transitions with zero layout-thrashing properties.
 */
import { useState, useEffect, useCallback } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import InlineStyle from '../../../../src/components/commander/shared/InlineStyle';
import {
  parseBroadcastCardCode,
  formatBroadcastCurrency,
} from '../../../../src/lib/commander/broadcastStreamStats';
import useVisibilityPolling from '../../../../src/hooks/useVisibilityPolling';

export { parseBroadcastCardCode, formatBroadcastCurrency };

const POLL_INTERVAL_MS = 2500;

function SuitGlyph({ suit, color }) {
  if (suit === 'H') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill={color} aria-hidden="true">
        <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
      </svg>
    );
  }
  if (suit === 'D') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill={color} aria-hidden="true">
        <path d="M12 2L21 12L12 22L3 12L12 2Z" />
      </svg>
    );
  }
  if (suit === 'C') {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill={color} aria-hidden="true">
        <path d="M12 3a4.2 4.2 0 0 0-3.9 5.7A4.3 4.3 0 1 0 9.5 17h1.3l-.9 4h4.2l-.9-4h1.3a4.3 4.3 0 1 0 1.4-8.3A4.2 4.2 0 0 0 12 3z" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill={color} aria-hidden="true">
      <path d="M12 2C7 8 3 11.5 3 15a4.5 4.5 0 0 0 7.7 3.1L9.6 22h4.8l-1.1-3.9A4.5 4.5 0 0 0 21 15c0-3.5-4-7-9-13z" />
    </svg>
  );
}

function CardTile({ code, compact = false }) {
  const parsed = parseBroadcastCardCode(code);
  if (!parsed) return null;
  const fg = parsed.isRed ? '#DC2626' : '#040D18';
  return (
    <div
      style={{
        width: compact ? 38 : 50,
        height: compact ? 52 : 68,
        borderRadius: 7,
        background: '#F2F7FF',
        border: '1.5px solid #445E77',
        boxShadow: '0 4px 12px rgba(4, 13, 24, 0.65)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 2,
        color: fg,
        fontWeight: 900,
        fontSize: compact ? 15 : 19,
        lineHeight: 1,
        transform: 'translate3d(0, 0, 0)',
        willChange: 'transform, opacity',
      }}
    >
      <span>{parsed.rank}</span>
      <SuitGlyph suit={parsed.suit} color={fg} />
    </div>
  );
}

export default function ObsBroadcastGfxScene() {
  const router = useRouter();
  const rawTableId = Array.isArray(router.query.tableId)
    ? router.query.tableId[0]
    : router.query.tableId;
  const rawVenueId = Array.isArray(router.query.venue_id)
    ? router.query.venue_id[0]
    : (router.query.venue_id ?? router.query.venue);

  const tableId = String(rawTableId || '').trim();
  const venueId = String(rawVenueId || '').trim();

  const [feed, setFeed] = useState(null);

  const fetchDelayedStream = useCallback(
    async (signal) => {
      if (!tableId || !venueId) return;
      try {
        const res = await fetch(
          `/api/commander/public/stream-table?table_id=${encodeURIComponent(tableId)}&venue_id=${encodeURIComponent(venueId)}`,
          {
            method: 'GET',
            cache: 'no-store',
            ...(signal ? { signal } : {}),
          }
        );
        if (!res.ok) return;
        const json = await res.json().catch(() => null);
        if (json?.success && json?.data) {
          setFeed(json.data);
        }
      } catch (err) {
        if (err?.name !== 'AbortError') {
          // Silent retry on next 2.5s broadcast tick so OBS overlay never flashes error boxes on air
        }
      }
    },
    [tableId, venueId]
  );

  useEffect(() => {
    if (!tableId || !venueId) return undefined;
    const ctrl = new AbortController();
    fetchDelayedStream(ctrl.signal);
    return () => {
      ctrl.abort();
    };
  }, [tableId, venueId, fetchDelayedStream]);

  useVisibilityPolling(() => {
    fetchDelayedStream();
  }, POLL_INTERVAL_MS, { enabled: Boolean(tableId && venueId) });

  const releasedHands = Array.isArray(feed?.released_rfid_hands) ? feed.released_rfid_hands : [];
  const activeHand = releasedHands[0] || null;
  const holeSeats = Array.isArray(activeHand?.hole_cards)
    ? activeHand.hole_cards
    : (Array.isArray(feed?.table?.seats) ? feed.table.seats : []);
  const boardCards = Array.isArray(activeHand?.board_cards) ? activeHand.board_cards : [];
  const potAmount = Number(activeHand?.pot_amount) || 0;
  const delayMinutes = Number(feed?.stream?.delay_minutes ?? 15);
  const overlayCfg = feed?.stream?.overlay_config || {};
  const showHoleCards = overlayCfg.showHoleCards !== false;
  const showPotSize = overlayCfg.showPotSize !== false;

  return (
    <>
      <Head>
        <title>Commander Broadcast GFX Overlay</title>
        <meta name="robots" content="noindex, nofollow" />
      </Head>

      <InlineStyle
        css={`
          html, body, #__next {
            margin: 0;
            padding: 0;
            background: transparent !important;
            overflow: hidden;
          }
          .obs-gfx-stage {
            width: 1920px;
            height: 1080px;
            position: relative;
            background: transparent;
            font-family: Inter, system-ui, -apple-system, sans-serif;
            color: #F2F7FF;
            overflow: hidden;
            user-select: none;
          }
          .obs-gfx-card {
            transform: translate3d(0, 0, 0);
            will-change: transform, opacity;
            transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease-out;
          }
        `}
      />

      <main className="obs-gfx-stage" aria-label="Broadcast GFX Stage" data-testid="obs-broadcast-gfx-stage">
        {/* Top-Left Broadcast Header Bug */}
        <div
          className="obs-gfx-card"
          style={{
            position: 'absolute',
            top: 36,
            left: 48,
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            padding: '10px 20px',
            borderRadius: 12,
            background: 'rgba(10, 24, 41, 0.92)',
            border: '1.5px solid #1054AE',
            boxShadow: '0 10px 28px rgba(4, 13, 24, 0.7)',
          }}
        >
          <div>
            <div style={{ fontSize: 18, fontWeight: 900, letterSpacing: '0.03em', color: '#FFFFFF' }}>
              {feed?.venue?.name || 'Feature Table Broadcast'}
            </div>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#BDD0E2', marginTop: 2 }}>
              {feed?.table?.stakes ? `${feed.table.stakes} ` : ''}
              {feed?.table?.game_type || 'NLH'}
              {activeHand?.hand_number ? ` · Hand #${activeHand.hand_number}` : ''}
              {` · Delay T-${delayMinutes}m`}
            </div>
          </div>
        </div>

        {/* Center-Top Board Cards & Pot Strip */}
        {(boardCards.length > 0 || (showPotSize && potAmount > 0)) && (
          <div
            className="obs-gfx-card"
            data-testid="obs-gfx-board-pot"
            style={{
              position: 'absolute',
              top: 36,
              left: '50%',
              transform: 'translate3d(-50%, 0, 0)',
              willChange: 'transform, opacity',
              display: 'flex',
              alignItems: 'center',
              gap: 18,
              padding: '12px 24px',
              borderRadius: 14,
              background: 'rgba(4, 13, 24, 0.92)',
              border: '1.5px solid #445E77',
              boxShadow: '0 12px 32px rgba(4, 13, 24, 0.8)',
            }}
          >
            {boardCards.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {boardCards.slice(0, 5).map((card, i) => (
                  <CardTile key={`${card}-${i}`} code={card} />
                ))}
              </div>
            )}
            {showPotSize && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  paddingLeft: boardCards.length > 0 ? 14 : 0,
                  borderLeft: boardCards.length > 0 ? '1px solid #2A4560' : 'none',
                }}
              >
                <span style={{ fontSize: 11, fontWeight: 800, color: '#9FB3C8', letterSpacing: '0.08em' }}>
                  MAIN POT
                </span>
                <span style={{ fontSize: 28, fontWeight: 900, color: '#FFFFFF', lineHeight: 1.1 }}>
                  {formatBroadcastCurrency(potAmount)}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Bottom 60fps Player Lower-Thirds Grid */}
        <div
          data-testid="obs-gfx-lower-thirds"
          style={{
            position: 'absolute',
            left: 48,
            right: 48,
            bottom: 40,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))',
            gap: 14,
          }}
        >
          {holeSeats.slice(0, 9).map((seat, idx) => {
            const cards = showHoleCards && Array.isArray(seat?.cards) ? seat.cards : [];
            const stack = seat?.stack ?? seat?.chips ?? null;
            const pkoBounty = Number(seat?.pko_bounty ?? seat?.bounty_value ?? 0);
            const folded = Boolean(seat?.folded || seat?.status === 'folded');
            return (
              <div
                key={seat?.seat_number ?? idx}
                className="obs-gfx-card"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '10px 14px',
                  borderRadius: 12,
                  background: 'rgba(10, 24, 41, 0.94)',
                  border: `1.5px solid ${folded ? '#2A4560' : '#1054AE'}`,
                  boxShadow: '0 8px 24px rgba(4, 13, 24, 0.75)',
                  opacity: folded ? 0.55 : 1,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 800,
                        padding: '2px 6px',
                        borderRadius: 5,
                        background: '#132A42',
                        color: '#BDD0E2',
                      }}
                    >
                      S{seat?.seat_number || idx + 1}
                    </span>
                    <span
                      style={{
                        fontSize: 15,
                        fontWeight: 800,
                        color: '#FFFFFF',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {seat?.player_name || `Seat ${seat?.seat_number || idx + 1}`}
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 5 }}>
                    {stack != null && Number.isFinite(Number(stack)) && (
                      <span style={{ fontSize: 14, fontWeight: 800, color: '#E2EDF8' }}>
                        {formatBroadcastCurrency(stack)}
                      </span>
                    )}
                    {pkoBounty > 0 && (
                      <span
                        data-testid="obs-gfx-pko-badge"
                        style={{
                          fontSize: 11,
                          fontWeight: 800,
                          padding: '2px 8px',
                          borderRadius: 999,
                          background: '#1054AE',
                          border: '1px solid #F2F7FF',
                          color: '#FFFFFF',
                        }}
                      >
                        PKO {formatBroadcastCurrency(pkoBounty)}
                      </span>
                    )}
                    {seat?.action && (
                      <span style={{ fontSize: 11, fontWeight: 800, color: '#BDD0E2', textTransform: 'uppercase' }}>
                        {String(seat.action)}
                      </span>
                    )}
                  </div>
                </div>

                {cards.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    {cards.slice(0, 4).map((c, ci) => (
                      <CardTile key={`${c}-${ci}`} code={c} compact />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </main>
    </>
  );
}
