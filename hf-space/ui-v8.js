/* 007 Workspace V8 — persistent conversations, durable realtime, browser live and stateful office. */
(function(){
  const roleHome={planner:{x:18,y:28},researcher:{x:78,y:28},builder:{x:18,y:76},reviewer:{x:78,y:76}};
  const roleHub={planner:{x:43,y:47},researcher:{x:57,y:47},builder:{x:45,y:59},reviewer:{x:55,y:59}};
  const roleAction={planner:'thinking',researcher:'browsing',builder:'coding',reviewer:'reviewing'};
  const modelShort={planner:'Q',researcher:'D',builder:'QC',reviewer:'S'};
  const modelName=a=>a?.display_model||a?.name||a?.model||'Modelo local';
  const currentConversation=()=>S.conversations?.find(x=>x.id===S.conversationId)||null;
  const currentConversationJobs=()=>S.jobs.filter(j=>(j.conversation_id||j.session_id)===S.conversationId);
  const activeStatuses=new Set(['queued','planning','executing','verifying','recovered','paused']);
  const activeJobs=()=>S.jobs.filter(j=>activeStatuses.has(j.status));
  const uuid=()=>crypto.randomUUID?crypto.randomUUID():'id_'+Date.now()+'_'+Math.random().toString(16).slice(2);

  Object.assign(S,{conversations:[],conversationId:localStorage.getItem('v8_conversation')||S.session||'default',agentRuns:[],coordination:[],jobEvents:[],browserSession:{},v8Realtime:null,v8Reconnect:null,v8BrowserRevision:-1,v8BrowserBusy:false,v8Hydrated:false});

  function mergeById(target,rows){for(const row of rows||[]){const i=target.findIndex(x=>x.id===row.id);if(i>=0)target[i]={...target[i],...row};else target.push(row)}return target}
  function byCreated(a,b){return Number(a.created_at||0)-Number(b.created_at||0)}
  function activeJobForConversation(){return currentConversationJobs().find(j=>activeStatuses.has(j.status))||null}
  function agentById(id){return (S.agents||[]).find(a=>a.id===id)}
  function latestRun(agentId){return (S.agentRuns||[]).filter(r=>r.agent_id===agentId).sort((a,b)=>Number(b.updated_at||0)-Number(a.updated_at||0))[0]||null}
  function phaseText(job){if(!job)return'Pronto';return({queued:'Na fila',recovered:'Retomando',planning:'Planejando',executing:'Executando',verifying:'Verificando',waiting_user:'Aguardando você',paused:'Pausada',completed:'Concluído',failed:'Falhou',canceled:'Cancelado'})[job.status]||job.status}

  function ensureChrome(){
    const panel=$('#workPanel');if(!panel)return;
    panel.classList.add('v8WorkPanel');
    const head=$('.workHead',panel);
    if(head&&!$('#conversationMenuBtn')){
      const left=head.firstElementChild;
      left.innerHTML='<button class="conversationTitleBtn" id="conversationMenuBtn"><span class="convSpark">✦</span><span><b id="conversationTitle">Conversa</b><small id="workPanelStatus">Pronto</small></span><i>⌄</i></button>';
      const actions=head.lastElementChild;
      const preview=document.createElement('button');preview.className='previewHeadBtn';preview.id='previewHeadBtn';preview.innerHTML='<span></span> Preview';preview.onclick=()=>{openChat(true);setWorkTab('browser');refreshBrowserLiveV8(true)};actions.prepend(preview);
    }
    if(!$('#conversationDrawer')){
      const drawer=document.createElement('section');drawer.id='conversationDrawer';drawer.className='conversationDrawer';drawer.innerHTML=`<div class="convDrawerHead"><b>Conversas</b><button id="newConversationV8">＋ Nova</button></div><div class="convSearch"><span>⌕</span><input id="conversationSearch" placeholder="Buscar conversas"></div><div id="conversationList" class="conversationList"></div>`;panel.appendChild(drawer);
      $('#newConversationV8').onclick=()=>newConversationV8();
      $('#conversationSearch').oninput=()=>renderConversationList();
    }
    const tabs=$('.workTabs',panel);
    if(tabs&&!$('[data-work-tab="files"]',tabs)){
      const b=document.createElement('button');b.dataset.workTab='files';b.textContent='Arquivos';tabs.appendChild(b);
      const section=document.createElement('section');section.className='workTab';section.dataset.workPanel='files';section.innerHTML='<div class="panelList" id="workFiles"></div>';const tasks=$('[data-work-panel="tasks"]',panel);tasks.after(section);
      b.onclick=()=>{setWorkTab('files');renderWorkFilesV8()};
    }
    if(!$('#v8RunStrip')){
      const strip=document.createElement('div');strip.id='v8RunStrip';strip.className='v8RunStrip';strip.hidden=true;const tabs=$('.workTabs',panel);tabs.after(strip);
    }
    $('#conversationMenuBtn')?.addEventListener('click',()=>$('#conversationDrawer').classList.toggle('open'));
  }

  function renderConversationList(){
    const h=$('#conversationList');if(!h)return;const q=($('#conversationSearch')?.value||'').trim().toLowerCase();
    const rows=(S.conversations||[]).filter(c=>!q||String(c.title||'').toLowerCase().includes(q));
    h.innerHTML=rows.map(c=>`<div class="convRow ${c.id===S.conversationId?'active':''}" data-conversation="${esc(c.id)}"><button class="convMain"><span>✦</span><div><b>${esc(c.title||'Conversa')}</b><small>${date(c.updated_at)}</small></div></button><button class="convMore" title="Opções">•••</button></div>`).join('')||'<div class="convEmpty">Nenhuma conversa</div>';
    $$('.convRow',h).forEach(row=>{
      $('.convMain',row).onclick=()=>selectConversationV8(row.dataset.conversation);
      $('.convMore',row).onclick=e=>{e.stopPropagation();conversationOptionsV8(row.dataset.conversation)};
    });
  }

  async function newConversationV8(){
    try{const c=await api('createConversationV8','POST',{title:'Nova conversa',privacy:'private'});S.conversations.unshift(c);await selectConversationV8(c.id);$('#conversationDrawer').classList.remove('open');$('#chatInput')?.focus()}catch(e){toast(e,true)}
  }

  async function selectConversationV8(id){
    if(!id)return;S.conversationId=id;S.session=id;localStorage.setItem('v8_conversation',id);localStorage.setItem('v6_session',id);
    try{const d=await api('conversationMessagesV8','GET',undefined,{id});S.messages=d.messages||[];const c=d.conversation;const i=S.conversations.findIndex(x=>x.id===id);if(i>=0)S.conversations[i]={...S.conversations[i],...c};renderChat();renderConversationList();updateConversationHead();updateRunStrip();$('#conversationDrawer')?.classList.remove('open')}catch(e){toast(e,true)}
  }

  function conversationOptionsV8(id){const c=S.conversations.find(x=>x.id===id);if(!c)return;openModal('Conversa',`<form id="convOptionsForm"><label>Nome<input id="convTitleInput" maxlength="140" value="${esc(c.title||'Conversa')}"></label><div class="modalActionRow"><button class="accentBtn" type="submit">Renomear</button><button class="softBtn" type="button" id="archiveConv">Arquivar</button></div></form>`,()=>{
    $('#convOptionsForm').onsubmit=async e=>{e.preventDefault();try{await api('conversationActionV8','POST',{id,action:'rename',title:$('#convTitleInput').value.trim()});closeModal();await loadBootstrapV8(id)}catch(err){toast(err,true)}};
    $('#archiveConv').onclick=async()=>{try{await api('conversationActionV8','POST',{id,action:'archive'});closeModal();await loadBootstrapV8()}catch(err){toast(err,true)}};
  })}

  function updateConversationHead(){
    const c=currentConversation();const title=c?.title||'Conversa';const active=activeJobForConversation();
    if($('#conversationTitle'))$('#conversationTitle').textContent=title;
    if($('#workPanelStatus'))$('#workPanelStatus').textContent=active?`${phaseText(active)} · ${Number(active.progress||0)}%`:'Pronto';
  }

  renderChat=function(){
    const h=$('#chatMessages');if(!h)return;const rows=(S.messages||[]).filter(m=>m.role==='user'||m.role==='assistant').sort(byCreated);
    const nearBottom=h.scrollHeight-h.scrollTop-h.clientHeight<56;
    const previousTop=h.scrollTop;
    const previousHeight=h.scrollHeight;
    if(!rows.length){h.innerHTML='<div class="chatEmpty v8Empty"><span>✦</span><b>O que a equipe deve entregar?</b><p>A conversa e a execução ficam salvas no backend. Você pode fechar o app e voltar depois.</p></div>';updateConversationHead();return}
    h.innerHTML=rows.slice(-160).map(m=>{
      if(m.role==='user')return `<article class="message user v8Message"><div class="msgBody">${esc(m.content)}</div><small>${time(m.created_at)}</small></article>`;
      const a=agentById(m.agent_id);const name=a?modelName(a):'Equipe';
      return `<article class="message v8Message"><span class="msgAvatar">✦</span><div><div class="msgBody">${esc(m.content)}</div><div class="msgMeta">${esc(name)} · ${time(m.created_at)}${m.status==='failed'?' · incompleta':''}</div></div></article>`;
    }).join('');
    // Live updates must respect the reader's position; only follow when already at the end.
    if(nearBottom||!previousHeight)h.scrollTop=h.scrollHeight;
    else h.scrollTop=previousTop;
    updateConversationHead();
  };

  sendChat=async function(textOverride){
    const input=$('#chatInput'),text=String(textOverride??input?.value??'').trim();if(!text)return;
    if(!S.conversationId){await newConversationV8();if(!S.conversationId)return}
    if(textOverride==null)input.value='';openChat(true);setChatBusy(true,'Salvando e criando tarefa…');
    const key='msg_'+uuid();
    try{
      const d=await api('sendMessageV8','POST',{id:S.conversationId,message:text,model:$('#chatModel')?.value||'auto',agent_id:null,autonomy:$('#chatAutonomy')?.value||'balanced',idempotency_key:key});
      if(d.message&&!S.messages.some(m=>m.id===d.message.id))S.messages.push(d.message);
      if(d.job){mergeById(S.jobs,[d.job]);S.activeJob=d.job.id;setChatBusy(true,`${d.job.display_model||'Equipe'} · ${phaseText(d.job)}`);}
      renderChat();renderJobs();renderOffice();updateRunStrip();renderConversationList();setWorkTab('activity');
    }catch(e){setChatBusy(false);toast(e,true)}
  };

  function updateRunStrip(){
    const strip=$('#v8RunStrip');if(!strip)return;const jobs=currentConversationJobs().filter(j=>activeStatuses.has(j.status));
    if(!jobs.length){strip.hidden=true;strip.innerHTML='';setChatBusy(false);return}
    const j=jobs[0],a=agentById(j.agent_id);strip.hidden=false;strip.innerHTML=`<div><span class="runPulse"></span><b>${esc(modelName(a)||'Equipe')}</b><small>${esc(phaseText(j))} · ${Number(j.progress||0)}%</small></div><div class="miniProgress"><i style="width:${Math.max(2,Number(j.progress||0))}%"></i></div><button data-stop-v8="${esc(j.id)}">Parar</button>`;
    $('[data-stop-v8]',strip).onclick=()=>controlJob(j.id,'cancel');setChatBusy(true,`${phaseText(j)} · ${Number(j.progress||0)}%`);
  }

  function renderWorkFilesV8(){
    const h=$('#workFiles');if(!h)return;const rows=[];(S.projects||[]).forEach(p=>(p.files||[]).forEach(f=>rows.push({name:f.path||f.name,project:p.name,size:f.size||0})));
    h.innerHTML=rows.slice(0,80).map(f=>`<div class="panelCard filePanelRow"><span>▱</span><div><b>${esc(f.name)}</b><p>${esc(f.project)}${f.size?' · '+Math.ceil(f.size/1024)+' KB':''}</p></div></div>`).join('')||'<div class="panelCard"><b>Nenhum arquivo relacionado ainda</b><p>Arquivos criados pelos projetos aparecem aqui.</p></div>';
  }

  async function loadBootstrapV8(preferred){
    try{
      const params={};const wanted=preferred||localStorage.getItem('v8_conversation');if(wanted)params.conversation_id=wanted;
      const d=await api('bootstrapV8','GET',undefined,params);S.workspace=d.workspace||S.workspace;S.conversations=d.conversations||[];S.conversationId=d.active_conversation_id||S.conversations[0]?.id||'default';S.session=S.conversationId;localStorage.setItem('v8_conversation',S.conversationId);localStorage.setItem('v6_session',S.conversationId);S.messages=d.messages||[];mergeById(S.jobs,d.jobs||[]);S.agentRuns=d.agent_runs||[];S.coordination=d.coordination||[];S.browserSession=d.browser_session||{};S.agents=d.agents||S.agents;S.state=S.state||{};S.state.models=d.models||S.state.models||[];S.v8Hydrated=true;applyState();populateModelSelectorV8(d.models||[]);renderConversationList();renderChat();renderOffice();updateRunStrip();renderInternalV8();setRuntime(true,`V${d.version||'8'} · persistente`);connectV8Realtime();
    }catch(e){toast(e,true);setRuntime(false)}
  }

  function populateModelSelectorV8(models){const sel=$('#chatModel');if(!sel)return;const old=sel.value||'auto';sel.innerHTML='<option value="auto">AUTO · equipe</option>'+models.filter(m=>m.available!==false).map(m=>`<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');sel.value=[...sel.options].some(o=>o.value===old)?old:'auto'}

  function connectV8Realtime(){
    try{S.eventSource?.close()}catch{};clearTimeout(S.v8Reconnect);const es=new EventSource('/api/events');S.eventSource=es;S.v8Realtime=es;
    es.addEventListener('update',ev=>{let d;try{d=JSON.parse(ev.data)}catch{return}
      if(d.jobs?.length){mergeById(S.jobs,d.jobs);renderJobs();renderHomeJobs();updateRunStrip()}
      if(d.messages?.length){for(const m of d.messages)if(m.conversation_id===S.conversationId&&!S.messages.some(x=>x.id===m.id))S.messages.push(m);renderChat();renderConversationList()}
      if(d.events?.length){S.jobEvents.push(...d.events);S.jobEvents=S.jobEvents.slice(-300);renderWorkActivityV8()}
      if(d.coordination?.length){S.coordination.push(...d.coordination);S.coordination=S.coordination.slice(-160);renderInternalV8();renderOffice();setTimeout(renderOffice,1600)}
      if(d.browser){const rev=Number(d.browser.revision||0);S.browserSession=d.browser;if(rev!==S.v8BrowserRevision){S.v8BrowserRevision=rev;refreshBrowserLiveV8(true)}}
      renderOffice();updateConversationHead();
    });
    es.onerror=()=>{try{es.close()}catch{};S.v8Reconnect=setTimeout(connectV8Realtime,1800)};
  }

  async function refreshBrowserLiveV8(withScreenshot=true){
    if(S.v8BrowserBusy)return;S.v8BrowserBusy=true;try{const d=await api('browserLiveV8');if(d.session)S.browserSession=d.session;if(d.browser&&Object.keys(d.browser).length){S.browser=d.browser;if(typeof renderBrowser==='function')renderBrowser(d.browser);if(typeof renderWorkBrowser==='function')renderWorkBrowser();renderOffice()}}catch(e){if(S.route==='browser')toast(e,true)}finally{S.v8BrowserBusy=false}
  }

  const oldSetWorkTab=setWorkTab;
  setWorkTab=function(name){oldSetWorkTab(name);if(name==='browser')refreshBrowserLiveV8(true);if(name==='files')renderWorkFilesV8();if(name==='activity')renderWorkActivityV8()};

  function renderWorkActivityV8(){
    const h=$('#workActivity');if(!h)return;const rows=(S.jobEvents||[]).slice(-80).reverse(),grouped=[];
    for(const e of rows){const label=e.event_type==='job_state'?`${e.stage||'Execução'} · ${e.progress??0}%`:e.event_type==='coordination'?'Colaboração':e.stage||e.event_type;const key=e.job_id+'|'+label;const prev=grouped.at(-1);if(prev&&prev.key===key){prev.count++;continue}grouped.push({key,label,detail:e.detail,count:1,at:e.created_at})}
    h.innerHTML=grouped.slice(0,24).map(x=>`<div class="panelCard activityV8"><div><b>${esc(x.label)}</b>${x.count>1?`<em>${x.count} eventos</em>`:''}</div><p>${esc(cut(typeof x.detail==='string'?x.detail:JSON.stringify(x.detail||{}),240))}</p><small>${time(x.at)}</small></div>`).join('')||'<div class="panelCard"><b>Sem atividade nesta sessão</b><p>O progresso real da próxima tarefa aparecerá aqui.</p></div>';
  }
  renderWorkActivity=renderWorkActivityV8;

  function renderInternalV8(){
    const h=$('#internalLog');if(!h)return;const rows=(S.coordination||[]).slice(-40).reverse();
    h.innerHTML=rows.map(e=>{const from=agentById(e.from_agent_id),to=agentById(e.to_agent_id);return `<div class="internalEvent"><div><b>${esc(modelName(from))}</b><span>→</span><b>${esc(modelName(to))}</b></div><p>${esc(cut(e.summary,360))}</p><small>${time(e.created_at)}</small></div>`}).join('')||'<div class="internalEvent"><p>Nenhuma coordenação registrada ainda.</p></div>';
  }

  function officeRunState(agent){const run=latestRun(agent.id);const active=run&&!run.finished_at&&['running','queued'].includes(run.status);if(!active)return{run:null,state:'idle',activity:agent.role_label||'Disponível'};let state=roleAction[agent.role_key]||'working';const activity=String(run.activity||'');if(/planej/i.test(activity))state='thinking';if(/browser|pesquis/i.test(activity))state='browsing';if(/constru|projeto|c[oó]digo/i.test(activity))state='coding';if(/revis|verific/i.test(activity))state='reviewing';return{run,state,activity}}
  function recentCoordinationFor(agentId){const now=Date.now()/1000;return [...(S.coordination||[])].reverse().find(e=>(e.from_agent_id===agentId||e.to_agent_id===agentId)&&now-Number(e.created_at||0)<7)}

  renderOffice=function(){
    const canvas=$('#officeCanvas'),host=$('#officeStations');if(!canvas||!host)return;canvas.classList.add('officeV8');
    const agents=(S.agents||[]).filter(a=>a.enabled);if(!host.dataset.v8){host.dataset.v8='1';host.innerHTML='<div class="officeBackdropV8"><div class="officeGlowV8"></div><div class="meetingTableV8"><span>SYNC</span><small id="meetingStatusV8">Equipe disponível</small></div><div id="stationLayerV8"></div><div id="spriteLayerV8"></div><div class="officeLegendV8"><i></i><span>Estado real do runtime</span></div></div>'}
    const stationLayer=$('#stationLayerV8'),spriteLayer=$('#spriteLayerV8');
    for(const a of agents){const color=a.model_accent||'#7c5cff',role=a.role_key,model=modelName(a),state=officeRunState(a),run=state.run;
      let station=$(`[data-station-v8="${role}"]`,stationLayer);if(!station){station=document.createElement('article');station.dataset.stationV8=role;station.className='stationPodV8';stationLayer.appendChild(station)}
      const browserPreview=role==='researcher'&&run&&S.browser?.screenshot?`<div class="monitorContentV8 browserMiniV8" style="background-image:url(data:${esc(S.browser.screenshot_mime||'image/jpeg')};base64,${S.browser.screenshot})"></div>`:role==='builder'&&run?'<div class="monitorContentV8 codeMiniV8"><i></i><i></i><i></i><i></i></div>':role==='reviewer'&&run?'<div class="monitorContentV8 reviewMiniV8"><i>✓</i><i>✓</i><i>•</i></div>':'<div class="monitorContentV8 idleMiniV8">✦</div>';
      station.style.setProperty('--agent-color',color);station.style.left=(roleHome[role]?.x||50)+'%';station.style.top=(roleHome[role]?.y||50)+'%';station.innerHTML=`<div class="deskSurfaceV8"><div class="monitorShellV8"><div class="monitorLabelV8">${esc(model)}</div>${browserPreview}<span class="monitorLedV8 ${run?'on':''}"></span></div><div class="deskEdgeV8"></div><div class="chairV8"></div></div><div class="stationMetaV8"><b>${esc(model)}</b><span>${esc(run?state.activity:a.role_label)}</span><em>${esc(run?'Ativo':'Disponível')}</em></div>`;
      let sprite=$(`[data-sprite-v8="${role}"]`,spriteLayer);if(!sprite){sprite=document.createElement('button');sprite.dataset.spriteV8=role;sprite.className='agentSpriteV8';sprite.innerHTML='<span class="shadow"></span><span class="legs"><i></i><i></i></span><span class="body"><i class="arm left"></i><i class="arm right"></i><span class="lanyard"></span></span><span class="head"><i class="hair"></i><i class="face"><b></b><b></b></i></span><span class="agentStateBubble"></span>';sprite.onclick=()=>openAgentLiveV8(role);spriteLayer.appendChild(sprite)}
      sprite.style.setProperty('--agent-color',color);sprite.className='agentSpriteV8 '+state.state;const coord=recentCoordinationFor(a.id);const target=coord?roleHub[role]:roleHome[role];const key=target.x+':'+target.y;if(sprite.dataset.target!==key){sprite.dataset.target=key;sprite.classList.add('walking');requestAnimationFrame(()=>{sprite.style.left=target.x+'%';sprite.style.top=target.y+'%'});setTimeout(()=>sprite.classList.remove('walking'),1050)}else{sprite.style.left=target.x+'%';sprite.style.top=target.y+'%'}
      $('.agentStateBubble',sprite).textContent=run?state.activity:model;}
    const active=activeJobs()[0];const latest=[...(S.coordination||[])].sort((a,b)=>Number(b.created_at)-Number(a.created_at))[0];const meeting=$('#meetingStatusV8');if(meeting)meeting.textContent=latest&&Date.now()/1000-Number(latest.created_at)<8?`${modelName(agentById(latest.from_agent_id))} ↔ ${modelName(agentById(latest.to_agent_id))}`:active?`${phaseText(active)} · ${Number(active.progress||0)}%`:'Equipe disponível';
    const rail=$('#agentRail');if(rail)rail.innerHTML=agents.map(a=>{const s=officeRunState(a),run=s.run;return `<button class="railAgentV8" data-agent-live="${esc(a.role_key)}" style="--agent-color:${esc(a.model_accent||'#7c5cff')}"><span>${esc(modelShort[a.role_key]||modelName(a).slice(0,2))}</span><div><b>${esc(modelName(a))}</b><p>${esc(run?s.activity:a.role_label)}</p></div><em class="${run?'active':''}">${run?'ativo':'pronto'}</em></button>`}).join('');$$('[data-agent-live]',rail).forEach(b=>b.onclick=()=>openAgentLiveV8(b.dataset.agentLive));
    if($('#officeGlobalState'))$('#officeGlobalState').textContent=active?`${phaseText(active)} · ${Number(active.progress||0)}%`:'Equipe disponível';renderInternalV8();
  };

  function openAgentLiveV8(role){const a=(S.agents||[]).find(x=>x.role_key===role);if(!a)return;const s=officeRunState(a),run=s.run;const job=run?S.jobs.find(j=>j.id===run.job_id):null;const browser=role==='researcher'&&run?S.browserSession:null;openModal(`${modelName(a)} · ${a.role_label}`,`<div class="agentLiveModal"><div class="liveHero"><span style="--agent-color:${esc(a.model_accent||'#7c5cff')}">${esc(modelShort[role]||'AI')}</span><div><b>${esc(modelName(a))}</b><p>${esc(a.model_repo||a.engine||'Modelo local')}</p></div></div><div class="liveKv"><div><span>Estado</span><b>${esc(run?s.activity:'Disponível')}</b></div><div><span>Tarefa</span><b>${esc(job?.title||'Nenhuma')}</b></div><div><span>Ferramenta</span><b>${esc(run?.tool||'—')}</b></div><div><span>Progresso</span><b>${job?Number(job.progress||0)+'%':'—'}</b></div>${browser?`<div><span>Página</span><b>${esc(cut(browser.current_title||browser.current_url||'Browser',60))}</b></div>`:''}</div><div class="modalActionRow">${browser?'<button class="accentBtn" id="agentOpenBrowser">Ver Browser</button>':''}${job?'<button class="softBtn" id="agentOpenTask">Ver tarefa</button>':''}</div></div>`,()=>{if($('#agentOpenBrowser'))$('#agentOpenBrowser').onclick=()=>{closeModal();setRoute('browser');refreshBrowserLiveV8(true)};if($('#agentOpenTask'))$('#agentOpenTask').onclick=()=>{closeModal();setRoute('tasks')}})}

  // Keep the existing Browser takeover implementation, but route it through V8 so the
  // persistent browser session is updated at the same time.
  async function v8BrowserControl(action,payload={}){const d=await api('browserControlV8','POST',{action,...payload});if(d.session)S.browserSession=d.session;if(d.browser){S.browser=d.browser;if(typeof renderBrowser==='function')renderBrowser(d.browser);renderOffice()}return d}
  setTimeout(()=>{
    if($('#takeControl'))$('#takeControl').onclick=async()=>{try{await v8BrowserControl('takeover',{mode:isMobile()?'mobile':S.browserControl.viewport||'desktop'});S.browserControl.owner='user';renderBrowserControl?.();toast('Controle manual ativo')}catch(e){toast(e,true)}};
    if($('#releaseControl'))$('#releaseControl').onclick=async()=>{try{await v8BrowserControl('release',{mode:S.browserControl.viewport||'mobile'});S.browserControl.owner='agent';renderBrowserControl?.();toast('Controle devolvido ao agente')}catch(e){toast(e,true)}};
  },600);

  // Fallback refresh is intentionally slow; the primary browser refresh path is the SSE
  // revision emitted only when the actual page state changes.
  setInterval(()=>{if(activeJobs().length||S.route==='browser'||$('[data-work-panel="browser"]')?.classList.contains('active'))refreshBrowserLiveV8(false)},4200);

  ensureChrome();loadBootstrapV8();
  setTimeout(()=>{ensureChrome();renderOffice();renderChat();updateRunStrip()},700);
})();
