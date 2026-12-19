/**
 * A confirmation whose answer never arrived (2026-12-18): Close Day and Shift
 * Handoff. The staff member is told what the server actually has, by the key
 * their press carried, instead of guessing. The entry stays on screen, so
 * confirming it again sends the same key and it is never recorded twice. The
 * cage has its own notice (cashier/CashierUnconfirmed.jsx), kept across a reload.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { SatinButton, SatinPanel } from './Satin';
import { checkMoneyAttempt } from '../../../lib/commander/moneyAttempt';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';

/**
 * ask({ kind, label, url, recorded?, onRecorded }) reads `url` until the server says
 * whether it has the entry. `recorded(data)` decides (default: data.recorded).
 * `kind` names the form it belongs to, so the notice is drawn beside that form.
 * clear() ends it: the entry was confirmed again, changed or left.
 */
export function useLostAnswer() {
  const [notice, setNotice] = useState(null);
  const run = useRef(0);

  const clear = useCallback(() => { run.current += 1; setNotice(null); }, []);
  const ask = useCallback(async (question, waits) => {
    const mine = ++run.current;
    setNotice({ question, state: 'checking' });
    let answer = null;
    const result = await checkMoneyAttempt({
      waits,
      cancelled: () => mine !== run.current,
      lookup: async () => {
        const res = await commanderFetch(question.url, {});
        const json = await readJson(res);
        if (apiFailed(res, json)) return undefined;
        answer = apiData(json);
        return Boolean(question.recorded ? question.recorded(answer) : answer.recorded);
      },
    });
    if (result === 'cancelled') return;
    if (result === 'recorded') { setNotice(null); question.onRecorded(answer); } else setNotice({ question, state: result });
  }, []);

  useEffect(() => () => { run.current += 1; }, []);
  const open = notice?.state === 'unknown' ? notice.question : null;
  useEffect(() => {
    if (!open) return undefined;
    const online = () => ask(open, [300, 3000]);
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, [open, ask]);

  return { notice, ask, clear };
}

export default function LostAnswerNotice({ lost, kind }) {
  const { notice, ask } = lost;
  if (!notice || notice.question.kind !== kind) return null;
  const { question, state } = notice;
  return (
    <SatinPanel depth="inset" role="status" data-testid="lost-answer" data-state={state} className="p-3 rounded-xl flex flex-wrap items-center gap-3 text-left text-sm text-[#F2F7FF]">
      {state === 'checking' ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <AlertTriangle size={18} aria-hidden="true" />}
      <span className="flex-1 min-w-[180px]">
        <strong className="block">{question.label}</strong>
        {state === 'checking' && 'No Answer From The Server. Checking Whether It Was Recorded...'}
        {state === 'not_recorded' && 'Not Finished. Confirm The Same Entry Again To Finish It.'}
        {state === 'unknown' && 'No Connection To The Server Yet. Confirm The Same Entry Again When It Is Back. It Will Not Be Recorded Twice.'}
      </span>
      {state === 'unknown' && (
        <SatinButton onClick={() => ask(question, [0, 2000])} className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"><RefreshCw size={15} aria-hidden="true" /> Check Again</SatinButton>
      )}
    </SatinPanel>
  );
}
