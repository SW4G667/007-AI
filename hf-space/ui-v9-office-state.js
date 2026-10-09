/* 007 Workspace V9 — Office state adapter.
   Visual redesign is intentionally separate; this file only makes the existing
   Office representation follow the same backend state used by Tasks/Chat. */
(function(){
  if(window.__workspaceV9OfficeState)return;
  window.__workspaceV9OfficeState=true;

  const ACTIVE=new Set(['queued','planning','executing','responding','verifying','waiting_user','paused','recovered']);
  const TERMINAL=new Set(['completed','failed','canceled','cancelled']);
  const CLASSES=['idle','queued','thinking','browsing','coding','reading','writing','testing','waiting','reviewing','syncing','error','completed'];
  const arr=v=>Array.isArray(v)?v:[];
  const ts=v=>Number(v||0);

  function newest(rows){return arr(rows).slice().sort((a,b)=>ts(b.updated_at||b.created_at)-ts(a.updated_at||a.created_at))[0]||null}
  function agentJobs(agent){
    const all=arr(window.S?.jobs).filter(job=>job&&(job.agent_id===agent.id||job.role_key===agent.role_key));
    const active=newest(all.filter(job=>ACTIVE.has(String(job.status||''))));
    if(active)return active;
    const recent=newest(all.filter(job=>TERMINAL.has(String(job.status||''))&&Date.now()/1000-ts(job.updated_at||job.finished_at)<5));
    return recent;
  }
  function agentRun(agent,job){
    return newest(arr(window.S?.agentRuns).filter(run=>run?.agent_id===agent.id&&(!job||!run.job_id||run.job_id===job.id)));
  }

  function semanticState(agent,job,run){
    if(!job)return{mode:'idle',label:'Disponível'};
    const status=String(job.status||'');
    const phase=String(job.phase||'');
    const activity=String(run?.activity||'').trim();
    const tool=String(run?.tool||'').toLowerCase();
    const text=(activity+' '+tool).toLowerCase();

    if(status==='failed'||run?.status==='failed')return{mode:'error',label:'Erro'};
    if(status==='completed')return{mode:'completed',label:'Concluído'};
    if(status==='canceled'||status==='cancelled')return{mode:'idle',label:'Disponível'};
    if(status==='waiting_user'||phase==='waiting_user')return{mode:'waiting',label:'Aguardando você'};
    if(status==='paused'||phase==='paused')return{mode:'waiting',label:'Pausado'};
    if(status==='queued')return{mode:'queued',label:'Na fila'};
    if(status==='planning'||phase==='planning')return{mode:'thinking',label:'Planejando'};
    if(status==='responding'||phase==='responding')return{mode:'writing',label:'Respondendo'};
    if(status==='verifying'||phase==='verifying')return{mode:'reviewing',label:'Revisando'};

    // Detailed execution labels come from the real run/tool state when available.
    if(/browser|naveg|search|pesquis/.test(text))return{mode:'browsing',label:activity||'Navegando'};
    if(/test|qa|verif|review/.test(text))return{mode:'testing',label:activity||'Testando'};
    if(/read|lendo|arquivo.*ler/.test(text))return{mode:'reading',label:activity||'Lendo'};
    if(/write|escrev|draft/.test(text))return{mode:'writing',label:activity||'Escrevendo'};
    if(/project|file|git|code|cod|build|deploy/.test(text))return{mode:'coding',label:activity||'Programando'};
    return{mode:'thinking',label:activity||'Executando'};
  }

  function applyAgent(el){
    const id=el.dataset.agent,role=el.dataset.role;
    const agent=arr(window.S?.agents).find(a=>a.id===id)||arr(window.S?.agents).find(a=>a.role_key===role);
    if(!agent)return;
    const job=agentJobs(agent),run=agentRun(agent,job),state=semanticState(agent,job,run);
    el.classList.remove(...CLASSES);el.classList.add(state.mode);
    el.dataset.backendState=String(job?.status||'idle');
    el.dataset.backendPhase=String(job?.phase||'idle');
    const status=el.querySelector('.agentLabel em');if(status)status.textContent=state.label;
    const worker=el.querySelector('.worker');if(worker)worker.setAttribute('aria-label',`${agent.name||agent.role_label||'Agente'} ${state.label}`);
    const task=el.querySelector('.agentTask span');
    if(task)task.textContent=job?.title||agent.role_label||'Disponível';
  }

  function installRoomScene(){
    const canvas=document.querySelector('#officeCanvas');
    if(!canvas)return;
    canvas.classList.add('officeIsometric');
    if(!canvas.querySelector('.officeRoomDecor')){
      const decor=document.createElement('div');
      decor.className='officeRoomDecor';
      decor.setAttribute('aria-hidden','true');
      decor.innerHTML=`<svg class="roomIllustration" viewBox="0 0 1000 760" preserveAspectRatio="none" aria-hidden="true">
<defs>
 <linearGradient id="subFloor" x1="0" y1="0" x2="0.85" y2="1"><stop stop-color="#819780"/><stop offset=".52" stop-color="#607b70"/><stop offset="1" stop-color="#405a55"/></linearGradient>
 <linearGradient id="subWallL" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#3c4d4c"/><stop offset="1" stop-color="#202e30"/></linearGradient>
 <linearGradient id="subWallR" x1="1" y1="0" x2="0" y2="1"><stop stop-color="#475958"/><stop offset="1" stop-color="#273637"/></linearGradient>
 <linearGradient id="subMachine" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#405551"/><stop offset="1" stop-color="#1e302f"/></linearGradient>
 <radialGradient id="subLamp"><stop stop-color="#ffd995" stop-opacity=".55"/><stop offset="1" stop-color="#ffd995" stop-opacity="0"/></radialGradient>
 <filter id="subShadow" x="-.4" y="-.4" width="1.8" height="1.9"><feGaussianBlur stdDeviation="13"/></filter>
</defs>
<rect width="1000" height="760" fill="#111a1b"/>
<path d="M0 0H1000V760H0Z" fill="#0e1718"/>
<path d="M500 84 920 330 920 472 500 225 80 472 80 330Z" fill="#182425" opacity=".6"/>
<polygon points="80,330 500,84 500,225 80,472" fill="url(#subWallL)"/>
<polygon points="500,84 920,330 920,472 500,225" fill="url(#subWallR)"/>
<path d="M80 330 500 84 920 330" fill="none" stroke="#73807a" stroke-width="12" stroke-linecap="round"/>
<path d="M80 472 500 225 920 472" fill="none" stroke="#101819" stroke-width="18"/>
<path d="M80 463 500 216 920 463" fill="none" stroke="#839083" stroke-width="5" opacity=".58"/>
<g stroke="#75817a" stroke-width="3" opacity=".34"><path d="M150 428V289M225 385V245M300 340V202M375 296V158M450 252V112"/><path d="M550 112V252M625 158V296M700 202V340M775 245V385M850 289V428"/></g>
<g fill="#172122" stroke="#66756d" stroke-width="4"><path d="M130 355 254 282 254 342 130 415Z"/><path d="M150 354 234 305 234 344 150 394Z"/><path d="M744 282 867 355 867 414 744 342Z"/><path d="M765 305 848 354 848 393 765 345Z"/></g>
<g stroke="#c28e59" stroke-width="7" fill="none" opacity=".85"><path d="M116 281 459 80 493 100"/><path d="M884 281 541 80 507 100"/></g>
<g fill="url(#subLamp)"><ellipse cx="276" cy="277" rx="98" ry="78"/><ellipse cx="724" cy="277" rx="98" ry="78"/><ellipse cx="500" cy="128" rx="95" ry="72"/></g>
<g fill="#ffd68d"><circle cx="276" cy="277" r="5"/><circle cx="724" cy="277" r="5"/><circle cx="500" cy="128" r="5"/></g>
<polygon points="80,472 500,225 920,472 500,711" fill="url(#subFloor)"/>
<polygon points="80,472 500,225 920,472 500,711" fill="none" stroke="#9aad92" stroke-width="6" opacity=".72"/>
<path d="M500 236 500 704M120 495 880 495M206 546 794 546M300 600 700 600M393 654 607 654" stroke="#bfd0ad" stroke-width="2" opacity=".13"/>
<path d="M205 400 500 572 795 400M319 333 500 438 681 333M135 443 500 656 865 443" fill="none" stroke="#c8d5b7" stroke-width="2" opacity=".13"/>
<path d="M88 485 500 720 912 485" fill="none" stroke="#172626" stroke-width="16" opacity=".74"/>
<g><ellipse cx="794" cy="505" rx="76" ry="20" fill="#101918" opacity=".42" filter="url(#subShadow)"/><polygon points="742,355 792,326 838,352 788,382" fill="#61766a"/><polygon points="742,355 788,382 788,493 742,466" fill="url(#subMachine)" stroke="#192728" stroke-width="5"/><polygon points="788,382 838,352 838,463 788,493" fill="#1a2b2b" stroke="#162222" stroke-width="5"/><polygon points="752,365 784,383 784,438 752,420" fill="#182525" stroke="#94a991" stroke-width="3"/><path d="M758 378 778 389M758 392 778 404M758 406 778 418" stroke="#d1ad70" stroke-width="5" stroke-linecap="round"/><path d="M799 405 828 388" stroke="#69c9a2" stroke-width="5" stroke-linecap="round"/><path d="M799 424 825 409" stroke="#879d8c" stroke-width="4" stroke-linecap="round"/><path d="M798 457 828 440" stroke="#c68b56" stroke-width="5" stroke-linecap="round"/><text x="792" y="337" fill="#f3dfb5" font-family="system-ui,sans-serif" font-size="12" font-weight="800" letter-spacing="2">CAFÉ</text></g>
<g><ellipse cx="209" cy="559" rx="42" ry="12" fill="#172322" opacity=".25"/><path d="M191 534H226L221 563H196Z" fill="#755940" stroke="#382f26" stroke-width="4"/><path d="M207 538C184 515 189 492 202 478 220 494 220 513 211 536Z" fill="#64826a"/><path d="M211 538C218 503 238 490 249 496 249 519 229 535 212 542Z" fill="#86a078"/><path d="M205 538C187 521 167 523 163 535 175 547 192 548 207 543Z" fill="#76936f"/><path d="M208 536C208 506 216 487 231 481" fill="none" stroke="#afc198" stroke-width="3" opacity=".7"/></g>
<g><path d="M115 346H274" stroke="#111a1b" stroke-width="5" opacity=".5"/><path d="M142 339 178 318 211 337 175 358Z" fill="#344643" stroke="#172222" stroke-width="4"/><path d="M144 369V342M207 368V340" stroke="#172222" stroke-width="6"/><circle cx="177" cy="328" r="8" fill="#c88f59"/></g>
<path d="M87 311H202" stroke="#d0a26a" stroke-width="4" opacity=".7"/>
<text x="133" y="301" fill="#c7d0c4" font-family="system-ui,sans-serif" font-size="14" font-weight="800" letter-spacing="3">NÍVEL -1</text>
<text x="144" y="324" fill="#95a49a" font-family="system-ui,sans-serif" font-size="9" letter-spacing="2">AGENT OFFICE</text>
<g fill="#d0aa73" opacity=".7"><circle cx="493" cy="144" r="2"/><circle cx="507" cy="144" r="2"/><circle cx="493" cy="154" r="2"/><circle cx="507" cy="154" r="2"/></g>
</svg>`;
      canvas.insertBefore(decor,canvas.querySelector('.collabHub')||canvas.firstChild);
    }
    const hub=canvas.querySelector('.collabHub');
    if(hub){
      hub.classList.add('cafeHub');
      const title=hub.querySelector('span');
      if(title)title.textContent='MESA DE CAFÉ';
    }
  }

  function syncOffice(){
    installRoomScene();
    document.querySelectorAll('.officeAgent').forEach(el=>{
      applyAgent(el);
      const agent=arr(window.S?.agents).find(a=>a.id===el.dataset.agent)||arr(window.S?.agents).find(a=>a.role_key===el.dataset.role);
      if(!agent)return;
      const active=arr(window.S?.jobs).some(job=>job&&(job.agent_id===agent.id||job.role_key===agent.role_key)&&ACTIVE.has(String(job.status||'')));
      const breaks=window.S.officeCoffeeBreaks||(window.S.officeCoffeeBreaks={});
      if(active&&breaks[agent.id])delete breaks[agent.id];
      const onBreak=!active&&!!breaks[agent.id];
      const home=({planner:{x:25,y:38},researcher:{x:75,y:38},builder:{x:30,y:78},reviewer:{x:70,y:78}})[agent.role_key]||{x:50,y:55};
      const target=onBreak?{x:76,y:60}:home;
      const previousX=Number.parseFloat(el.style.getPropertyValue('--agent-x'));
      const previousY=Number.parseFloat(el.style.getPropertyValue('--agent-y'));
      if(Math.abs(previousX-target.x)>.1||Math.abs(previousY-target.y)>.1){
        el.classList.add('walking');clearTimeout(el.__officeWalkTimer);
        el.__officeWalkTimer=setTimeout(()=>el.classList.remove('walking'),1500);
      }
      el.classList.toggle('coffeeBreak',onBreak);
      el.style.setProperty('--agent-x',target.x+'%');el.style.setProperty('--agent-y',target.y+'%');
      el.dataset.location=onBreak?'coffee':'station';
    });
    const hub=document.querySelector('.collabHub');
    if(hub){
      const active=arr(window.S?.jobs).filter(j=>ACTIVE.has(String(j?.status||'')));
      const label=hub.querySelector('b');
      if(label)label.textContent=active.length>1?'Equipe trabalhando':active.length===1?'1 tarefa ativa':'Equipe disponível';
    }
  }

  function wrapRenderer(){
    if(typeof window.renderOffice!=='function'||window.renderOffice.__v9StateWrapped)return false;
    const original=window.renderOffice;
    const wrapped=function(...args){const value=original.apply(this,args);queueMicrotask(syncOffice);return value};
    wrapped.__v9StateWrapped=true;window.renderOffice=wrapped;return true;
  }

  window.refreshOfficeScene=()=>{syncOffice()};
  function boot(){
    wrapRenderer();syncOffice();
    const teamChat=document.querySelector('#officeTalkTeam');
    if(teamChat&&!teamChat.dataset.officeBound){teamChat.dataset.officeBound='1';teamChat.addEventListener('click',()=>{if(window.S)window.S.selectedAgentId=null;const title=document.querySelector('#workPanelTitle');if(title)title.textContent='Equipe';window.openChat?.(true);window.setWorkTab?.('chat');document.querySelector('#chatInput')?.focus()})}
    const host=document.querySelector('#officeStations');
    if(host&&!host.dataset.v9StateObserver){
      host.dataset.v9StateObserver='1';
      let pending=false;
      new MutationObserver(()=>{if(pending)return;pending=true;queueMicrotask(()=>{pending=false;syncOffice()})}).observe(host,{childList:true,subtree:true});
    }
    // V7 may finish its compatibility boot just after this file executes.
    setTimeout(()=>{wrapRenderer();syncOffice()},180);
  }

  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();
