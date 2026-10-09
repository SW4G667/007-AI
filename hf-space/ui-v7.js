/* 007 Workspace V7 — real multi-model UI overlay. Loaded after ui-v6.js. */
(function(){
  const ROLE_FALLBACK={planner:'Qwen',researcher:'DeepSeek',builder:'Qwen Coder',reviewer:'SmolLM'};
  const ROLE_SHORT={planner:'Q',researcher:'D',builder:'QC',reviewer:'S'};
  const ROLE_PHASE={planner:'Planejamento',researcher:'Pesquisa',builder:'Construção',reviewer:'Verificação'};
  const oldGroupedActivity=typeof groupedActivity==='function'?groupedActivity:null;

  function modelForAgent(a){return a?.display_model||ROLE_FALLBACK[a?.role_key]||a?.model||'Modelo local'}
  function agentForRole(role){return (S.agents||[]).find(a=>a.role_key===role&&a.enabled)}
  function activeJob(){return (S.jobs||[]).find(j=>['planning','executing','verifying'].includes(j.status))}
  function jobForAgent(a){
    const active=activeJob();
    if(!active||!a)return null;
    if(active.phase==='planning'&&a.role_key==='planner')return active;
    if(active.phase==='verifying'&&a.role_key==='reviewer')return active;
    if(active.phase==='executing'&&active.agent_id===a.id)return active;
    return null;
  }
  function agentVisualMode(a){
    const j=jobForAgent(a);if(!j)return'idle';
    if((j.phase==='planning'&&a.role_key==='planner')||(j.phase==='verifying'&&a.role_key==='reviewer'))return'collab';
    return'working';
  }
  function modelColor(a){return a?.model_accent||({planner:'#8b72ff',researcher:'#38c7a0',builder:'#cf6de4',reviewer:'#e5b95f'}[a?.role_key]||'#7c5cff')}
  function normalizeActivityText(v){
    return String(v??'')
      .replace(/\bCore\b/gi,'Qwen')
      .replace(/\bScout\b/gi,'DeepSeek')
      .replace(/\bForge\b/gi,'Qwen Coder')
      .replace(/\bAudit\b/gi,'SmolLM');
  }

  groupedActivity=function(){
    const rows=(S.activity||[]).slice(0,40),out=[];
    for(const x of rows){
      const title=normalizeActivityText(x.event||x.title||x.action||'Evento');
      const detail=normalizeActivityText(x.detail||x.message||'');
      const key=title.replace(/\d+/g,'#');
      const prev=out.at(-1);
      if(prev&&prev.key===key){prev.count++;continue}
      out.push({key,title,detail,count:1,at:x.created_at||x.timestamp,level:String(x.level||x.status||'').toLowerCase()});
    }
    return out.slice(0,14);
  };

  renderOffice=function(){
    const h=$('#officeStations');if(!h)return;
    const canvas=$('#officeCanvas');canvas?.classList.add('v7office');
    const hub=$('.collabHub',canvas||document);const active=activeJob();hub?.classList.toggle('busy',!!active);
    const agents=(S.agents||[]).filter(a=>a.enabled);
    h.innerHTML=agents.map(a=>{
      const j=jobForAgent(a),mode=agentVisualMode(a),model=modelForAgent(a),color=modelColor(a);
      const state=j?statusLabel(j.status):'Pronto';
      const task=j?cut(j.title,74):a.role_label;
      const sub=j?`${Number(j.progress||0)}% · ${j.phase}`:`${(a.tools||[]).slice(0,3).join(' · ')||'Sem ferramenta'}`;
      return `<article class="stationV7 ${mode==='working'?'working':''} ${mode==='collab'?'collab':''}" data-role="${esc(a.role_key)}" style="--model-accent:${esc(color)}">
        <div class="deskV7">
          <div class="monitorV7"><span>${esc(model)}</span><i></i></div>
          <div class="deskInfoV7"><b>${esc(model)}</b><em>${esc(state)}</em></div>
        </div>
        <div class="agentFigure" aria-label="${esc(model)} ${esc(state)}">
          <span class="hair"></span><span class="head"></span><span class="torso"></span><span class="arm l"></span><span class="arm r"></span><span class="leg l"></span><span class="leg r"></span><span class="badge"></span>
        </div>
        <div class="deskTaskV7"><b>${esc(task)}</b><small>${esc(sub)}</small></div>
      </article>`;
    }).join('');
    $('#officeGlobalState').textContent=active?`${modelForAgent(jobForDisplay(active))} · ${statusLabel(active.status)} · ${Number(active.progress||0)}%`:'Equipe disponível';
    const rail=$('#agentRail');rail?.closest('.officeRail')?.classList.add('v7rail');
    if(rail)rail.innerHTML=agents.map(a=>{
      const j=jobForAgent(a),model=modelForAgent(a),color=modelColor(a);
      return `<div class="railAgentV7 ${j?'working':''}" style="--model-accent:${esc(color)}"><span class="miniModel">${esc(ROLE_SHORT[a.role_key]||model.slice(0,2))}</span><div><b>${esc(model)}</b><p>${esc(j?cut(j.title,72):a.role_label)}</p></div><em>${esc(j?statusLabel(j.status):'pronto')}</em></div>`;
    }).join('');
  };

  function jobForDisplay(j){
    if(!j)return null;
    if(j.phase==='planning')return agentForRole('planner');
    if(j.phase==='verifying')return agentForRole('reviewer');
    return (S.agents||[]).find(a=>a.id===j.agent_id)||agentForRole(j.role_key);
  }

  renderAgents=function(){
    const h=$('#agentGrid');if(!h)return;
    const models=S.state?.models||[];
    h.innerHTML=(S.agents||[]).map(a=>{
      const model=modelForAgent(a),color=modelColor(a);
      return `<article class="agentCard v7agent" style="--model-accent:${esc(color)}"><div class="agentCardTop"><span class="agentBadge">${esc(ROLE_SHORT[a.role_key]||model.slice(0,2))}</span><span class="statePill ${a.enabled?'on':''}">${a.enabled?'Ativo':'Desativado'}</span></div><h3>${esc(model)}</h3><p><b style="color:#d6d8df">${esc(a.name)}</b> · ${esc(a.role_label)}</p><span class="modelRepo">${esc(a.model_repo||a.engine||a.model||'')}</span><div class="modelStatusLine"><i class="${a.loaded?'loaded':''}"></i><span>${a.loaded?'Carregado agora':'Carrega sob demanda'} · local</span></div><div class="agentMeta">${(a.tools||[]).slice(0,6).map(t=>`<span class="chip">${esc(t)}</span>`).join('')}</div><div class="cardActions"><button data-edit-agent="${esc(a.id)}">Configurar</button></div></article>`;
    }).join('');
    $$('[data-edit-agent]').forEach(b=>b.onclick=()=>editAgent(b.dataset.editAgent));
    const note=$('#engineNote');if(note)note.textContent=`${models.length||S.agents.length} modelos locais reais, carregados sob demanda para economizar memória. Nenhuma API de ChatGPT/Claude é usada.`;
  };

  editAgent=function(id){
    const a=(S.agents||[]).find(x=>x.id===id);if(!a)return;
    const models=S.state?.models||[];
    const options=models.map(m=>`<option value="${esc(m.id)}" ${m.id===a.model?'selected':''}>${esc(m.name)} — ${esc(m.role||'')}</option>`).join('');
    openModal('Configurar agente',`<form id="agentForm"><label>Nome do agente<input id="aName" value="${esc(a.name)}" required maxlength="100"></label><label>Função<input id="aRole" value="${esc(a.role_label)}" required maxlength="160"></label><label>Modelo local real<select id="aModel">${options}</select></label><label>Instruções<textarea id="aInstructions" maxlength="8000">${esc(a.instructions||'')}</textarea></label><label>Ferramentas<input id="aTools" value="${esc((a.tools||[]).join(', '))}" placeholder="browser, crm, projects"></label><label>Autonomia<select id="aAuto"><option value="assisted">Assistido</option><option value="balanced">Equilibrado</option><option value="autonomous">Autônomo</option></select></label><label><input type="checkbox" id="aEnabled" style="width:auto;margin-right:6px" ${a.enabled?'checked':''}>Ativo</label><p class="help">Os modelos são executados localmente no runtime e carregados um por vez para não estourar RAM. O nome do modelo exibido corresponde ao modelo realmente selecionado.</p><button class="accentBtn" type="submit">Salvar</button></form>`,()=>{
      $('#aAuto').value=a.autonomy||'balanced';
      $('#agentForm').onsubmit=async e=>{e.preventDefault();try{
        await api('agentsSetV6','POST',{id:a.id,name:$('#aName').value.trim(),role_key:a.role_key,role_label:$('#aRole').value.trim(),model:$('#aModel').value,avatar:a.avatar||'',instructions:$('#aInstructions').value,tools:$('#aTools').value.split(',').map(x=>x.trim()).filter(Boolean),autonomy:$('#aAuto').value,memory_scope:a.memory_scope||'workspace',enabled:$('#aEnabled').checked});
        closeModal();await refreshV7State();toast('Agente atualizado');
      }catch(err){toast(err,true)}};
    });
  };

  const oldRenderChat=renderChat;
  renderChat=function(){
    const h=$('#chatMessages');if(!h)return;
    if(!S.messages.length){h.innerHTML='<div class="chatEmpty"><b>O que a equipe deve entregar?</b><p>Você descreve o resultado. AUTO escolhe o especialista; a tarefa continua no backend mesmo se você fechar a página.</p></div>';return}
    h.innerHTML=S.messages.slice(-80).map(m=>{
      if(m.role==='user')return `<div class="message user"><div class="msgBody">${esc(m.content)}</div></div>`;
      const label=normalizeActivityText(m.model_name||m.name||'Equipe local');
      return `<div class="message"><span class="msgAvatar">✦</span><div><div class="msgBody">${esc(m.content)}</div><div class="msgMeta">${esc(label)} · ${time(m.created_at)}</div></div></div>`;
    }).join('');
    requestAnimationFrame(()=>h.scrollTop=h.scrollHeight);
  };

  sendChat=async function(textOverride){
    const i=$('#chatInput'),text=String(textOverride??i.value).trim();if(!text||S.activeJob)return;
    if(textOverride==null)i.value='';openChat(true);S.messages.push({role:'user',content:text,created_at:Date.now()/1000});renderChat();setChatBusy(true,'Criando tarefa…');
    try{
      const selected=$('#chatModel')?.value||'auto';
      const d=await api('createJobV6','POST',{message:text,session_id:S.session,agent_id:null,model:selected,autonomy:$('#chatAutonomy').value});
      S.activeJob=d.id;setChatBusy(true,`${d.display_model||d.agent?.display_model||d.agent?.name||'Equipe'} · preparando`);setWorkTab('activity');startJobWatch(d.id);startBrowserPolling();await loadJobs();renderOffice();
    }catch(e){S.activeJob=null;setChatBusy(false);toast(e,true)}
  };

  const oldRenderJobs=renderJobs;
  renderJobs=function(){
    oldRenderJobs();
    $$('.taskItem').forEach(row=>{
      const id=row.dataset.jobRow,j=(S.jobs||[]).find(x=>x.id===id);if(!j)return;
      const a=(S.agents||[]).find(x=>x.id===j.agent_id),model=modelForAgent(a||{role_key:j.role_key});
      const p=$('.taskHead p',row);if(p)p.textContent=`${a?.name||j.role_key} · ${model} · ${j.autonomy||'balanced'} · ${j.correlation_id||''}`;
    });
  };

  async function refreshV7State(){
    try{
      const d=await api('stateV6');S.state=d;S.workspace=d.workspace;S.agents=d.agents||[];S.browserControl=d.browser_control||S.browserControl;applyState();
      const models=d.models||[];S.state.models=models;populateModelSelector(models);renderOffice();renderAgents();renderJobs();
      setRuntime(true,`V${d.version||''} · ${models.length} modelos`);
      const note=$('#engineNote');if(note)note.textContent=`${models.length} modelos locais reais: ${models.map(m=>m.name).join(', ')}. Carregamento sob demanda; sem APIs externas de IA.`;
    }catch(e){toast(e,true)}
  }

  function populateModelSelector(models){
    const sel=$('#chatModel');if(!sel)return;
    const value=sel.value||'auto';
    sel.innerHTML='<option value="auto">AUTO · equipe</option>'+models.filter(m=>m.available!==false).map(m=>`<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
    sel.value=[...sel.options].some(o=>o.value===value)?value:'auto';
  }

  function upgradeChatChrome(){
    const head=$('.workHead');if(!head)return;
    const first=head.firstElementChild;if(first){const b=$('b',first);if(b)b.textContent='Equipe';const s=$('small',first);if(s)s.textContent='AUTO · execução persistente';}
    const foot=$('.composerFoot');if(foot&&!$('.v7ChatModelHint',foot)){const hint=document.createElement('span');hint.className='v7ChatModelHint';hint.innerHTML='<i></i><span>Modelos locais</span>';foot.insertBefore(hint,foot.lastElementChild)}
  }

  // Replace hard-coded Qwen labels left by the previous UI layer.
  const oldApplyState=applyState;
  applyState=function(){oldApplyState();const count=S.state?.models?.length||0;const note=$('#engineNote');if(note&&count)note.textContent=`${count} modelos locais reais disponíveis. AUTO roteia por tarefa.`;renderOffice();renderAgents()};

  // Make the office shortcut the natural entry point when PWA shortcut asks for it.
  function honorRoute(){const q=new URLSearchParams(location.search).get('view');if(q==='office')setRoute('office',false)}

  upgradeChatChrome();
  refreshV7State().then(()=>{honorRoute();loadJobs().then(renderOffice);});
  setTimeout(()=>{upgradeChatChrome();renderOffice();renderAgents();},800);
})();
