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
      decor.innerHTML="<svg class=\"roomIllustration\" viewBox=\"0 0 1000 760\" preserveAspectRatio=\"none\" aria-hidden=\"true\">\n<defs>\n <linearGradient id=\"officeWall\" x2=\"0\" y2=\"1\"><stop stop-color=\"#e6ebdf\"/><stop offset=\"1\" stop-color=\"#c5d1c2\"/></linearGradient>\n <linearGradient id=\"officeFloor\" x2=\".2\" y2=\"1\"><stop stop-color=\"#b8c8ae\"/><stop offset=\"1\" stop-color=\"#859b83\"/></linearGradient>\n <linearGradient id=\"officeWindow\" x2=\"0\" y2=\"1\"><stop stop-color=\"#b8d8ca\"/><stop offset=\"1\" stop-color=\"#91b5a0\"/></linearGradient>\n <linearGradient id=\"officeWood\" x2=\"0\" y2=\"1\"><stop stop-color=\"#bd9972\"/><stop offset=\"1\" stop-color=\"#8d6c4e\"/></linearGradient>\n <linearGradient id=\"officeMachine\" x2=\"0\" y2=\"1\"><stop stop-color=\"#cbd5c5\"/><stop offset=\"1\" stop-color=\"#9ba994\"/></linearGradient>\n <filter id=\"roomShadow\" x=\"-30%\" y=\"-30%\" width=\"160%\" height=\"180%\"><feGaussianBlur stdDeviation=\"12\"/></filter>\n</defs>\n<rect width=\"1000\" height=\"760\" fill=\"#aebda9\"/>\n<path d=\"M42 42H958V380H42Z\" fill=\"url(#officeWall)\"/>\n<path d=\"M42 42H958V380H42Z\" fill=\"none\" stroke=\"#9eae9d\" stroke-width=\"5\"/>\n<path d=\"M42 78H958M42 344H958\" stroke=\"#b2c0af\" stroke-width=\"3\"/>\n<g stroke=\"#a8b6a4\" stroke-width=\"3\" opacity=\".65\"><path d=\"M94 42V344M184 42V344M274 42V344M364 42V344M454 42V344M544 42V344M634 42V344M724 42V344M814 42V344M904 42V344\"/></g>\n<path d=\"M24 354H976V382H24Z\" fill=\"#887c68\"/>\n<path d=\"M25 380L975 380L1090 730L-90 730Z\" fill=\"url(#officeFloor)\"/>\n<path d=\"M25 380L975 380L1090 730L-90 730Z\" fill=\"none\" stroke=\"#758a75\" stroke-width=\"5\"/>\n<g stroke=\"#738873\" stroke-width=\"2\" opacity=\".24\"><path d=\"M60 432H940M24 492H976M-15 560H1015M-50 634H1050\"/><path d=\"M168 381L82 730M310 381L272 730M452 381L462 730M594 381L652 730M736 381L842 730M878 381L1032 730\"/></g>\n<g>\n <rect x=\"348\" y=\"104\" width=\"280\" height=\"190\" rx=\"8\" fill=\"#869987\" stroke=\"#687d6e\" stroke-width=\"8\"/>\n <rect x=\"362\" y=\"118\" width=\"252\" height=\"162\" rx=\"3\" fill=\"url(#officeWindow)\"/>\n <path d=\"M488 118V280M362 198H614\" stroke=\"#e5eadf\" stroke-width=\"9\"/>\n <path d=\"M363 252L428 190L481 238L538 170L613 238V280H363Z\" fill=\"#799a80\" opacity=\".4\"/>\n <path d=\"M372 273L449 221L500 261L568 208L608 245V280H372Z\" fill=\"#66866d\" opacity=\".48\"/>\n</g>\n<g>\n <circle cx=\"835\" cy=\"160\" r=\"40\" fill=\"#f3f0e3\" stroke=\"#879681\" stroke-width=\"8\"/>\n <circle cx=\"835\" cy=\"160\" r=\"3.5\" fill=\"#59695a\"/>\n <path d=\"M835 160V132M835 160L855 174\" stroke=\"#59695a\" stroke-width=\"5\" stroke-linecap=\"round\"/>\n <path d=\"M835 120V126M875 160H869M835 200V194M795 160H801\" stroke=\"#879681\" stroke-width=\"3\"/>\n</g>\n<g>\n <path d=\"M83 281H270\" stroke=\"#796b58\" stroke-width=\"13\" stroke-linecap=\"round\"/>\n <path d=\"M96 292V330M258 292V330\" stroke=\"#796b58\" stroke-width=\"7\"/>\n <rect x=\"104\" y=\"230\" width=\"34\" height=\"48\" rx=\"3\" fill=\"#7c9478\"/>\n <rect x=\"151\" y=\"246\" width=\"29\" height=\"32\" rx=\"3\" fill=\"#c3986d\"/>\n <rect x=\"194\" y=\"235\" width=\"43\" height=\"43\" rx=\"3\" fill=\"#9ba98b\"/>\n <path d=\"M108 239H134M155 255H176M199 244H230\" stroke=\"#e8e5d8\" stroke-width=\"3\" opacity=\".8\"/>\n</g>\n<g>\n <ellipse cx=\"165\" cy=\"638\" rx=\"54\" ry=\"16\" fill=\"#344a38\" opacity=\".18\" filter=\"url(#roomShadow)\"/>\n <path d=\"M143 596H190L183 651H150Z\" fill=\"#8d7457\"/><path d=\"M143 596H190L186 608H146Z\" fill=\"#b29470\"/>\n <path d=\"M163 601C140 569 133 551 146 526C166 538 173 564 168 596Z\" fill=\"#54775a\"/>\n <path d=\"M161 599C176 562 193 548 210 552C207 579 186 597 166 606Z\" fill=\"#72946d\"/>\n <path d=\"M157 596C142 573 114 570 106 580C120 599 140 605 161 603Z\" fill=\"#698a64\"/>\n <path d=\"M164 585C164 548 177 528 194 524C201 550 186 578 168 594Z\" fill=\"#456d53\"/>\n <path d=\"M158 602C157 572 163 550 170 532\" stroke=\"#d8ddc8\" stroke-width=\"3\" opacity=\".4\"/>\n</g>\n<g>\n <ellipse cx=\"880\" cy=\"640\" rx=\"68\" ry=\"16\" fill=\"#344a38\" opacity=\".2\" filter=\"url(#roomShadow)\"/>\n <path d=\"M822 500H926V647H822Z\" fill=\"#9b805e\" stroke=\"#766147\" stroke-width=\"6\"/>\n <path d=\"M822 546H926M822 594H926\" stroke=\"#766147\" stroke-width=\"5\"/>\n <circle cx=\"908\" cy=\"523\" r=\"4\" fill=\"#e0c99f\"/><circle cx=\"908\" cy=\"570\" r=\"4\" fill=\"#e0c99f\"/><circle cx=\"908\" cy=\"617\" r=\"4\" fill=\"#e0c99f\"/>\n <path d=\"M839 514H886V536H839ZM839 561H886V583H839ZM839 609H886V632H839Z\" fill=\"#b79a73\"/>\n</g>\n<g>\n <ellipse cx=\"932\" cy=\"420\" rx=\"45\" ry=\"12\" fill=\"#344a38\" opacity=\".16\" filter=\"url(#roomShadow)\"/>\n <path d=\"M890 249H970V428H890Z\" fill=\"url(#officeMachine)\" stroke=\"#748678\" stroke-width=\"7\"/>\n <rect x=\"902\" y=\"264\" width=\"56\" height=\"83\" rx=\"4\" fill=\"#31453c\"/>\n <rect x=\"908\" y=\"270\" width=\"44\" height=\"71\" rx=\"2\" fill=\"#91ac91\"/>\n <path d=\"M908 291H952M908 314H952\" stroke=\"#dae0d0\" stroke-width=\"4\" opacity=\".6\"/>\n <circle cx=\"962\" cy=\"365\" r=\"4\" fill=\"#596c59\"/><rect x=\"904\" y=\"379\" width=\"53\" height=\"22\" rx=\"3\" fill=\"#748a75\"/>\n <path d=\"M918 385H943\" stroke=\"#e8eadf\" stroke-width=\"3\"/>\n</g>\n<g opacity=\".92\">\n <path d=\"M431 692H569\" stroke=\"#6f5e4a\" stroke-width=\"10\" stroke-linecap=\"round\"/>\n <path d=\"M445 700V729M555 700V729\" stroke=\"#6f5e4a\" stroke-width=\"7\"/>\n <path d=\"M432 684L500 652L568 684L500 714Z\" fill=\"#bd9b72\" stroke=\"#7d674d\" stroke-width=\"4\"/>\n <path d=\"M449 676L500 654L551 676L500 697Z\" fill=\"#d2b58e\"/>\n <path d=\"M401 688L429 674L448 686L421 701Z\" fill=\"#a98965\" stroke=\"#6f5e4a\" stroke-width=\"4\"/>\n <path d=\"M552 686L571 674L599 688L579 701Z\" fill=\"#a98965\" stroke=\"#6f5e4a\" stroke-width=\"4\"/>\n</g>\n<path d=\"M86 102H260V144H86Z\" rx=\"7\" fill=\"#f0f1e7\" stroke=\"#aab7a5\" stroke-width=\"3\"/>\n<text x=\"173\" y=\"129\" text-anchor=\"middle\" fill=\"#596d5b\" font-family=\"system-ui,sans-serif\" font-size=\"17\" font-weight=\"800\" letter-spacing=\"3\">007 STUDIO</text>\n</svg>";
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
