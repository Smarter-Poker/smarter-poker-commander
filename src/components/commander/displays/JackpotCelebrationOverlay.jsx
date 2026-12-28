/**
 * Wall TV Jackpot & High-Hand Celebration Takeover Overlay (P4-19)
 *
 * Lazy-loaded via `next/dynamic(..., { ssr: false })` only when an active
 * `tv_celebration_until > now` celebration record is present in the TV payload.
 * Uses Royal Cobalt & Satin materials with reduced-motion accessibility support.
 */
import { useEffect, useState } from 'react';
import { Trophy } from 'lucide-react';

function formatUsdAmount(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `$${num.toLocaleString('en-US', { minimumFractionDigits: num % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

export default function JackpotCelebrationOverlay({ celebration, onExpired }) {
  const [nowMs, setNowMs] = useState(0);

  const untilMs = celebration?.tv_celebration_until
    ? Date.parse(String(celebration.tv_celebration_until))
    : 0;
  const remainingSeconds = nowMs > 0 && Number.isFinite(untilMs) && untilMs > nowMs
    ? Math.max(0, Math.ceil((untilMs - nowMs) / 1000))
    : 0;

  useEffect(() => {
    const initialNow = Date.now();
    setNowMs(initialNow);
    if (!Number.isFinite(untilMs) || untilMs <= initialNow) {
      onExpired?.();
      return undefined;
    }
    const timer = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= untilMs) {
        clearInterval(timer);
        onExpired?.();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [untilMs, onExpired]);

  if (!celebration || remainingSeconds <= 0) return null;

  const formattedPrize = formatUsdAmount(celebration.prize_amount ?? celebration.amount);
  const titleLabel = String(celebration.celebration_kind || celebration.kind || 'jackpot').toLowerCase() === 'bad_beat'
    ? 'Verified Bad Beat Jackpot Hit'
    : 'Verified High Hand Celebration';
  const winnerLabel = String(celebration.player_name || celebration.winner_name || 'Verified Winner');
  const handDetail = String(celebration.hand_description || celebration.notes || '').trim();
  const tableNumber = celebration.table_number ? `Table ${celebration.table_number}` : null;

  return (
    <aside
      role="status"
      aria-live="polite"
      data-testid="jackpot-celebration-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 90,
        background: 'rgba(4, 13, 24, 0.92)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '4vh 5vw',
      }}
    >
      <style dangerouslySetInnerHTML={{ __html: `
        @keyframes cmdJackpotGlow {
          0%, 100% { box-shadow: 0 20px 64px rgba(0, 0, 0, 0.75), 0 0 0 2px #1054AE; }
          50% { box-shadow: 0 24px 76px rgba(12, 85, 192, 0.55), 0 0 0 4px #0C55C0; }
        }
        .cmd-jackpot-banner {
          animation: cmdJackpotGlow 2.4s ease-in-out infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .cmd-jackpot-banner {
            animation: none !important;
          }
        }
      ` }} />
      <div
        className="cmd-jackpot-banner"
        style={{
          width: '100%',
          maxWidth: 1080,
          borderRadius: 28,
          background: '#0A1829',
          border: '3px solid #0C55C0',
          padding: '5vh 5vw',
          textAlign: 'center',
          color: '#F2F7FF',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '2.2vh',
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 14,
            padding: '10px 24px',
            borderRadius: 999,
            background: '#0C55C0',
            border: '1px solid #445E77',
            color: '#FFFFFF',
            fontSize: 'clamp(16px, 2vw, 24px)',
            fontWeight: 800,
            letterSpacing: 2,
            textTransform: 'uppercase',
          }}
        >
          <Trophy size={26} color="#FFFFFF" aria-hidden="true" />
          <span>{titleLabel}</span>
        </div>

        <div
          style={{
            fontSize: 'clamp(34px, 5.5vw, 72px)',
            fontWeight: 900,
            color: '#FFFFFF',
            lineHeight: 1.08,
          }}
        >
          {winnerLabel}
        </div>

        {formattedPrize && (
          <div
            style={{
              padding: '1.5vh 3.5vw',
              borderRadius: 20,
              background: '#132A42',
              border: '2px solid #1054AE',
              fontSize: 'clamp(36px, 6vw, 80px)',
              fontWeight: 900,
              fontFamily: 'monospace',
              color: '#FFFFFF',
              lineHeight: 1,
            }}
          >
            {formattedPrize}
          </div>
        )}

        {(handDetail || tableNumber) && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 16,
              flexWrap: 'wrap',
              fontSize: 'clamp(20px, 2.6vw, 32px)',
              fontWeight: 700,
              color: '#BDD0E2',
            }}
          >
            {tableNumber && <span style={{ color: '#FFFFFF' }}>{tableNumber}</span>}
            {tableNumber && handDetail && <span aria-hidden="true">|</span>}
            {handDetail && <span>{handDetail}</span>}
          </div>
        )}

        <div
          style={{
            marginTop: '1vh',
            fontSize: 'clamp(14px, 1.5vw, 18px)',
            fontWeight: 700,
            color: '#BDD0E2',
            letterSpacing: 1,
          }}
        >
          Dual Floor Verification Confirmed | Live Display Resumes In {remainingSeconds}s
        </div>
      </div>
    </aside>
  );
}
