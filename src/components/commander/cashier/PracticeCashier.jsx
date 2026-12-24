/**
 * Practice Cashier (2026-12-18)
 * /commander/cashier/practice
 *
 * The real Cashier page on an imaginary room held in this tab's memory. The
 * wall (practiceWall.js) goes up before the Cashier is rendered and comes down
 * after it is gone, so nothing done here reaches the room, the database, a
 * printer, a drawer, the customer display, another tab or the offline queue.
 * A reload starts over. The path sits under /commander/cashier so the same
 * roles open it (roleAccess.js), with nothing to keep in step.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { CheckCircle2, Circle, GraduationCap, ListChecks, LogOut, RotateCcw } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { PRACTICE_PIN, createPracticeRoom } from '../../../lib/commander/practiceRoom';
import { installPracticeWall } from '../../../lib/commander/practiceWall';
import styles from './PracticeCashier.module.css';

/** Ids are the ones practiceRoom.js reports in `room.done`. One line per task: the window itself teaches the rest. */
const TASK_GROUPS = Object.freeze([
  ['Money', [
    ['buy_in', 'Sell A Cash Game Buy-In'],
    ['cash_out', 'Cash Out Chips'],
    ['refund', 'Void Or Refund A Transaction'],
    ['drawer', 'Open, Count And Close A Drawer'],
  ]],
  ['Players', [
    ['register', 'Register A Player For A Tournament'],
    ['cancel', 'Cancel A Registration'],
    ['voucher', 'Redeem Voucher SAT-PRACTICE1'],
    ['seat', 'Seat A Player In A Cash Game'],
    ['card', 'Replace A Lost Card'],
  ]],
  ['Chips', [
    ['fill', 'Dispatch And Sign A Chip Fill'],
    ['preorder', 'Deliver A Chip Pre-Order'],
    ['box', 'Use A Player Chip Box'],
  ]],
  ['Cage Control', [
    ['title31', 'Reach The $3,000 Title 31 Log'],
    ['vault', 'Save A Vault Count'],
    ['drop', 'Reconcile A Drop Box'],
    ['marker', 'Issue Or Repay A Marker'],
  ]],
]);
const TASKS = TASK_GROUPS.flatMap(([, tasks]) => tasks);

/** Advanced drills practiceRoom.js reports in `room.bonusDone`. */
const BONUS_DRILLS = Object.freeze([
  ['add_time', 'Add Table Time To A Member Card'],
  ['membership', 'Sell Or Renew A Membership Plan'],
  ['payout', 'Pay A Tournament Prize'],
  ['dual_custody', 'Authorize Over Threshold With Manager PIN'],
]);

/** Rendered after the Cashier, so its cleanup runs after every cashier cleanup. */
function TakeWallDown({ wall }) {
  useEffect(() => () => { wall.current?.(); wall.current = null; }, [wall]);
  return null;
}

/** `Cashier` is the page's own default export, handed in by pages/commander/cashier/practice.js. */
export default function PracticeCashier({ Cashier }) {
  const router = useRouter();
  const wall = useRef(null);
  const bar = useRef(null);
  const [run, setRun] = useState(0);
  const [done, setDone] = useState([]);
  const [bonus, setBonus] = useState([]);
  const [note, setNote] = useState('');
  const [showTasks, setShowTasks] = useState(false);

  // A new room behind the same window switch. The old wall comes down first.
  const start = useCallback(() => {
    wall.current?.();
    try {
      // The practice room's own slots on this device (drafts, unconfirmed keys).
      Object.keys(sessionStorage).filter((key) => key.includes('practice')).forEach((key) => sessionStorage.removeItem(key));
    } catch { /* storage unavailable: nothing was kept either */ }
    const room = createPracticeRoom({
      onChange: () => {
        setDone([...room.done]);
        setBonus([...room.bonusDone]);
      },
    });
    wall.current = installPracticeWall({ room, note: setNote });
    setDone([]);
    setBonus([]);
    setNote('');
    setShowTasks(false);
    setRun((n) => n + 1);
  }, []);

  // At the first commit, before any other part of the app has run an effect. Waiting for the
  // router let the layout's own background requests out first (seen in Safari).
  useLayoutEffect(() => { if (!wall.current) start(); }, [start]);

  // A link with a member or a voucher in it belongs to the real cashier, which would be opened by it.
  const plain = router.isReady && !Object.keys(router.query).length;
  useEffect(() => {
    if (router.isReady && !plain) router.replace('/commander/cashier/practice');
  }, [router, plain]);

  useEffect(() => {
    if (!note) return undefined;
    const timer = setTimeout(() => setNote(''), 5000);
    return () => clearTimeout(timer);
  }, [note]);

  // Windows open below the bar, whatever height its text takes.
  useLayoutEffect(() => {
    const node = bar.current;
    if (!node) return undefined;
    const measure = () => document.documentElement.style.setProperty('--practice-bar', `${node.offsetHeight}px`);
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(node);
    return () => { observer?.disconnect(); document.documentElement.style.removeProperty('--practice-bar'); };
  }, []);

  return (
    <div className={styles.page}>
      <section ref={bar} className={styles.bar} aria-label="Practice Cashier" data-testid="practice-bar">
        <SatinPanel className={styles.panel}>
          <p className={styles.copy}>
            <strong><GraduationCap size={18} aria-hidden="true" /> Practice Cashier</strong>
            <span role="status">{note || 'Nothing Here Is Real'}</span>
            <span>{`Practice PIN ${PRACTICE_PIN}`}</span>
          </p>
          <div className={styles.keys}>
            <SatinButton size="sm" className={styles.key} pressed={showTasks} onClick={() => setShowTasks((v) => !v)}><ListChecks size={16} aria-hidden="true" /> {`Tasks ${done.length}/${TASKS.length}`}</SatinButton>
            <SatinButton size="sm" className={styles.key} onClick={start}><RotateCcw size={16} aria-hidden="true" /> Start Over</SatinButton>
            <SatinButton size="sm" variant="primary" className={styles.key} onClick={() => window.location.assign('/commander/cashier')}><LogOut size={16} aria-hidden="true" /> Leave Practice</SatinButton>
          </div>
        </SatinPanel>
        {showTasks && (
          <SatinPanel className={styles.tasks} role="region" aria-label="Tasks To Try" data-testid="practice-tasks">
            {TASK_GROUPS.map(([title, tasks]) => (
              <section key={title} aria-label={title}>
                <h2>{title}</h2>
                <ul>
                  {tasks.map(([id, label]) => {
                    const ticked = done.includes(id);
                    return (
                      <li key={id} data-done={ticked || undefined}>
                        {ticked ? <CheckCircle2 size={18} aria-hidden="true" /> : <Circle size={18} aria-hidden="true" />}
                        <span>{label}</span>{ticked && <span className="sr-only">Done</span>}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
            <section role="group" aria-label="Bonus Compliance Drills" data-testid="practice-bonus-drills">
              <h2><span>Bonus Compliance Drills</span> <span>{`(${bonus.length}/${BONUS_DRILLS.length})`}</span></h2>
              {BONUS_DRILLS.map(([id, label]) => {
                const ticked = bonus.includes(id);
                return (
                  <div key={id} className={styles.bonusItem} data-done={ticked || undefined}>
                    {ticked ? <CheckCircle2 size={18} aria-hidden="true" /> : <Circle size={18} aria-hidden="true" />}
                    <span>{label}</span>{ticked && <span className="sr-only">Done</span>}
                  </div>
                );
              })}
            </section>
          </SatinPanel>
        )}
      </section>
      {run > 0 && plain && <Cashier key={run} />}
      <TakeWallDown wall={wall} />
    </div>
  );
}
