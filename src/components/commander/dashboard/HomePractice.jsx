import { useEffect, useState } from 'react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { distribute, rehearsal, rehearse } from '../../../lib/home-games/practice';
import styles from './HomeHost.module.css';

function Clock() {
  const [seconds,setSeconds]=useState(1200);
  const [end,setEnd]=useState(null);
  useEffect(()=>{
    if (!end) return;
    const tick=()=>{
      const left=Math.max(0,Math.ceil((end-Date.now())/1000));
      setSeconds(left);
      if (!left) setEnd(null);
    };
    const timer=setInterval(tick,500);
    tick();
    return ()=>clearInterval(timer);
  },[end]);
  return <div className={styles.panel}>
    <strong>Level Timer · {Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</strong>
    {!end && <select aria-label="Level Length" value="" onChange={e=>setSeconds(+e.target.value*60)}>
      <option value="" disabled>Set Level Length</option>{[1,5,10,15,20,30,45,60].map(n=><option key={n} value={n}>{n} Minutes</option>)}
    </select>}
    <SatinButton disabled={!seconds} onClick={()=>setEnd(end?null:Date.now()+seconds*1000)}>{end?'Pause':'Run Timer'}</SatinButton>
    {!seconds && <p role="status">Level Complete</p>}
  </div>;
}

export function HomePractice() {
  const [state,setState]=useState(rehearsal);
  const act=(action,i,n)=>setState(old=>rehearse(old,action,i,n));
  const players=state.players;
  const seated=players.filter(p=>p.seat);
  const waiting=players.filter(p=>p.state==='Waiting');
  const available=Array.from({length:state.tables*9},(_,i)=>i+1).filter(n=>!seated.some(p=>p.seat===n));
  const position=n=>'T'+Math.ceil(n/9)+' · Seat '+(1+(n-1)%9);
  return <details className={styles.fold}>
    <summary>Practice Mode</summary>
    <SatinPanel className={styles.panel}>
      <h2>Demo Only · {state.phase}</h2>
      <p>Fictional Players Only. No Messages, Camera Access Or Changes To Your Real Games. Closing The Dashboard Clears This Demo.</p>
      <p>{seated.length} Reserved · {available.length} Open · {waiting.length} Waiting · {state.sent} Simulated Invitations</p>
      <SatinButton onClick={()=>act('reset')}>Reset Demo Game</SatinButton>
      {state.phase!=='Ended' && <>
        <div className={styles.grid}>
          <SatinButton onClick={()=>act('Invite')}>Simulate Invitations</SatinButton>
          <SatinButton disabled={!waiting.length || !available.length} onClick={()=>act('Call Next')}>Call Next</SatinButton>
          {state.tables===1 && <SatinButton onClick={()=>act('Open Table 2')}>Open Table 2</SatinButton>}
          <SatinButton onClick={()=>act(state.phase==='Planning'?'Start Game':'End Game')}>{state.phase==='Planning'?'Start Demo Game':'End Demo Game'}</SatinButton>
          <SatinButton aria-pressed={state.screen} onClick={()=>act('Toggle TV')}>Demo TV</SatinButton>
          <SatinButton aria-pressed={state.camera} onClick={()=>act('Toggle Camera')}>Demo Camera</SatinButton>
        </div>
        {state.camera && <p>Simulated Preview · Check For Consent And Keep Cards, Screens And Entrances Out Of View.</p>}
        {state.screen && <div className={styles.counts}>{seated.slice().sort((a,b)=>a.seat-b.seat).map(p=><div key={p.name}>{position(p.seat)}<br/>{p.name}</div>)}</div>}
        <Clock/>
        <p role="status">{state.log[0] || 'Choose A Player To Practice'}</p>
        {players.map((p,i)=><details key={p.name}>
          <summary>{p.name} · {p.role} · {p.state} {p.seat?position(p.seat):''}</summary>
          <div className={styles.grid}>
            {({Confirmed:['Check In','Late','Cancel'],Pending:['Approve'],Invited:['Join'],Playing:['Break','Cancel'],Break:['Check In','Cancel'],Late:['Check In','Cancel'],Waiting:['Cancel'],Cancelled:[]}[p.state]).map(a=><SatinButton key={a} onClick={()=>act(a,i)}>{a}</SatinButton>)}
            {p.seat && <select aria-label={'Move '+p.name} value="" onChange={e=>act('Move',i,+e.target.value)}>
              <option value="" disabled>Move To</option>{available.map(n=><option key={n} value={n}>{position(n)}</option>)}
            </select>}
          </div>
        </details>)}
      </>}
      {state.phase==='Ended' && <><p>Demo Recap · {players.filter(p=>p.state==='Cancelled').length} Cancellations · {state.tables} Tables</p>{state.log.map((item,i)=><p key={i}>{item}</p>)}</>}
    </SatinPanel>
  </details>;
}

export function HomeKit() {
  const [names,setNames]=useState('');
  const [size,setSize]=useState(9);
  const [draw,setDraw]=useState(null);
  const [chips,setChips]=useState([8,8,4,7]);
  const [costs,setCosts]=useState(['','','']);
  return <SatinPanel className={styles.panel}>
    <h2>Game Night Tools</h2>
    <p>Private To This Screen. Your Draw And Estimates Clear When You Leave.</p>
    <details className={styles.fold}><summary>Seat And Dealer Draw</summary>
      <label>One Name Per Line<textarea rows={6} maxLength={4000} value={names} onChange={e=>{setNames(e.target.value);setDraw(null);}}/></label>
      <label>Seats Per Table<select value={size} onChange={e=>{setSize(+e.target.value);setDraw(null);}}>{[2,3,4,5,6,7,8,9,10].map(n=><option key={n}>{n}</option>)}</select></label>
      <SatinButton onClick={()=>setDraw(distribute(names,size))}>Draw Seats</SatinButton>
      {draw && !draw.length && <p role="alert">Enter 1 To 100 Names</p>}
      {draw?.map(({name,table,seat})=><p key={table+'-'+seat}>{name} · Table {table} · Seat {seat}{seat===1?' · Dealer':''}</p>)}
    </details>
    <details className={styles.fold}><summary>Chip Calculator</summary>
      {[25,100,500,1000].map((v,i)=><label key={v}>{v} Chips Per Player<input type="number" min="0" max="500" value={chips[i]} onChange={e=>setChips(chips.map((c,k)=>i===k?Math.min(500,Math.max(0,Math.floor(+e.target.value))):c))}/></label>)}
      <p>Starting Stack · {chips.reduce((sum,c,i)=>sum+c*[25,100,500,1000][i],0)}</p>
    </details>
    <details className={styles.fold}><summary>Hosting Expenses</summary>
      {['Food','Drinks','Supplies'].map((v,i)=><label key={v}>{v}<input type="number" min="0" step="0.01" value={costs[i]} onChange={e=>setCosts(costs.map((c,k)=>i===k?e.target.value:c))}/></label>)}
      <p>Total · {'$'+(costs.reduce((sum,c)=>sum+Math.max(0,Math.round(Number(c)*100)),0)/100).toFixed(2)}</p>
    </details>
    <details className={styles.fold}><summary>Equipment Checklist</summary>
      {['Tables And Chairs','Decks And Dealer Buttons','Chips And Racks','Refreshments','Parking And Entry Instructions','Camera Consent'].map(v=><label key={v}><input type="checkbox"/> {v}</label>)}
    </details>
  </SatinPanel>;
}
