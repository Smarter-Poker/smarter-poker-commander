/**
 * The Manager Adjusting Entry of a closed day: its form and its one post. It is
 * money, so a press carries a key, and one whose answer is lost is looked up
 * and never posted twice (2026-12-18).
 */
import { useCallback, useRef, useState } from 'react';
import { useLostAnswer } from '../shared/LostAnswer';
import { createMoneyAttempts } from '../../../lib/commander/moneyAttempt';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiFailed, readJson } from '../../../lib/commander/apiShape';
import { extractErrorMessage } from './closeDayShared';

export function useDayAdjustment({ venueId, setToast, attemptUrl, refresh }) {
  const [showAdjustmentPanel, setShowAdjustmentPanel] = useState(false);
  const [adjCloseDate, setAdjCloseDate] = useState('');
  const [adjCategory, setAdjCategory] = useState('cash_count_correction');
  const [adjDelta, setAdjDelta] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [savingAdjustment, setSavingAdjustment] = useState(false);
  const [adjustmentError, setAdjustmentError] = useState('');
  const adjustmentFormRef = useRef(null);
  const adjDeltaInputRef = useRef(null);

  const openAdjustmentForm = useCallback((targetDate = '') => {
    setAdjustmentError('');
    if (targetDate) setAdjCloseDate(targetDate);
    setShowAdjustmentPanel(true);
    setTimeout(() => {
      if (adjustmentFormRef.current && typeof adjustmentFormRef.current.scrollIntoView === 'function') {
        adjustmentFormRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      if (adjDeltaInputRef.current && typeof adjDeltaInputRef.current.focus === 'function') {
        adjDeltaInputRef.current.focus();
      }
    }, 50);
  }, []);

  const lostAdjustment = useLostAnswer();
  const attemptsRef = useRef(null);
  if (!attemptsRef.current) attemptsRef.current = createMoneyAttempts(() => crypto.randomUUID(), () => 0);

  const handleSubmitAdjustment = async (e) => {
    e.preventDefault();
    if (!venueId || savingAdjustment) return;
    setAdjustmentError('');
    const trimmedReason = adjReason.trim();
    const delta = Number(adjDelta);
    if (!adjCloseDate) { setAdjustmentError('Select A Closed Business Date'); return; }
    if (!Number.isFinite(delta) || delta === 0) { setAdjustmentError('Enter A Non-Zero Dollar Delta'); return; }
    if (trimmedReason.length < 10) { setAdjustmentError('Adjusting Entry Reason Must Be At Least 10 Characters'); return; }
    setSavingAdjustment(true); lostAdjustment.clear();
    const attempts = attemptsRef.current;
    const key = attempts.key([venueId, adjCloseDate, adjCategory, delta, trimmedReason]);
    const recorded = () => {
      setAdjDelta(''); setAdjReason(''); setShowAdjustmentPanel(false);
      setToast({ type: 'success', text: `Manager Adjusting Entry Recorded For ${adjCloseDate}` });
      refresh();
    };
    const answerLost = () => lostAdjustment.ask({
      label: `Adjusting Entry For ${adjCloseDate}`, url: attemptUrl(key),
      onRecorded: () => { attempts.confirm(key); recorded(); },
    });
    try {
      const res = await commanderFetch('/api/commander/close-day', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': key },
        body: JSON.stringify({ venue_id: venueId, action: 'record_adjustment', close_date: adjCloseDate, category: adjCategory, amount_delta: delta, reason: trimmedReason }),
      });
      const json = await readJson(res);
      const refused = apiFailed(res, json);
      if (!attempts.settle(res.status, !refused, key)) { answerLost(); return; }
      if (refused) { setAdjustmentError(extractErrorMessage(json, 'Could Not Record Adjusting Entry')); return; }
      recorded();
    } catch { attempts.unanswered(key); answerLost(); }
    finally { setSavingAdjustment(false); }
  };

  return {
    showAdjustmentPanel, setShowAdjustmentPanel, openAdjustmentForm, adjCloseDate, setAdjCloseDate, adjustmentFormRef, handleSubmitAdjustment,
    adjCategory, setAdjCategory, adjDeltaInputRef, adjDelta, setAdjDelta, adjReason, setAdjReason, adjustmentError, savingAdjustment,
    lostAdjustment,
  };
}
