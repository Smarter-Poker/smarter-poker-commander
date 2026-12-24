import { useState, useEffect, useRef } from 'react';
import { titleCase } from '../../../lib/commander/formatters';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, readJson } from '../../../lib/commander/apiShape';
import { classifySeatTimeState } from '../../../lib/commander/timeAlertEngine';
import { KioskIcon } from './KioskChrome';
import { SatinButton } from '../shared/Satin';
import MemberLeagueBadges from '../leagues/MemberLeagueBadges';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { rt } from '../../../lib/commander/playerRewardsI18n';

const TABS = ['Overview', 'Visit History', 'Transactions', 'Personal Info'];
const tabArt = { Overview: 'account-title', 'Visit History': 'history-companion', Transactions: 'transactions-companion', 'Personal Info': 'personal-companion' };
const date = value => value ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'Not Recorded';
const number = value => Number.isFinite(Number(value)) ? Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 }) : 'Unavailable';
const duration = value => { const minutes = Math.max(0, Number(value) || 0); return `${Math.floor(minutes / 60)} Hr ${Math.floor(minutes % 60)} Min`; };
function RecordTable({ headings, rows, empty }) {
  if (!rows.length) return <p className="kiosk-message">{empty}</p>;
  return <div className="kiosk-records"><table><thead><tr>{headings.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
    <tbody>{rows.map(({ id, cells }) => <tr key={id}>{cells.map((value, index) => <td key={headings[index]}>{value ?? '–'}</td>)}</tr>)}</tbody></table></div>;
}
const money = value => value == null || String(value).trim() === '' || !Number.isFinite(Number(value))
  ? null : Number(value).toLocaleString(undefined, { style: 'currency', currency: 'USD' });
const day = value => value ? new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '–';
const time = value => value ? new Date(value).toLocaleTimeString(undefined, { timeStyle: 'short' }) : '–';
export default function KioskAccountPanel({ venueId, staffHeader, cardToken, tab, setTab, onFinish, onRescan, onOpenRewards, lang = 'en' }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [personalSection, setPersonalSection] = useState('Contact Info');
  const [transactionSection, setTransactionSection] = useState('All Transactions');
  const [historySection, setHistorySection] = useState('Recent Visits');
  const [profile, setProfile] = useState({});
  const [leagueSummary, setLeagueSummary] = useState(null);
  const [payingLeagueId, setPayingLeagueId] = useState(null);
  const [duesReceipt, setDuesReceipt] = useState(null);
  const alive = useRef(true);
  const request = async (action, fields) => {
    const response = await commanderFetch('/api/commander/kiosk/account', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-staff-session': staffHeader }, body: JSON.stringify({ venue_id: venueId, qr_code: cardToken, action, ...(fields ? { profile: fields } : {}) }) });
    const json = await readJson(response);
    if (!response.ok || !json?.success) throw new Error(apiError(json, 'Could Not Open Your Account'));
    return json.data;
  };
  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    setBusy(true); setError(''); setData(null); setHistorySection('Recent Visits');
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

  useEffect(() => {
    if (!staffHeader || !member) {
      setLeagueSummary(null);
      return undefined;
    }
    let cancelled = false;
    const qs = new URLSearchParams();
    if (member.id) qs.set('member_id', member.id);
    if (member.user_id) qs.set('user_id', member.user_id);
    // A member is identified by id; the server reads the name it needs.
    const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
    if (!member.id && fullName) qs.set('name', fullName);
    if (![...qs.keys()].length) return undefined;
    commanderFetch(`/api/commander/leagues/player-badges?${qs.toString()}`, {
      headers: { 'x-staff-session': staffHeader },
    })
      .then(async (res) => {
        const json = await readJson(res);
        if (!cancelled && res.ok && json?.success) {
          setLeagueSummary(apiData(json));
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [staffHeader, member?.id, member?.user_id, member?.first_name, member?.last_name]);

  const activeLeagues = Array.isArray(data?.leagues) && data.leagues.length > 0
    ? data.leagues
    : Array.isArray(leagueSummary?.leagues)
      ? leagueSummary.leagues
      : [];

  const streakBadges = [];
  const pushBadge = (label) => {
    if (label && !streakBadges.includes(label)) streakBadges.push(label);
  };
  for (const b of (Array.isArray(data?.league_badges) ? data.league_badges : [])) {
    pushBadge(typeof b === 'string' ? b : b?.label);
  }
  for (const b of (Array.isArray(leagueSummary?.streak_badges) ? leagueSummary.streak_badges : [])) {
    pushBadge(typeof b === 'string' ? b : b?.label);
  }
  for (const lg of activeLeagues) {
    for (const b of (Array.isArray(lg.streak_badges || lg.badges) ? (lg.streak_badges || lg.badges) : [])) {
      pushBadge(typeof b === 'string' ? b : b?.label);
    }
    if (lg.ironman || lg.is_ironman) pushBadge('Ironman');
    if (lg.ft_machine || lg.is_ft_machine) pushBadge('FT Machine');
    if (lg.bounty_hunter || lg.is_bounty_hunter) pushBadge('Bounty Hunter');
    if (lg.defending_champion || lg.is_defending_champion) pushBadge('Defending Champ');
  }

  const unpaidLeagues = activeLeagues.filter(
    (lg) => lg && (lg.league_id || lg.id) && lg.dues_paid === false && (Number(lg.season_dues || lg.dues_amount || 0) > 0 || lg.unpaid_dues)
  );

  const handlePayLeagueDues = async (lg) => {
    const lid = lg.league_id || lg.id;
    if (!lid || !member?.id || payingLeagueId) return;
    setPayingLeagueId(lid);
    setError('');
    setDuesReceipt(null);
    try {
      const res = await commanderFetch(`/api/commander/leagues/${encodeURIComponent(lid)}/join`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(staffHeader ? { 'x-staff-session': staffHeader } : {}),
        },
        body: JSON.stringify({ member_id: member.id, pay_dues: true }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        throw new Error(apiError(json, 'Could Not Process League Dues'));
      }
      const resData = apiData(json) || {};
      const receiptRef = resData.receipt_ref || resData.receipt?.receipt_ref || resData.id || 'CONFIRMED';
      const amountPaid = Number(resData.dues_amount ?? lg.season_dues ?? lg.dues_amount ?? 0);
      setDuesReceipt({
        leagueId: lid,
        leagueName: lg.league_name || lg.name || 'Poker League',
        amount: amountPaid,
        ref: receiptRef,
      });
      setLeagueSummary((prev) => prev ? ({
        ...prev,
        leagues: (prev.leagues || []).map((item) =>
          (item.league_id || item.id) === lid ? { ...item, dues_paid: true, unpaid_dues: false } : item
        ),
      }) : prev);
      setData((prev) => prev && Array.isArray(prev.leagues) ? ({
        ...prev,
        leagues: prev.leagues.map((item) =>
          (item.league_id || item.id) === lid ? { ...item, dues_paid: true, unpaid_dues: false } : item
        ),
      }) : prev);
      setNotice(`League Dues Paid For ${lg.league_name || lg.name || 'Poker League'}`);
      broadcastChange('leagues');
    } catch (err) {
      if (alive.current) setError(err.message);
    } finally {
      if (alive.current) setPayingLeagueId(null);
    }
  };
  const transactions = [];
  if (transactionSection !== 'Payments') {
    const ledgers = [['Member Credit', data?.points], ['Linked Player Credit', data?.linkedCredits]];
    for (const [source, entries] of ledgers) {
      for (const row of entries || []) {
        const isReward = ['earn', 'earned', 'bonus', 'auto_hourly', 'award'].includes(row.transaction_type);
        if (transactionSection === 'Rewards' && !isReward) continue;
        transactions.push({
          id: source + '-' + row.id,
          createdAt: row.created_at,
          cells: [day(row.created_at), source + ' · ' + titleCase(String(row.transaction_type).replace(/_/g, ' ')), money(row.amount), money(row.balance_after)],
        });
      }
    }
  }
  if (transactionSection === 'Payments' || transactionSection === 'All Transactions') {
    for (const row of data?.payments || []) {
      const minutes = row.minutes_purchased == null ? '' : ' · ' + number(row.minutes_purchased) + ' Min';
      transactions.push({
        id: 'payment-' + row.id, createdAt: row.created_at,
        cells: [day(row.created_at), 'Table Time · Cash At Table' + minutes, null, null],
      });
    }
  }
  transactions.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const rewardsHidden = data?.rewards?.configured === false || data?.rewards?.enabled === false;
  const rewardsActive = Boolean(data?.rewards && !rewardsHidden);
  useEffect(() => {
    if (rewardsHidden && historySection === 'Rewards') {
      setHistorySection('Recent Visits');
    }
  }, [rewardsHidden, historySection]);
  const overviewStats = [
    ['time', 'Prepaid Time Remaining', duration(member?.time_balance_minutes)],
    ['hours', 'Hours Played', number(data?.rewards?.hours ?? member?.total_hours_played) + ' Hr'],
    ...(!rewardsHidden
      ? [['points', 'Reward Points', data?.rewards ? number(data.rewards.points) : 'Unavailable']]
      : [['visits', 'Total Visits', number(member?.total_visits)]]),
    ['visit', 'Last Visit', member?.last_visit ? new Date(member.last_visit).toLocaleDateString(undefined, { dateStyle: 'medium' }) : 'Not Recorded'],
  ];
  const visitRecordTabs = rewardsHidden
    ? ['Recent Visits', 'Table Sessions', 'Summary']
    : ['Recent Visits', 'Table Sessions', 'Rewards', 'Summary'];
  const edit = (key, value) => setProfile(current => ({ ...current, [key]: value }));
  return <div>
    <KioskIcon name="balances" className="kiosk-heading-icon" />
    <h2 className={'reference-title ' + (error && !member ? 'unavailable-exception' : tabArt[tab])}>{error && !member ? 'Account Unavailable' : tab === 'Overview' ? 'Check Balances' : tab}</h2>
    {busy && !member && <p role="status" className="kiosk-message">Opening Your Account...</p>}
    {error && <p role="alert" className="kiosk-message">{error}</p>}
    {!member && !busy && <SatinButton variant="primary" className="w-full py-4" onClick={onRescan}>Scan Again</SatinButton>}
    {member && <>
      {tab === 'Overview' && <div className="kiosk-identity"><p>{member.first_name} {member.last_name} · {member.member_number}</p>
      <p>{member.membership_active ? 'Membership Active' : member.membership_payment_required ? 'Membership Payment Required' : `Membership ${titleCase(String(member.membership_status || 'inactive').replace(/_/g, ' '))}`}{member.membership_expires ? ` · Expires ${date(member.membership_expires)}` : ''}</p>
      {Boolean(staffHeader) && (
        <MemberLeagueBadges
          memberId={member.id || undefined}
          userId={member.user_id || undefined}
          name={`${member.first_name || ''} ${member.last_name || ''}`.trim() || undefined}
          className="mt-2"
        />
      )}
      {streakBadges.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mt-2" data-testid="kiosk-league-streak-badges" aria-label="League Milestone Badges">
          {streakBadges.map((badge) => (
            <span
              key={badge}
              className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#1054AE] text-[#F2F7FF] border border-[#445E77]"
            >
              {badge}
            </span>
          ))}
        </div>
      )}
      </div>}
      {tab === 'Overview' && <div className="kiosk-stats">{overviewStats.map(([statKey, label, value]) => <div key={statKey} data-stat={statKey} className="kiosk-readout"><span>{label}</span><strong>{value}</strong></div>)}</div>}
      {tab === 'Overview' && <div className="kiosk-tabs" role="tablist" aria-label="Account Sections">{TABS.map(label => <button key={label} type="button" role="tab" aria-selected={tab === label} aria-pressed={tab === label} id={`kiosk-tab-${label.replace(/ /g, '-')}`} aria-controls="kiosk-account-section" onClick={() => { setTab(label); setNotice(''); }}>{label}</button>)}</div>}
      <section role="tabpanel" id="kiosk-account-section" aria-label={tab}>
        {tab === 'Overview' && <>
          {rewardsActive && data.rewards?.configured === true && (
            <div className="kiosk-readout" data-testid="kiosk-earned-rewards-summary">
              <span>{data.rewards.program_name || 'Earned Venue Rewards'}</span>
              <strong>{data.rewards.tier_label || data.rewards.tier || 'Standard'} · {number(data.rewards.points)} Points</strong>
              {data.rewards.tier_perk && <p>{data.rewards.tier_perk}</p>}
              {data.rewards.next_tier_label && Number(data.rewards.points_to_next) > 0 && (
                <p>{number(data.rewards.points_to_next)} Points To {data.rewards.next_tier_label}</p>
              )}
              {onOpenRewards && (
                <SatinButton variant="secondary" size="lg" data-testid="kiosk-account-open-rewards" onClick={onOpenRewards}>
                  {rt(lang, 'openRewards')}
                </SatinButton>
              )}
            </div>
          )}
          {unpaidLeagues.length > 0 && (
            <div className="kiosk-readout space-y-2" data-testid="kiosk-league-dues-panel">
              <span>Active League Dues</span>
              {unpaidLeagues.map((lg) => {
                const lid = lg.league_id || lg.id;
                const amt = Number(lg.season_dues || lg.dues_amount || 0);
                return (
                  <div key={lid} className="flex items-center justify-between gap-2 flex-wrap pt-1">
                    <div>
                      <strong>{lg.league_name || lg.name || 'Poker League'}</strong>
                      {amt > 0 && <p>Season Dues: {money(amt)}</p>}
                    </div>
                    <SatinButton
                      variant="primary"
                      size="lg"
                      disabled={Boolean(payingLeagueId)}
                      onClick={() => handlePayLeagueDues(lg)}
                    >
                      {payingLeagueId === lid ? 'Processing...' : 'Pay League Dues / Enroll'}
                    </SatinButton>
                  </div>
                );
              })}
            </div>
          )}
          {duesReceipt && (
            <div className="kiosk-readout" role="status" data-testid="kiosk-league-dues-receipt">
              <span>League Dues Receipt Confirmed</span>
              <strong>{duesReceipt.leagueName}{duesReceipt.amount > 0 ? ` · ${money(duesReceipt.amount)}` : ''}</strong>
              <p>Confirmation Ref: {duesReceipt.ref}</p>
            </div>
          )}
          {data.sessions?.filter(session => ['active','paused','meal_break'].includes(session.status)).map(session => <div className="kiosk-readout" key={session.id}><span>Current Table {session.table_number} · Seat {session.seat_number}</span><strong>{session.status.replace(/_/g, ' ')} · {classifySeatTimeState(session).remaining_minutes == null ? 'Open Session' : duration(classifySeatTimeState(session).remaining_minutes) + ' Remaining'}</strong><p>Started {date(session.started_at)}. The Table Clock Shows Your Live Remaining Time.</p></div>)}
          <h3 className="font-bold">Recent Visits</h3>
          {data.visits?.length ? <ul className="kiosk-history">{data.visits.slice(0, 2).map(visit => <li key={visit.id} className="kiosk-readout">{date(visit.checked_in_at)}</li>)}</ul> : <p>{data.visits === null ? 'Visit History Is Unavailable' : 'No Check-Ins Recorded'}</p>}
          <p className="kiosk-lifetime">Reward Credit Balance: ${number(member.comp_balance)} · Total Visits: {number(member.total_visits)} · Member Since: {date(member.created_at)}</p>

        </>}
        {tab === 'Visit History' && <>
          <div className="kiosk-tabs" aria-label="Visit Records">{visitRecordTabs.map(label => <button type="button" key={label} aria-pressed={historySection === label} onClick={() => setHistorySection(label)}>{label}</button>)}</div>
          {historySection === 'Recent Visits' && <RecordTable headings={['Date', 'Time In', 'Time Out', 'Table', 'Game']} rows={(data.visits || []).map(v => ({ id: v.id, cells: [day(v.checked_in_at), time(v.checked_in_at), null, null, null] }))} empty={data.visits === null ? 'Visit History Is Unavailable' : 'No Check-Ins Recorded'} />}
          {historySection === 'Table Sessions' && <RecordTable headings={['Date', 'Time In', 'Time Out', 'Table', 'Game']} rows={(data.sessions || []).map(v => ({ id: v.id, cells: [day(v.started_at), time(v.started_at), time(v.ended_at), v.table_number, v.game_type] }))} empty={data.sessions === null ? 'Table Session History Is Unavailable' : 'No Table Sessions Recorded'} />}
          {!rewardsHidden && historySection === 'Rewards' && (
            <div className="kiosk-readout">
              <span>{data.rewards?.program_name || 'Reward Points'}</span>
              <strong>{data.rewards ? number(data.rewards.points) : 'Unavailable'}</strong>
              {rewardsActive && (data.rewards?.tier_label || data.rewards?.tier) && (
                <p>Tier: {data.rewards.tier_label || data.rewards.tier}{data.rewards.tier_perk ? ` · ${data.rewards.tier_perk}` : ''}</p>
              )}
            </div>
          )}
          {historySection === 'Summary' && <div className="kiosk-readout"><span>Total Visits</span><strong>{number(member.total_visits)}</strong><span>Hours Played</span><strong>{number(data.rewards?.hours ?? member.total_hours_played)}</strong></div>}
        </>}
        {tab === 'Transactions' && <>
          <div className="kiosk-tabs" aria-label="Transaction Filters">{['All Transactions', 'Rewards', 'Credits', 'Payments'].map(label => <button type="button" aria-pressed={transactionSection === label} key={label} onClick={() => setTransactionSection(label)}>{label}</button>)}</div>
          <RecordTable headings={['Date', 'Description', 'Amount', 'Balance']} rows={transactions} empty={transactionSection === 'Payments' ? (data.payments == null ? 'Time Payment History Is Unavailable' : 'No Cash-At-Table Time Payments Recorded') : (data.points == null ? 'Credit History Is Unavailable' : 'No Matching Transactions Recorded')} />
        </>}
        {tab === 'Personal Info' && <>
          <div className="kiosk-tabs" aria-label="Personal Info Sections">{['Contact Info', 'Address', 'Preferences', 'Account'].map(label => <button key={label} type="button" aria-pressed={personalSection === label} onClick={() => { setPersonalSection(label); setNotice(''); }}>{label}</button>)}</div>
          {['Contact Info', 'Address'].includes(personalSection) && <form className="kiosk-profile" onSubmit={save}>
          {personalSection === 'Contact Info' && ['first_name', 'last_name', 'phone', 'email'].map((key, index) => <label key={key}>{['First Name', 'Last Name', 'Mobile Phone', 'Email (Optional)'][index]}<input value={profile[key] || ''} onChange={e => edit(key, e.target.value)} type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'} required={key !== 'email'} maxLength={key === 'email' ? 200 : 60} autoComplete="off" /></label>)}
          {['street', 'city', 'state', 'zip'].map((key, index) => <label key={key}>{['Street Address', 'City', 'State', 'ZIP Code'][index]}<input value={profile.address?.[key] || ''} maxLength={key === 'street' ? 200 : key === 'city' ? 100 : key === 'state' ? 32 : 20} onChange={e => edit('address', { ...profile.address, [key]: e.target.value })} autoComplete="off" /></label>)}
          <SatinButton variant="primary" type="submit" disabled={busy} className={busy ? "py-4" : "companion-face face-save py-4"}>{busy ? 'Saving...' : 'Save Personal Info'}</SatinButton>
          </form>}
          {personalSection === 'Preferences' && <RecordTable headings={['Venue Notification', 'Preference']} rows={Object.entries(data.preferences || {}).map(([key, enabled]) => ({
            id: key, cells: [key === 'sms' ? 'SMS' : titleCase(key.replace(/_/g, ' ')), enabled ? 'On' : 'Off'],
          }))} empty={data.preferences == null ? 'Venue Notification Preferences Are Unavailable' : 'No Venue Notification Preferences Recorded'} />}
          {personalSection === 'Account' && <RecordTable headings={['Account Detail', 'Value']} rows={[
            { id: 'number', cells: ['Member Number', member.member_number] },
            { id: 'status', cells: ['Membership', member.membership_payment_required ? 'Payment Required' : titleCase(String(member.membership_status || 'Unknown').replace(/_/g, ' '))] },
            { id: 'since', cells: ['Member Since', day(member.created_at)] },
            { id: 'expires', cells: ['Expires', day(member.membership_expires)] },
          ]} />}
        </>}
      </section>
      {data.unavailable?.length > 0 && <p className="kiosk-message" role="status">Some History Is Unavailable: {data.unavailable.join(', ')}. Please See The Desk For More Details.</p>}
      {notice && <p role="status" className="kiosk-message">{notice}</p>}
      <div className="kiosk-account-actions">{tab === 'Overview' && <SatinButton variant="primary" onClick={() => setTab('Personal Info')}>Edit Personal Info</SatinButton>}
      <SatinButton variant="secondary" className="py-4" onClick={onFinish}>Finish And Sign Out</SatinButton></div>
    </>}
  </div>;
}
