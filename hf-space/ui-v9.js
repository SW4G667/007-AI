/* 007 Workspace V9 stability shell — keep the existing product, fix chat/realtime/routing first. */
(function(){
  if(window.__workspaceV9Loaded)return;
  window.__workspaceV9Loaded=true;

  const VALID_ROUTES=new Set(['home','office','agents','tasks','automations','projects','browser','files','crm','integrations','notifications','team','settings']);
  const ACTIVE=new Set(['queued','planning','executing','responding','verifying','recovered','paused']);
  const nowSec=()=>Date.now()/1000;
  const uuid=()=>crypto.randomUUID?crypto.randomUUID():`v9_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const arr=v=>Array.isArray(v)?v:[];
  const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));

  Object.assign(S,{v9Streaming:new Map(),v9Connection:'connecting',v9Sheet:'50',v9SendPending:0});

  function phaseLabel(job){
    if(!job)return'Pronto';
    return({queued:'Na fila',planning:'Planejando',executing:'Executando',responding:'Respondendo',verifying:'Revisando',paused:'Pausada',recovered:'Retomando',completed:'Concluído',failed:'Erro',canceled:'Cancelado',cancelled:'Cancelado'})[job.status]||({responding:'Respondendo'})[job.phase]||job.status||'Pronto';
  }
  function currentJob(){
    return arr(S.jobs).filter(j=>(j.conversation_id||j.session_id)===S.session&&ACTIVE.has(j.status)).sort((a,b)=>Number(b.updated_at||0)-Number(a.updated_at||0))[0]||null;
  }
  function modelForMessage(m){
    const agent=arr(S.agents).find(a=>a.id===m.agent_id);
    return agent?.display_model||agent?.name||(m.model_id?String(m.model_id).split('/').pop():'Assistente');
  }

  function safeLink(url){
    try{const u=new URL(url,location.origin);return ['http:','https:'].includes(u.protocol)?u.href:'#'}catch{return'#'}
  }

  function inlineMarkdown(text){
    let s=escapeHtml(text);
    s=s.replace(/`([^`\n]+)`/g,'<code>$1</code>');
    s=s.replace(/\*\*([^*\n][\s\S]*?)\*\*/g,'<strong>$1</strong>');
    s=s.replace(/__([^_\n][\s\S]*?)__/g,'<strong>$1</strong>');
    s=s.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g,'<em>$1</em>');
    s=s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,(_,label,url)=>`<a href="${escapeHtml(safeLink(url))}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    return s;
  }

  function isTableSeparator(line){return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)}
  function tableCells(line){return line.trim().replace(/^\||\|$/g,'').split('|').map(x=>x.trim())}

  function renderMarkdownSafe(input){
    const source=String(input??'').replace(/\r\n/g,'\n').replace(/<think>[\s\S]*?<\/think>/gi,'').replace(/<think>[\s\S]*$/gi,'').trim();
    if(!source)return'';
    const blocks=[];
    const tokenized=source.replace(/```([\w.+-]*)\n([\s\S]*?)```/g,(_,lang,code)=>{
      const id=blocks.length;blocks.push(`<pre><div class="codeHead">${escapeHtml(lang||'código')}</div><code>${escapeHtml(code.replace(/\n$/,''))}</code></pre>`);return `\n@@CODE_${id}@@\n`;
    });
    const lines=tokenized.split('\n');
    const out=[];
    for(let i=0;i<lines.length;){
      const line=lines[i];
      const code=line.match(/^@@CODE_(\d+)@@$/);
      if(code){out.push(blocks[Number(code[1])]||'');i++;continue}
      if(i+1<lines.length&&line.includes('|')&&isTableSeparator(lines[i+1])){
        const head=tableCells(line);const rows=[];i+=2;
        while(i<lines.length&&lines[i].includes('|')&&lines[i].trim()){rows.push(tableCells(lines[i]));i++}
        out.push(`<div class="mdTableWrap"><table><thead><tr>${head.map(c=>`<th>${inlineMarkdown(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${head.map((_,n)=>`<td>${inlineMarkdown(r[n]||'')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);continue;
      }
      const heading=line.match(/^(#{1,4})\s+(.+)$/);
      if(heading){const n=heading[1].length;out.push(`<h${n+1}>${inlineMarkdown(heading[2])}</h${n+1}>`);i++;continue}
      if(/^>\s?/.test(line)){const q=[];while(i<lines.length&&/^>\s?/.test(lines[i])){q.push(lines[i].replace(/^>\s?/,''));i++}out.push(`<blockquote>${q.map(inlineMarkdown).join('<br>')}</blockquote>`);continue}
      if(/^\s*[-*+]\s+/.test(line)){
        const items=[];while(i<lines.length&&/^\s*[-*+]\s+/.test(lines[i])){items.push(lines[i].replace(/^\s*[-*+]\s+/,''));i++}out.push(`<ul>${items.map(x=>`<li>${inlineMarkdown(x)}</li>`).join('')}</ul>`);continue
      }
      if(/^\s*\d+[.)]\s+/.test(line)){
        const items=[];while(i<lines.length&&/^\s*\d+[.)]\s+/.test(lines[i])){items.push(lines[i].replace(/^\s*\d+[.)]\s+/,''));i++}out.push(`<ol>${items.map(x=>`<li>${inlineMarkdown(x)}</li>`).join('')}</ol>`);continue
      }
      if(!line.trim()){out.push('');i++;continue}
      const para=[line];i++;while(i<lines.length&&lines[i].trim()&&!/^(#{1,4})\s+/.test(lines[i])&&!/^>\s?/.test(lines[i])&&!/^\s*[-*+]\s+/.test(lines[i])&&!/^\s*\d+[.)]\s+/.test(lines[i])&&!/^@@CODE_/.test(lines[i])){if(i+1<lines.length&&lines[i].includes('|')&&isTableSeparator(lines[i+1]))break;para.push(lines[i]);i++}
      out.push(`<p>${para.map(inlineMarkdown).join('<br>')}</p>`);
    }
    return out.filter((x,i,a)=>x!==''||a[i-1]!=='').join('');
  }

  renderChat=function(){
    const host=document.querySelector('#chatMessages');if(!host)return;
    const rows=arr(S.messages).filter(m=>m.role==='user'||m.role==='assistant').sort((a,b)=>Number(a.created_at||0)-Number(b.created_at||0)).slice(-180);
    if(!rows.length){host.innerHTML='<div class="chatEmpty v9Empty"><span>✦</span><b>O que você quer fazer?</b><p>Mensagens simples usam um agente. Tarefas maiores usam ferramentas e equipe somente quando necessário.</p></div>';updateChatStatus();return}
    host.innerHTML=rows.map(m=>{
      if(m.role==='user')return `<article class="message user v9Message"><div class="msgBody">${escapeHtml(m.content).replace(/\n/g,'<br>')}</div><small>${typeof time==='function'?time(m.created_at):''}</small></article>`;
      const streaming=m.status==='streaming';const body=String(m.content||'');
      return `<article class="message v9Message ${streaming?'streaming':''}" data-message-id="${escapeHtml(m.id||'')}"><span class="msgAvatar">✦</span><div><div class="msgBody mdBody">${body?renderMarkdownSafe(body):'<span class="streamWaiting">● Respondendo…</span>'}</div><div class="msgMeta">${escapeHtml(modelForMessage(m))} · ${typeof time==='function'?time(m.created_at):''}${m.status==='failed'?' · incompleta':''}${streaming?' · ao vivo':''}</div></div></article>`;
    }).join('');
    requestAnimationFrame(()=>{host.scrollTop=host.scrollHeight});updateChatStatus();
  };

  function removeFakePercent(text){return String(text||'').replace(/\s*·\s*\d+(?:\.\d+)?%/g,'').trim()}
  function sanitizeProgressSurface(){
    const status=document.querySelector('#workPanelStatus');if(status){const next=removeFakePercent(status.textContent);if(status.textContent!==next)status.textContent=next}
    const strip=document.querySelector('#runStrip');if(strip){
      const small=strip.querySelector('small');if(small){const next=removeFakePercent(small.textContent);if(small.textContent!==next)small.textContent=next}
      const bar=strip.querySelector('.runStripProgress');if(bar)bar.hidden=true;
    }
  }
  function updateChatStatus(){
    const job=currentJob();const status=document.querySelector('#workPanelStatus');
    if(status)status.textContent=job?phaseLabel(job):(S.v9SendPending?'Enviando…':'Pronto');
    const dot=document.querySelector('#chatLiveDot');if(dot)dot.classList.toggle('on',!!job);
    sanitizeProgressSurface();
  }

  async function request(op,method='GET',body,params={},timeoutMs=15000){
    const qs=new URLSearchParams({op,...params});const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),timeoutMs);
    const options={method,headers:{Accept:'application/json'},signal:controller.signal};
    if(body!==undefined){options.headers['Content-Type']='application/json';options.body=JSON.stringify(body)}
    try{
      const response=await fetch('/api/agent?'+qs,options);const raw=await response.text();let data={};
      if(raw){try{data=JSON.parse(raw)}catch{data={error:raw}}}
      if(!response.ok)throw new Error(typeof humanError==='function'?humanError(data):(data.error||`HTTP ${response.status}`));
      return data;
    }catch(error){if(error?.name==='AbortError')throw new Error('O servidor demorou para confirmar a mensagem. Tente novamente.');throw error}finally{clearTimeout(timer)}
  }

  function mergeByIdLocal(target,rows){
    for(const row of arr(rows)){if(!row?.id)continue;const index=target.findIndex(x=>x.id===row.id);if(index>=0)target[index]={...target[index],...row};else target.push(row)}
    if(target===S.jobEvents&&target.length>600){target.sort((a,b)=>Number(a.created_at||0)-Number(b.created_at||0));target.splice(0,target.length-600)}
  }

  sendChat=async function(textOverride){
    const input=document.querySelector('#chatInput');const text=String(textOverride??input?.value??'').trim();if(!text)return;
    if(!S.session&&typeof loadConversations==='function')await loadConversations();
    if(textOverride==null&&input)input.value='';
    if(typeof openChat==='function')openChat(true);
    if(typeof setWorkTab==='function')setWorkTab('chat');
    const tempId='tmp_'+uuid();const temp={id:tempId,session_id:S.session,conversation_id:S.session,role:'user',content:text,status:'saving',created_at:nowSec()};
    S.messages.push(temp);S.v9SendPending++;renderChat();
    const idem='web_'+uuid();
    try{
      const selected=document.querySelector('#chatModel')?.value||'auto';
      const job=await request('createJobV6','POST',{message:text,session_id:S.session,agent_id:null,model:selected,autonomy:document.querySelector('#chatAutonomy')?.value||'balanced',idempotency_key:idem,client_request_id:idem},{},12000);
      S.messages=S.messages.filter(m=>m.id!==tempId);if(job.message&&!S.messages.some(m=>m.id===job.message.id))S.messages.push(job.message);
      mergeByIdLocal(S.jobs,[job]);S.activeJob=job.id;
      renderChat();if(typeof renderJobs==='function')renderJobs();if(typeof renderOffice==='function')renderOffice();
      updateChatStatus();
      // Keep the user in Chat. Activity stays available as a separate tab instead of
      // replacing the conversation immediately after every send.
      if(typeof setWorkTab==='function')setWorkTab('chat');
    }catch(error){const temp=S.messages.find(m=>m.id===tempId);if(temp)temp.status='failed';renderChat();if(typeof toast==='function')toast(error,true)}finally{S.v9SendPending=Math.max(0,S.v9SendPending-1);updateChatStatus()}
  };

  function parseDetail(event){
    let detail=event?.detail??'';if(typeof detail==='string'){try{detail=JSON.parse(detail)}catch{return{summary:detail}}}return detail&&typeof detail==='object'?detail:{};
  }

  function applyChunk(event){
    const detail=parseDetail(event);if(!detail.message_id)return;
    let message=S.messages.find(m=>m.id===detail.message_id);
    if(!message){message={id:detail.message_id,conversation_id:S.session,session_id:S.session,role:'assistant',agent_id:event.agent_id,model_id:event.model_id,content:'',status:'streaming',created_at:event.created_at||nowSec()};S.messages.push(message)}
    message.content=String(detail.content??message.content??'');message.agent_id=message.agent_id||event.agent_id;message.model_id=message.model_id||event.model_id;message.status=detail.done?'completed':'streaming';
    renderChat();
  }

  function activityLabel(event){
    const map={job_created:'Tarefa recebida',route_selected:'Rota escolhida',job_state:'Estado atualizado',agent_started:'Agente iniciou',agent_finished:'Etapa concluída',model_fallback:'Fallback de modelo',error:'Atenção',step:'Etapa'};
    return map[event.event_type]||'Atividade';
  }
  function activitySummary(event){
    const d=parseDetail(event);
    if(event.event_type==='message_chunk')return'';
    if(event.event_type==='coordination')return'Colaboração entre agentes atualizada.';
    return String(d.summary||d.label||d.message||d.detail||'').replace(/<think>[\s\S]*?<\/think>/gi,'').slice(0,300);
  }
  function renderSafeActivity(){
    const host=document.querySelector('#workActivity');if(!host)return;
    const jobs=new Set(arr(S.jobs).filter(j=>(j.conversation_id||j.session_id)===S.session).map(j=>j.id));
    const rows=arr(S.jobEvents).filter(e=>(!e.job_id||jobs.has(e.job_id))&&e.event_type!=='message_chunk'&&e.event_type!=='coordination').sort((a,b)=>Number(b.created_at||0)-Number(a.created_at||0)).slice(0,50);
    host.innerHTML=rows.map(e=>{const agent=arr(S.agents).find(a=>a.id===e.agent_id);const name=agent?.name||agent?.display_model||'Sistema';const summary=activitySummary(e);return `<div class="activitySummary v9Activity"><span></span><div><b>${escapeHtml(name)} · ${escapeHtml(activityLabel(e))}</b>${summary?`<p>${escapeHtml(summary)}</p>`:''}</div><small>${typeof time==='function'?time(e.created_at):''}</small></div>`}).join('')||'<div class="panelCard"><b>Sem atividade nesta conversa</b><p>Etapas observáveis da execução aparecerão aqui.</p></div>';
  }

  function handleRealtime(ev){
    let data;try{data=JSON.parse(ev.data)}catch{return}
    if(data.events?.length){mergeByIdLocal(S.jobEvents,data.events);for(const event of data.events)if(event.event_type==='message_chunk')applyChunk(event)}
    if(data.jobs?.length)mergeByIdLocal(S.jobs,data.jobs);
    if(data.messages?.length){
      const relevant=data.messages.filter(m=>(m.conversation_id||m.session_id||'default')===S.session);
      if(relevant.length){mergeByIdLocal(S.messages,relevant);renderChat()}
    }
    S.v9Connection='connected';updateConnection();updateChatStatus();
    setTimeout(()=>{renderSafeActivity();sanitizeProgressSurface()},0);
  }

  function updateConnection(){
    const text=document.querySelector('#runtimeText');const dot=document.querySelector('#runtimeDot');
    if(S.v9Connection==='connected'){dot?.classList.add('on');if(text&&!/V\d|realtime/i.test(text.textContent||''))text.textContent='Conectado'}
    else if(S.v9Connection==='reconnecting'){dot?.classList.remove('on');if(text)text.textContent='Reconectando…'}
  }

  // ui-v7 creates its EventSource after an 80ms compatibility boot. Attach the V9
  // listener to that same connection so we do not create a second SSE stream.
  const NativeEventSource=window.EventSource;
  if(NativeEventSource&&!window.__v9EventSourceWrapped){
    window.__v9EventSourceWrapped=true;
    const Wrapped=function(url,config){const es=new NativeEventSource(url,config);if(String(url).includes('/api/events')){es.addEventListener('update',handleRealtime);es.addEventListener('error',()=>{S.v9Connection='reconnecting';updateConnection()});es.addEventListener('open',()=>{S.v9Connection='connected';updateConnection()})}return es};
    Wrapped.prototype=NativeEventSource.prototype;Object.setPrototypeOf(Wrapped,NativeEventSource);window.EventSource=Wrapped;
  }

  function setMobileSheet(value){
    const panel=document.querySelector('#workPanel');if(!panel)return;S.v9Sheet=String(value);panel.classList.remove('sheet25','sheet50','sheet90','sheetFull');panel.classList.add(value==='full'?'sheetFull':`sheet${value}`);panel.classList.add('open');
  }
  function bindMobileSheet(){
    const handle=document.querySelector('.mobileHandle'),panel=document.querySelector('#workPanel');if(!handle||!panel)return;
    let startY=0,startHeight=0,dragging=false;
    handle.setAttribute('role','button');handle.setAttribute('aria-label','Redimensionar painel do chat');
    handle.addEventListener('pointerdown',e=>{if(innerWidth>720)return;dragging=true;startY=e.clientY;startHeight=panel.getBoundingClientRect().height;handle.setPointerCapture?.(e.pointerId)});
    handle.addEventListener('pointermove',e=>{if(!dragging)return;const height=Math.max(innerHeight*.22,Math.min(innerHeight,startHeight+(startY-e.clientY)));panel.style.height=height+'px'});
    handle.addEventListener('pointerup',()=>{if(!dragging)return;dragging=false;const ratio=panel.getBoundingClientRect().height/innerHeight;panel.style.height='';setMobileSheet(ratio<.38?'25':ratio<.7?'50':ratio<.96?'90':'full')});
    document.querySelector('#minimizeChat')?.addEventListener('click',()=>{if(innerWidth<=720)setMobileSheet('25')});
    document.querySelector('#expandChat')?.addEventListener('click',()=>{if(innerWidth<=720)setMobileSheet(S.v9Sheet==='90'?'full':'90')});
  }

  function defaultOfficeRoute(){
    const requested=new URLSearchParams(location.search).get('view');
    if(requested&&VALID_ROUTES.has(requested)){if(typeof setRoute==='function')setRoute(requested,false);return}
    if(typeof setRoute==='function')setRoute('office',false);
  }

  function cleanInternalSurface(){
    const head=document.querySelector('#toggleInternal')?.closest('.surfaceHead');if(head)head.hidden=true;
    const log=document.querySelector('#internalLog');if(log){log.hidden=true;log.setAttribute('aria-hidden','true')}
    const hub=document.querySelector('.collabHub');if(hub){const label=hub.querySelector('span');if(label)label.textContent='EQUIPE'}
  }

  function bindChat(){
    const send=document.querySelector('#chatSend');if(send)send.onclick=()=>sendChat();
    const input=document.querySelector('#chatInput');if(input&&!input.dataset.v9Bound){input.dataset.v9Bound='1';input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendChat()}})}
  }

  function installSurfaceSanitizer(){
    const panel=document.querySelector('#workPanel');if(!panel||panel.dataset.v9Sanitizer)return;panel.dataset.v9Sanitizer='1';
    let scheduled=false;const observer=new MutationObserver(()=>{if(scheduled)return;scheduled=true;queueMicrotask(()=>{scheduled=false;sanitizeProgressSurface()})});
    observer.observe(panel,{subtree:true,childList:true,characterData:true});
    sanitizeProgressSurface();
  }

  function boot(){
    defaultOfficeRoute();cleanInternalSurface();bindChat();bindMobileSheet();installSurfaceSanitizer();renderChat();renderSafeActivity();updateConnection();
    document.title='007 Workspace';
    // Re-apply after V8.1 compatibility boot, which may have rendered the original home.
    setTimeout(()=>{defaultOfficeRoute();cleanInternalSurface();bindChat();installSurfaceSanitizer();renderChat();renderSafeActivity();sanitizeProgressSurface()},140);
  }

  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();
