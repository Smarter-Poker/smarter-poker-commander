import { useEffect, useState, useRef } from 'react';
import { CalendarPlus, Users, Send, Share2, Video, MapPin, RefreshCw } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { canRoleAccessRoute } from '../../../lib/commander/roleAccess';
import { canAccessRoute } from '../../../lib/commander/tierConfig';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { useConfirmAction } from '../shared/ConfirmModal';
import { HomePractice, HomeKit } from './HomePractice';
import { stage } from '../../../lib/home-games/practice';
import HomeSeries from './HomeSeries';
import styles from './HomeHost.module.css';

const hub = 'https://smarter.poker';
const groupsPath = hub + '/hub/commander/home-games';
const tools = [
  ['Tournament Director','tournaments'], ['Blind Clocks','clock-setup'],
  ['Leagues','leagues'], ['Tables','tables'], ['Waitlist','waitlist/desk'],
  ['Members','members'], ['Member Import','member-import'], ['Settings','settings']
];

async function request(userId, path, options) {
  const {data} = await supabase.auth.getSession();
  if (!data.session || data.session.user.id !== userId) throw Object.assign(new Error('Sign In Again To Manage This Account'),{closed:true});
  const response = await fetch('/api/commander/' + path, {
    ...options, cache:'no-store', headers:{Authorization:'Bearer ' + data.session.access_token,'Content-Type':'application/json'}
  });
  if (!response.ok) throw Object.assign(new Error(response.status === 403 ? 'Host Access Required' : 'Could Not Verify Game Details'),
    {closed:[401,403,404].includes(response.status)});
  return response.json();
}

function LinkKey({href, children, primary}) {
  return <a href={href} className="cmd-satin-btn" data-size="lg" data-variant={primary ? 'primary' : 'secondary'}>{children}</a>;
}

function Invite({url, name, when=''}) {
  const [qr,setQr] = useState('');
  const [notice,setNotice] = useState('');
  useEffect(() => {
    setQr('');
    let active = true;
    import('qrcode').then(q => q.default.toDataURL(url,{width:240,margin:4})).then(src => {
      if (active) setQr(src);
    }).catch(() => { if (active) setNotice('QR Unavailable. Share The Link Below.'); });
    return () => { active = false; };
  }, [url]);
  async function flyer() {
    try {
      const image=new Image();
      image.src=qr;
      await image.decode();
      const canvas=document.createElement('canvas');
      canvas.width=1080;canvas.height=1350;
      const ctx=canvas.getContext('2d');
      const gradient=ctx.createLinearGradient(0,0,0,1350);
      gradient.addColorStop(0,'#173b68');gradient.addColorStop(1,'#041124');
      ctx.fillStyle=gradient;ctx.fillRect(0,0,1080,1350);
      ctx.strokeStyle='#9fbad8';ctx.lineWidth=6;ctx.strokeRect(30,30,1020,1290);
      ctx.textAlign='center';ctx.fillStyle='#b9e4ff';ctx.font='bold 44px sans-serif';
      ctx.fillText('SMARTER.POKER',540,160);
      ctx.fillStyle='#fff';ctx.font='bold 76px sans-serif';
      ctx.fillText(name,540,when?290:320,910);
      if (when) { ctx.fillStyle='#b9e4ff';ctx.font='bold 40px sans-serif';ctx.fillText(when,540,360,910);ctx.fillStyle='#fff'; }
      ctx.imageSmoothingEnabled=false;ctx.drawImage(image,180,405,720,720);
      ctx.font='bold 42px sans-serif';ctx.fillText('Scan To View Game Details',540,1240);
      const link=document.createElement('a');
      link.download='poker-night.png';link.href=canvas.toDataURL('image/png');link.click();
    } catch { setNotice('Flyer Unavailable. Share The Link Instead.'); }
  }
  async function share() {
    try {
      if (navigator.share) await navigator.share({title:name,url});
      else { await navigator.clipboard.writeText(url); setNotice('Invitation Link Copied'); }
    } catch (error) { if (error.name !== 'AbortError') setNotice('Select The Link Below To Copy It.'); }
  }
  return <SatinPanel className={styles.panel}>
    <h2>Invite Players</h2>
    {qr && <img src={qr} width={176} height={176} alt="Scan To View The Home Game" />}
    <p>This Link Opens The Game Page. Membership And Seat Approval Still Apply.</p>
    <input aria-label="Share Link" value={url} readOnly onFocus={e=>e.target.select()} />
    <SatinButton size="lg" onClick={share}>Share Or Copy Link</SatinButton>
    {qr && <SatinButton onClick={flyer}>Download QR Flyer</SatinButton>}
    <p role="status">{notice}</p>
  </SatinPanel>;
}

// Four or more waiting with no open seat is enough interest for another table.
export const secondTable = game => game.waiting>=4 && game.open===0;
// "Fri, Dec 18, 7:00 PM" in the group's zone for the flyer; '' when unknown.
export function flyerWhen(game, zone) {
  if (!game?.scheduled_date || !game?.start_time) return '';
  try {
    const [y,m,d]=game.scheduled_date.split('-').map(Number);
    const [hh,mm]=game.start_time.split(':').map(Number);
    if (![y,m,d,hh,mm].every(Number.isFinite)) return '';
    // The stored date and time are the room's wall clock, so format them as
    // written and name the zone instead of converting.
    const wall=new Date(Date.UTC(y,m-1,d,hh,mm));
    const text=wall.toLocaleString('en-US',{weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZone:'UTC'});
    const place=zone?.split('/').pop()?.replaceAll('_',' ');
    return place ? text+' · '+place+' Time' : text;
  } catch { return ''; }
}

function GameCard({game, board, manage, userId, reload, zone}) {
  const {requestConfirm,ConfirmDialog} = useConfirmAction();
  const running = game.status === 'in_progress';
  const start = new Date(game.scheduled_date + 'T' + game.start_time + 'Z');
  const localTime = Number.isNaN(start.valueOf()) ? game.scheduled_date :
    start.toLocaleString('en-US', {weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZone:'UTC'});
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const busyRef = useRef(false);
  async function change() {
    if (busyRef.current || !await requestConfirm({title:running ? 'End Game?' : 'Start Game?',message:game.title,confirmLabel:running ? 'End Game' : 'Start Game'})) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const result = await request(userId,'home-games/events/' + encodeURIComponent(game.id), {
        method:'PUT',body:JSON.stringify({action:running ? 'complete' : 'start'})
      });
      if (result.event?.status !== (running ? 'completed' : 'in_progress')) throw new Error();
      reload();
    } catch {
      setError('Change Unverified. Refresh The Schedule To Check The Game Before Trying Again.');
    } finally {
      // Give the control back. It used to stay disabled until the page was
      // reloaded; the server starts and completes a game once however often
      // it is asked.
      busyRef.current = false;
      setBusy(false);
    }
  }
  return <SatinPanel as="article" className={styles.panel}>
    <strong>{running ? 'Game In Progress' : 'Upcoming Game'}</strong>
    <h2>{game.title}</h2>
    <p>{stage(game,zone)}{secondTable(game)?' · Consider Another Table':''}</p>
    {secondTable(game) && <LinkKey href={manage+'?tab=night&lineupEvent='+encodeURIComponent(game.id)+'#game-desk-seating'}>Open Second Table</LinkKey>}
    {game.open>0 && !running && <LinkKey href={manage+'?tab=settings&action=announce'}>{game.open===1?'Fill Last Seat':'Fill My Table'}</LinkKey>}
    {running && board && <LinkKey primary href={board+'?lineupEvent='+encodeURIComponent(game.id)+'#lineup'}>Game Night Controls</LinkKey>}
    <p>{localTime} · {zone?.split('/').pop()?.replaceAll('_',' ')}</p>
    <p>{[game.game_type?.toUpperCase(),game.stakes].filter(Boolean).join(' · ')}</p>
    <div className={styles.counts}>
      {[[game.confirmed,'Confirmed'],[game.maybe,'Maybe'],[game.declined,'Declined'],
        [game.checkedIn,'Checked In'],[game.late,'Running Late'],[game.awaiting,'No Reply'],[game.playing ?? 0,'Playing'],[game.locked ?? 0,'Locked'],
        [game.open,'Open'],[game.waiting,'Waiting'],[game.runningTables ?? 0,'Live Tables']].map(([n,label]) =>
        <div key={label}><b>{n ?? 'N/A'}</b>{label}</div>)}
    </div>
    <p aria-live="polite">{game.reserved} RSVP Seats Including Guests{game.min_players > game.confirmed && !running ? ' · ' + (game.min_players-game.confirmed) + ' More Needed' : ''}</p>
    {game.pending > 0 && <a href={manage+(game.format === 'tournament' ? '?tab=tournaments&eventId=' : '?tab=events&eventId=')+encodeURIComponent(game.id)}>{game.pending} {game.pending === 1 ? 'Pending RSVP Request' : 'Pending RSVP Requests'}</a>}
    <div className={styles.grid}>
      <LinkKey primary href={manage+'?tab=night&lineupEvent='+encodeURIComponent(game.id)}>Game Night Mode</LinkKey>
      {board && <LinkKey primary href={board+'?lineupEvent='+encodeURIComponent(game.id)+'#lineup'}>View Lineup</LinkKey>}
      <SatinButton size="lg" disabled={busy} onClick={change}>{running ? 'End Game' : 'Start Game'}</SatinButton>
    </div>
    <ConfirmDialog />
    {error && <div role="alert">{error} <SatinButton onClick={reload}>Refresh</SatinButton></div>}
  </SatinPanel>;
}

function Workspace({group, userId, role, reload}) {
  const [tab,setTab] = useState('Dashboard');
  const pref='home-view-'+userId+'-'+group.id;
  const [view,setView]=useState('Standard');
  useEffect(()=>{
    try {
      const saved=localStorage.getItem(pref);
      if (['Simple','Standard','Advanced'].includes(saved)) setView(saved);
    } catch { /* Preferences are optional. */ }
  },[pref]);
  const [series,setSeries] = useState(false);
  const [sharing,setSharing] = useState(false);
  const id = encodeURIComponent(group.id);
  const manage = groupsPath+'/'+id+'/manage';
  const board = group.slug ? hub+'/hub/home-games/'+encodeURIComponent(group.slug) :
    group.code ? hub+'/home-game/'+encodeURIComponent(group.code) : null;
  const announce = manage+'?tab=settings&action=announce';
  const create = manage+'?tab=events&action=schedule';
  const members = manage+'?tab=members';
  const checks=[
    ['Review Membership Policy',typeof group.approval==='boolean',manage+'?tab=settings'],
    ['Review Listing And Privacy', ['Listed','Private','Unlisted'].includes(group.listing),manage+'?tab=settings'],
    ['Schedule A Game',group.events.length>0,create],
    ['Build Your Roster',group.members>1,members],
    ['Preview Player Page',!!board,board || manage+'?tab=settings']
  ];
  const percent=checks.filter(([,ok])=>ok).length*20;
  return <>
    <SatinPanel className={styles.panel}>
      <h1>{group.name}</h1>
      <p>{group.members} Members {group.followers != null && ' · '+group.followers+' Followers'}</p>
      <p>Poker Near Me · {group.listing}</p>
      {group.approval && <p>Membership Approval Required</p>}
      {group.pending > 0 && <LinkKey href={members}>{group.pending} {group.pending === 1 ? 'Membership Request' : 'Membership Requests'}</LinkKey>}
    </SatinPanel>
    {(tab==='More'||(tab==='Dashboard'&&percent<100&&view!=='Simple')) && <details className={styles.fold}>
      <summary>Host Readiness · {percent}%</summary>
      <progress value={percent} max={100} aria-label="Host Readiness"/>
      <p>Optional Setup Guide · Private Games Can Stay Private.</p>
      {checks.map(([label,ok,url])=><p key={label}><a href={url}>{ok?'Ready':'Next'} · {label}</a></p>)}
      <p>Missing A Player? Review Membership Requests, Then Check RSVP Approval And Table Capacity.</p>
      <p>Missing An Alert? Open The Group Page On The Player’s Device And Check My Game Alerts, Device Permission And Quiet Hours.</p>
      <p>Missing From Search? Check Listing Visibility And Recent Activity. Private Games Are Hidden.</p>
    </details>}
    {board && <LinkKey href={board}>View As Player</LinkKey>}
    {(tab === 'Dashboard' || tab === 'My Games') && <>
      {tab === 'My Games' && <>
        <SatinButton size="lg" aria-expanded={series} onClick={()=>setSeries(!series)}>Repeat A Game</SatinButton>
        {series && <HomeSeries group={group} reload={reload} submit={draft=>request(userId,'home-games/recurring',{
          method:'POST',body:JSON.stringify({...draft,action:'schedule_series',group_id:group.id})
        })}/>}
      </>}
      {group.events.length === 0 && <SatinPanel className={styles.panel}><h2>No Games Scheduled</h2><p>Choose A Date And Invite Your Players.</p></SatinPanel>}
      {group.events.slice(0,tab==='Dashboard' && view!=='Advanced' ? 1 : undefined).map(game =>
        <GameCard key={game.id} {...{game,board,manage,userId,reload}} zone={group.zone}/>)}
      <div className={styles.grid}>
        <LinkKey primary href={create}><CalendarPlus/>Create Game</LinkKey>
        <LinkKey href={announce}><Send/>Send Message</LinkKey>
        <LinkKey href={members}><Users/>My Players</LinkKey>
        {board && <SatinButton size="lg" aria-expanded={sharing} onClick={()=>setSharing(!sharing)}><Share2/>Invite Players</SatinButton>}
        <LinkKey href={manage+'?tab=settings'}><MapPin/>My Listing</LinkKey>
        <LinkKey href={hub+'/room-live?group='+id}><Video/>Stream The Room</LinkKey>
      </div>
      {sharing && board && <Invite url={group.events.length ? board+'?lineupEvent='+encodeURIComponent(group.events[0].id)+'#lineup' : board} name={group.name} when={flyerWhen(group.events[0],group.zone)}/>}
      <LinkKey href={manage+'?tab=night'}>Recaps, Seasons And Analytics</LinkKey>
      <LinkKey href={manage+'?tab=night#phase5-ops'}>Waitlist Policy, Rules And Sub-Host Audit</LinkKey>
      {group.slug && <LinkKey href={hub+'/hg/'+encodeURIComponent(group.slug)}>Short Table-Tent Link (/hg/{group.slug})</LinkKey>}
      {(tab==='My Games'||view!=='Simple') && <LinkKey href={manage+'?tab=events'}>Manage Schedule And RSVPs</LinkKey>}
      {tab==='Dashboard' && view==='Advanced' && <HomeKit/>}
    </>}
    {tab === 'Players' && <>
      <LinkKey href={members}>Review Members And Requests</LinkKey>
      <LinkKey href="/commander/member-import">Import Player CSV</LinkKey>
      <LinkKey href={groupsPath+'/'+id+'/roster'}>Player Roster</LinkKey>
      <LinkKey href={manage+'?tab=night'}>Best Night And Attendance</LinkKey>
      {board && <Invite url={board} name={group.name}/>}
    </>}
    {tab === 'Messages' && <>
      <LinkKey primary href={announce}>Message My Players</LinkKey>
      <LinkKey href={manage+'?tab=night'}>Message Reach And Delivery</LinkKey>
      <LinkKey href={hub+'/hub/messenger'}>Open Messenger</LinkKey>
    </>}
    {tab === 'Live Room' && <>
      <LinkKey primary href={hub+'/room-live?group='+id}><Video/>Stream The Room</LinkKey>
      {!group.events.length && <LinkKey href={create}>Schedule A Game</LinkKey>}
      {board && group.events.map(e=><SatinPanel key={e.id} className={styles.panel}>
        <h2>{e.title}</h2>
        <p>{e.scheduled_date} · {e.playing ?? 0} Playing · {e.waiting} Waiting</p>
        <LinkKey primary href={board+'?lineupEvent='+encodeURIComponent(e.id)+'#lineup'}>Manage Seats</LinkKey>
      </SatinPanel>)}
      <LinkKey href={manage+'?tab=events'}>Review RSVPs</LinkKey>
    </>}
    {tab === 'More' && <>
      <label>Dashboard View<select value={view} onChange={e=>{
        const value=e.target.value;setView(value);
        try { localStorage.setItem(pref,value); } catch { /* Session only. */ }
      }}><option>Simple</option><option>Standard</option><option>Advanced</option></select></label>
      <p>Simple Focuses On The Next Game. Standard Adds Setup Guidance. Advanced Shows All Upcoming Games And Tools. More Always Contains Every Available Tool.</p>
      <HomePractice/>
      <HomeKit/>
      {board && <LinkKey href={board}>Social Page</LinkKey>}
      <LinkKey href={manage+'?tab=settings'}>Poker Near Me Listing</LinkKey>
      <LinkKey href={manage+'?tab=tournaments'}>Home Tournaments</LinkKey>
      {tools.map(([label,path]) => {
        const href = '/commander/'+path;
        return canRoleAccessRoute(role,href) && canAccessRoute('home_game',href) && <LinkKey key={path} href={href}>{label}</LinkKey>;
      })}
      <LinkKey href={groupsPath+'/create'}>Create Another Home Game</LinkKey>
      <LinkKey href="/commander/choose-club?settings=1">Switch Account</LinkKey>
    </>}
    <SatinPanel as="nav" aria-label="Home Game" className={styles.nav}>
      {['Dashboard','My Games','Players','Messages','Live Room','More'].map(label =>
        <SatinButton key={label} size="lg" pressed={tab===label} onClick={()=>{setTab(label);setSharing(false);window.scrollTo(0,0);}}>{label}</SatinButton>)}
    </SatinPanel>
  </>;
}

export default function HomeHost({staff}) {
  const [groups,setGroups] = useState(null);
  const [selected,setSelected] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('group') || ''; } catch { return ''; }
  });
  const [summary,setSummary] = useState(null);
  const [error,setError] = useState('');
  const [stale,setStale] = useState(false);
  // The account and game on screen, so a quiet refresh knows what it may keep.
  const shown = useRef(null);
  const [revision,setRevision] = useState(0);
  const [refresh,setRefresh] = useState(0);
  useEffect(() => {
    const resume = () => setRefresh(n=>n+1);
    window.addEventListener('online',resume);
    window.addEventListener('focus',resume);
    return ()=>{window.removeEventListener('focus',resume);window.removeEventListener('online',resume);};
  },[]);
  const groupId = summary?.id;
  useEffect(() => {
    if (!groupId) return;
    let timer;
    const channel = supabase.channel('hg-board-'+groupId)
      .on('broadcast',{event:'changed'},()=>{
        if (!timer) timer=setTimeout(()=>{timer=null;setRefresh(n=>n+1);},250);
      }).subscribe();
    return ()=>{clearTimeout(timer);supabase.removeChannel(channel);};
  },[groupId]);
  const clear = () => { shown.current=null; setSummary(null); };
  const reload = () => { clear(); setRevision(r=>r+1); };
  const userId = staff.user_id;
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    setError('');
    if (shown.current && shown.current.userId!==userId) clear();
    async function load() {
      const {home_groups:list} = await request(userId,'my-commander-accounts',{signal});
      if (!Array.isArray(list)) throw new Error('Unable To Read Your Home Games');
      if (signal.aborted) return;
      setGroups(list);
      const id = list.find(item=>item.id===selected)?.id || list[0]?.id;
      if (!id) {clear();return;}
      const data = await request(userId,'home-games/host-summary?group_id='+encodeURIComponent(id),{signal});
      if (data.id !== id || !Array.isArray(data.events)) throw new Error('Unable To Verify Your Home Game');
      if (signal.aborted) return;
      shown.current={userId};
      try { sessionStorage.setItem('hg-selected-group:' + userId, id); } catch { /* Session storage optional */ }
      setSummary(data);
      setStale(false);
    }
    load().catch(e=>{
      if (signal.aborted) return;
      // Focus, coming back online and every seat change re-read this page. One
      // failed read used to blank the host's whole desk mid-game. Only an
      // answer that this account may not see the game takes it away.
      if (shown.current && !e.closed) { setStale(true); return; }
      clear();
      setError(e.message || 'Unable To Load Games');
    });
    return ()=>controller.abort();
  }, [userId,selected,revision,refresh]);
  return <main className={styles.root}>
    <div className={styles.heading}><strong>Home Game</strong><SatinButton size="lg" className={styles.refresh} aria-label="Refresh Games" onClick={reload}><RefreshCw size={17}/></SatinButton></div>
    {groups?.length>1 && <select aria-label="Select Home Game" value={summary?.id || selected || groups[0].id}
      onChange={e=>{clear();setSelected(e.target.value);}}>
      {groups.map(g=><option key={g.id} value={g.id}>{g.name} · {g.city}</option>)}
    </select>}
    {stale && summary && <div role="status">Could Not Refresh. These Details May Have Changed. <SatinButton onClick={()=>setRefresh(n=>n+1)}>Try Again</SatinButton></div>}
    {error ? <div role="alert">{error} <SatinButton onClick={reload}>Retry</SatinButton></div> :
      groups?.length===0 ? <SatinPanel className={styles.panel}><h1>Host Your First Game</h1><p>Choose Your City, Set Membership Approval And Invite Players.</p>
        <HomePractice/>
        <LinkKey primary href={groupsPath+'/create'}>Create My Home Game</LinkKey>
        <LinkKey href={groupsPath+'/join'}>Join With A Code</LinkKey></SatinPanel> :
      summary ? <Workspace key={summary.id} group={summary} userId={userId} role={staff.role} reload={reload}/> :
      <p role="status">Loading Your Games...</p>}
  </main>;
}
