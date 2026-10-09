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
      decor.innerHTML='<div class="roomWall"></div><div class="roomFloor"></div><div class="roomWindow"><i></i><i></i><i></i></div><div class="roomClock">12:36</div><div class="roomShelf"><i></i><i></i><i></i></div><div class="roomPlant"><i></i><i></i><i></i></div><div class="roomCabinet"><i></i><i></i><i></i></div><div class="roomVending"><b>CAFÉ</b><i></i><i></i><i></i></div><div class="roomCafeSeats"><i></i><i></i><i></i></div><span class="roomOfficeSign">AGENT OFFICE</span>';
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
    document.querySelectorAll('.officeAgent').forEach(applyAgent);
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

  function boot(){
    wrapRenderer();syncOffice();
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
