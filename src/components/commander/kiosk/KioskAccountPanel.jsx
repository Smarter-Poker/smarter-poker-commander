import { useState, useEffect, useRef } from 'react';
import { titleCase } from '../../../lib/commander/formatters';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { classifySeatTimeState } from '../../../lib/commander/timeAlertEngine';
import { KioskIcon } from './KioskChrome';
import { SatinButton } from '../shared/Satin';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';

const TABS = ['Overview', 'Visit History', 'Transactions', 'Personal Info'];
const tabArt = { Overview: 'account-title', 'Visit History': 'history-companion', Transactions: 'transactions-companion', 'Personal Info': 'personal-companion' };
const date = value => value ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'Not Recorded';
const number = value => Number.isFinite(Number(value)) ? Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 }) : 'Unavailable';
const duration = value => { const minutes = Math.max(0, Number(value) || 0); return `${Math.floor(minutes / 60)} Hr ${Math.floor(minutes % 60)} Min`; };
export default function KioskAccountPanel({ venueId, staffHeader, cardToken, onFinish, onRescan }) {
  const [data, setData] = useState(null);
  const [tab, setTab] = useState('Overview');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [profile, setProfile] = useState({});
  const alive = useRef(true);
  const request = async (action, fields) => {
    const response = await commanderFetch('/api/commander/kiosk/account', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-staff-session': staffHeader }, body: JSON.stringify({ venue_id: venueId, qr_code: cardToken, action, ...(fields ? { profile: fields } : {}) }) });
    const json = await response.json();
    if (!response.ok || !json.success) throw new Error(typeof json.error === 'string' ? json.error : 'Could Not Open Your Account');
    return json.data;
  };
  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    setBusy(true); setError(''); setData(null);
    request('read').then(result => {
      if (cancelled) return;
      setData(result);
      const member = result.member;
      setProfile({ first_name: member.first_name || '', last_name: member.last_name || '', phone: member.phone || '', email: member.email || '', address: member.address || {} });
    }).catch(err => { if (!cancelled) setError(err.message); }).finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; alive.current = false; };
  }, [venueId, staffHeader, cardToken]);
  const save = async event => {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const saved = await request('update', profile);
      if (!alive.current) return;
      setData(current => ({ ...current, member: saved.member }));
      setNotice('Your Personal Info Has Been Saved');
      broadcastChange('members');
    } catch (err) { if (alive.current) setError(err.message); }
    finally { if (alive.current) setBusy(false); }
  };
  const member = data?.member;
  const edit = (key, value) => setProfile(current => ({ ...current, [key]: value }));
  return <div>
    <KioskIcon name="balances" className="kiosk-heading-icon" />
    <h2 className={'reference-title ' + (error && !member ? 'unavailable-exception' : tabArt[tab])}>{error && !member ? 'Account Unavailable' : tab === 'Overview' ? 'Check Balances' : tab}</h2>
    {busy && !member && <p role="status" className="kiosk-message">Opening Your Account...</p>}
    {error && <p role="alert" className="kiosk-message">{error}</p>}
    {!member && !busy && <SatinButton variant="primary" className="w-full py-4" onClick={onRescan}>Scan Again</SatinButton>}
    {member && <>
      <div className="kiosk-identity"><p>{member.first_name} {member.last_name} · {member.member_number}</p>
      <p>{member.membership_active ? 'Membership Active' : member.membership_payment_required ? 'Membership Payment Required' : `Membership ${titleCase(String(member.membership_status || 'inactive').replace(/_/g, ' '))}`}{member.membership_expires ? ` · Expires ${date(member.membership_expires)}` : ''}</p></div>
      {tab === 'Overview' && <div className="kiosk-stats">{[['Prepaid Time Remaining', duration(member.time_balance_minutes)], ['Hours Played', number(data.rewards?.hours ?? member.total_hours_played) + ' Hr'], ['Reward Points', data.rewards ? number(data.rewards.points) : 'Unavailable'], ['Last Visit', member.last_visit ? new Date(member.last_visit).toLocaleDateString(undefined, { dateStyle: 'medium' }) : 'Not Recorded']].map(([label, value]) => <div key={label} className="kiosk-readout"><span>{label}</span><strong>{value}</strong></div>)}</div>}
      <div className="kiosk-tabs" role="tablist" aria-label="Account Sections">{TABS.map(label => <button key={label} type="button" role="tab" aria-selected={tab === label} aria-pressed={tab === label} id={`kiosk-tab-${label.replace(/ /g, '-')}`} aria-controls="kiosk-account-section" onClick={() => { setTab(label); setNotice(''); }}>{label}</button>)}</div>
      <section role="tabpanel" id="kiosk-account-section" aria-labelledby={`kiosk-tab-${tab.replace(/ /g, '-')}`}>
        {tab === 'Overview' && <>

          {data.sessions?.filter(session => ['active','paused','meal_break'].includes(session.status)).map(session => <div className="kiosk-readout" key={session.id}><span>Current Table {session.table_number} · Seat {session.seat_number}</span><strong>{session.status.replace(/_/g, ' ')} · {classifySeatTimeState(session).remaining_minutes == null ? 'Open Session' : duration(classifySeatTimeState(session).remaining_minutes) + ' Remaining'}</strong><p>Started {date(session.started_at)}. The Table Clock Shows Your Live Remaining Time.</p></div>)}
          <h3 className="font-bold">Recent Visits</h3>
          {data.visits?.length ? <ul className="kiosk-history">{data.visits.slice(0, 2).map(visit => <li key={visit.id} className="kiosk-readout">{date(visit.checked_in_at)}</li>)}</ul> : <p>{data.visits === null ? 'Visit History Is Unavailable' : 'No Check-Ins Recorded'}</p>}
          <p className="kiosk-lifetime">Reward Credit Balance: ${number(member.comp_balance)} · Total Visits: {number(member.total_visits)} · Member Since: {date(member.created_at)}</p>

        </>}
        {tab === 'Visit History' && <>
          <h3 className="text-xl font-bold">Recent Visits And Table Sessions</h3>
          <p className="text-[#BDD0E2] mt-2">Showing Up To 50 Recent Records. Lifetime Totals Are In Overview.</p>
          {data.visits === null ? <p className="kiosk-message">Visit History Is Unavailable</p> : data.visits?.length ? <ul className="kiosk-history">{data.visits.map(visit => <li key={visit.id} className="kiosk-readout"><span>Checked In</span><strong>{date(visit.checked_in_at)}</strong></li>)}</ul> : <p className="kiosk-message">No Check-Ins Recorded</p>}
          {data.sessions === null ? <p className="kiosk-message">Table Session History Is Unavailable</p> : <ul className="kiosk-history">{data.sessions?.map(session => <li key={session.id} className="kiosk-readout"><span>Table {session.table_number} · {date(session.started_at)}</span><span>{session.status} · {session.duration_minutes == null ? 'In Progress' : duration(session.duration_minutes)}</span></li>)}</ul>}
        </>}
        {tab === 'Transactions' && <>
          <h3 className="text-xl font-bold">Recent Reward Credit Transactions</h3>
          <p className="text-[#BDD0E2] mt-2">Showing Up To 50 Recent Records</p>
          {data.points === null ? <p className="kiosk-message">Points History Is Unavailable</p> : data.points?.length ? <ul className="kiosk-history">{data.points.map(transaction => <li key={transaction.id} className="kiosk-readout"><span>{transaction.transaction_type} · {date(transaction.created_at)}</span><strong>${number(transaction.amount)} Credit</strong><span>Credit Balance After: ${number(transaction.balance_after)}</span></li>)}</ul> : <p className="kiosk-message">No Points Transactions Recorded</p>}
        </>}
        {tab === 'Personal Info' && <form className="kiosk-profile" onSubmit={save}>
          {['first_name', 'last_name', 'phone', 'email'].map((key, index) => <label key={key}>{['First Name', 'Last Name', 'Mobile Phone', 'Email (Optional)'][index]}<input value={profile[key] || ''} onChange={e => edit(key, e.target.value)} type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'} required={key !== 'email'} maxLength={key === 'email' ? 200 : 60} autoComplete="off" /></label>)}
          {['street', 'city', 'state', 'zip'].map((key, index) => <label key={key}>{['Street Address', 'City', 'State', 'ZIP Code'][index]}<input value={profile.address?.[key] || ''} maxLength={key === 'street' ? 200 : key === 'city' ? 100 : key === 'state' ? 32 : 20} onChange={e => edit('address', { ...profile.address, [key]: e.target.value })} autoComplete="off" /></label>)}
          <SatinButton variant="primary" type="submit" disabled={busy} className="py-4">{busy ? 'Saving...' : 'Save Personal Info'}</SatinButton>
        </form>}
      </section>
      {data.unavailable?.length > 0 && <p className="kiosk-message" role="status">Some History Is Unavailable: {data.unavailable.join(', ')}. Please See The Desk For More Details.</p>}
      {notice && <p role="status" className="kiosk-message">{notice}</p>}
      <div className="kiosk-account-actions">{tab === 'Overview' && <SatinButton variant="primary" onClick={() => setTab('Personal Info')}>Edit Personal Info</SatinButton>}
      <SatinButton variant="secondary" className="py-4" onClick={onFinish}>Finish And Sign Out</SatinButton></div>
    </>}
  </div>;
}
