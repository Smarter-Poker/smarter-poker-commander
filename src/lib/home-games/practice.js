// The rehearsal owns no IDs, credentials or transports. It is never serialized.
export function rehearsal() {
  return {phase:'Planning', tables:1, sent:0, players:Array.from({length:30},(_,i)=>({
    name:['Alex','Sam','Riley','Casey','Drew','Morgan','Charlie','Avery','Taylor','Robin','Quinn','Reese'][i] || 'Player '+(i+1),
    role:i<2?'Co-Host':i>=28?'Guest':'Player',state:i<7?'Confirmed':i<13?'Waiting':i===13?'Pending':'Invited',
    seat:i<7?i+1:null,order:i
  })), log:[], camera:false, screen:false};
}
export function rehearse(state,action,index,value) {
  if (action==='reset') return rehearsal();
  if (state.phase==='Ended') return state;
  const next={...state,players:state.players.map(p=>({...p}))};
  const actor=next.players[index];
  const taken=n=>next.players.some(p=>p.seat===n);
  const free=()=>Array.from({length:9*next.tables},(_,i)=>i+1).find(n=>!taken(n));
  const waiting=()=>next.players.filter(p=>p.state==='Waiting').sort((a,b)=>a.order-b.order)[0];
  let note=action;
  if (action==='Invite') next.sent=next.players.filter(p=>p.state==='Invited').length;
  else if (action==='Open Table 2' && next.tables===1) next.tables=2;
  else if (action==='Start Game' && state.phase==='Planning') next.phase='Live';
  else if (action==='End Game' && state.phase==='Live') {
    next.phase='Ended'; next.camera=false; next.screen=false;
  } else if (action==='Toggle TV') next.screen=!state.screen;
  else if (action==='Toggle Camera') next.camera=!state.camera;
  else if (action==='Call Next' && waiting() && free()) {
    const player=waiting();
    player.seat=free(); player.state='Confirmed'; note+=' · '+player.name;
  } else if (actor) {
    note=actor.name+' · '+action;
    if (action==='Approve' && actor.state==='Pending') actor.state='Invited';
    else if (action==='Join' && actor.state==='Invited') {
      actor.seat=waiting()?null:free()||null;
      actor.state=actor.seat?'Confirmed':'Waiting';
      actor.order=Math.max(...next.players.map(p=>p.order))+1;
    } else if (action==='Move' && actor.seat && Number.isInteger(value) && value>=1 && value<=next.tables*9 && !taken(value)) actor.seat=value;
    else if (action==='Cancel' && (actor.seat || actor.state==='Waiting')) {actor.seat=null;actor.state='Cancelled';}
    else if (action==='Check In' && ['Confirmed','Late','Break'].includes(actor.state)) actor.state='Playing';
    else if (action==='Late' && actor.state==='Confirmed') actor.state='Late';
    else if (action==='Break' && actor.state==='Playing') actor.state='Break';
    else return state;
  } else return state;
  next.log=[note,...state.log].slice(0,8);
  return next;
}

export function stage(game,zone,now=new Date()) {
  if (!game) return 'Create Your First Game';
  if (game.status==='in_progress') return 'Live';
  let day;
  try {day=new Intl.DateTimeFormat('sv-SE',{timeZone:game.timezone||zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(now);}
  catch {return 'Check Room Time';}
  if (game.scheduled_date<day) return 'Review Missed Start';
  if (game.open===0) return game.waiting?'Waitlist Open':'Full';
  if (game.confirmed>=game.min_players) return 'Minimum Reached';
  if (game.confirmed===game.min_players-1) return 'Almost There';
  return game.scheduled_date===day?'Game Day':game.confirmed?'Building':'Scheduled';
}

export function distribute(names,size,random=Math.random) {
  const players=names.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if (!players.length || players.length>100 || !Number.isInteger(size) || size<2 || size>10) return [];
  for (let i=players.length-1;i>0;i--) {
    const j=Math.floor(random()*(i+1));
    [players[i],players[j]]=[players[j],players[i]];
  }
  const count=Math.ceil(players.length/size);
  return players.map((name,i)=>({name,table:1+i%count,seat:1+Math.floor(i/count)}));
}
