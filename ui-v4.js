const $ = (q, root = document) => root.querySelector(q);
const $$ = (q, root = document) => [...root.querySelectorAll(q)];

const AGENTS = {
  planner: { name: 'Atlas', model: 'atlas-local', role: 'Planejamento', color: 'violet' },
  researcher: { name: 'Vega', model: 'vega-local', role: 'Pesquisa', color: 'green' },
  builder: { name: 'Nova', model: 'nova-local', role: 'Construção', color: 'magenta' },
  reviewer: { name: 'Sentinel', model: 'sentinel-local', role: 'Revisão', color: 'amber' },
};

const MODEL_TO_AGENT = Object.fromEntries(Object.entries(AGENTS).map(([id, x]) => [x.model, id]));
const HOME = {
  planner: { x: 16, y: 36 },
  researcher: { x: 77, y: 36 },
  builder: { x: 18, y: 72 },
  reviewer: { x: 77, y: 72 },
};
const MEETING = {
  planner: { x: 39, y: 49 },
  researcher: { x: 56, y: 49 },
  builder: { x: 40, y: 66 },
  reviewer: { x: 56, y: 66 },
};
const PHASES = {
  planning: {
    planner: { x: 39, y: 48 }, researcher: { x: 56, y: 48 }, builder: { x: 41, y: 66 }, reviewer: { x: 56, y: 66 },
  },
  research: {
    planner: { x: 57, y: 43 }, researcher: { x: 78, y: 36 }, builder: HOME.builder, reviewer: { x: 67, y: 47 },
  },
  build: {
    planner: { x: 35, y: 61 }, researcher: HOME.researcher, builder: { x: 19, y: 72 }, reviewer: { x: 44, y: 65 },
  },
  review: {
    planner: { x: 58, y: 64 }, researcher: HOME.researcher, builder: { x: 57, y: 72 }, reviewer: { x: 78, y: 72 },
  },
  done: HOME,
};

const state = {
  view: 'chat',
  sessionId: localStorage.getItem('007_session_v4') || localStorage.getItem('007_session_v3') || 'default',
  messages: [], sessions: [], models: [], leads: [], tasks: [], activity: [], browser: null, health: null,
  team: Object.fromEntries(Object.entries(AGENTS).map(([id, x]) => [id, { id, ...x, status: 'pronto', thought: 'Aguardando uma tarefa real.' }])),
  busy: false, previewOpen: false, previewTab: 'browser', browserTimer: null, refreshTimer: null, pulseTimer: null,
  lastExecution: null, lastActions: [], startedAt: 0, lastPulseSlot: null, meeting: false,
  autonomy: localStorage.getItem('007_office_autonomy') !== '0',
};

const fallbackModels = [
  { id: '007-team', name: '007 Team', provider: 'Local / Hugging Face', available: true, kind: 'local-team', role: 'Atlas + Vega + Nova + Sentinel', note: 'Quatro agentes locais trabalhando juntos sobre o mesmo Qwen local.' },
  { id: 'atlas-local', name: 'Atlas', provider: '007 Local', available: true, kind: 'local-agent', role: 'Planejamento e coordenação', note: 'Agente local de planejamento.' },
  { id: 'vega-local', name: 'Vega', provider: '007 Local', available: true, kind: 'local-agent', role: 'Pesquisa e navegador', note: 'Agente local de pesquisa.' },
  { id: 'nova-local', name: 'Nova', provider: '007 Local', available: true, kind: 'local-agent', role: 'Projetos e construção', note: 'Agente local de construção.' },
  { id: 'sentinel-local', name: 'Sentinel', provider: '007 Local', available: true, kind: 'local-agent', role: 'Revisão e qualidade', note: 'Agente local de revisão.' },
  { id: 'qwen-local', name: 'Qwen Local', provider: 'Hugging Face', available: true, kind: 'local-engine', role: 'Modelo base', note: 'Engine local do runtime. Nenhuma API externa de IA.' },
];

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function clampText(value, n = 150) { const s = String(value ?? ''); return s.length > n ? `${s.slice(0, n)}…` : s; }
function formatTime(value) {
  if (!value) return '';
  const n = Number(value); const d = Number.isFinite(n) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
function humanError(value) {
  if (value == null) return 'Falha desconhecida';
  if (value instanceof Error) return humanError(value.message);
  if (typeof value === 'string') return value.trim() || 'Falha desconhecida';
  if (Array.isArray(value)) return value.map(humanError).filter(Boolean).join('; ').slice(0, 900);
  if (typeof value === 'object') {
    for (const key of ['msg', 'message', 'detail', 'error']) if (value[key] != null) return humanError(value[key]);
    try { return JSON.stringify(value).slice(0, 900); } catch { return 'Falha desconhecida'; }
  }
  return String(value);
}
function toast(message, error = false) {
  const el = $('#toast'); if (!el) return;
  el.textContent = humanError(message); el.className = `toast show${error ? ' error' : ''}`;
  clearTimeout(toast._timer); toast._timer = setTimeout(() => { el.className = 'toast'; }, 3200);
}

async function api(op, method = 'GET', body, params = {}) {
  const qs = new URLSearchParams({ op, ...params });
  const opts = { method, headers: { Accept: 'application/json' } };
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let response;
  try { response = await fetch(`/api/agent?${qs}`, opts); }
  catch (error) { throw new Error(`Não foi possível alcançar o runtime: ${humanError(error)}`); }
  const raw = await response.text(); let data = {};
  if (raw) { try { data = JSON.parse(raw); } catch { data = { error: raw }; } }
  if (!response.ok) throw new Error(humanError(data?.detail ?? data?.error ?? data ?? `HTTP ${response.status}`));
  return data;
}

function setRuntime(online, label = '') {
  for (const id of ['#sideDot', '#topDot']) { const el = $(id); if (!el) continue; el.classList.toggle('online', online); el.classList.toggle('offline', !online); }
  if ($('#sideRuntime')) $('#sideRuntime').textContent = online ? (label || 'Runtime local online') : 'Runtime offline';
  if ($('#topStatusText')) $('#topStatusText').textContent = online ? 'Online' : 'Offline';
}

function setView(name, updateUrl = true) {
  const valid = ['chat', 'office', 'crm', 'tasks', 'models', 'activity'];
  if (!valid.includes(name)) name = 'chat';
  state.view = name;
  $$('.view').forEach(v => v.classList.toggle('active', v.dataset.viewName === name));
  $$('.navItem').forEach(v => v.classList.toggle('active', v.dataset.view === name));
  closeSidebar();
  if (name === 'office') { refreshOfficeClock(); renderTeamNow(); maybePulse(true); }
  if (name === 'crm') loadLeads();
  if (name === 'tasks') loadTasks();
  if (name === 'models') loadModels();
  if (name === 'activity') loadActivity();
  if (updateUrl) {
    const url = new URL(location.href); url.searchParams.set('view', name); url.searchParams.delete('page');
    history.replaceState(null, '', url.pathname + '?' + url.searchParams.toString() + url.hash);
  }
}
function openSidebar() { $('#sidebar')?.classList.add('open'); $('#scrim')?.classList.add('open'); }
function closeSidebar() { $('#sidebar')?.classList.remove('open'); $('#scrim')?.classList.remove('open'); }
function openPreview(tab = 'browser') {
  state.previewOpen = true; $('#previewDrawer')?.classList.add('open'); $('#drawerScrim')?.classList.add('open'); setPreviewTab(tab); refreshPreviewAll();
}
function closePreview() { state.previewOpen = false; $('#previewDrawer')?.classList.remove('open'); $('#drawerScrim')?.classList.remove('open'); }
function setPreviewTab(tab) {
  state.previewTab = tab; $$('[data-preview-tab]').forEach(b => b.classList.toggle('active', b.dataset.previewTab === tab));
  $$('[data-preview-panel]').forEach(p => p.classList.toggle('active', p.dataset.previewPanel === tab));
}

function normalizeScreenshot(value) { if (!value) return ''; const s = String(value); return s.startsWith('data:image/') ? s : `data:image/png;base64,${s}`; }
function renderBrowser(snapshot = state.browser) {
  if (!snapshot) return; state.browser = snapshot;
  const url = String(snapshot.url || ''); const title = String(snapshot.title || 'Navegador'); const screenshot = normalizeScreenshot(snapshot.screenshot);
  if ($('#browserUrl')) $('#browserUrl').textContent = url || 'Aguardando navegador…';
  if ($('#browserTitle')) $('#browserTitle').textContent = title || 'Navegador';
  if ($('#browserStateText')) $('#browserStateText').textContent = state.busy ? 'Agente navegando agora' : (url ? 'Último estado capturado' : 'Pronto');
  const open = $('#browserOpen'); if (open) { open.href = /^https?:\/\//i.test(url) ? url : '#'; open.style.pointerEvents = /^https?:\/\//i.test(url) ? 'auto' : 'none'; }
  if (screenshot && $('#browserViewport')) $('#browserViewport').innerHTML = `<img src="${esc(screenshot)}" alt="Preview atual do navegador" />`;
  else if (!url && $('#browserViewport')) $('#browserViewport').innerHTML = '<div class="browserEmpty"><div class="miniSpinner"></div><p>O preview aparecerá aqui quando o agente navegar.</p></div>';
}
async function loadBrowser() {
  try { const b = await api('browserState'); renderBrowser(b); return b; }
  catch (error) { if (state.previewOpen && $('#browserStateText')) $('#browserStateText').textContent = humanError(error); return null; }
}
function startBrowserPolling() { stopBrowserPolling(); loadBrowser(); state.browserTimer = setInterval(loadBrowser, 950); }
function stopBrowserPolling() { if (state.browserTimer) clearInterval(state.browserTimer); state.browserTimer = null; }

function renderMessage(message) {
  const role = message.role === 'user' ? 'user' : 'assistant';
  if (role === 'user') return `<article class="messageRow user"><div class="messageBody">${esc(message.content)}</div></article>`;
  const err = message.error ? `<div class="errorNote">${esc(humanError(message.error))}</div>` : '';
  const label = message.model_name || message.name || '007 Team';
  return `<article class="messageRow assistant"><div class="avatarMini">${esc(label.slice(0, 1).toUpperCase())}</div><div><div class="messageBody">${esc(message.content)}</div>${err}<div class="messageMeta">${esc(label)}${message.created_at ? ` · ${esc(formatTime(message.created_at))}` : ''}</div></div></article>`;
}
function renderChat(scroll = false) {
  const host = $('#chatMessages'); if (!host) return;
  if (!state.messages.length) host.innerHTML = $('#welcomeTemplate')?.innerHTML || '<div class="welcome"><div class="welcomeMark">7</div><h1>O que vamos fazer?</h1></div>';
  else host.innerHTML = state.messages.map(renderMessage).join('');
  if (state.busy) host.insertAdjacentHTML('beforeend', '<article class="messageRow assistant" id="typingRow"><div class="avatarMini">7</div><div><div class="typingLine"><i></i><i></i><i></i></div><div class="messageMeta">Equipe local trabalhando com ferramentas…</div></div></article>');
  bindPromptButtons();
  if (scroll) requestAnimationFrame(() => host.scrollTo({ top: host.scrollHeight, behavior: 'smooth' }));
}
function appendMessage(role, content, extra = {}) { state.messages.push({ role, content: String(content || ''), created_at: Date.now() / 1000, ...extra }); renderChat(true); }
async function loadHistory() {
  try { const data = await api('chatHistory', 'GET', undefined, { session_id: state.sessionId }); state.messages = Array.isArray(data) ? data : (data.messages || []); }
  catch (error) { state.messages = []; toast(`Histórico indisponível: ${humanError(error)}`, true); }
  renderChat(false);
}
async function loadSessions() {
  try { const data = await api('chatSessions'); state.sessions = Array.isArray(data) ? data : (data.sessions || []); }
  catch { state.sessions = []; }
  const host = $('#sessionList'); if (!host) return;
  if (!state.sessions.length) { host.innerHTML = '<button class="sessionItem active">Conversa atual</button>'; return; }
  host.innerHTML = state.sessions.slice(0, 16).map(s => `<button class="sessionItem ${s.id === state.sessionId ? 'active' : ''}" data-session="${esc(s.id)}">${esc(clampText(s.title || 'Nova conversa', 34))}</button>`).join('');
  $$('[data-session]').forEach(btn => btn.onclick = async () => { state.sessionId = btn.dataset.session; localStorage.setItem('007_session_v4', state.sessionId); await loadHistory(); await loadSessions(); setView('chat'); });
}
function newChat() {
  state.sessionId = crypto.randomUUID ? crypto.randomUUID() : `chat-${Date.now()}`; localStorage.setItem('007_session_v4', state.sessionId);
  state.messages = []; state.lastExecution = null; state.lastActions = []; renderChat(); loadSessions(); setView('chat'); $('#chatInput')?.focus();
}

function modelNameById(id) { return state.models.find(m => m.id === id)?.name || fallbackModels.find(m => m.id === id)?.name || '007 Team'; }
function modelName() { return modelNameById($('#modelSelect')?.value || '007-team'); }
function effortName() { return $('#effortSelect')?.selectedOptions?.[0]?.textContent || 'Equilibrado'; }
function updateComposerHint() { if ($('#composerHint')) $('#composerHint').textContent = `${modelName()} · ${effortName()}`; }

function actionsToSteps(actions = []) {
  const now = Date.now() / 1000; const list = [];
  for (const action of actions || []) {
    const type = String(action?.type || 'step');
    if (type === 'browser') list.push({ title: 'Navegador', detail: action.title || action.url || 'Página atualizada', time: now });
    else if (type === 'lead_discovery') list.push({ title: 'CRM atualizado', detail: `${Number(action.count || 0)} lead(s) qualificados`, time: now });
    else if (type === 'project_builder') list.push({ title: 'Projeto', detail: action.name || 'Projeto preparado', time: now });
    else list.push({ title: type.replaceAll('_', ' '), detail: action.detail || action.status || 'Concluído', time: now });
  }
  return list;
}
function renderExecution() {
  const x = state.lastExecution || {}; const status = state.busy ? 'Executando' : (x.recoverable ? 'Interrompido' : (x.orchestrator ? 'Concluído' : 'Pronto'));
  const elapsed = x.elapsed_ms ? `${(Number(x.elapsed_ms) / 1000).toFixed(1)}s` : (state.busy && state.startedAt ? `${((Date.now() - state.startedAt) / 1000).toFixed(0)}s` : '—');
  const leads = Number(x.leads_saved || 0);
  if ($('#executionSummary')) $('#executionSummary').innerHTML = `<div><span>Estado</span><b>${esc(status)}</b></div><div><span>Tempo</span><b>${esc(elapsed)}</b></div><div><span>Leads</span><b>${leads}</b></div>`;
  const steps = actionsToSteps(state.lastActions); if (state.busy) steps.unshift({ title: 'Equipe local', detail: `${modelName()} · esforço ${effortName().toLowerCase()}`, time: Date.now() / 1000 });
  if ($('#executionSteps')) $('#executionSteps').innerHTML = steps.length ? steps.map((s, i) => `<div class="stepRow"><div class="stepIcon">${i + 1}</div><div><b>${esc(s.title)}</b><p>${esc(clampText(s.detail, 180))}</p></div><time>${esc(formatTime(s.time))}</time></div>`).join('') : '<div class="miniItem"><p>Nenhuma execução nesta conversa ainda.</p></div>';
}

function phaseForMessage(message) {
  if (/google|maps|pesquis|procur|busc|encontr|lead|cliente/i.test(message)) return 'research';
  if (/site|c[oó]digo|projeto|bot|app|dashboard|arquivo|zip|constru/i.test(message)) return 'build';
  if (/revis|corrig|erro|bug|test|falha|audita/i.test(message)) return 'review';
  return 'planning';
}
function setBusy(on, phase = 'planning') {
  state.busy = on; if ($('#sendBtn')) $('#sendBtn').disabled = on; $('#previewPulse')?.classList.toggle('live', on);
  if (on) state.startedAt = Date.now(); renderChat(on); renderExecution(); setTeamPhase(on ? phase : 'done');
}

function normalizeTeamMessages(result) {
  const rows = Array.isArray(result?.team_messages) ? result.team_messages : [];
  return rows.filter(x => x && AGENTS[x.id] && x.text).map(x => ({ ...x, name: x.name || AGENTS[x.id].name }));
}
function presentTeamMessages(rows) {
  rows.forEach((row, index) => {
    setTimeout(() => {
      speakAgent(row.id, row.text, true);
      updateAgentStatus(row.id, 'concluiu', row.text);
    }, index * 520);
  });
}

async function sendChat(messageOverride, options = {}) {
  if (state.busy) return null;
  const input = $('#chatInput'); const message = String(messageOverride ?? input?.value ?? '').trim(); if (!message) return null;
  if (messageOverride == null && input) input.value = ''; resizeComposer();
  appendMessage('user', message);
  state.lastActions = []; state.lastExecution = null;
  const phase = phaseForMessage(message); setBusy(true, phase); startBrowserPolling();
  const primary = ({ research: 'researcher', build: 'builder', review: 'reviewer', planning: 'planner' })[phase];
  updateAgentStatus(primary, 'trabalhando', `Atuando na etapa de ${AGENTS[primary].role.toLowerCase()}.`);
  speakAgent('planner', options.modelOverride && options.modelOverride !== '007-team' ? `Encaminhei para ${modelNameById(options.modelOverride)}.` : 'Distribuí a tarefa para a equipe.', true);

  const modelId = options.modelOverride || $('#modelSelect')?.value || '007-team';
  try {
    const result = await api('chat', 'POST', {
      message, session_id: state.sessionId, effort: $('#effortSelect')?.value || 'balanced', model: modelId, team_mode: options.teamMode ?? modelId === '007-team',
    });
    state.lastActions = Array.isArray(result.actions) ? result.actions : []; state.lastExecution = result.execution || {};
    appendMessage('assistant', result.reply || 'A execução terminou sem uma resposta textual.', { model_name: result.responded_by || modelNameById(modelId), ...(result.ok === false ? { error: result.error || 'A execução não foi concluída.' } : {}) });
    if (result.ok === false) toast(result.error || 'A execução foi interrompida.', true);
    const teamRows = normalizeTeamMessages(result); if (teamRows.length) presentTeamMessages(teamRows);
    if (state.lastActions.some(x => x.type === 'lead_discovery')) await loadLeads();
    await Promise.allSettled([loadActivity(), loadSessions(), loadTeam()]);
    return result;
  } catch (error) {
    const msg = humanError(error); appendMessage('assistant', 'A execução não pôde ser concluída.', { error: msg, model_name: 'Sentinel' });
    state.lastExecution = { recoverable: true, elapsed_ms: Date.now() - state.startedAt }; toast(msg, true); speakAgent('reviewer', 'Detectei uma falha. Preservei o estado para tentar novamente.', true);
    updateAgentStatus('reviewer', 'erro', msg); return null;
  } finally {
    await loadBrowser(); stopBrowserPolling(); setBusy(false); renderExecution();
  }
}

function resizeComposer() { const input = $('#chatInput'); if (!input) return; input.style.height = '31px'; input.style.height = `${Math.min(input.scrollHeight, 170)}px`; }
async function loadHealth() {
  try { state.health = await api('health'); setRuntime(true, `Local ${state.health.version || ''}`.trim()); }
  catch (error) { state.health = null; setRuntime(false); toast(humanError(error), true); }
}
async function loadLeads() {
  try { const data = await api('leads'); state.leads = Array.isArray(data) ? data : (data.leads || []); }
  catch (error) { state.leads = []; if (state.view === 'crm') toast(humanError(error), true); }
  if ($('#leadCount')) $('#leadCount').textContent = String(state.leads.length);
  if ($('#crmBody')) $('#crmBody').innerHTML = state.leads.length ? state.leads.map(l => `<tr><td><b>${esc(clampText(l.name || 'Prospect', 62))}</b><br><span>${esc(clampText(l.url || '', 52))}</span></td><td>${esc(clampText(l.niche || '—', 42))}</td><td><span class="scorePill ${Number(l.score || 0) >= 85 ? 'high' : ''}">${Number(l.score || 0)}/100</span></td><td>${esc(clampText(l.contact || '—', 34))}</td><td><span class="stagePill">${esc(l.stage || 'Novo')}</span></td></tr>`).join('') : '<tr><td colspan="5">Nenhum lead salvo ainda.</td></tr>';
  if ($('#previewCrm')) $('#previewCrm').innerHTML = state.leads.length ? state.leads.slice(0, 15).map(l => `<div class="miniItem"><b>${esc(clampText(l.name, 62))}</b><p>Score ${Number(l.score || 0)}/100 · ${esc(l.contact || 'sem contato extraído')}</p></div>`).join('') : '<div class="miniItem"><p>CRM vazio.</p></div>';
}
async function loadTasks() {
  try { const data = await api('tasks'); state.tasks = Array.isArray(data) ? data : (data.tasks || []); }
  catch (error) { state.tasks = []; if (state.view === 'tasks') toast(humanError(error), true); }
  const active = state.tasks.filter(t => ['queued', 'running', 'executing', 'processing'].includes(String(t.status).toLowerCase())).length;
  if ($('#taskCount')) $('#taskCount').textContent = String(active);
  if ($('#taskGrid')) $('#taskGrid').innerHTML = state.tasks.length ? state.tasks.slice(0, 30).map(t => `<article class="taskCard"><div class="taskCardTop"><h3>${esc(clampText(t.title || 'Tarefa', 74))}</h3><span class="taskStatus ${esc(String(t.status || '').toLowerCase())}">${esc(t.status || '—')}</span></div><p>${esc(clampText(t.result || t.error || t.priority || 'Aguardando resultado.', 220))}</p></article>`).join('') : '<article class="taskCard"><h3>Nenhuma tarefa</h3><p>A fila está vazia.</p></article>';
}
async function loadActivity() {
  try { const data = await api('activity'); state.activity = Array.isArray(data) ? data : (data.activity || []); } catch { state.activity = []; }
  const rows = state.activity.slice(0, 60);
  if ($('#activityTimeline')) $('#activityTimeline').innerHTML = rows.length ? rows.map(a => { const status = String(a.status || a.level || '').toLowerCase(); return `<div class="eventRow"><i class="eventDot ${status.includes('error') ? 'error' : status.includes('ok') || status.includes('success') ? 'ok' : ''}"></i><div><b>${esc(a.title || a.action || 'Evento')}</b><p>${esc(clampText(a.detail || a.message || a.description || '', 230))}</p></div><time>${esc(formatTime(a.created_at || a.timestamp))}</time></div>`; }).join('') : '<div class="eventRow"><i class="eventDot"></i><div><b>Sem eventos</b><p>O runtime ainda não registrou atividade.</p></div><time></time></div>';
  if ($('#previewLogs')) $('#previewLogs').innerHTML = rows.length ? rows.slice(0, 30).map(a => `<div class="logItem"><b>${esc(a.title || a.action || 'Evento')}</b><p>${esc(clampText(a.detail || a.message || '', 210))}</p></div>`).join('') : '<div class="logItem"><p>Sem logs recentes.</p></div>';
}
async function loadModels() {
  try { const data = await api('models'); state.models = Array.isArray(data) ? data : (data.models || []); }
  catch { state.models = fallbackModels; }
  if (!state.models.length) state.models = fallbackModels;
  const select = $('#modelSelect'); const current = select?.value || '007-team';
  if (select) {
    select.innerHTML = state.models.filter(m => m.available !== false).map(m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
    select.value = [...select.options].some(o => o.value === current) ? current : '007-team';
  }
  if ($('#modelGrid')) $('#modelGrid').innerHTML = state.models.map(m => `<article class="modelCard"><div class="modelCardTop"><div class="modelIcon">${esc((m.name || 'AI').slice(0, 2).toUpperCase())}</div><span class="modelState ${m.available ? 'on' : ''}">${m.available ? 'Local' : 'Indisponível'}</span></div><h3>${esc(m.name)}</h3><span class="modelProvider">${esc(m.role || m.provider || m.kind || '')}</span><p>${esc(m.note || '')}</p>${m.engine ? `<small class="engineLine">Engine: ${esc(clampText(m.engine, 48))}</small>` : ''}</article>`).join('');
  updateComposerHint();
}
async function refreshPreviewAll() { await Promise.allSettled([loadBrowser(), loadLeads(), loadActivity()]); renderExecution(); }

function currentPos(id) { const el = $(`[data-agent="${id}"]`); return { x: Number(el?.dataset.x ?? HOME[id].x), y: Number(el?.dataset.y ?? HOME[id].y) }; }
function setAgentPos(id, pos) {
  const el = $(`[data-agent="${id}"]`); if (!el || !pos) return;
  el.style.left = `${pos.x}%`; el.style.top = `${pos.y}%`; el.dataset.x = String(pos.x); el.dataset.y = String(pos.y);
}
function routeFrames(start, dest) {
  const dx = Math.abs(dest.x - start.x); const dy = Math.abs(dest.y - start.y);
  if (dx + dy < 7) return [start, dest];
  const corridorY = 55;
  const frames = [start];
  if (Math.abs(start.y - corridorY) > 5) frames.push({ x: start.x, y: corridorY });
  if (Math.abs(dest.x - start.x) > 5) frames.push({ x: dest.x, y: corridorY });
  if (Math.abs(dest.y - corridorY) > 5) frames.push(dest); else if (frames.at(-1).x !== dest.x || frames.at(-1).y !== dest.y) frames.push(dest);
  return frames;
}
function walkAgent(id, dest, options = {}) {
  const el = $(`[data-agent="${id}"]`); if (!el || !dest) return Promise.resolve();
  if (el.dataset.walking === '1' && !options.force) return Promise.resolve();
  const start = currentPos(id); const frames = routeFrames(start, dest);
  const dist = frames.slice(1).reduce((n, p, i) => n + Math.abs(p.x - frames[i].x) + Math.abs(p.y - frames[i].y), 0);
  const duration = Math.max(750, Math.min(4300, 620 + dist * 25));
  el.dataset.walking = '1'; el.classList.add('walking'); el.classList.toggle('facing-left', dest.x < start.x); el.classList.toggle('facing-right', dest.x >= start.x);
  const animation = el.animate(frames.map((p, i) => ({ left: `${p.x}%`, top: `${p.y}%`, offset: frames.length === 1 ? 1 : i / (frames.length - 1) })), { duration, easing: 'linear', fill: 'forwards' });
  return new Promise(resolve => {
    const finish = () => { setAgentPos(id, dest); el.classList.remove('walking'); el.dataset.walking = '0'; try { animation.cancel(); } catch {} resolve(); };
    animation.onfinish = finish; animation.oncancel = () => { el.classList.remove('walking'); el.dataset.walking = '0'; resolve(); };
  });
}
function nearby(id, targetId) {
  const p = currentPos(targetId); const side = ['planner', 'builder'].includes(id) ? -1 : 1;
  return { x: Math.max(7, Math.min(86, p.x + side * 8)), y: Math.max(25, Math.min(78, p.y + 3)) };
}
function updateAgentStatus(id, status, thought) {
  if (!state.team[id]) state.team[id] = { id, ...AGENTS[id] };
  state.team[id].status = status || state.team[id].status || 'pronto'; if (thought) state.team[id].thought = thought; renderTeamNow();
}
function renderTeamNow() {
  const host = $('#teamNow'); if (!host) return;
  host.innerHTML = Object.keys(AGENTS).map(id => { const x = state.team[id] || { ...AGENTS[id], status: 'pronto', thought: '' }; const busy = /trabal|pesquis|constru|revis|coorden|erro/i.test(x.status || ''); return `<button class="teamNowRow ${busy ? 'isBusy' : ''}" data-focus-agent="${id}"><span class="teamAvatar ${id}">${esc(x.name.slice(0, 1))}</span><span class="teamNowText"><b>${esc(x.name)}</b><small>${esc(clampText(x.thought || x.role || '', 74))}</small></span><em>${esc(x.status || 'pronto')}</em></button>`; }).join('');
  $$('[data-focus-agent]').forEach(btn => btn.onclick = () => focusAgent(btn.dataset.focusAgent));
}
async function focusAgent(id) {
  const el = $(`[data-agent="${id}"]`); if (!el) return; el.classList.add('focused'); setTimeout(() => el.classList.remove('focused'), 1600);
  const x = state.team[id]; if (x?.thought) speakAgent(id, x.thought, false);
}
function setTeamPhase(phase) {
  const layout = PHASES[phase] || HOME; const active = ({ planning: 'planner', research: 'researcher', build: 'builder', review: 'reviewer' })[phase];
  Object.entries(layout).forEach(([id, pos]) => walkAgent(id, pos, { force: true }));
  Object.keys(AGENTS).forEach(id => {
    const isActive = state.busy && id === active; $(`[data-agent="${id}"]`)?.classList.toggle('busy', isActive);
    if (state.busy) updateAgentStatus(id, isActive ? 'trabalhando' : 'acompanhando', isActive ? `Executando a etapa de ${AGENTS[id].role.toLowerCase()}.` : 'Acompanhando o trabalho da equipe em tempo real.');
    else updateAgentStatus(id, 'pronto', state.team[id]?.thought || 'Aguardando uma tarefa real.');
  });
  const labels = { planning: 'Atlas coordenando a equipe', research: 'Vega pesquisando com suporte', build: 'Nova construindo com revisão', review: 'Sentinel validando a entrega', done: '4 agentes locais prontos' };
  if ($('#officeState')) $('#officeState').textContent = labels[phase] || 'Equipe pronta';
}
function speakAgent(id, text, feed = true) {
  const el = $(`[data-agent="${id}"]`); if (!el) return; const bubble = $('.agentBubble', el); if (bubble) bubble.textContent = text;
  el.classList.add('speaking'); clearTimeout(el._speakTimer); el._speakTimer = setTimeout(() => el.classList.remove('speaking'), 4300);
  if (feed) addOfficeFeed(id, text);
}
function addOfficeFeed(id, text, to = '') {
  const host = $('#officeFeed'); if (!host) return; const name = id === 'user' ? 'Você' : (AGENTS[id]?.name || id); const target = to && AGENTS[to] ? `<span class="toName">→ ${esc(AGENTS[to].name)}</span>` : '';
  host.insertAdjacentHTML('beforeend', `<div class="officeMsg ${id === 'user' ? 'userMsg' : ''}"><div><b>${esc(name)}</b>${target}</div><p>${esc(text)}</p></div>`);
  while (host.children.length > 70) host.firstElementChild?.remove(); host.scrollTop = host.scrollHeight;
}
function refreshOfficeClock() { if ($('#wallClock')) $('#wallClock').textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); }

async function loadTeam() {
  try {
    const data = await api('team'); const rows = Array.isArray(data.members) ? data.members : [];
    rows.forEach(row => { if (AGENTS[row.id]) state.team[row.id] = { ...state.team[row.id], ...AGENTS[row.id], ...row, name: row.name || AGENTS[row.id].name }; }); renderTeamNow();
  } catch {}
}
async function maybePulse(force = false) {
  if (!state.autonomy || state.busy || state.view !== 'office') return;
  try {
    const data = await api('teamPulse', 'GET', undefined, { session_id: state.sessionId }); const slot = Math.floor(Number(data.at || Date.now() / 1000) / 18);
    if (!force && state.lastPulseSlot === slot) return; state.lastPulseSlot = slot;
    (data.members || []).forEach(row => { if (AGENTS[row.id]) state.team[row.id] = { ...state.team[row.id], ...row, name: AGENTS[row.id].name }; }); renderTeamNow();
    const conversation = Array.isArray(data.conversation) ? data.conversation : [];
    if (!conversation.length) return;
    const first = conversation[0]; if (!AGENTS[first.id] || !AGENTS[first.to]) return;
    await walkAgent(first.id, nearby(first.id, first.to)); speakAgent(first.id, first.text, true); addOfficeFeed(first.id, first.text, first.to);
    if (conversation[1]) setTimeout(() => { speakAgent(conversation[1].id, conversation[1].text, false); addOfficeFeed(conversation[1].id, conversation[1].text, conversation[1].to); }, 1500);
    setTimeout(() => { if (!state.busy && !state.meeting) walkAgent(first.id, HOME[first.id]); }, 6200);
  } catch {}
}
async function runTeamMeeting() {
  if (state.busy) return; state.meeting = !state.meeting; const btn = $('#teamMeetBtn'); if (btn) btn.classList.toggle('active', state.meeting);
  if (!state.meeting) { Object.entries(HOME).forEach(([id, pos]) => walkAgent(id, pos, { force: true })); if (btn) btn.textContent = 'Reunir equipe'; return; }
  if (btn) btn.textContent = 'Voltar às mesas';
  await Promise.all(Object.entries(MEETING).map(([id, pos]) => walkAgent(id, pos, { force: true })));
  addOfficeFeed('planner', 'Reunião rápida iniciada. Cada agente vai reportar o que está fazendo.');
  Object.keys(AGENTS).forEach((id, i) => setTimeout(() => speakAgent(id, state.team[id]?.thought || 'Estou pronto para a próxima etapa.', true), 650 * (i + 1)));
}
function toggleAutonomy() {
  state.autonomy = !state.autonomy; localStorage.setItem('007_office_autonomy', state.autonomy ? '1' : '0'); updateAutonomyButton(); if (state.autonomy) maybePulse(true);
}
function updateAutonomyButton() { const btn = $('#autonomyToggle'); if (!btn) return; btn.classList.toggle('active', state.autonomy); btn.innerHTML = `<i></i>Autônomo ${state.autonomy ? 'ON' : 'OFF'}`; }

async function officeSend() {
  const input = $('#officeInput'); const text = input?.value.trim(); if (!text || state.busy) return; input.value = ''; addOfficeFeed('user', text);
  const target = $('#officeTarget')?.value || '007-team';
  if (target !== '007-team' && MODEL_TO_AGENT[target]) { await walkAgent(MODEL_TO_AGENT[target], MEETING[MODEL_TO_AGENT[target]] || HOME[MODEL_TO_AGENT[target]]); speakAgent(MODEL_TO_AGENT[target], 'Recebi. Vou responder diretamente.', true); }
  const result = await sendChat(text, { modelOverride: target, teamMode: target === '007-team' });
  if (!result) return;
  const rows = normalizeTeamMessages(result); if (!rows.length && result.reply) addOfficeFeed(MODEL_TO_AGENT[target] || 'planner', clampText(result.reply, 300));
}

function bindPromptButtons() { $$('[data-prompt]').forEach(btn => btn.onclick = () => sendChat(btn.dataset.prompt)); }
function bindUI() {
  $$('[data-view]').forEach(el => el.addEventListener('click', () => setView(el.dataset.view)));
  $('#menuBtn').onclick = openSidebar; $('#sideClose').onclick = closeSidebar; $('#scrim').onclick = closeSidebar; $('#newChatBtn').onclick = newChat;
  $('#previewBtn').onclick = () => openPreview('browser'); $('#officePreviewBtn').onclick = () => openPreview('browser'); $('#previewClose').onclick = closePreview; $('#drawerScrim').onclick = closePreview; $('#previewRefresh').onclick = refreshPreviewAll;
  $$('[data-preview-tab]').forEach(btn => btn.onclick = () => setPreviewTab(btn.dataset.previewTab));
  $('#sendBtn').onclick = () => sendChat(); $('#chatInput').addEventListener('input', resizeComposer); $('#chatInput').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } });
  bindPromptButtons(); $('#officeShortcut').onclick = () => setView('office'); $('#officeSend').onclick = officeSend; $('#officeInput').addEventListener('keydown', e => { if (e.key === 'Enter') officeSend(); });
  $('#refreshCrm').onclick = loadLeads; $('#refreshTasks').onclick = loadTasks; $('#refreshActivity').onclick = loadActivity; $('#modelSelect').onchange = updateComposerHint; $('#effortSelect').onchange = updateComposerHint;
  $('#autonomyToggle').onclick = toggleAutonomy; $('#teamMeetBtn').onclick = runTeamMeeting;
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { closePreview(); closeSidebar(); } });
}

function requestedInitialView() {
  const p = new URLSearchParams(location.search); const direct = p.get('view'); if (direct) return direct;
  const legacy = p.get('page'); if (legacy && ['overview', 'agent', 'leads', 'browser'].includes(legacy)) return 'office';
  return 'chat';
}
function applyDeepLinkExtras() {
  const p = new URLSearchParams(location.search); if (p.get('preview') === '1') setTimeout(() => openPreview('browser'), 250);
  const focus = p.get('focus'); if (focus && AGENTS[focus]) setTimeout(() => focusAgent(focus), 500);
}

async function init() {
  bindUI(); refreshOfficeClock(); updateAutonomyButton(); Object.entries(HOME).forEach(([id, pos]) => setAgentPos(id, pos)); renderTeamNow(); updateComposerHint();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  await Promise.allSettled([loadHealth(), loadModels(), loadHistory(), loadSessions(), loadLeads(), loadTasks(), loadActivity(), loadBrowser(), loadTeam()]);
  setView(requestedInitialView(), false); applyDeepLinkExtras();
  state.refreshTimer = setInterval(() => { loadHealth(); if (!state.busy) Promise.allSettled([loadTasks(), loadActivity(), loadTeam()]); if (state.previewOpen && !state.busy) loadBrowser(); }, 25000);
  state.pulseTimer = setInterval(() => maybePulse(false), 20000);
  setInterval(refreshOfficeClock, 15000);
}

init();
