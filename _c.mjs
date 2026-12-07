import { chromium } from '@playwright/test'; import fs from 'fs';
const B='https://commander.smarter.poker'; const staff=JSON.parse(fs.readFileSync(''+(process.env.STAFF||"/home/claude/p5/manager.json")+'')); const st=JSON.parse(fs.readFileSync('/home/claude/p4/state.json'));
const T=st.tid; const V=3705;
const routes=(process.argv[2]?process.argv[2].split(','):['dashboard','waitlist/desk','tables','floor','table/'+st.tables[0].id,'open-game','must-move','floor-calls','dealer-rotation','dealers','cashier','time-billing','members','comps','high-hands','promotions','tournaments','tournaments/'+T,'td/'+T,'td/'+T+'/clock','td/'+T+'/players','td/'+T+'/tables','td/'+T+'/payouts','tournaments/'+T+'/clock-display','tournaments/'+T+'/public','displays','displays/waitlist?venue_id='+V,'displays/tables?venue_id='+V,'displays/combined?venue_id='+V,'kiosk','tablet/1','dealer/1','player/1?venue_id='+V,'lobby?venue_id='+V,'close-day','reports','analytics','activity','staff','schedule','time-clock','shift-handoff','incidents','settings','system-info','game-types','room-presets','table-assignments','poker-room','responsible-gaming','print-station','announcements','exports','table-tablets']);
const [w,hgt]=(process.argv[3]||'1440x900').split('x').map(Number); const tag=process.argv[4]||'d';
const proxy=process.env.HTTPS_PROXY||process.env.https_proxy;
const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,proxy:proxy?{server:proxy}:undefined,args:['--no-sandbox']});
const ctx=await browser.newContext({viewport:{width:w,height:hgt}});
await ctx.addInitScript((s)=>{try{localStorage.setItem('commander_staff',JSON.stringify(s)); if(s.__unlock){for(const r of ['staff','settings','analytics','reports','close-day','exports']) sessionStorage.setItem('pin_unlock_/commander/'+r,'true')}}catch{}},{...staff,__unlock:!!process.env.UNLOCK});
const out=[];
for (const r of routes){ const page=await ctx.newPage(); const errs=[],bad=[]; 
  page.on('pageerror',e=>errs.push('PAGEERR '+String(e.message).slice(0,160)));
  page.on('console',m=>{ if(m.type()==='error'){const t=m.text(); if(!/favicon|Failed to load resource/.test(t)) errs.push('CONSOLE '+t.slice(0,160))}});
  page.on('response',x=>{ const u=x.url(); if(x.status()>=400 && /smarter\.poker/.test(u)) bad.push(x.status()+' '+x.request().method()+' '+u.replace(B,'').slice(0,110)); });
  let status='?'; try{ const resp=await page.goto(B+'/commander/'+r,{waitUntil:'networkidle',timeout:45000}); status=resp?.status(); }catch(e){ status='TIMEOUT'; }
  await page.waitForTimeout(1500);
  const info=await page.evaluate(()=>{const t=document.body.innerText||'';const de=document.documentElement;return {len:t.length,final:location.pathname,overflowX:de.scrollWidth-de.clientWidth,head:t.replace(/\s+/g,' ').slice(0,140),flags:(t.match(/undefined|NaN|\[object Object\]|Invalid Date|null\b/g)||[]).slice(0,5),errText:(t.match(/(Failed To [A-Za-z ]+|Something Went Wrong|Unable To [A-Za-z ]+|Error[: ][A-Za-z ]{0,40})/g)||[]).slice(0,3)}});
  const file='/home/claude/p5/'+tag+'_'+r.replace(/[^a-z0-9]+/gi,'_').slice(0,60)+'.png'; await page.screenshot({path:file,fullPage:false}).catch(()=>{});
  out.push({r,status,...info,errs:[...new Set(errs)].slice(0,4),bad:[...new Set(bad)].slice(0,5)}); await page.close(); }
await browser.close(); fs.writeFileSync('/home/claude/p5/crawl_'+tag+'.json',JSON.stringify(out,null,1));
for (const o of out){ const probs=[]; if(o.status!==200)probs.push('status '+o.status); if(!o.final.endsWith('/commander/'+o.r.split('?')[0]))probs.push('redirect->'+o.final); if(o.len<80)probs.push('nearly empty'); if(o.overflowX>4)probs.push('overflowX '+o.overflowX); if(o.flags.length)probs.push('text:'+o.flags.join('|')); if(o.errText.length)probs.push('msg:'+o.errText.join('|')); if(o.errs.length)probs.push(...o.errs); if(o.bad.length)probs.push(...o.bad); console.log((probs.length?'ISSUE ':'ok    ')+o.r.replace(T,'<T>').slice(0,46).padEnd(46), probs.join(' ;; ').slice(0,420)); }
