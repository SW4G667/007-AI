const $ = (q, root = document) => root.querySelector(q);
const $$ = (q, root = document) => [...root.querySelectorAll(q)];

const state = {
  view: 'chat',
  sessionId: localStorage.getItem('007_session_v3') || 'default',
  messages: [],
  sessions: [],
  models: [],
  leads: [],
  tasks: [],
  activity: [],
  browser: null,
  health: null,
  busy: false,
  previewOpen: false,
  previewTab: 'browser',
  browserTimer: null,
  refreshTimer: null,
  lastExecution: null,
  lastActions: [],
  startedAt: 0,
};

const fallbackModels = [
  { id: '007-team', name: '007 Team', provider: '007', available: true, kind: 'orchestrator', note: 'Orquestrador com ferramentas reais e equipe interna.' },
  { id: 'qwen-local', name: 'Qwen Local', provider: 'Hugging Face', available: true, kind: 'local', note: 'Modelo local do runtime.' },
  { id: 'openai', name: 'ChatGPT / OpenAI', provider: 'OpenAI', available: false, kind: 'connector', note: 'Requer integração/API.' },
  { id: 'claude', name: 'Claude', provider: 'Anthropic', available: false, kind: 'connector', note: 'Requer integração/API.' },
  { id: 'kimi', name: 'Kimi', provider: 'Moonshot', available: false, kind: 'connector', note: 'Requer integração/API.' },
  { id: 'gemini', name: 'Gemini', provider: 'Google', available: false, kind: 'connector', note: 'Requer integração/API.' },
];

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function clampText(value, n = 150) {
  const s = String(value ?? '');
  return s.length > n ? `${s.slice(0, n)}…` : s;
}
function formatTime(value) {
  if (!value) return '';
  const n = Number(value);
  const d = Number.isFinite(n) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
function humanError(value) {
  if (value == null) return 'Falha desconhecida';
  if (value instanceof Error) return humanError(value.message);
  if (typeof value === 'string') return value.trim() || 'Falha desconhecida';
  if (Array.isArray(value)) return value.map(humanError).filter(Boolean).join('; ').slice(0, 900);
  if (typeof value === 'object') {
    for (const key of ['msg', 'message', 'detail', 'error']) {
      if (value[key] != null) return humanError(value[key]);
    }
    try { return JSON.stringify(value).slice(0, 900); } catch { return 'Falha desconhecida'; }
  }
  return String(value);
}
function toast(message, error = false) {
  const el = $('#toast');
  el.textContent = humanError(message);
  el.className = `toast show${error ? ' error' : ''}`;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { el.className = 'toast'; }, 3200);
}

async function api(op, method = 'GET', body, params = {}) {
  const qs = new URLSearchParams({ op, ...params });
  const opts = { method, headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(`/api/agent?${qs}`, opts);
  } catch (error) {
    throw new Error(`Não foi possível alcançar o runtime: ${humanError(error)}`);
  }
  const raw = await response.text();
  let data = {};
  if (raw) {
    try { data = JSON.parse(raw); }
    catch { data = { error: raw }; }
  }
  if (!response.ok) {
    throw new Error(humanError(data?.detail ?? data?.error ?? data ?? `HTTP ${response.status}`));
  }
  return data;
}

function setRuntime(online, label = '') {
  $('#sideDot').classList.toggle('online', online);
  $('#sideDot').classList.toggle('offline', !online);
  $('#topDot').classList.toggle('online', online);
  $('#topDot').classList.toggle('offline', !online);
  $('#sideRuntime').textContent = online ? (label || 'Runtime online') : 'Runtime offline';
  $('#topStatusText').textContent = online ? 'Online' : 'Offline';
}

function setView(name) {
  state.view = name;
  $$('.view').forEach(v => v.classList.toggle('active', v.dataset.viewName === name));
  $$('.navItem').forEach(v => v.classList.toggle('active', v.dataset.view === name));
  closeSidebar();
  if (name === 'office') refreshOfficeClock();
  if (name === 'crm') loadLeads();
  if (name === 'tasks') loadTasks();
  if (name === 'models') loadModels();
  if (name === 'activity') loadActivity();
}

function openSidebar() {
  $('#sidebar').classList.add('open');
  $('#scrim').classList.add('open');
}
function closeSidebar() {
  $('#sidebar').classList.remove('open');
  $('#scrim').classList.remove('open');
}

function openPreview(tab = 'browser') {
  state.previewOpen = true;
  $('#previewDrawer').classList.add('open');
  $('#drawerScrim').classList.add('open');
  setPreviewTab(tab);
  refreshPreviewAll();
}
function closePreview() {
  state.previewOpen = false;
  $('#previewDrawer').classList.remove('open');
  $('#drawerScrim').classList.remove('open');
}
function setPreviewTab(tab) {
  state.previewTab = tab;
  $$('[data-preview-tab]').forEach(b => b.classList.toggle('active', b.dataset.previewTab === tab));
  $$('[data-preview-panel]').forEach(p => p.classList.toggle('active', p.dataset.previewPanel === tab));
}

function normalizeScreenshot(value) {
  if (!value) return '';
  const s = String(value);
  if (s.startsWith('data:image/')) return s;
  return `data:image/png;base64,${s}`;
}
function renderBrowser(snapshot = state.browser) {
  if (!snapshot) return;
  state.browser = snapshot;
  const url = String(snapshot.url || '');
  const title = String(snapshot.title || 'Navegador');
  const screenshot = normalizeScreenshot(snapshot.screenshot);
  $('#browserUrl').textContent = url || 'Aguardando navegador…';
  $('#browserTitle').textContent = title || 'Navegador';
  $('#browserStateText').textContent = state.busy ? 'Agente navegando agora' : (url ? 'Último estado capturado' : 'Pronto');
  $('#browserOpen').href = /^https?:\/\//i.test(url) ? url : '#';
  $('#browserOpen').style.pointerEvents = /^https?:\/\//i.test(url) ? 'auto' : 'none';
  if (screenshot) {
    $('#browserViewport').innerHTML = `<img src="${esc(screenshot)}" alt="Preview atual do navegador" />`;
  } else if (!url) {
    $('#browserViewport').innerHTML = '<div class="browserEmpty"><div class="miniSpinner"></div><p>O preview aparecerá aqui quando o agente navegar.</p></div>';
  }
}
async function loadBrowser() {
  try {
    const b = await api('browserState');
    renderBrowser(b);
    return b;
  } catch (error) {
    if (state.previewOpen) $('#browserStateText').textContent = humanError(error);
    return null;
  }
}
function startBrowserPolling() {
  stopBrowserPolling();
  loadBrowser();
  state.browserTimer = setInterval(loadBrowser, 900);
}
function stopBrowserPolling() {
  if (state.browserTimer) clearInterval(state.browserTimer);
  state.browserTimer = null;
}

function renderMessage(message) {
  const role = message.role === 'user' ? 'user' : 'assistant';
  if (role === 'user') {
    return `<article class="messageRow user"><div class="messageBody">${esc(message.content)}</div></article>`;
  }
  const err = message.error ? `<div class="errorNote">${esc(humanError(message.error))}</div>` : '';
  return `<article class="messageRow assistant"><div class="avatarMini">7</div><div><div class="messageBody">${esc(message.content)}</div>${err}<div class="messageMeta">007 AI${message.created_at ? ` · ${esc(formatTime(message.created_at))}` : ''}</div></div></article>`;
}
function renderChat(scroll = false) {
  const host = $('#chatMessages');
  if (!state.messages.length) {
    $('#welcomeState')?.classList.remove('hidden');
    host.innerHTML = $('#welcomeState')?.outerHTML || '';
  } else {
    host.innerHTML = state.messages.map(renderMessage).join('');
  }
  if (state.busy) {
    host.insertAdjacentHTML('beforeend', '<article class="messageRow assistant" id="typingRow"><div class="avatarMini">7</div><div><div class="typingLine"><i></i><i></i><i></i></div><div class="messageMeta">Executando com ferramentas…</div></div></article>');
  }
  if (scroll) requestAnimationFrame(() => host.scrollTo({ top: host.scrollHeight, behavior: 'smooth' }));
}
function appendMessage(role, content, extra = {}) {
  state.messages.push({ role, content: String(content || ''), created_at: Date.now() / 1000, ...extra });
  renderChat(true);
}

async function loadHistory() {
  try {
    const data = await api('chatHistory', 'GET', undefined, { session_id: state.sessionId });
    state.messages = Array.isArray(data) ? data : (data.messages || []);
  } catch (error) {
    state.messages = [];
    toast(`Histórico indisponível: ${humanError(error)}`, true);
  }
  renderChat(false);
}
async function loadSessions() {
  try {
    const data = await api('chatSessions');
    state.sessions = Array.isArray(data) ? data : (data.sessions || []);
  } catch {
    state.sessions = [];
  }
  const host = $('#sessionList');
  if (!state.sessions.length) {
    host.innerHTML = '<button class="sessionItem active">Conversa atual</button>';
    return;
  }
  host.innerHTML = state.sessions.slice(0, 16).map(s => `<button class="sessionItem ${s.id === state.sessionId ? 'active' : ''}" data-session="${esc(s.id)}">${esc(clampText(s.title || 'Nova conversa', 34))}</button>`).join('');
  $$('[data-session]').forEach(btn => btn.onclick = async () => {
    state.sessionId = btn.dataset.session;
    localStorage.setItem('007_session_v3', state.sessionId);
    await loadHistory();
    await loadSessions();
    setView('chat');
  });
}
function newChat() {
  state.sessionId = (crypto.randomUUID ? crypto.randomUUID() : `chat-${Date.now()}`);
  localStorage.setItem('007_session_v3', state.sessionId);
  state.messages = [];
  state.lastExecution = null;
  state.lastActions = [];
  renderChat();
  loadSessions();
  setView('chat');
  $('#chatInput').focus();
}

function modelName() {
  return $('#modelSelect').selectedOptions[0]?.textContent || '007 Team';
}
function effortName() {
  return $('#effortSelect').selectedOptions[0]?.textContent || 'Equilibrado';
}
function updateComposerHint() {
  $('#composerHint').textContent = `${modelName()} · ${effortName()}`;
}

function actionsToSteps(actions = []) {
  const now = Date.now() / 1000;
  const list = [];
  for (const action of actions || []) {
    const type = String(action?.type || 'step');
    if (type === 'browser') list.push({ title: 'Navegador', detail: action.title || action.url || 'Página atualizada', time: now });
    else if (type === 'lead_discovery') list.push({ title: 'CRM atualizado', detail: `${Number(action.count || 0)} lead(s) qualificados`, time: now });
    else if (type === 'project_builder') list.push({ title: 'Construtor', detail: action.name || 'Projeto preparado', time: now });
    else list.push({ title: type.replaceAll('_', ' '), detail: action.detail || action.status || 'Concluído', time: now });
  }
  return list;
}
function renderExecution() {
  const x = state.lastExecution || {};
  const status = state.busy ? 'Executando' : (x.recoverable ? 'Interrompido' : (x.orchestrator ? 'Concluído' : 'Pronto'));
  const elapsed = x.elapsed_ms ? `${(Number(x.elapsed_ms) / 1000).toFixed(1)}s` : (state.busy && state.startedAt ? `${((Date.now() - state.startedAt) / 1000).toFixed(0)}s` : '—');
  const leads = Number(x.leads_saved || 0);
  $('#executionSummary').innerHTML = `<div><span>Estado</span><b>${esc(status)}</b></div><div><span>Tempo</span><b>${esc(elapsed)}</b></div><div><span>Leads</span><b>${leads}</b></div>`;
  const steps = actionsToSteps(state.lastActions);
  if (state.busy) steps.unshift({ title: 'Entendendo solicitação', detail: `${modelName()} · esforço ${effortName().toLowerCase()}`, time: Date.now() / 1000 });
  $('#executionSteps').innerHTML = steps.length ? steps.map((s, i) => `<div class="stepRow"><div class="stepIcon">${i + 1}</div><div><b>${esc(s.title)}</b><p>${esc(clampText(s.detail, 180))}</p></div><time>${esc(formatTime(s.time))}</time></div>`).join('') : '<div class="miniItem"><p>Nenhuma execução nesta conversa ainda.</p></div>';
}

function setBusy(on, phase = 'planning') {
  state.busy = on;
  $('#sendBtn').disabled = on;
  $('#previewPulse').classList.toggle('live', on);
  if (on) state.startedAt = Date.now();
  renderChat(on);
  renderExecution();
  setTeamPhase(on ? phase : 'done');
}

async function sendChat(messageOverride) {
  if (state.busy) return;
  const input = $('#chatInput');
  const message = String(messageOverride ?? input.value).trim();
  if (!message) return;
  if (messageOverride == null) input.value = '';
  resizeComposer();
  appendMessage('user', message);
  state.lastActions = [];
  state.lastExecution = null;
  setBusy(true, /google|pesquis|procur|busc|encontr/i.test(message) ? 'research' : /site|código|codigo|projeto|bot/i.test(message) ? 'build' : 'planning');
  startBrowserPolling();
  speakAgent('planner', 'Vou dividir a tarefa.');

  try {
    const result = await api('chat', 'POST', {
      message,
      session_id: state.sessionId,
      effort: $('#effortSelect').value,
      model: $('#modelSelect').value,
      team_mode: $('#modelSelect').value === '007-team',
    });
    state.lastActions = Array.isArray(result.actions) ? result.actions : [];
    state.lastExecution = result.execution || {};
    appendMessage('assistant', result.reply || 'A execução terminou sem uma resposta textual.', result.ok === false ? { error: result.error || 'A execução não foi concluída.' } : {});
    if (result.ok === false) toast(result.error || 'A execução foi interrompida.', true);
    if (state.lastActions.some(x => x.type === 'lead_discovery')) {
      await loadLeads();
      speakAgent('researcher', 'Prospects enviados ao CRM.');
    }
    if (state.lastActions.some(x => x.type === 'browser')) speakAgent('researcher', 'Preview atualizado.');
    await loadActivity();
    await loadSessions();
  } catch (error) {
    const msg = humanError(error);
    appendMessage('assistant', 'A execução não pôde ser concluída.', { error: msg });
    state.lastExecution = { recoverable: true, elapsed_ms: Date.now() - state.startedAt };
    toast(msg, true);
    speakAgent('reviewer', 'Falha detectada. Estado preservado.');
  } finally {
    await loadBrowser();
    stopBrowserPolling();
    setBusy(false);
    renderExecution();
  }
}

function resizeComposer() {
  const input = $('#chatInput');
  input.style.height = '31px';
  input.style.height = `${Math.min(input.scrollHeight, 170)}px`;
}

async function loadHealth() {
  try {
    state.health = await api('health');
    setRuntime(true, `Core ${state.health.version || ''}`.trim());
  } catch (error) {
    state.health = null;
    setRuntime(false);
    toast(humanError(error), true);
  }
}

async function loadLeads() {
  try {
    const data = await api('leads');
    state.leads = Array.isArray(data) ? data : (data.leads || []);
  } catch (error) {
    state.leads = [];
    if (state.view === 'crm') toast(humanError(error), true);
  }
  $('#leadCount').textContent = String(state.leads.length);
  $('#crmBody').innerHTML = state.leads.length ? state.leads.map(l => `<tr><td><b>${esc(clampText(l.name || 'Prospect', 62))}</b><br><span>${esc(clampText(l.url || '', 52))}</span></td><td>${esc(clampText(l.niche || '—', 42))}</td><td><span class="scorePill ${Number(l.score || 0) >= 85 ? 'high' : ''}">${Number(l.score || 0)}/100</span></td><td>${esc(clampText(l.contact || '—', 34))}</td><td><span class="stagePill">${esc(l.stage || 'Novo')}</span></td></tr>`).join('') : '<tr><td colspan="5">Nenhum lead salvo ainda.</td></tr>';
  $('#previewCrm').innerHTML = state.leads.length ? state.leads.slice(0, 15).map(l => `<div class="miniItem"><b>${esc(clampText(l.name, 62))}</b><p>Score ${Number(l.score || 0)}/100 · ${esc(l.contact || 'sem contato extraído')}</p></div>`).join('') : '<div class="miniItem"><p>CRM vazio.</p></div>';
}

async function loadTasks() {
  try {
    const data = await api('tasks');
    state.tasks = Array.isArray(data) ? data : (data.tasks || []);
  } catch (error) {
    state.tasks = [];
    if (state.view === 'tasks') toast(humanError(error), true);
  }
  const active = state.tasks.filter(t => ['queued', 'running', 'executing'].includes(String(t.status).toLowerCase())).length;
  $('#taskCount').textContent = String(active);
  $('#taskGrid').innerHTML = state.tasks.length ? state.tasks.slice(0, 30).map(t => `<article class="taskCard"><div class="taskCardTop"><h3>${esc(clampText(t.title || 'Tarefa', 74))}</h3><span class="taskStatus ${esc(String(t.status || '').toLowerCase())}">${esc(t.status || '—')}</span></div><p>${esc(clampText(t.result || t.error || t.priority || 'Aguardando resultado.', 220))}</p></article>`).join('') : '<article class="taskCard"><h3>Nenhuma tarefa</h3><p>A fila está vazia.</p></article>';
}

async function loadActivity() {
  try {
    const data = await api('activity');
    state.activity = Array.isArray(data) ? data : (data.activity || []);
  } catch {
    state.activity = [];
  }
  const rows = state.activity.slice(0, 60);
  $('#activityTimeline').innerHTML = rows.length ? rows.map(a => {
    const status = String(a.status || a.level || '').toLowerCase();
    return `<div class="eventRow"><i class="eventDot ${status.includes('error') ? 'error' : status.includes('ok') || status.includes('success') ? 'ok' : ''}"></i><div><b>${esc(a.title || a.action || 'Evento')}</b><p>${esc(clampText(a.detail || a.message || a.description || '', 230))}</p></div><time>${esc(formatTime(a.created_at || a.timestamp))}</time></div>`;
  }).join('') : '<div class="eventRow"><i class="eventDot"></i><div><b>Sem eventos</b><p>O runtime ainda não registrou atividade.</p></div><time></time></div>';
  $('#previewLogs').innerHTML = rows.length ? rows.slice(0, 30).map(a => `<div class="logItem"><b>${esc(a.title || a.action || 'Evento')}</b><p>${esc(clampText(a.detail || a.message || '', 210))}</p></div>`).join('') : '<div class="logItem"><p>Sem logs recentes.</p></div>';
}

async function loadModels() {
  try {
    const data = await api('models');
    state.models = Array.isArray(data) ? data : (data.models || []);
  } catch {
    state.models = fallbackModels;
  }
  if (!state.models.length) state.models = fallbackModels;
  const select = $('#modelSelect');
  const current = select.value || '007-team';
  select.innerHTML = state.models.map(m => `<option value="${esc(m.id)}" ${m.available ? '' : 'disabled'}>${esc(m.name)}${m.available ? '' : ' · conectar'}</option>`).join('');
  if ([...select.options].some(o => o.value === current && !o.disabled)) select.value = current;
  else select.value = '007-team';
  $('#modelGrid').innerHTML = state.models.map(m => `<article class="modelCard"><div class="modelCardTop"><div class="modelIcon">${esc((m.name || 'AI').slice(0, 2).toUpperCase())}</div><span class="modelState ${m.available ? 'on' : ''}">${m.available ? 'Disponível' : 'Não conectado'}</span></div><h3>${esc(m.name)}</h3><span class="modelProvider">${esc(m.provider || m.kind || '')}</span><p>${esc(m.note || '')}</p></article>`).join('');
  updateComposerHint();
}

async function refreshPreviewAll() {
  await Promise.allSettled([loadBrowser(), loadLeads(), loadActivity()]);
  renderExecution();
}

const officeHome = {
  planner: { left: '16%', top: '35%' },
  researcher: { left: '77%', top: '35%' },
  builder: { left: '18%', top: '72%' },
  reviewer: { left: '77%', top: '72%' },
};
const officeStations = {
  planning: {
    planner: { left: '18%', top: '35%' }, researcher: { left: '45%', top: '52%' }, builder: { left: '52%', top: '57%' }, reviewer: { left: '60%', top: '52%' },
  },
  research: {
    planner: { left: '55%', top: '37%' }, researcher: { left: '78%', top: '35%' }, builder: officeHome.builder, reviewer: { left: '66%', top: '45%' },
  },
  build: {
    planner: { left: '35%', top: '62%' }, researcher: officeHome.researcher, builder: { left: '20%', top: '72%' }, reviewer: { left: '43%', top: '65%' },
  },
  review: {
    planner: { left: '56%', top: '64%' }, researcher: officeHome.researcher, builder: { left: '58%', top: '72%' }, reviewer: { left: '78%', top: '72%' },
  },
  done: officeHome,
};
function moveAgent(id, pos) {
  const el = $(`[data-agent="${id}"]`);
  if (!el || !pos) return;
  el.style.left = pos.left;
  el.style.top = pos.top;
}
function setTeamPhase(phase) {
  const layout = officeStations[phase] || officeHome;
  Object.entries(layout).forEach(([id, pos]) => moveAgent(id, pos));
  $$('[data-agent]').forEach(a => a.classList.toggle('busy', state.busy));
  const labels = { planning: 'Core planejando com a equipe', research: 'Scout pesquisando com revisão', build: 'Forge construindo com suporte', review: 'Audit revisando a entrega', done: '4 agentes prontos' };
  $('#officeState').textContent = labels[phase] || 'Equipe pronta';
}
function speakAgent(id, text) {
  const el = $(`[data-agent="${id}"]`);
  if (!el) return;
  const bubble = $('.agentBubble', el);
  bubble.textContent = text;
  el.classList.add('speaking');
  clearTimeout(el._speakTimer);
  el._speakTimer = setTimeout(() => el.classList.remove('speaking'), 3800);
  addOfficeFeed(id, text);
}
function agentDisplay(id) {
  return ({ planner: 'Core', researcher: 'Scout', builder: 'Forge', reviewer: 'Audit', user: 'Você' })[id] || id;
}
function addOfficeFeed(id, text) {
  const host = $('#officeFeed');
  host.insertAdjacentHTML('beforeend', `<div class="officeMsg"><b>${esc(agentDisplay(id))}</b><p>${esc(text)}</p></div>`);
  host.scrollTop = host.scrollHeight;
}
function refreshOfficeClock() {
  $('#wallClock').textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
setInterval(refreshOfficeClock, 15000);
setInterval(() => {
  if (state.busy || state.view !== 'office') return;
  const pairs = [
    ['planner', 'researcher', 'Conferindo a próxima pesquisa.'],
    ['reviewer', 'builder', 'Posso revisar sua entrega.'],
    ['researcher', 'planner', 'Tenho contexto novo para você.'],
    ['builder', 'reviewer', 'Validamos juntos esta etapa.'],
  ];
  const [a, b, text] = pairs[Math.floor(Math.random() * pairs.length)];
  const target = officeHome[b];
  moveAgent(a, { left: `calc(${target.left} - 6%)`, top: target.top });
  speakAgent(a, text);
  setTimeout(() => moveAgent(a, officeHome[a]), 5200);
}, 11000);

async function officeSend() {
  const input = $('#officeInput');
  const text = input.value.trim();
  if (!text || state.busy) return;
  input.value = '';
  addOfficeFeed('user', text);
  speakAgent('planner', 'Recebi. Vou coordenar.');
  await sendChat(text);
  const last = state.messages[state.messages.length - 1];
  if (last?.role === 'assistant') addOfficeFeed('planner', clampText(last.content, 260));
}

function bindUI() {
  $$('[data-view]').forEach(el => el.addEventListener('click', () => setView(el.dataset.view)));
  $('#menuBtn').onclick = openSidebar;
  $('#sideClose').onclick = closeSidebar;
  $('#scrim').onclick = closeSidebar;
  $('#newChatBtn').onclick = newChat;
  $('#previewBtn').onclick = () => openPreview('browser');
  $('#officePreviewBtn').onclick = () => openPreview('browser');
  $('#previewClose').onclick = closePreview;
  $('#drawerScrim').onclick = closePreview;
  $('#previewRefresh').onclick = refreshPreviewAll;
  $$('[data-preview-tab]').forEach(btn => btn.onclick = () => setPreviewTab(btn.dataset.previewTab));
  $('#sendBtn').onclick = () => sendChat();
  $('#chatInput').addEventListener('input', resizeComposer);
  $('#chatInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); }
  });
  $$('[data-prompt]').forEach(btn => btn.onclick = () => sendChat(btn.dataset.prompt));
  $('#officeShortcut').onclick = () => setView('office');
  $('#officeSend').onclick = officeSend;
  $('#officeInput').addEventListener('keydown', e => { if (e.key === 'Enter') officeSend(); });
  $('#refreshCrm').onclick = loadLeads;
  $('#refreshTasks').onclick = loadTasks;
  $('#refreshActivity').onclick = loadActivity;
  $('#modelSelect').onchange = updateComposerHint;
  $('#effortSelect').onchange = updateComposerHint;
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { closePreview(); closeSidebar(); } });
}

async function init() {
  bindUI();
  refreshOfficeClock();
  setTeamPhase('done');
  updateComposerHint();
  await Promise.allSettled([loadHealth(), loadModels(), loadHistory(), loadSessions(), loadLeads(), loadTasks(), loadActivity(), loadBrowser()]);
  state.refreshTimer = setInterval(() => {
    loadHealth();
    if (!state.busy) Promise.allSettled([loadTasks(), loadActivity()]);
    if (state.previewOpen && !state.busy) loadBrowser();
  }, 25000);
}

init();
