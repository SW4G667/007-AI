/* 007 Workspace V9 shell: routing, realtime connection state, mobile work panel. */
(function(){
  if(window.__workspaceV9Loaded)return; window.__workspaceV9Loaded=true;
  const routes=new Set(['home','office','agents','tasks','automations','projects','browser','files','crm','integrations','notifications','team','settings']);
  const active=new Set(['queued','planning','executing','responding','verifying','recovered','paused','waiting_user']);
  const V=window.V9=window.V9||{};
  const arr=v=>Array.isArray(v)?v:[];
  V.arr=arr;
  V.escape=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  V.uuid=()=>crypto.randomUUID?crypto.randomUUID():`v9_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  V.nowSec=()=>Date.now()/1000;
  V.active=active;
  V.merge=(target,rows)=>{for(const row of arr(rows)){if(!row?.id)continue;const i=target.findIndex(x=>x.id===row.id);if(i>=0)target[i]={...target[i],...row};else target.push(row)}if(target===S.jobEvents&&target.length>600){target.sort((a,b)=>Number(a.created_at||0)-Number(b.created_at||0));target.splice(0,target.length-600)}};
  V.currentJob=()=>arr(S.jobs).filter(j=>(j.conversation_id||j.session_id)===S.session&&active.has(String(j.status||''))).sort((a,b)=>Number(b.updated_at||0)-Number(a.updated_at||0))[0]||null;
  V.phase=job=>job?({queued:'Na fila',planning:'Planejando',executing:'Executando',responding:'Respondendo',verifying:'Revisando',waiting_user:'Aguardando você',paused:'Pausada',recovered:'Retomando',completed:'Concluído',failed:'Erro',canceled:'Cancelado',cancelled:'Cancelado'})[job.status]||job.phase||job.status:'Pronto';
  Object.assign(S,{v9Connection:'connecting',v9Sheet:'50',v9SendPending:0});

  V.cleanProgress=()=>{
    const clean=t=>String(t||'').replace(/\s*·\s*\d+(?:\.\d+)?%/g,'').trim();
    for(const el of [document.querySelector('#workPanelStatus'),document.querySelector('#runStrip small')])if(el){const n=clean(el.textContent);if(n!==el.textContent)el.textContent=n}
    const bar=document.querySelector('#runStrip .runStripProgress');if(bar)bar.hidden=true;
  };
  V.updateStatus=()=>{const el=document.querySelector('#workPanelStatus'),job=V.currentJob();if(el)el.textContent=job?V.phase(job):(S.v9SendPending?'Enviando…':'Pronto');document.querySelector('#chatLiveDot')?.classList.toggle('on',!!job&&job.status!=='waiting_user');if(job?.status==='waiting_user'){const send=document.querySelector('#chatSend');if(send)send.disabled=false;const strip=document.querySelector('#runStrip');if(strip)strip.hidden=true}V.cleanProgress()};
  V.updateConnection=()=>{const text=document.querySelector('#runtimeText'),dot=document.querySelector('#runtimeDot');if(S.v9Connection==='connected'){dot?.classList.add('on');if(text&&!/V\d|realtime/i.test(text.textContent||''))text.textContent='Conectado'}else if(S.v9Connection==='reconnecting'){dot?.classList.remove('on');if(text)text.textContent='Reconectando…'}};

  function route(){const requested=new URLSearchParams(location.search).get('view');if(typeof setRoute==='function')setRoute(requested&&routes.has(requested)?requested:'office',false)}
  function hideInternal(){const head=document.querySelector('#toggleInternal')?.closest('.surfaceHead');if(head){head.hidden=true;head.style.setProperty('display','none','important')}const log=document.querySelector('#internalLog');if(log){log.hidden=true;log.style.setProperty('display','none','important');log.setAttribute('aria-hidden','true')}const hub=document.querySelector('.collabHub span');if(hub)hub.textContent='EQUIPE'}
  function sheet(value){const p=document.querySelector('#workPanel');if(!p)return;S.v9Sheet=String(value);p.classList.remove('sheet25','sheet50','sheet90','sheetFull');p.classList.add(value==='full'?'sheetFull':`sheet${value}`,'open')}
  function mobile(){const h=document.querySelector('.mobileHandle'),p=document.querySelector('#workPanel');if(!h||!p||h.dataset.v9Bound)return;h.dataset.v9Bound='1';let y=0,height=0,drag=false;h.setAttribute('role','button');h.setAttribute('aria-label','Redimensionar painel do chat');h.addEventListener('pointerdown',e=>{if(innerWidth>720)return;drag=true;y=e.clientY;height=p.getBoundingClientRect().height;h.setPointerCapture?.(e.pointerId)});h.addEventListener('pointermove',e=>{if(!drag)return;p.style.height=Math.max(innerHeight*.22,Math.min(innerHeight,height+y-e.clientY))+'px'});h.addEventListener('pointerup',()=>{if(!drag)return;drag=false;const r=p.getBoundingClientRect().height/innerHeight;p.style.height='';sheet(r<.38?'25':r<.7?'50':r<.96?'90':'full')});document.querySelector('#expandChat')?.addEventListener('click',()=>innerWidth<=720&&sheet(S.v9Sheet==='90'?'full':'90'))}
  function observer(){const p=document.querySelector('#workPanel');if(!p||p.dataset.v9Observer)return;p.dataset.v9Observer='1';let q=false;new MutationObserver(()=>{if(q)return;q=true;queueMicrotask(()=>{q=false;V.cleanProgress()})}).observe(p,{subtree:true,childList:true,characterData:true})}

  const Native=window.EventSource;
  if(Native&&!window.__v9EventSourceWrapped){window.__v9EventSourceWrapped=true;const Wrapped=function(url,cfg){const es=new Native(url,cfg);if(String(url).includes('/api/events')){es.addEventListener('update',e=>window.V9?.onRealtime?.(e));es.addEventListener('open',()=>{S.v9Connection='connected';V.updateConnection()});es.addEventListener('error',()=>{S.v9Connection='reconnecting';V.updateConnection()})}return es};Wrapped.prototype=Native.prototype;Object.setPrototypeOf(Wrapped,Native);window.EventSource=Wrapped}

  function boot(){route();hideInternal();mobile();observer();V.updateConnection();V.updateStatus();document.title='Octopus — Agent Workspace';setTimeout(()=>{route();hideInternal();mobile();observer();V.updateStatus();window.V9?.bootChat?.()},140)}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();
