/**
 * T - 15m Delay-Locked Commentator Booth Console (P3-18)
 * Route: /commander/streaming/[tableId]/commentator?venue_id=<venueId>
 *
 * Security & Broadcast Anti-Cheating Law:
 *  - Locked strictly to the delay-enforced `/api/commander/public/stream-table` cursor
 *    (`T - delay_minutes`). NEVER queries or subscribes to un-delayed live RFID tables,
 *    eliminating insider/booth real-time hole-card leakage (Postle-class vulnerability).
 *  - Computes player VPIP, hands played, and stack deltas strictly from delay-released
 *    hands in `released_rfid_hands`.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { ShieldCheck, Lock, Clock, RefreshCw, Activity } from 'lucide-react';
import { SatinButton } from '../../../../src/components/commander/shared/Satin';
import { computeCommentatorBoothStats } from '../../../../src/lib/commander/broadcastStreamStats';
import useVisibilityPolling from '../../../../src/hooks/useVisibilityPolling';

export { computeCommentatorBoothStats };

export default function DelayLockedCommentatorBooth() {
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
  const [selectedHandNumber, setSelectedHandNumber] = useState(null);
  const [errorText, setErrorText] = useState('');
  const [loading, setLoading] = useState(true);

  const loadBoothFeed = useCallback(
    async (signal) => {
      if (!tableId || !venueId) {
        setLoading(false);
        return;
      }
      try {
        const res = await fetch(
          `/api/commander/public/stream-table?table_id=${encodeURIComponent(tableId)}&venue_id=${encodeURIComponent(venueId)}`,
          {
            method: 'GET',
            cache: 'no-store',
            ...(signal ? { signal } : {}),
          }
        );
        const json = await res.json().catch(() => null);
        if (signal?.aborted) return;
        if (!res.ok || !json?.success) {
          setErrorText(json?.error?.message || 'Broadcast Buffer Unavailable');
          return;
        }
        setFeed(json.data);
        setErrorText('');
      } catch (err) {
        if (err?.name !== 'AbortError') {
          setErrorText('Could Not Reach Delay-Locked Broadcast Buffer');
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [tableId, venueId]
  );

  useEffect(() => {
    const ctrl = new AbortController();
    loadBoothFeed(ctrl.signal);
    return () => {
      ctrl.abort();
    };
  }, [loadBoothFeed]);

  useVisibilityPolling(() => {
    loadBoothFeed();
  }, 4000, { enabled: Boolean(tableId && venueId) });

  const releasedHands = useMemo(
    () => (Array.isArray(feed?.released_rfid_hands) ? feed.released_rfid_hands : []),
    [feed]
  );
  const playerStats = useMemo(
    () => computeCommentatorBoothStats(releasedHands),
    [releasedHands]
  );
  const delayMinutes = Math.max(15, Number(feed?.stream?.delay_minutes) || 15);
  const activeHand =
    releasedHands.find((h) => Number(h.hand_number) === Number(selectedHandNumber)) ||
    releasedHands[0] ||
    null;

  return (
    <>
      <Head>
        <title>Commander Commentator Booth - Delay-Locked</title>
        <meta name="robots" content="noindex, nofollow" />
      </Head>

      <div
        style={{
          minHeight: '100vh',
          background: '#040D18',
          color: '#F2F7FF',
          fontFamily: 'Inter, system-ui, sans-serif',
          padding: '20px 24px',
        }}
      >
        {/* Top Security Banner */}
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
            padding: '14px 18px',
            borderRadius: 14,
            background: '#0A1829',
            border: '1.5px solid #1054AE',
            marginBottom: 18,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 10,
                background: 'rgba(16, 84, 174, 0.2)',
                border: '1px solid #1054AE',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <ShieldCheck size={20} color="#F2F7FF" aria-hidden="true" />
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: 18, fontWeight: 900, color: '#FFFFFF' }}>
                Commentator Booth Console
              </h1>
              <div style={{ fontSize: 12, color: '#BDD0E2', marginTop: 2 }}>
                {feed?.venue?.name || 'Feature Table'} · Table {feed?.table?.table_number || tableId || '?'} ·{' '}
                {feed?.table?.stakes || ''} {feed?.table?.game_type || 'NLH'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div
              data-testid="delay-locked-security-indicator"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                padding: '8px 14px',
                borderRadius: 999,
                background: '#0D192E',
                border: '1px solid #1054AE',
                fontSize: 12,
                fontWeight: 800,
                color: '#FFFFFF',
              }}
            >
              <Lock size={14} color="#F2F7FF" aria-hidden="true" />
              <span>Delay-Locked To Broadcast Buffer (T - {delayMinutes}m)</span>
            </div>

            <SatinButton
              type="button"
              onClick={() => loadBoothFeed(null)}
              style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700, gap: 6 }}
            >
              <RefreshCw size={14} /> Refresh Buffer
            </SatinButton>
          </div>
        </header>

        <main aria-label="Commentator Booth Console">
        {errorText && (
          <div
            role="alert"
            style={{
              padding: '10px 16px',
              borderRadius: 10,
              background: 'rgba(220, 38, 38, 0.16)',
              border: '1px solid #DC2626',
              color: '#F2F7FF',
              fontSize: 13,
              fontWeight: 700,
              marginBottom: 16,
            }}
          >
            {errorText}
          </div>
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))',
            gap: 18,
          }}
        >
          {/* Left Column: Released Hand Cursor & Active Hand Breakdown */}
          <section
            aria-label="Released Broadcast Hands"
            style={{
              minWidth: 0,
              background: '#0A1829',
              border: '1px solid #445E77',
              borderRadius: 14,
              padding: 16,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: '#FFFFFF', display: 'flex', alignItems: 'center', gap: 7 }}>
                <Clock size={16} aria-hidden="true" /> Released Hand History
              </h2>
              <span style={{ fontSize: 12, fontWeight: 700, color: '#9FB3C8' }}>
                {releasedHands.length} Released
              </span>
            </div>

            {loading ? (
              <p style={{ fontSize: 13, color: '#BDD0E2' }}>Loading Broadcast Hand Buffer...</p>
            ) : releasedHands.length === 0 ? (
              <p style={{ fontSize: 13, color: '#9FB3C8' }}>
                Waiting For Hands To Pass The T - {delayMinutes}m Broadcast Security Lock.
              </p>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
                  {releasedHands.map((h) => {
                    const isSel = Number(activeHand?.hand_number) === Number(h.hand_number);
                    return (
                      <SatinButton
                        key={h.hand_number}
                        type="button"
                        variant={isSel ? 'primary' : 'secondary'}
                        onClick={() => setSelectedHandNumber(h.hand_number)}
                        style={{
                          minHeight: 44,
                          padding: '0 12px',
                          fontSize: 12,
                          fontWeight: 800,
                        }}
                      >
                        Hand #{h.hand_number}
                      </SatinButton>
                    );
                  })}
                </div>

                {activeHand && (
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 10,
                      background: '#040D18',
                      border: '1px solid #2A4560',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                      <span style={{ fontSize: 14, fontWeight: 800, color: '#FFFFFF' }}>
                        Hand #{activeHand.hand_number}
                      </span>
                      <span style={{ fontSize: 14, fontWeight: 800, color: '#F2F7FF' }}>
                        Pot: ${Number(activeHand.pot_amount || 0).toLocaleString('en-US')}
                      </span>
                    </div>

                    <div style={{ fontSize: 12, color: '#BDD0E2', marginBottom: 10 }}>
                      Board:{' '}
                      <strong style={{ color: '#FFFFFF' }}>
                        {Array.isArray(activeHand.board_cards) && activeHand.board_cards.length > 0
                          ? activeHand.board_cards.join(' ')
                          : 'Pre-Flop'}
                      </strong>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {(Array.isArray(activeHand.hole_cards) ? activeHand.hole_cards : []).map((s, idx) => (
                        <div
                          key={s?.seat_number ?? idx}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            padding: '6px 10px',
                            borderRadius: 7,
                            background: '#0A1829',
                            border: '1px solid #2A4560',
                            fontSize: 12,
                          }}
                        >
                          <span style={{ fontWeight: 700, color: '#FFFFFF' }}>
                            Seat {s?.seat_number || idx + 1} · {s?.player_name || 'Player'}
                          </span>
                          <span style={{ fontWeight: 800, color: '#E2EDF8' }}>
                            {Array.isArray(s?.cards) ? s.cards.join(' ') : 'Mucked'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </section>

          {/* Right Column: Released-Only Player VPIP & Stack Trends */}
          <section
            aria-label="Released Player VPIP And Stack Trends"
            style={{
              minWidth: 0,
              background: '#0A1829',
              border: '1px solid #445E77',
              borderRadius: 14,
              padding: 16,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: '#FFFFFF', display: 'flex', alignItems: 'center', gap: 7 }}>
                <Activity size={16} aria-hidden="true" /> Player VPIP & Stack Trends
              </h2>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#9FB3C8' }}>
                Released Buffer Only
              </span>
            </div>

            {playerStats.length === 0 ? (
              <p style={{ fontSize: 13, color: '#9FB3C8' }}>
                Player Statistics Populate Automatically Once Delayed Hands Release.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {playerStats.map((p) => (
                  <div
                    key={`${p.seat_number}-${p.player_name}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '10px 12px',
                      borderRadius: 10,
                      background: '#040D18',
                      border: '1px solid #2A4560',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 800, color: '#FFFFFF' }}>
                        {p.seat_number ? `Seat ${p.seat_number} · ` : ''}
                        {p.player_name}
                      </div>
                      <div style={{ fontSize: 11, color: '#BDD0E2', marginTop: 2 }}>
                        Hands: {p.hands_dealt} · VPIP: {p.vpip_pct}%
                        {p.pko_bounty > 0 ? ` · PKO $${p.pko_bounty.toLocaleString('en-US')}` : ''}
                      </div>
                    </div>

                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: 14, fontWeight: 800, color: '#FFFFFF' }}>
                        {p.latest_stack !== null ? `$${p.latest_stack.toLocaleString('en-US')}` : 'N/A'}
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: 800,
                          color: p.stack_delta < 0 ? '#EF4444' : '#BDD0E2',
                        }}
                      >
                        {p.stack_delta > 0 ? `+$${p.stack_delta.toLocaleString('en-US')}` : p.stack_delta < 0 ? `-$${Math.abs(p.stack_delta).toLocaleString('en-US')}` : '$0'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
        </main>
      </div>
    </>
  );
}
