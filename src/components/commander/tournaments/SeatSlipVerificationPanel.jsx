import { useEffect, useState } from 'react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';

export default function SeatSlipVerificationPanel({ reference }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    async function check() {
      try {
        const res = await commanderFetch('/api/commander/tournaments/verify-seat-slip', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reference }),
          signal: controller.signal,
          cache: 'no-store',
        });
        const json = await readJson(res);
        if (controller.signal.aborted) return;
        if (res.ok && json?.success) setResult(apiData(json));
        else setResult({
          signIn: res.status === 401,
          message: res.status === 401 ? 'Sign In With A Club Commander Staff Account To Check This Slip.'
            : json?.error?.message || 'Could Not Check The Current Assignment.',
        });
      } catch {
        if (!controller.signal.aborted) setResult({ message: 'Could Not Reach Club Commander.' });
      }
    }
    check();
    return () => controller.abort();
  }, [attempt, reference]);

  const headings = {
    current: 'Current Seat Assignment',
    superseded: 'This Slip Has Been Superseded',
    unassigned: 'There Is No Active Seat Assignment',
  };
  return (
    <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] px-4 py-8">
      <SatinPanel depth="raised" className="max-w-lg mx-auto rounded-2xl p-6 space-y-4">
        <h1 className="text-2xl font-bold">Verify Tournament Seat Slip</h1>
        <div role="status" aria-live="polite" className="space-y-2">
          {result ? (
            <>
              <p className="font-semibold">{headings[result.status] || result.message}</p>
              {result.printed && <p>Printed for Table {result.printed.table}, Seat {result.printed.seat}</p>}
              {result.current && <p className="text-xl font-bold">Current Table {result.current.table}, Seat {result.current.seat}</p>}
            </>
          ) : <p>Checking The Current Assignment…</p>}
        </div>
        {result?.signIn && (
          <a href="/commander/login" target="_blank" rel="noopener noreferrer" className="inline-block underline">
            Sign In In A New Tab
          </a>
        )}
        <div>
          <SatinButton variant="secondary" disabled={!result} onClick={() => setAttempt((previous) => previous + 1)}>
            Check Again
          </SatinButton>
        </div>
      </SatinPanel>
    </main>
  );
}
