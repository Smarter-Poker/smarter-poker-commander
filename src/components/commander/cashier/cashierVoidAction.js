/** Void or Refund: the original first, then its paired record and slip. */
import { noteBody } from '../../../lib/commander/cashMemberTag';
import { CLUB_CHANGED } from '../../../lib/commander/clubConfirmation';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { readJson, apiData } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { formatCurrency, buildStaffOverrideHeaders, extractErrorMessage } from './cashierPageBasics';

/** What happened to the player when a rebuy or an add-on was voided, for the Director to know too. */
export function tournamentUndoText(charge) {
  if (!charge) return '';
  const who = charge.player_name;
  if (charge.kind === 'addon') return charge.undone ? `${who}'s Add-On Chips Must Come Off The Table` : '';
  if (!charge.undone) return `${who} Has Played On Since. Only The Money Was Returned`;
  if (charge.status === 'eliminated') return `${who} Is Out Of The Tournament Again. Pick Up The Stack`;
  return charge.table_number ? `${who} Is At Table ${charge.table_number}, Seat ${charge.seat_number} With The Stack From Before` : `${who} Has The Stack From Before The Rebuy`;
}

// Prepaid and membership refunds post both receipts and the card change in one request.
export async function reverseTransaction(txId, type, details, actionLabel, staff, reason, {
  club, requestConfirm, venueId, venueName, receiptOptions, setMessage, actionLoading, setActionLoading,
  selectedPlayer, setSelectedPlayer, emitCustomerDisplay, fetchData, playSuccessSound, showSuccessPopup,
}) {
  if (actionLoading) return;
  const taggedMember = String(details.notes || '').match(/\[MEMBER:([^\]]+)\]/);
  const memberId = details.member_id || taggedMember?.[1];
  const cardVoid = type === 'time' && !details.session_id && (details.prepaid_receipt_id || /^Time Purchase:/i.test(noteBody(details.notes)));
  if (cardVoid && !details.prepaid_receipt_id && !memberId) {
    setMessage({ type: 'error', text: 'The Original Receipt Has No Member ID. Verify The Card Before Reversing This Transaction.' });
    return;
  }
  await requestConfirm(
    `${actionLabel} This Transaction At ${club.name} For ${formatCurrency(details.amount || 0)}?`,
    async () => {
      if (!club.current()) return setMessage({ type: 'error', text: CLUB_CHANGED });
      setActionLoading(true);
      let originalVoided = false;
      try {
        const headers = buildStaffOverrideHeaders(staff);
        const voidAmount = parseFloat(details.amount) || 0;

        // 1. Mark the ORIGINAL transaction as voided FIRST (atomic double-void guard on server)
        const voidPath = type === 'membership' ? '/api/commander/cashier/membership'
          : cardVoid ? '/api/commander/cashier/prepaid' : '/api/commander/cashier';
        const patchRes = await commanderFetch(voidPath, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            transaction_id: txId, prepaid_void: Boolean(cardVoid),
            void_reason: reason,
            override_staff_session: staff?.sig ? staff : undefined,
          }),
        });
        const patchJson = await readJson(patchRes);
        if (!patchRes.ok || !patchJson?.success) {
          setMessage({
            type: 'error',
            text: extractErrorMessage(patchJson, 'Transaction Already Voided, Cannot Void Again'),
          });
          fetchData();
          return;
        }

        originalVoided = true;

        const original = apiData(patchJson);
        let reversalNumber = original.void_transaction_id;
        let auditConfirmed = true;
        if (patchJson.membership_settled) {
          setSelectedPlayer(prev => prev?.id === patchJson.membership_member_id ? { ...prev, ...patchJson.membership } : prev);
        } else if (patchJson.prepaid_settled) {
          if (selectedPlayer?.id === patchJson.prepaid_member_id) {
            setSelectedPlayer(prev => prev?.id === patchJson.prepaid_member_id ? { ...prev, time_balance_minutes: patchJson.prepaid_balance } : prev);
          }
        } else {
          if (patchJson.comp_restored_member_id && Number.isFinite(Number(patchJson.comp_restored_balance))) {
            setSelectedPlayer(prev => prev?.id === patchJson.comp_restored_member_id ? { ...prev, comp_balance: Number(patchJson.comp_restored_balance) } : prev);
          }
          if (patchJson.time_returned_member_id) {
            setSelectedPlayer(prev => prev?.id === patchJson.time_returned_member_id ? { ...prev, time_balance_minutes: Number(patchJson.time_returned_balance) || 0 } : prev);
          }
          // 2. ONLY AFTER PATCH succeeded: write the void audit record
          const voidRes = await commanderFetch('/api/commander/cashier', {
            method: 'POST',
            // One void audit row per voided transaction, however often this runs.
            headers: { ...headers, 'X-Idempotency-Key': `void_audit_${txId}` },
            body: JSON.stringify({
              venue_id: venueId,
              player_name: details.player_name || 'Unknown',
              type: 'void',
              amount: voidAmount,
              payment_method: details.payment_method || 'cash',
              notes: `${actionLabel.toUpperCase()} - TX #${txId}`,
              override_staff_session: staff?.sig ? staff : undefined,
            }),
          });
          const voidJson = await readJson(voidRes);
          auditConfirmed = voidRes.ok && voidJson?.success;
          reversalNumber = apiData(voidJson)?.id;
          if (!voidRes.ok || !voidJson?.success) {
            console.warn('Void audit record warning:', extractErrorMessage(voidJson, 'Audit Entry Warning'));
          }

        }

        if (!auditConfirmed || !reversalNumber) throw new Error('Void Audit Receipt Unconfirmed');
        // Auto-print paired *** VOIDED *** audit receipt (non-blocking; never rolls back committed void)
        try {
          const {
            buildVoidReceiptHtml,
            buildVoidThermalPayload,
            autoPrintReceipt,
          } = await import('../../../lib/commander/receiptTemplates');
          const voidReceiptData = {
            venueName: receiptOptions.venueName || venueName || 'Club Commander',
            venueLogoUrl: receiptOptions.venueLogoUrl || '',
            originalReceiptNumber: txId,
            transactionNumber: reversalNumber,
            txId,
            amount: voidAmount,
            playerName: details.player_name || 'Player',
            transactionType: type || 'Transaction',
            reason: original.void_reason || reason,
            staffName: original.staff_name || original.authorized_by,
            authorizerName: original.authorized_by,
            supervisorName: original.authorized_by,
            timestamp: original.voided_at,
          };
          await autoPrintReceipt({
            html: buildVoidReceiptHtml(voidReceiptData),
            thermalReceipts: [buildVoidThermalPayload(voidReceiptData)],
            title: `${actionLabel} Receipt #${voidReceiptData.originalReceiptNumber}`,
            role: 'cage',
            receiptKind: 'void_slip',
            auditActionType: 'void_slip',
            openDrawer: false,
            playerName: voidReceiptData.playerName,
            dedupeKey: `void-slip:${txId}`,
          });
        } catch { /* non-blocking thermal void slip */ }
        setMessage({ type: 'success', text: [`${actionLabel} Processed, ${formatCurrency(voidAmount)}`, tournamentUndoText(patchJson.tournament_charge)].filter(Boolean).join('. ') });
        playSuccessSound();
        showSuccessPopup({
          title: `${actionLabel} Processed`,
          amount: formatCurrency(voidAmount),
          detail: details.player_name || 'Unknown',
        });
        emitCustomerDisplay({
          title: `${actionLabel} Processed`,
          playerName: details.player_name || 'Player',
          items: [{ label: `${actionLabel} Adjustment`, amount: voidAmount }],
          total: voidAmount,
          status: 'voided',
        });
        fetchData();
        broadcastChange('cashier');
        broadcastChange('members');
      } catch (err) {
        console.warn('Void error:', err);
        setMessage({ type: 'error', text: originalVoided
          ? `Original Transaction Voided. Check The Cashier And Member Receipts. ${err.message}`
          : `${actionLabel} Unconfirmed. Check The Original Transaction Before Retrying.` });
        fetchData();
      } finally {
        setActionLoading(false);
      }
    },
    {
      confirmLabel: `Confirm ${actionLabel}`,
      variant: 'danger',
    }
  );
}
