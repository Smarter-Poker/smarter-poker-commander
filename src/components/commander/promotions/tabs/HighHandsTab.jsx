/**
 * The High Hands tab. Moved out of pages/commander/promotions.js on 2026-12-11
 * (lane 3) so each tab loads with next/dynamic when it is first opened. The
 * page keeps the state and the handlers and passes them in `ctx`; nothing in
 * the tab's behaviour changed.
 */
import { Award, Camera, Loader2, Printer, Trophy, CheckCircle, DollarSign, Video, ShieldCheck } from 'lucide-react';
import { buildNvrClipJumpUrl } from '../../../../lib/commander/surveillanceBookmark';
import LoadError from '../../shared/LoadError';
import { SatinButton } from '../../shared/Satin';
import HighHandDisplay from '../HighHandDisplay';
import { broadcastChange } from '../../../../lib/commander/useCommanderSync';
import { commanderFetch } from '../../../../lib/commander/commanderFetch';
import { readJson } from '../../../../lib/commander/apiShape';
import { makeIdempotencyKey, printPromoPayoutSlip } from '../../../../lib/commander/promoPayoutSlip';
import { reasonFor } from '../../../../lib/commander/promotionRoles';
import { extractError, formatHandRankLabel } from './promotionsShared';

function HighHandCard({ highHand, onVerify, onDualVerify, onPay, onPreviewPhoto, nvrCameraMap, renderPromoCameraLink, busy = false, canPay = true, canVerify = true }) {
  const rankLabel = formatHandRankLabel(highHand.hand_rank);
  const description = highHand.hand_description || highHand.notes || rankLabel;
  const eventUtc = highHand.paid_at || highHand.verified_at || highHand.created_at || null;
  const fallbackClipUrl = !renderPromoCameraLink && eventUtc && highHand.table_number
    ? buildNvrClipJumpUrl(nvrCameraMap || {}, {
        tableNumber: highHand.table_number,
        eventUtc,
        preRollSeconds: 30,
      })
    : null;

  return (
    <div className="cmd-panel p-4">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-lg bg-[#1054AE]/10 flex items-center justify-center shrink-0">
            <Trophy className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div className="min-w-0">
            <h3 className="font-semibold text-white truncate">
              {highHand.profiles?.display_name || highHand.player_name || 'Unknown Player'}
            </h3>
            <p className="text-sm text-[#BDD0E2] truncate">{description}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {highHand.is_paid && (
            <>
              <span className="flex items-center gap-1 px-2.5 py-1 bg-[#1054AE]/15 text-[#F2F7FF] text-xs font-semibold rounded-full">
                Paid
              </span>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => printPromoPayoutSlip({
                  venueId: highHand.venue_id,
                  title: 'High Hand Payout Slip',
                  playerName: highHand.profiles?.display_name || highHand.player_name || 'Player',
                  amount: highHand.prize_amount,
                  tableNumber: highHand.table_number,
                  prizeDescription: description,
                  referenceId: highHand.id ? `HH-${highHand.id}` : '',
                  paidAt: highHand.paid_at,
                  paidBy: highHand.metadata?.receipt_paid_by_name,
                  approverMethod: highHand.metadata?.dual_custody?.authorization_method,
                  verificationToken: highHand.verification_token || highHand.metadata?.verification_token || '',
                  verificationUrl: highHand.verification_url || highHand.metadata?.verification_url || '',
                  verificationQrDataUrl: highHand.verification_qr_data_url || '',
                })}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1"
              >
                <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                Print Slip
              </SatinButton>
            </>
          )}
          {highHand.verified_at ? (
            <>
              <span className="flex items-center gap-1 px-2.5 py-1 bg-[#1054AE]/10 text-[#F2F7FF] text-xs font-medium rounded-full">
                <CheckCircle className="w-3.5 h-3.5" />
                Verified
              </span>
              {!highHand.is_paid && onPay && (
                <button
                  type="button"
                  disabled={busy || !canPay}
                  title={canPay ? undefined : reasonFor('highhand.pay')}
                  onClick={() => onPay(highHand)}
                  className="px-3 min-h-[36px] rounded-full bg-[#0C55C0]/20 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-semibold disabled:opacity-50"
                >
                  Mark Paid
                </button>
              )}
            </>
          ) : String(highHand.status || '') === 'rejected' ? (
            // Voided from the High Hands page: off the board, not verifiable.
            <span className="px-2.5 py-1 bg-[#132A42] text-[#9FB3C8] text-xs font-semibold rounded-full">
              Voided
            </span>
          ) : (
            <button
              type="button"
              disabled={busy || !canVerify}
              title={canVerify ? undefined : reasonFor('highhand.verify')}
              onClick={() => onVerify?.(highHand)}
              className="cmd-btn cmd-btn-primary px-3 min-h-[36px] text-xs font-semibold rounded-full disabled:opacity-50"
            >
              Verify
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 text-xs text-[#BDD0E2]">
        <span className="flex items-center gap-1">
          <Award className="w-4 h-4 text-[#F2F7FF]" />
          {rankLabel}
        </span>
        {highHand.table_number && (
          <span>Table {highHand.table_number}</span>
        )}
        {Number(highHand.prize_amount || 0) > 0 && (
          <span className="flex items-center gap-1 text-[#F2F7FF] font-semibold">
            <DollarSign className="w-4 h-4" />
            ${Number(highHand.prize_amount).toLocaleString()}
          </span>
        )}
        {highHand.created_at && (
          <span>
            {new Date(highHand.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
        {highHand.proof_photo_url && (
          <SatinButton
            variant="ghost"
            size="sm"
            data-testid="hh-card-photo-thumb"
            onClick={() => onPreviewPhoto?.({
              url: highHand.proof_photo_url,
              title: `Felt Photo Proof - ${highHand.profiles?.display_name || highHand.player_name || 'Player'}`,
              subtitle: description,
            })}
            className="min-h-[44px] sm:min-h-[36px] px-2 text-xs inline-flex items-center gap-1.5"
          >
            <img
              src={highHand.proof_photo_url}
              alt="Felt Proof"
              className="w-6 h-4 object-cover rounded"
            />
            <Camera className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            Felt Proof
          </SatinButton>
        )}
        {renderPromoCameraLink
          ? renderPromoCameraLink(highHand, 'high-hand-nvr-camera-link')
          : fallbackClipUrl && (
              <a
                href={fallbackClipUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="high-hand-nvr-camera-link"
                className="min-h-[44px] px-3 py-2 rounded-lg bg-[#102238] border border-[#0C55C0] hover:bg-[#1054AE]/25 text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5"
              >
                <Video className="w-3.5 h-3.5" aria-hidden="true" />
                Open Camera (T-30s)
              </a>
            )}
        {highHand.dual_verified_at ? (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            Dual-Verified
          </span>
        ) : String(highHand.status || '') !== 'rejected' && onDualVerify ? (
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            data-testid="dual-verify-jackpot-btn"
            disabled={busy || !canVerify}
            title={canVerify ? undefined : reasonFor('highhand.verify')}
            onClick={() => onDualVerify(highHand)}
            className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
            Dual-Verify &amp; Celebrate On TVs
          </SatinButton>
        ) : null}
      </div>
    </div>
  );
}

export default function HighHandsTab({ ctx }) {
  const {
    canPayHighHand, canPayPromotions, canVerifyHighHand = true, currentHighHand, fetchHighHands,
    handleDualVerifyHighHand, handlePayHighHand, handleVerifyHighHand, highHandBusyId, highHandPromo, highHands, highHandsError,
    loading, nvrCameraMap, onPreviewPhoto, renderPromoCameraLink, setShowHighHandModal, setToast, venueId,
  } = ctx;
  const resolvedCanPayHighHand = canPayHighHand !== undefined ? canPayHighHand : canPayPromotions;
  // Pass pre-formatted rank labels into shared HighHandDisplay so 7-digit evaluator scores
  // render human labels (e.g. "Full House") instead of raw "Rank 7141300".
  const formatDisplayHand = (hh) => (
    hh ? { ...hh, hand_rank: formatHandRankLabel(hh.hand_rank) } : hh
  );
  const displayCurrentHighHand = formatDisplayHand(currentHighHand);
  const displayRecentHighHands = highHands.slice(0, 5).map(formatDisplayHand);
  return (
      /* Deduplicated High Hands Tab (PR-P1-4) */
      <>
        <HighHandDisplay
          promotion={highHandPromo}
          currentHighHand={displayCurrentHighHand}
          recentHighHands={displayRecentHighHands}
          isStaff={true}
          onSubmitHand={async (handData) => {
            try {
              const res = await commanderFetch('/api/commander/high-hands', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Idempotency-Key': makeIdempotencyKey(),
                },
                body: JSON.stringify({
                  venue_id: venueId,
                  promotion_id: highHandPromo?.id || null,
                  ...handData,
                }),
              });
              const json = await readJson(res);
              if (!res.ok) {
                const errMsg = extractError(json, `Submit Failed (${res.status})`);
                setToast({ type: 'error', text: errMsg });
                throw new Error(errMsg);
              }
              setToast({ type: 'success', text: 'High Hand Recorded!' });
              fetchHighHands();
              broadcastChange('settings');
              return true;
            } catch (error) {
              const errMsg = error?.message || 'Failed To Submit High Hand. Please Try Again.';
              setToast({ type: 'error', text: errMsg });
              throw new Error(errMsg);
            }
          }}
        />

        {highHandsError && (
          <div style={{ marginTop: 16 }}>
            <LoadError message={`High Hands Did Not Load: ${highHandsError}`} onRetry={() => fetchHighHands()} />
          </div>
        )}

        {loading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '60px 0' }}>
            <Loader2 size={32} color="#1054AE" className="animate-spin" />
          </div>
        ) : highHands.length === 0 && highHandsError ? null : highHands.length === 0 ? (
          <div style={{
            background: '#0A1829', border: '1px solid #2A4560', borderRadius: 14,
            padding: '48px 24px', textAlign: 'center', marginTop: 16,
          }}>
            <Trophy size={48} color="#2A4560" style={{ margin: '0 auto 12px' }} />
            <p style={{ color: '#BDD0E2', fontSize: 15, fontWeight: 500, marginBottom: 16 }}>
              No High Hands Recorded Yet
            </p>
            <button
              type="button"
              onClick={() => setShowHighHandModal(true)}
              style={{
                padding: '10px 24px', borderRadius: 8,
                background: '#1054AE', color: '#FFFFFF',
                border: 'none', fontSize: 13, fontWeight: 700, cursor: 'pointer',
              }}
            >
              Record High Hand
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 16 }}>
            <h3 style={{ fontSize: 15, fontWeight: 700, color: '#F2F7FF', margin: 0 }}>
              Verify And Pay Recent High Hands
            </h3>
            {highHands.map((hh) => (
              <HighHandCard
                key={hh.id}
                highHand={hh}
                onVerify={handleVerifyHighHand}
                onDualVerify={handleDualVerifyHighHand}
                onPay={handlePayHighHand}
                onPreviewPhoto={onPreviewPhoto}
                nvrCameraMap={nvrCameraMap}
                renderPromoCameraLink={renderPromoCameraLink}
                canPay={resolvedCanPayHighHand}
                canVerify={canVerifyHighHand}
                busy={highHandBusyId === hh.id}
              />
            ))}
          </div>
        )}
      </>
  );
}
