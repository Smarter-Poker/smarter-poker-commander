/**
 * Interactive Promotion Awards Modal (extracted from pages/commander/promotions.js).
 * Create, approve, pay (with dual-custody PIN support), void, preview felt photo
 * proof, and print thermal payout slips.
 */
import { useEffect } from 'react';
import {
  AlertTriangle, Award, Ban, Camera, DollarSign, Loader2, Plus, Printer, ShieldCheck, User, Video, X,
} from 'lucide-react';
import { buildNvrClipJumpUrl } from '../../../lib/commander/surveillanceBookmark';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getVenueId } from '../../../lib/commander/clientAuth';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../../lib/commander/hardwareWedge';
import { playScanTone } from '../../../lib/commander/scanFeedback';
import LoadError from '../shared/LoadError';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { minimumReportingAmount } from '../../../lib/commander/w2gRules';
import { printPromoPayoutSlip } from '../../../lib/commander/promoPayoutSlip';
import { reasonFor } from '../../../lib/commander/promotionRoles';
import FeltPhotoPickerField from './FeltPhotoPickerField';

export default function PromotionAwardsModal({
  open,
  selectedPromoForAwards,
  promoAwards,
  awardsLoading,
  awardsError,
  showNewAwardForm,
  setShowNewAwardForm,
  newAwardForm,
  setNewAwardForm,
  awardBusyId,
  canPayPromotions,
  canRecordAward = canPayPromotions,
  canApproveAward = canPayPromotions,
  canPayAward = canPayPromotions,
  canVoidAward = canPayPromotions,
  venueName,
  onClose,
  onRetry,
  onCreateAward,
  onAwardAction,
  onPreviewPhoto,
  nvrCameraMap = null,
  renderPromoCameraLink = null,
}) {
  useEffect(() => {
    if (!open || !selectedPromoForAwards || !canRecordAward) return undefined;
    const vid = getVenueId();
    if (!vid) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: vid, record_visit: false }),
        });
        const json = await readJson(res);
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';
        playScanTone('success');
        setShowNewAwardForm?.(true);
        setNewAwardForm?.((f) => ({
          ...f,
          player_name: fullName,
          member_id: member.id,
          ...(member.active_table_number && !f.prize_description
            ? { prize_description: `Table ${member.active_table_number} Winner` }
            : {}),
        }));
      } catch {
        playScanTone('error');
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [open, selectedPromoForAwards, canRecordAward, setShowNewAwardForm, setNewAwardForm]);

  if (!open || !selectedPromoForAwards) return null;
  const canTakeAnyAwardAction = Boolean(canRecordAward || canApproveAward || canPayAward || canVoidAward);

  return (
    <SatinDialog
      id="promo-awards-modal"
      open={open}
      onDismiss={onClose}
      labelledBy="promo-awards-modal-title"
      sheetClassName="w-full max-w-xl max-h-[90vh] flex flex-col"
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <div>
          <h3 id="promo-awards-modal-title" className="text-lg font-semibold text-white">
            Promotion Awards
          </h3>
          <p className="text-sm text-[#BDD0E2]">{selectedPromoForAwards.name}</p>
        </div>
        <div className="flex items-center gap-2">
          <SatinButton
            variant="primary"
            size="sm"
            onClick={() => setShowNewAwardForm((v) => !v)}
            disabled={!canRecordAward}
            title={canRecordAward ? undefined : reasonFor('award.record')}
            className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            Record Award
          </SatinButton>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label="Close Promotion Awards Modal"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </SatinButton>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {!canTakeAnyAwardAction && (
          <p role="note" className="text-xs text-[#BDD0E2] mb-3">
            {reasonFor('award.pay')}. You Can Review Awards Here.
          </p>
        )}
        {showNewAwardForm && canRecordAward && (
          <SatinPanel depth="inset" className="p-4 space-y-3">
            <h4 className="text-sm font-bold text-white">New Award Entry</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Player Name *</label>
                <input
                  type="text"
                  value={newAwardForm.player_name}
                  onChange={(e) => setNewAwardForm((f) => ({ ...f, player_name: e.target.value }))}
                  placeholder="Player Name"
                  className="cmd-input w-full text-sm min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Prize Value ($) *</label>
                <input
                  type="number"
                  value={newAwardForm.prize_value}
                  onChange={(e) => setNewAwardForm((f) => ({ ...f, prize_value: e.target.value }))}
                  placeholder="500"
                  className="cmd-input w-full text-sm min-h-[44px]"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Description / Table</label>
              <input
                type="text"
                value={newAwardForm.prize_description}
                onChange={(e) => setNewAwardForm((f) => ({ ...f, prize_description: e.target.value }))}
                placeholder="E.g., Table 3 Winner"
                className="cmd-input w-full text-sm min-h-[44px]"
              />
            </div>
            <FeltPhotoPickerField
              value={newAwardForm.photo_data_url || ''}
              onChange={(url) => setNewAwardForm((f) => ({ ...f, photo_data_url: url }))}
              disabled={awardBusyId === 'new'}
            />
            <label className="flex items-center gap-2 text-xs text-[#BDD0E2] cursor-pointer min-h-[44px]">
              <input
                type="checkbox"
                checked={newAwardForm.auto_approve}
                onChange={(e) => setNewAwardForm((f) => ({ ...f, auto_approve: e.target.checked }))}
                className="w-4 h-4 rounded"
              />
              Auto-Approve Immediately
            </label>
            <div className="flex justify-end gap-2">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => setShowNewAwardForm(false)}
                className="min-h-[44px] px-4 text-xs font-semibold"
              >
                Cancel
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={awardBusyId === 'new' || !newAwardForm.player_name.trim() || !newAwardForm.prize_value}
                onClick={onCreateAward}
                className="min-h-[44px] px-4 text-xs font-bold"
              >
                Save Award
              </SatinButton>
            </div>
          </SatinPanel>
        )}

        {awardsLoading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="w-6 h-6 animate-spin text-[#F2F7FF]" />
          </div>
        ) : awardsError ? (
          <LoadError message={`Awards Did Not Load: ${awardsError}`} onRetry={onRetry} />
        ) : promoAwards.length === 0 ? (
          <div className="text-center py-8">
            <Award className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" aria-hidden="true" />
            <p className="text-[#BDD0E2]">No Awards Recorded Yet</p>
          </div>
        ) : (
          <div className="space-y-3">
            {promoAwards.map((award) => {
              const isBusy = awardBusyId === award.id;
              const w2gThreshold = minimumReportingAmount(award.paid_at || award.created_at || new Date()).amount;
              const needsW2G = Number(award.prize_value || 0) >= w2gThreshold;
              const statusLabel = award.status
                ? award.status.charAt(0).toUpperCase() + award.status.slice(1)
                : 'Pending';
              const proofPhoto = award.metadata?.proof_photo_url || award.game_details?.proof_photo_url || '';
              const approverName = award.metadata?.dual_custody?.display_name || award.metadata?.dual_custody?.approver_name || '';
              const playerLabel = award.profiles?.display_name || award.player_name || 'Unknown';
              return (
                <SatinPanel key={award.id} depth="row" className="p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-[#0C55C0]/20 flex items-center justify-center shrink-0">
                        {award.profiles?.avatar_url ? (
                          <img src={award.profiles.avatar_url} alt="" className="w-8 h-8 rounded-full object-cover" />
                        ) : (
                          <User className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                        )}
                      </div>
                      <span className="font-semibold text-white text-sm truncate">
                        {playerLabel}
                      </span>
                      {needsW2G && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EF4444]/15 text-[#EF4444] text-xs font-bold">
                          <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                          W-2G
                        </span>
                      )}
                    </div>
                    <span className={`text-xs px-2.5 py-0.5 rounded-full font-semibold ${
                      award.status === 'paid'
                        ? 'bg-[#1054AE]/15 text-[#F2F7FF]'
                        : award.status === 'approved'
                          ? 'bg-[#1054AE]/15 text-[#F2F7FF]'
                          : award.status === 'void'
                            ? 'bg-[#EF4444]/15 text-[#EF4444]'
                            : 'bg-[#1054AE]/15 text-[#F2F7FF]'
                    }`}>
                      {statusLabel}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-[#BDD0E2]">
                    <span className="flex items-center gap-1 font-bold text-white">
                      <DollarSign className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                      ${Number(award.prize_value || 0).toLocaleString()}
                    </span>
                    {award.prize_description && <span>{award.prize_description}</span>}
                    {approverName && (
                      <span className="text-[#F2F7FF]">
                        {`Dual-Custody: ${approverName}`}
                      </span>
                    )}
                    {proofPhoto && (
                      <SatinButton
                        variant="ghost"
                        size="sm"
                        onClick={() => onPreviewPhoto?.({
                          url: proofPhoto,
                          title: `Felt Proof - ${playerLabel}`,
                          subtitle: award.prize_description || selectedPromoForAwards.name,
                        })}
                        className="min-h-[44px] sm:min-h-[36px] px-2 text-xs flex items-center gap-1"
                      >
                        <Camera className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                        View Photo
                      </SatinButton>
                    )}
                    <span className="ml-auto text-[#9FB3C8]">
                      {award.created_at ? new Date(award.created_at).toLocaleDateString() : ''}
                    </span>
                  </div>
                  {(() => {
                    if (renderPromoCameraLink) {
                      const el = renderPromoCameraLink(award, 'award-nvr-camera-link');
                      return el ? <div className="flex justify-end">{el}</div> : null;
                    }
                    const descTable = `${award.prize_description || ''} ${award.notes || ''}`.match(/\b(?:Table|T)\s*#?\s*(\d{1,3})\b/i);
                    const tbl = award.table_number ?? award.game_details?.table_number ?? award.metadata?.table_number ?? (descTable?.[1] || null);
                    const evtUtc = award.paid_at || award.created_at || null;
                    const clipUrl = tbl && evtUtc
                      ? buildNvrClipJumpUrl(nvrCameraMap || {}, { tableNumber: tbl, eventUtc: evtUtc, preRollSeconds: 30 })
                      : null;
                    if (!clipUrl) return null;
                    return (
                      <div className="flex justify-end">
                        <a
                          href={clipUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid="award-nvr-camera-link"
                          className="min-h-[44px] px-3 py-2 rounded-lg bg-[#102238] border border-[#0C55C0] hover:bg-[#1054AE]/25 text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5"
                        >
                          <Video className="w-3.5 h-3.5" aria-hidden="true" />
                          Open Camera (T-30s)
                        </a>
                      </div>
                    );
                  })()}

                  {award.status === 'paid' && (
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#2A4560] flex-wrap">
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        onClick={() => printPromoPayoutSlip({
                          venueId: award.venue_id || selectedPromoForAwards.venue_id,
                          title: 'Promotion Payout Slip',
                          playerName: playerLabel,
                          amount: award.prize_value,
                          prizeDescription: award.prize_description || selectedPromoForAwards.name,
                          approverName,
                          venueName,
                          referenceId: award.id ? `AW-${award.id}` : '',
                          paidAt: award.paid_at,
                          paidBy: award.metadata?.receipt_paid_by_name,
                          approverMethod: award.metadata?.dual_custody?.authorization_method,
                          verificationToken: award.verification_token || award.metadata?.verification_token || '',
                          verificationUrl: award.verification_url || award.metadata?.verification_url || '',
                          verificationQrDataUrl: award.verification_qr_data_url || '',
                        })}
                        className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                        Print Slip
                      </SatinButton>
                      <SatinButton
                        variant="danger"
                        size="sm"
                        disabled={isBusy || !canVoidAward}
                        title={canVoidAward ? undefined : reasonFor('award.void')}
                        onClick={() => onAwardAction(award, 'void')}
                        className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1"
                      >
                        <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                        Void Paid Award
                      </SatinButton>
                    </div>
                  )}

                  {award.status !== 'void' && award.status !== 'paid' && (
                    <div className="flex items-center gap-2 pt-2 border-t border-[#2A4560] flex-wrap">
                      {award.status === 'pending' && (
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          disabled={isBusy || !canApproveAward}
                          title={canApproveAward ? undefined : reasonFor('award.approve')}
                          onClick={() => onAwardAction(award, 'approve')}
                          className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                          Approve
                        </SatinButton>
                      )}
                      <SatinButton
                        variant="primary"
                        size="sm"
                        disabled={isBusy || !canPayAward}
                        title={canPayAward ? undefined : reasonFor('award.pay')}
                        onClick={() => onAwardAction(award, 'pay')}
                        data-testid={`pay-award-btn-${award.id}`}
                        className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1"
                      >
                        <DollarSign className="w-3.5 h-3.5" aria-hidden="true" />
                        Mark Paid
                      </SatinButton>
                      <SatinButton
                        variant="danger"
                        size="sm"
                        disabled={isBusy || !canVoidAward}
                        title={canVoidAward ? undefined : reasonFor('award.void')}
                        onClick={() => onAwardAction(award, 'void')}
                        className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1 ml-auto"
                      >
                        <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                        Void
                      </SatinButton>
                    </div>
                  )}
                </SatinPanel>
              );
            })}
          </div>
        )}
      </div>
    </SatinDialog>
  );
}
