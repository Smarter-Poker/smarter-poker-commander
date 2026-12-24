import { useRef, useState } from 'react';
import { previewSeries } from '../../../lib/home-games/series';
import { holidayName, holidayDates } from '../../../lib/home-games/holidays';
import { businessDateKey } from '../../../lib/commander/businessDate';
import { SatinButton, SatinPanel } from '../shared/Satin';
import styles from './HomeHost.module.css';

export default function HomeSeries({group, submit, reload}) {
  const [draft,setDraft] = useState({title:group.name, start_date:'',start_time:'19:00',count:4,cadence:'weekly'});
  const [result,setResult] = useState(null);
  const [skip,setSkip]=useState([]);
  const [busy,setBusy] = useState(false);
  const locked = useRef(false);
  function field(key) {
    return {value:draft[key], onChange:e=>{setSkip([]);setDraft({...draft,[key]:e.target.value});}};
  }
  let dates = [], error = '';
  if (draft.start_date) {
    try { dates = previewSeries(draft,group.zone); }
    catch (err) { error = err.message; }
  }
  const selected=dates.filter(d=>!skip.includes(d.scheduled_date));
  const holidays=holidayDates(dates.map(d=>d.scheduled_date));
  const holidaysToSkip=holidays.filter(day=>!skip.includes(day));
  async function schedule(event) {
    event.preventDefault();
    if (locked.current || !selected.length || !draft.title.trim()) return;
    locked.current = true;
    setBusy(true);
    try {
      const {success,data} = await submit({...draft,skip_dates:skip,count:Number(draft.count),title:draft.title.trim()});
      if (!success || !Array.isArray(data?.skipped_dates) || !Array.isArray(data.created) ||
        data.created.length + data.skipped_dates.length !== selected.length) throw new Error();
      setResult(data);
    } catch {
      setResult({error:true});
    } finally { setBusy(false); }
  }
  return <SatinPanel className={styles.panel}>
    <h2>Repeat A Game</h2>
    {result ? <>
      {result.error ? <p role="alert">Schedule Unverified. Review Your Games Before Trying Again.</p> :
        <div role="status"><p>Games Scheduled · {result.created.length}</p>
          {result.skipped_dates.length > 0 && <p>Already Scheduled · {result.skipped_dates.join(', ')}</p>}</div>}
      <SatinButton size="lg" onClick={reload}>Review Games</SatinButton>
    </> : <form className={styles.series} onSubmit={schedule}>
      <p>Uses Your Group’s Game Type, Stakes And Seat Limit. Existing Dates Are Skipped. Each New Date Can Notify Players Who Have Game Alerts On.</p>
      <label>Game Name<input required maxLength={120} {...field('title')}/></label>
      <label>First Date<input required type="date" min={businessDateKey(new Date(),group.zone)} {...field('start_date')}/></label>
      <label>Start Time · {group.zone}<input required type="time" {...field('start_time')}/></label>
      <div className={styles.grid}>
        <label>Repeat<select {...field('cadence')}>
          <option value="weekly">Weekly</option><option value="biweekly">Every 2 Weeks</option><option value="monthly">Monthly</option><option value="first_weekday">First Matching Weekday Each Month</option>
        </select></label>
        <label>Dates<input required type="number" min="1" max="12" {...field('count')}/></label>
      </div>
      {dates.length>0 && <fieldset><legend>Uncheck Holidays And Other Dates To Skip</legend>
        {dates.map(({scheduled_date:day})=><label key={day}><input type="checkbox" checked={!skip.includes(day)}
          onChange={e=>setSkip(e.target.checked?skip.filter(d=>d!==day):[...skip,day])}/>{day}{holidayName(day)?' · '+holidayName(day):''}</label>)}
        {holidaysToSkip.length>0 && holidaysToSkip.length<selected.length &&
          <SatinButton type="button" onClick={()=>setSkip([...skip,...holidaysToSkip])}>Skip {holidaysToSkip.length===1?'The Holiday':holidaysToSkip.length+' Holidays'}</SatinButton>}
      </fieldset>}
      <p aria-live="polite">{error || (dates.length ? selected.length+(selected.length===1?' Game Selected':' Games Selected') : 'Choose Your First Date')}</p>
      <SatinButton size="lg" type="submit" variant="primary" disabled={busy || !selected.length || !draft.title.trim()}>{busy ? 'Scheduling...' : 'Schedule Games'}</SatinButton>
    </form>}
  </SatinPanel>;
}
