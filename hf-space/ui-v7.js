/* 007 Workspace V8.1 — production compatibility UI over the existing V6 proxy. */
(function(){
  if(window.__workspaceV81Loaded)return;
  window.__workspaceV81Loaded=true;

  const ACTIVE=new Set(['queued','planning','executing','responding','verifying','recovered','paused','waiting_user']);
  const MODEL_BY_ROLE={planner:'Qwen',researcher:'DeepSeek',builder:'Qwen Coder',reviewer:'SmolLM'};
  const SHORT={planner:'Q',researcher:'D',builder:'QC',reviewer:'S'};
  const COLORS={planner:'#8b72ff',researcher:'#36c99a',builder:'#cf6de4',reviewer:'#dfb75d'};
  const HOME={planner:{x:25,y:38},researcher:{x:75,y:38},builder:{x:30,y:78},reviewer:{x:70,y:78}};
  const HUB={planner:{x:44,y:47},researcher:{x:56,y:47},builder:{x:45,y:59},reviewer:{x:55,y:59}};
  const nowSec=()=>Date.now()/1000;
  const uuid=()=>crypto.randomUUID?crypto.randomUUID():`r_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const arr=v=>Array.isArray(v)?v:[];
  const modelName=a=>a?.display_model||MODEL_BY_ROLE[a?.role_key]||a?.name||a?.model||'Modelo local';
  const jobConversation=j=>j?.conversation_id||j?.session_id||'default';
  const currentConversation=()=>arr(S.conversations).find(c=>c.id===S.session)||null;
  const conversationJobs=()=>arr(S.jobs).filter(j=>jobConversation(j)===S.session);
  const currentJob=()=>conversationJobs().find(j=>ACTIVE.has(j.status)&&j.status!=='waiting_user')||null;

  Object.assign(S,{
    conversations:[],
    agentRuns:[],
    coordination:[],
    jobEvents:[],
    browserRevision:-1,
    browserBusy:false,
    realtimeReconnect:null,
    compatReady:false,
    internalOpen:false,
    browserFallback:null,
  });
  // V9 visual adapters subscribe to the same runtime state object.
  window.S=S;

  function mergeById(target,rows){
    for(const row of arr(rows)){
      if(!row?.id)continue;
      const i=target.findIndex(x=>x.id===row.id);
      if(i>=0)target[i]={...target[i],...row};else target.push(row);
    }
    return target;
  }
  function sortAsc(a,b){return Number(a?.created_at||0)-Number(b?.created_at||0)}
  function phaseLabel(j){
    if(!j)return'Pronto';
    return({queued:'Na fila',recovered:'Retomando',planning:'Planejando',executing:'Executando',verifying:'Verificando',paused:'Pausada',completed:'Concluído',failed:'Falhou',canceled:'Cancelado'})[j.status]||j.status||'Pronto';
  }
  function roleAgent(role){return arr(S.agents).find(a=>a.role_key===role&&a.enabled)!==undefined?arr(S.agents).find(a=>a.role_key===role&&a.enabled):arr(S.agents).find(a=>a.role_key===role)}
  function agentById(id){return arr(S.agents).find(a=>a.id===id)}
  function latestRunFor(agent){
    if(!agent)return null;
    return arr(S.agentRuns).filter(r=>r.agent_id===agent.id).sort((a,b)=>Number(b.updated_at||0)-Number(a.updated_at||0))[0]||null;
  }
  function latestCoordFor(agent){
    if(!agent)return null;
    return arr(S.coordination).filter(c=>c.from_agent_id===agent.id||c.to_agent_id===agent.id).sort((a,b)=>Number(b.created_at||0)-Number(a.created_at||0))[0]||null;
  }
  function relevantJobFor(agent){
    if(!agent)return null;
    const active=arr(S.jobs).filter(j=>ACTIVE.has(j.status)).sort((a,b)=>Number(b.updated_at||0)-Number(a.updated_at||0));
    for(const j of active){
      if(j.phase==='planning'&&agent.role_key==='planner')return j;
      if(j.phase==='verifying'&&agent.role_key==='reviewer')return j;
      if(j.agent_id===agent.id||j.role_key===agent.role_key)return j;
      if(arr(j.agent_runs).some(r=>r.agent_id===agent.id&&r.status==='running'))return j;
    }
    return null;
  }
  function deriveAgentState(agent){
    const run=latestRunFor(agent),job=relevantJobFor(agent),coord=latestCoordFor(agent);
    const freshCoord=coord&&nowSec()-Number(coord.created_at||0)<4.5&&job&&coord.job_id===job.id;
    if(freshCoord)return{mode:'syncing',job,run,coord,label:'Sincronizando'};
    if(run&&run.status==='running'){
      const tool=String(run.tool||'').toLowerCase(),activity=String(run.activity||'');
      if(tool.includes('browser'))return{mode:'browsing',job,run,coord,label:activity||'Navegando'};
      if(tool.includes('project')||tool.includes('file')||agent.role_key==='builder')return{mode:'coding',job,run,coord,label:activity||'Construindo'};
      if(agent.role_key==='reviewer')return{mode:'reviewing',job,run,coord,label:activity||'Revisando'};
      return{mode:'thinking',job,run,coord,label:activity||'Raciocinando'};
    }
    if(job){
      if(job.phase==='planning'&&agent.role_key==='planner')return{mode:'thinking',job,run,coord,label:'Planejando'};
      if(job.phase==='verifying'&&agent.role_key==='reviewer')return{mode:'reviewing',job,run,coord,label:'Verificando'};
      if(job.phase==='executing'&&(job.agent_id===agent.id||job.role_key===agent.role_key))return{mode:agent.role_key==='researcher'?'browsing':agent.role_key==='builder'?'coding':'thinking',job,run,coord,label:phaseLabel(job)};
    }
    if(run&&run.status==='failed')return{mode:'error',job,run,coord,label:'Falha'};
    return{mode:'idle',job:null,run,coord,label:'Disponível'};
  }

  function ensureChatChrome(){
    const panel=$('#workPanel');if(!panel)return;
    panel.classList.add('v81Panel');
    const head=$('.workHead',panel);
    if(head&&!$('#conversationButton')){
      const left=head.firstElementChild;
      if(left)left.innerHTML='<button id="conversationButton" class="conversationButton"><span class="convMark">✦</span><span><b id="conversationTitle">Conversa</b><small id="workPanelStatus">Pronto</small></span><i>⌄</i></button>';
      const actions=head.lastElementChild;
      if(actions){
        const preview=document.createElement('button');preview.id='previewButton';preview.className='previewButton';preview.innerHTML='<span></span> Preview';preview.onclick=()=>{openChat(true);setWorkTab('browser');refreshBrowser(true)};actions.prepend(preview);
      }
    }
    if(!$('#conversationDrawer')){
      const drawer=document.createElement('aside');drawer.id='conversationDrawer';drawer.className='conversationDrawer';drawer.innerHTML=`
        <div class="conversationDrawerHead"><div><b>Conversas</b><small>Persistidas no backend</small></div><button id="newConversation">＋ Nova</button></div>
        <label class="conversationSearch"><span>⌕</span><input id="conversationSearch" autocomplete="off" placeholder="Buscar conversa"></label>
        <div id="conversationList" class="conversationList"></div>`;
      panel.appendChild(drawer);
      $('#newConversation').onclick=createConversation;
      $('#conversationSearch').oninput=renderConversationList;
    }
    if($('#conversationButton'))$('#conversationButton').onclick=()=>$('#conversationDrawer')?.classList.toggle('open');
    const tabs=$('.workTabs',panel);
    if(tabs&&!$('[data-work-tab="files"]',tabs)){
      const btn=document.createElement('button');btn.dataset.workTab='files';btn.textContent='Arquivos';tabs.appendChild(btn);
      const sec=document.createElement('section');sec.className='workTab';sec.dataset.workPanel='files';sec.innerHTML='<div class="panelList" id="workFiles"></div>';
      const taskPanel=$('[data-work-panel="tasks"]',panel);if(taskPanel)taskPanel.after(sec);else panel.appendChild(sec);
      btn.onclick=()=>{setWorkTab('files');renderWorkFiles()};
    }
    if(!$('#runStrip')){
      const strip=document.createElement('div');strip.id='runStrip';strip.className='runStrip';strip.hidden=true;tabs?.after(strip);
    }
    const composer=$('.composer',panel);
    if(composer&&!$('#composerAttach')){
      const ta=$('#chatInput');
      if(ta)ta.placeholder='Peça uma tarefa, faça uma pergunta ou continue um trabalho…';
      const foot=$('.composerFoot',composer);
      if(foot){
        const tools=document.createElement('div');tools.className='composerTools';tools.innerHTML='<button id="composerAttach" type="button" title="Arquivos">＋</button><button id="composerPreview" type="button">Preview</button>';
        foot.prepend(tools);
        $('#composerPreview').onclick=()=>{setWorkTab('browser');refreshBrowser(true)};
        $('#composerAttach').onclick=()=>{setWorkTab('files');toast('Use a área Arquivos/Projetos para anexos já disponíveis')};
      }
    }
  }

  function renderConversationList(){
    const h=$('#conversationList');if(!h)return;
    const q=String($('#conversationSearch')?.value||'').trim().toLowerCase();
    const rows=arr(S.conversations).filter(c=>!q||String(c.title||'').toLowerCase().includes(q));
    h.innerHTML=rows.map(c=>`<article class="conversationRow ${c.id===S.session?'active':''}" data-conv="${esc(c.id)}">
      <button class="conversationMain"><span>✦</span><div><b>${esc(c.title||'Nova conversa')}</b><small>${c.privacy==='shared'?'Equipe':'Privada'} · ${date(c.updated_at)}</small></div></button>
      <button class="conversationMore" title="Opções">•••</button>
    </article>`).join('')||'<div class="conversationEmpty">Nenhuma conversa encontrada</div>';
    $$('.conversationRow',h).forEach(row=>{
      $('.conversationMain',row).onclick=()=>selectConversation(row.dataset.conv);
      $('.conversationMore',row).onclick=e=>{e.stopPropagation();conversationMenu(row.dataset.conv)};
    });
  }

  async function createConversation(){
    try{
      const c=await api('createChat','POST',{title:'Nova conversa',privacy:'private'});
      S.conversations.unshift(c);await selectConversation(c.id);$('#conversationDrawer')?.classList.remove('open');openChat(true);$('#chatInput')?.focus();
    }catch(e){toast(e,true)}
  }
  async function selectConversation(id){
    if(!id)return;S.session=id;localStorage.setItem('v6_session',id);localStorage.setItem('v8_conversation',id);
    await loadHistory();renderConversationList();updateChatHeader();updateRunStrip();$('#conversationDrawer')?.classList.remove('open');
  }
  function conversationMenu(id){
    const c=arr(S.conversations).find(x=>x.id===id);if(!c)return;
    openModal('Conversa',`<form id="conversationForm"><label>Nome<input id="conversationName" maxlength="140" value="${esc(c.title||'Nova conversa')}"></label><div class="modalActionRow"><button class="accentBtn" type="submit">Renomear</button><button class="softBtn" type="button" id="archiveConversation">Arquivar</button><button class="dangerBtn" type="button" id="deleteConversation">Excluir</button></div></form>`,()=>{
      $('#conversationForm').onsubmit=async e=>{e.preventDefault();try{await api('renameChat','POST',{id,title:$('#conversationName').value.trim(),action:'rename'});closeModal();await loadConversations()}catch(err){toast(err,true)}};
      $('#archiveConversation').onclick=async()=>{try{await api('renameChat','POST',{id,action:'archive'});closeModal();if(S.session===id)S.session='';await loadConversations(true)}catch(err){toast(err,true)}};
      $('#deleteConversation').onclick=async()=>{try{await api('deleteChat','POST',{id});closeModal();if(S.session===id)S.session='';await loadConversations(true)}catch(err){toast(err,true)}};
    });
  }
  async function loadConversations(selectIfMissing=false){
    try{
      const rows=await api('chatSessions');S.conversations=arr(rows);
      if(!S.conversations.length){const c=await api('createChat','POST',{title:'Nova conversa',privacy:'private'});S.conversations=[c]}
      if(!S.session||!S.conversations.some(c=>c.id===S.session)||selectIfMissing){
        const saved=localStorage.getItem('v8_conversation')||localStorage.getItem('v6_session');
        S.session=S.conversations.some(c=>c.id===saved)?saved:S.conversations[0].id;
      }
      localStorage.setItem('v6_session',S.session);localStorage.setItem('v8_conversation',S.session);
      renderConversationList();await loadHistory();updateChatHeader();
    }catch(e){toast(e,true)}
  }
  async function loadHistory(){
    if(!S.session)return;
    try{const rows=await api('chatHistory','GET',undefined,{session_id:S.session});S.messages=arr(rows).sort(sortAsc);renderChat()}catch(e){toast(e,true)}
  }
  function updateChatHeader(){
    const c=currentConversation(),j=currentJob();
    if($('#conversationTitle'))$('#conversationTitle').textContent=c?.title||'Conversa';
    if($('#workPanelStatus'))$('#workPanelStatus').textContent=j?`${phaseLabel(j)} · ${Number(j.progress||0)}%`:'Pronto';
    if($('#chatLiveDot'))$('#chatLiveDot').classList.toggle('on',!!j);
  }

  renderChat=function(){
    const h=$('#chatMessages');if(!h)return;
    const rows=arr(S.messages).filter(m=>m.role==='user'||m.role==='assistant').sort(sortAsc);
    if(!rows.length){h.innerHTML='<div class="chatEmpty v81Empty"><span>✦</span><b>O que você quer entregar?</b><p>A conversa fica salva no backend e a tarefa continua mesmo se o app for fechado.</p></div>';updateChatHeader();return}
    h.innerHTML=rows.slice(-180).map(m=>{
      if(m.role==='user')return `<article class="message user v81Message"><div class="msgBody">${esc(m.content)}</div><small>${time(m.created_at)}</small></article>`;
      const a=agentById(m.agent_id),name=a?modelName(a):m.model_id?String(m.model_id).split('/').pop():'Equipe local';
      return `<article class="message v81Message"><span class="msgAvatar">✦</span><div><div class="msgBody">${esc(m.content)}</div><div class="msgMeta">${esc(name)} · ${time(m.created_at)}${m.status==='failed'?' · incompleta':''}</div></div></article>`;
    }).join('');
    requestAnimationFrame(()=>{h.scrollTop=h.scrollHeight});updateChatHeader();
  };

  sendChat=async function(textOverride){
    const input=$('#chatInput'),text=String(textOverride??input?.value??'').trim();if(!text)return;
    if(!S.session)await loadConversations();
    if(textOverride==null&&input)input.value='';openChat(true);
    const temp={id:'tmp_'+uuid(),session_id:S.session,conversation_id:S.session,role:'user',content:text,status:'saving',created_at:nowSec()};
    S.messages.push(temp);renderChat();setChatBusy(true,'Salvando…');
    const idem='web_'+uuid();
    try{
      const selected=$('#chatModel')?.value||'auto';
      const j=await api('createJobV6','POST',{message:text,session_id:S.session,agent_id:null,model:selected,autonomy:$('#chatAutonomy')?.value||'balanced',idempotency_key:idem,client_request_id:idem});
      S.messages=S.messages.filter(m=>m.id!==temp.id);if(j.message)S.messages.push(j.message);mergeById(S.jobs,[j]);S.activeJob=j.id;
      setChatBusy(true,`${j.display_model||'Equipe'} · ${phaseLabel(j)}`);renderChat();renderJobs();ingestJobsMeta();renderOffice();updateRunStrip();setWorkTab('activity');await loadConversations();
    }catch(e){temp.status='failed';setChatBusy(false);renderChat();toast(e,true)}
  };

  function ingestJobsMeta(){
    const runs=[],coord=[],events=[];
    for(const j of arr(S.jobs)){runs.push(...arr(j.agent_runs));coord.push(...arr(j.coordination));events.push(...arr(j.events))}
    mergeById(S.agentRuns,runs);mergeById(S.coordination,coord);mergeById(S.jobEvents,events);
  }
  loadJobs=async function(){
    try{
      S.jobs=arr(await api('jobsV6','GET',undefined,{limit:'120'}));ingestJobsMeta();renderJobs();renderHomeJobs();renderWorkTasks();updateRunStrip();renderOffice();renderInternal();renderWorkActivityCompat();
      if(S.state?.counts){S.state.counts.jobs_running=S.jobs.filter(j=>['planning','executing','verifying'].includes(j.status)).length;S.state.counts.jobs_waiting=S.jobs.filter(j=>['queued','recovered','paused'].includes(j.status)).length;renderHomeStats?.()}
    }catch(e){if(S.route==='tasks')toast(e,true)}
  };

  function updateRunStrip(){
    const strip=$('#runStrip');if(!strip)return;const j=currentJob();
    if(!j){strip.hidden=true;strip.innerHTML='';setChatBusy(false);updateChatHeader();return}
    const a=agentById(j.agent_id)||roleAgent(j.role_key);strip.hidden=false;strip.innerHTML=`<div class="runStripMain"><span class="runPulse"></span><div><b>${esc(modelName(a))}</b><small>${esc(phaseLabel(j))} · ${Number(j.progress||0)}%</small></div></div><div class="runStripProgress"><i style="width:${Math.max(2,Number(j.progress||0))}%"></i></div><button data-stop-run="${esc(j.id)}">Parar</button>`;
    $('[data-stop-run]',strip).onclick=()=>controlJob(j.id,'cancel');setChatBusy(true,`${phaseLabel(j)} · ${Number(j.progress||0)}%`);updateChatHeader();
  }

  function renderWorkActivityCompat(){
    const h=$('#workActivity');if(!h)return;
    const events=arr(S.jobEvents).filter(e=>!e.job_id||conversationJobs().some(j=>j.id===e.job_id)).sort((a,b)=>Number(b.created_at||0)-Number(a.created_at||0));
    const out=[];
    for(const e of events){
      let title='Atividade';
      if(e.event_type==='job_created')title='Tarefa criada';
      else if(e.event_type==='job_state')title=String(e.stage||'Execução');
      else if(e.event_type==='agent_started')title='Agente iniciou';
      else if(e.event_type==='agent_finished')title='Etapa concluída';
      else if(e.event_type==='coordination')title='Coordenação da equipe';
      else if(e.event_type==='error')title='Erro recuperável';
      else if(e.event_type==='step')title=String(e.stage||'Etapa');
      const agent=agentById(e.agent_id);let detail=e.detail||'';try{const d=typeof detail==='string'?JSON.parse(detail):detail;if(d&&typeof d==='object')detail=d.summary||d.label||d.detail||d.message||''}catch{}
      const key=`${e.event_type}|${e.stage}|${e.agent_id}`;const prev=out.at(-1);if(prev&&prev.key===key){prev.count++;continue}
      out.push({key,title,detail:String(detail||''),count:1,agent:modelName(agent),created_at:e.created_at});
    }
    h.innerHTML=out.slice(0,40).map(x=>`<div class="activitySummary"><span></span><div><b>${esc(x.agent||'Sistema')} · ${esc(x.title)}${x.count>1?' ×'+x.count:''}</b><p>${esc(cut(x.detail,280))}</p></div><small>${time(x.created_at)}</small></div>`).join('')||'<div class="panelCard"><b>Sem atividade nesta conversa</b><p>Os passos reais da execução aparecerão aqui.</p></div>';
  }

  function renderInternal(){
    const h=$('#internalLog');if(!h)return;
    h.classList.toggle('collapsed',!S.internalOpen);
    const rows=arr(S.coordination).filter(c=>conversationJobs().some(j=>j.id===c.job_id)).sort((a,b)=>Number(b.created_at||0)-Number(a.created_at||0));
    h.innerHTML=rows.slice(0,30).map(c=>{const from=agentById(c.from_agent_id),to=agentById(c.to_agent_id);return `<div class="internalRow"><div><b>${esc(modelName(from))} → ${esc(modelName(to))}</b><p>${esc(cut(c.summary,420))}</p></div><small>${time(c.created_at)}</small></div>`}).join('')||'<div class="internalRow"><div><b>Sem coordenação registrada</b><p>Aparece apenas quando existe um evento real entre agentes.</p></div></div>';
    const btn=$('#toggleInternal');if(btn)btn.textContent=S.internalOpen?'Ocultar':'Mostrar';
  }

  function monitorContent(agent,state){
    if(state.mode==='browsing'&&S.browser?.screenshot){const src=String(S.browser.screenshot).startsWith('data:')?S.browser.screenshot:`data:${S.browser.screenshot_mime||'image/jpeg'};base64,${S.browser.screenshot}`;return `<img src="${src}" alt="Preview do navegador">`}
    if(state.mode==='coding')return '<div class="codeMini"><i></i><i></i><i></i><i></i></div>';
    if(state.mode==='reviewing')return '<div class="reviewMini"><i>✓</i><i>✓</i><i>•</i></div>';
    if(state.mode==='thinking')return '<div class="thinkMini"><i></i><i></i><i></i></div>';
    return `<div class="modelMini">${esc(SHORT[agent.role_key]||modelName(agent).slice(0,2))}</div>`;
  }
  renderOffice=function(){
    const h=$('#officeStations');if(!h)return;const canvas=$('#officeCanvas');canvas?.classList.add('officeV81');
    const agents=arr(S.agents).filter(a=>a.enabled!==false);const active=arr(S.jobs).filter(j=>ACTIVE.has(j.status));
    h.innerHTML=agents.map(agent=>{
      const state=deriveAgentState(agent),home=HOME[agent.role_key]||{x:50,y:50},dest=state.mode==='syncing'?(HUB[agent.role_key]||home):home,color=agent.model_accent||COLORS[agent.role_key]||'#7c5cff',job=state.job;
      const task=job?job.title:agent.role_label||'Disponível';const progress=job?Number(job.progress||0):0;
      return `<div class="agentStation" data-station-agent="${esc(agent.id)}" aria-hidden="true" style="--agent-x:${home.x}%;--agent-y:${home.y}%;--agent-color:${esc(color)}">
        <div class="workStation"><div class="stationGlow"></div><div class="stationDesk"><div class="stationMonitor"><div class="monitorScreen">${monitorContent(agent,state)}</div><span>${esc(modelName(agent))}</span></div><div class="deskEdge"></div><div class="chair"></div></div></div>
      </div>
      <article class="officeAgent ${esc(state.mode)}" tabindex="0" role="button" aria-haspopup="dialog" data-agent="${esc(agent.id)}" data-role="${esc(agent.role_key)}" style="--agent-x:${dest.x}%;--agent-y:${dest.y}%;--agent-color:${esc(color)}">
        <svg class="worker" role="img" aria-label="${esc(agent.name||modelName(agent))} · ${esc(state.label)}" viewBox="0 0 54 82" focusable="false">
 <defs><linearGradient id="avatarSkinGrad" x1="0" y1="0" x2="1" y2=".8"><stop stop-color="#f2c6a3"/><stop offset=".52" stop-color="#d49d7c"/><stop offset="1" stop-color="#925f49"/></linearGradient><linearGradient id="avatarClothGrad" x1="0" y1="0" x2="1" y2="1"><stop stop-color="color-mix(in srgb,var(--agent-color),white 28%)"/><stop offset=".5" stop-color="var(--agent-color)"/><stop offset="1" stop-color="color-mix(in srgb,var(--agent-color),#171b18 38%)"/></linearGradient><linearGradient id="avatarSeatGrad" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#b39a73"/><stop offset="1" stop-color="#65543e"/></linearGradient></defs>
 <ellipse class="avatarGround" cx="27" cy="76" rx="21" ry="5"/>
 <path class="avatarChair" d="M11 48Q11 43 16 43H39Q44 43 44 48V58H39V50H16V58H11ZM15 58H40L44 64H11Z"/>
 <path class="avatarLegs avatarClothesShade" d="M18 49H26L34 55Q38 58 35 61H29L23 57L22 69H17L18 56ZM28 50H35L41 55Q44 58 41 61H35L31 57L33 69H28L27 56Z"/><path class="avatarShoes" d="M16 68H23L23 72Q20 76 15 74L15 71ZM28 68H34L39 73Q38 76 32 75L28 72Z"/>
 <path class="avatarTorso avatarClothes" d="M15 30Q19 25 25 24H32Q38 25 41 31L39 51Q28 57 16 51Z"/>
 <path class="avatarClothesShade" d="M28 26L40 31L38 50L29 53Z" opacity=".6"/>
 <path class="avatarNeck avatarSkin" d="M23 21H33V29Q28 33 23 29Z"/>
 <g class="avatarArm left">
  <path class="avatarSkin" d="M17 31Q13 31 11 35L8 43Q7 47 11 48Q14 48 16 44L21 37Z"/>
  <path class="avatarSleeve avatarClothes" d="M17 29L23 31L20 39L14 37Z"/>
 </g>
 <g class="avatarArm right">
  <path class="avatarSkin" d="M36 31Q40 30 43 34L47 41Q49 45 45 47Q42 48 40 44L35 38Z"/>
  <path class="avatarSleeve avatarClothes" d="M34 30L40 32L43 38L37 41Z"/>
 </g>
 <g class="avatarHead">
  <path class="avatarFace avatarSkin" d="M20 10Q20 4 27 4Q35 4 35 12V19Q33 25 27 25Q21 23 20 17Z"/>
  <path class="avatarSkinLight" d="M27 6Q33 7 33 13L32 19Q30 22 27 22Z" opacity=".62"/>
  <path class="avatarHair" d="M19 13Q17 6 23 3Q31-1 36 6L36 12L32 10L30 14L26 10L23 15L21 13Z"/>
  <path class="avatarEye" d="M23 16h2M30 16h2" stroke="#332d29" stroke-width="1.8" stroke-linecap="round"/>
  <path d="M26 20Q28 21 30 20" fill="none" stroke="#8c5d4c" stroke-width="1.2" stroke-linecap="round"/>
 </g>
 <circle class="avatarBadge" cx="38" cy="31" r="3"/>
</svg>
        <div class="agentLabel"><div><b>${esc(agent.name||modelName(agent))}</b><small>${esc(modelName(agent))}</small></div><em>${esc(state.label)}</em></div>
        <div class="agentTask"><span>${esc(cut(task,70))}</span>${job?`<small>${progress}%</small>`:''}</div>
      </article>`;
    }).join('');
    const hub=$('.collabHub',canvas||document);if(hub){hub.classList.add('hubV81');hub.classList.toggle('busy',agents.some(a=>deriveAgentState(a).mode==='syncing'));hub.innerHTML='<span>COLABORAÇÃO</span><small>'+esc(active.length?`${active.length} execução(ões) ativa(s)`:'Equipe disponível')+'</small>'}
    const rail=$('#agentRail');if(rail)rail.innerHTML=agents.map(a=>{const s=deriveAgentState(a),j=s.job;return `<button class="officeRailAgent" data-open-agent="${esc(a.id)}" style="--agent-color:${esc(a.model_accent||COLORS[a.role_key]||'#7c5cff')}"><span>${esc(SHORT[a.role_key]||'AI')}</span><div><b>${esc(a.name||modelName(a))}</b><p>${esc(modelName(a))} · ${esc(s.label)}</p></div><em>${j?Number(j.progress||0)+'%':'pronto'}</em></button>`}).join('');
    $$('[data-agent]',h).forEach(el=>{el.onclick=()=>openAgentPanel(el.dataset.agent);el.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openAgentPanel(el.dataset.agent)}}});$$('[data-open-agent]').forEach(el=>el.onclick=()=>openAgentPanel(el.dataset.openAgent));
    renderInternal();
  };

  function openAgentPanel(id){
    const a=agentById(id);if(!a)return;const s=deriveAgentState(a),j=s.job,run=s.run,busy=!!j&&ACTIVE.has(String(j.status||'')),coffeeLabel=busy?'Em tarefa':(S.officeCoffeeBreaks?.[a.id]?'Voltar à estação':'Ir à máquina de café');
    openModal(a.name||modelName(a),`<div class="agentLivePanel"><div class="agentLiveIdentity"><span style="--agent-color:${esc(a.model_accent||COLORS[a.role_key]||'#7c5cff')}">${esc(SHORT[a.role_key]||'AI')}</span><div><b>${esc(modelName(a))}</b><p>${esc(a.role_label||'Agente')}</p></div></div><div class="agentLiveGrid"><div><span>Estado</span><b>${esc(s.label)}</b></div><div><span>Tarefa</span><b>${esc(j?cut(j.title,80):'Nenhuma ativa')}</b></div><div><span>Ferramenta</span><b>${esc(run?.tool||'—')}</b></div><div><span>Progresso</span><b>${j?Number(j.progress||0)+'%':'—'}</b></div></div><p class="agentLiveSummary">${esc(run?.summary||run?.activity||'Aguardando uma tarefa real.')}</p><div class="modalActionRow"><button class="accentBtn" id="agentChat">Conversar</button><button class="softBtn" id="agentCoffee" ${busy?'disabled':''}>${coffeeLabel}</button><button class="softBtn" id="agentBrowser">Ver Browser</button><button class="softBtn" id="agentTask">Ver tarefa</button><button class="softBtn" id="agentConfigure">Configurar</button></div></div>`,()=>{
      $('#agentChat').onclick=()=>{S.selectedAgentId=a.id;const title=$('#workPanelTitle');if(title)title.textContent=a.name||modelName(a);closeModal();openChat(true);setWorkTab('chat');$('#chatInput')?.focus()};
      $('#agentCoffee').onclick=()=>{if(busy)return;S.officeCoffeeBreaks=S.officeCoffeeBreaks||{};S.officeCoffeeBreaks[a.id]=!S.officeCoffeeBreaks[a.id];closeModal();renderOffice()};
      $('#agentBrowser').onclick=()=>{closeModal();setRoute('browser');refreshBrowser(true)};$('#agentTask').onclick=()=>{closeModal();setRoute('tasks')};$('#agentConfigure').onclick=()=>{closeModal();setRoute('agents')};
    });
  }

  async function refreshBrowser(force=false){
    if(S.browserBusy)return;S.browserBusy=true;
    try{const b=await api('browserState');S.browser=b;if(typeof renderBrowser==='function')renderBrowser(b);if(typeof renderWorkBrowser==='function')renderWorkBrowser();renderOffice()}catch(e){if(force||S.route==='browser')toast(e,true)}finally{S.browserBusy=false}
  }
  const baseSetWorkTab=typeof setWorkTab==='function'?setWorkTab:null;
  setWorkTab=function(name){baseSetWorkTab?.(name);if(name==='browser')refreshBrowser(true);if(name==='activity')renderWorkActivityCompat();if(name==='files')renderWorkFiles()};
  function renderWorkFiles(){
    const h=$('#workFiles');if(!h)return;const rows=[];for(const p of arr(S.projects))for(const f of arr(p.files))rows.push({path:f.path||f.name,project:p.name,size:f.size||0});
    h.innerHTML=rows.slice(0,80).map(f=>`<div class="fileWorkRow"><span>▱</span><div><b>${esc(f.path)}</b><p>${esc(f.project||'Projeto')}${f.size?' · '+Math.ceil(f.size/1024)+' KB':''}</p></div></div>`).join('')||'<div class="panelCard"><b>Nenhum arquivo nesta conversa ainda</b><p>Arquivos gerados pelos projetos aparecem aqui.</p></div>';
  }

  function connectRealtime(){
    try{S.eventSource?.close()}catch{};clearTimeout(S.realtimeReconnect);
    const es=new EventSource('/api/events');S.eventSource=es;
    es.addEventListener('update',ev=>{
      let d;try{d=JSON.parse(ev.data)}catch{return}
      if(d.jobs?.length){mergeById(S.jobs,d.jobs);renderJobs();renderHomeJobs();updateRunStrip()}
      if(d.messages?.length){for(const m of d.messages)if((m.conversation_id||m.session_id)===S.session&&!S.messages.some(x=>x.id===m.id))S.messages.push(m);renderChat();loadConversations().catch(()=>{})}
      if(d.events?.length){mergeById(S.jobEvents,d.events);renderWorkActivityCompat()}
      if(d.coordination?.length){mergeById(S.coordination,d.coordination);renderInternal();renderOffice();setTimeout(renderOffice,1500)}
      if(d.browser){const rev=Number(d.browser.revision||0);if(rev!==S.browserRevision){S.browserRevision=rev;refreshBrowser(false)}}
      renderOffice();updateChatHeader();
    });
    es.onopen=()=>{const resync=!!S.realtimeEverConnected;S.realtimeEverConnected=true;setRuntime(true,'V8.1 · realtime');if(resync)Promise.allSettled([refreshState(),loadConversations(),loadJobs(),refreshBrowser(false)])};
    es.onerror=()=>{try{es.close()}catch{};S.realtimeReconnect=setTimeout(connectRealtime,1800)};
  }

  async function refreshState(){
    try{
      const d=await api('stateV6');S.state=d;S.workspace=d.workspace;S.agents=d.agents||[];S.browserControl=d.browser_control||S.browserControl;applyState();
      const models=d.models||[];const sel=$('#chatModel');if(sel){const val=sel.value||'auto';sel.innerHTML='<option value="auto">AUTO · equipe</option>'+models.filter(m=>m.available!==false&&m.id!=='auto').map(m=>`<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');sel.value=[...sel.options].some(o=>o.value===val)?val:'auto'}
      const note=$('#engineNote');if(note)note.textContent=`${models.filter(m=>m.id!=='auto').length||4} modelos locais reais, carregados sob demanda. Sem APIs externas de ChatGPT/Claude.`;
      renderOffice();
    }catch(e){toast(e,true)}
  }

  async function bootCompat(){
    ensureChatChrome();
    document.title='Octopus — Agent Workspace';
    const brandMode=$('#brandMode');if(brandMode)brandMode.textContent='V8.1 · Local models';
    const internalBtn=$('#toggleInternal');if(internalBtn)internalBtn.onclick=()=>{S.internalOpen=!S.internalOpen;renderInternal()};
    await refreshState();await loadConversations();await loadJobs();await refreshBrowser(false);connectRealtime();
    const route=new URLSearchParams(location.search).get('view');if(route==='office')setRoute('office',false);
    S.compatReady=true;
    clearInterval(S.browserFallback);S.browserFallback=setInterval(()=>{const j=currentJob();const browserTab=$('[data-work-tab="browser"]')?.classList.contains('active');if(j&&(S.route==='browser'||browserTab))refreshBrowser(false)},3500);
    renderOffice();renderChat();updateRunStrip();
  }

  renderAgents=function(){
    const h=$('#agentGrid');if(!h)return;h.innerHTML=arr(S.agents).map(a=>`<article class="agentCard v81AgentCard" style="--agent-color:${esc(a.model_accent||COLORS[a.role_key]||'#7c5cff')}"><div class="agentCardTop"><span class="agentBadge">${esc(SHORT[a.role_key]||'AI')}</span><span class="statePill ${a.enabled!==false?'on':''}">${a.enabled!==false?'Ativo':'Desativado'}</span></div><h3>${esc(a.name||modelName(a))}</h3><p>${esc(modelName(a))} · ${esc(a.role_label||'')}</p><span class="modelRepo">${esc(a.model_repo||a.engine||a.model||'')}</span><div class="modelStatusLine"><i class="${a.loaded?'loaded':''}"></i><span>${a.loaded?'Carregado agora':'Disponível sob demanda'} · local</span></div><div class="agentMeta">${arr(a.tools).slice(0,7).map(t=>`<span class="chip">${esc(t)}</span>`).join('')}</div><div class="cardActions"><button data-config-agent="${esc(a.id)}">Configurar</button></div></article>`).join('');$$('[data-config-agent]').forEach(b=>b.onclick=()=>{if(typeof editAgent==='function')editAgent(b.dataset.configAgent)})
  };

  ensureChatChrome();
  setTimeout(()=>bootCompat().catch(e=>toast(e,true)),80);
})();
