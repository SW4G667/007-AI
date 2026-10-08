const $ = (q) => document.querySelector(q);
const $$ = (q) => [...document.querySelectorAll(q)];

const state = {
  health: null,
  metrics: {},
  tasks: [],
  leads: [],
  approvals: [],
  memory: [],
  configs: {},
  schedules: [],
  analytics: {},
  activity: [],
  integrations: {},
  browser: { url: '', title: '', text: '', links: [], can_back: false, can_forward: false },
  draftLead: null,
  editLead: null,
  busy: 0,
  chat: [],
  installPrompt: null,
};

const PAGE_TITLES = {
  overview: 'Visão geral', agent: 'Agente', tasks: 'Tarefas', leads: 'Leads', sales: 'Vendas',
  messages: 'Mensagens', email: 'E-mail', browser: 'Navegador', crm: 'CRM', services: 'Produtos & Serviços',
  integrations: 'Integrações', channels: 'Bots & Canais', automations: 'Automações', workflows: 'Workflows',
  schedules: 'Agendas', memory: 'Memória', prompts: 'Prompts', models: 'Modelos', approvals: 'Aprovações',
  analytics: 'Analytics', logs: 'Logs', security: 'Segurança', appearance: 'Aparência', shortcuts: 'Atalhos', settings: 'Configurações'
};

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (v, n = 160) => { v = String(v ?? ''); return v.length > n ? v.slice(0, n) + '…' : v; };
const fmtTime = (v) => v ? new Date(Number(v) * 1000).toLocaleString('pt-BR') : '—';
const fmtDuration = (s) => { s = Number(s || 0); if (s < 60) return `${s}s`; if (s < 3600) return `${Math.floor(s / 60)}min`; if (s < 86400) return `${Math.floor(s / 3600)}h`; return `${Math.floor(s / 86400)}d`; };
const badge = (s) => `<span class="badge ${esc(String(s || '').toLowerCase().replace(/\s+/g, '-'))}">${esc(s || '—')}</span>`;

function toast(message, error = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = 'toast show' + (error ? ' error' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.className = 'toast'; }, 2800);
}

function setBusy(on) {
  state.busy += on ? 1 : -1;
  state.busy = Math.max(0, state.busy);
  $('#refreshBtn').disabled = state.busy > 0;
}

async function api(op, method = 'GET', body, params = {}, retry = true) {
  setBusy(true);
  try {
    const qs = new URLSearchParams({ op, ...params });
    const opts = { method, headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const response = await fetch(`/api/agent?${qs}`, opts);
    let data;
    try { data = await response.json(); } catch { data = { error: await response.text() }; }
    if (!response.ok) {
      if (retry && [502, 503, 504].includes(response.status)) {
        await new Promise((r) => setTimeout(r, 3000));
        return api(op, method, body, params, false);
      }
      throw new Error(data?.detail || data?.error || `HTTP ${response.status}`);
    }
    return data;
  } finally {
    setBusy(false);
  }
}

function openSidebar() { $('#sidebar').classList.add('open'); }
function closeSidebar() { $('#sidebar').classList.remove('open'); }
function gotoPage(id, push = true) {
  if (!PAGE_TITLES[id]) id = 'overview';
  $$('.page').forEach((el) => el.classList.toggle('active', el.id === `page-${id}`));
  $$('.navitem').forEach((el) => el.classList.toggle('active', el.dataset.page === id));
  $('#pageCrumb').textContent = PAGE_TITLES[id];
  closeSidebar();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (push) {
    const url = new URL(location.href);
    url.searchParams.set('page', id);
    history.replaceState(null, '', url);
  }
  if (id === 'agent') setTimeout(() => scrollChatBottom(false), 30);
}

$$('.navitem').forEach((b) => b.addEventListener('click', () => gotoPage(b.dataset.page)));
$$('[data-goto]').forEach((b) => b.addEventListener('click', () => gotoPage(b.dataset.goto)));
$('#menuBtn').addEventListener('click', openSidebar);
$('#sideClose').addEventListener('click', closeSidebar);
$('#scrim').addEventListener('click', closeSidebar);

function setRuntimeUI(online) {
  const dotClass = online ? 'statusdot online' : 'statusdot offline';
  $('#rtDot').className = dotClass;
  $('#topDot').className = dotClass;
  $('#rtState').textContent = online ? 'Online' : 'Offline';
  $('#topRuntime').textContent = online ? 'Runtime online' : 'Runtime offline';
  $('#rtBadge').className = 'chip ' + (online ? 'green' : 'red');
  $('#overviewState').className = 'chip ' + (online ? 'green' : 'red');
  $('#overviewState').textContent = online ? 'Runtime online' : 'Runtime offline';
  $('#kRuntime').textContent = online ? 'Online' : 'Offline';
  $('#kRuntime').className = online ? 'green' : 'red';
}

async function loadHealth() {
  try {
    const h = await api('health');
    state.health = h;
    setRuntimeUI(true);
    const model = String(h.model || '—').split('/').pop();
    $('#rtModel').textContent = model;
    $('#rtBrowser').textContent = h.browser_mode || '—';
    $('#overviewVersion').textContent = `v${h.version || '—'}`;
    $('#kUptime').textContent = `uptime ${fmtDuration(h.uptime_seconds)}`;
    $('#kModel').textContent = model.replace('Qwen2.5-', '').replace('-Instruct', '');
    $('#agentModel').textContent = model;
    $('#modelActive').textContent = model;
    $('#browserModeChip').textContent = h.browser_mode || '—';
    return true;
  } catch (e) {
    state.health = null;
    setRuntimeUI(false);
    toast(e.message, true);
    return false;
  }
}

async function loadMetrics() {
  state.metrics = await api('metrics');
  const m = state.metrics;
  $('#kTasks').textContent = m.tasks || 0;
  $('#kRunning').textContent = `${m.running || 0} executando`;
  $('#kQueued').textContent = m.queued || 0;
  $('#kLeads').textContent = m.leads || 0;
  $('#kQualified').textContent = m.qualified || 0;
  $('#kApprovals').textContent = m.approvals_pending || 0;
  $('#kSchedules').textContent = m.schedules_enabled || 0;
  $('#navTasks').textContent = (m.queued || 0) + (m.running || 0);
  $('#navLeads').textContent = m.leads || 0;
  $('#navApprovals').textContent = m.approvals_pending || 0;
  $('#navMessages').textContent = m.approvals_pending || 0;
  $('#navSchedules').textContent = m.schedules_enabled || 0;
}

async function loadTasks() { state.tasks = await api('tasks'); renderTasks(); }
function renderTasks() {
  const body = $('#tasksBody');
  if (!state.tasks.length) {
    body.innerHTML = '<tr><td class="empty" colspan="5">Nenhuma tarefa.</td></tr>';
    return;
  }
  body.innerHTML = state.tasks.map((t) => `<tr>
    <td data-label="Tarefa"><b>${esc(short(t.title, 90))}</b><br><small class="muted">${esc(fmtTime(t.created_at))}</small></td>
    <td data-label="Status">${badge(t.status)}</td>
    <td data-label="Prioridade">${esc(t.priority)}</td>
    <td data-label="Resultado">${esc(short(t.result || t.error || '—', 240))}</td>
    <td class="actions"><button class="btn small" data-task-view="${esc(t.id)}">Ver</button>${t.status === 'error' ? `<button class="btn small warn" data-task-retry="${esc(t.id)}">Tentar</button>` : ''}</td>
  </tr>`).join('');
  $$('[data-task-view]').forEach((b) => b.onclick = () => viewTask(b.dataset.taskView));
  $$('[data-task-retry]').forEach((b) => b.onclick = () => retryTask(b.dataset.taskRetry));
}
async function viewTask(id) {
  try {
    const t = await api('task', 'GET', { id });
    alert(`${t.title}\n\nStatus: ${t.status}\n\n${t.result || t.error || 'Sem resultado ainda.'}`);
  } catch (e) { toast(e.message, true); }
}
async function retryTask(id) {
  try { await api('retryTask', 'POST', { id }); toast('Tarefa recolocada na fila'); await Promise.all([loadTasks(), loadMetrics()]); }
  catch (e) { toast(e.message, true); }
}
async function runCommand(text, priority = 'normal') {
  text = String(text || '').trim();
  if (text.length < 2) return toast('Digite um objetivo.', true);
  try {
    const r = await api('command', 'POST', { command: text, priority });
    toast(r.duplicate ? 'Essa tarefa já estava na fila' : 'Tarefa criada');
    gotoPage('tasks');
    await Promise.all([loadTasks(), loadMetrics(), loadActivity()]);
  } catch (e) { toast(e.message, true); }
}
$('#homeRun').onclick = () => runCommand($('#homeCommand').value, $('#homePriority').value);
$('#taskNew').onclick = $('#quickCommandBtn').onclick = () => { gotoPage('overview'); setTimeout(() => $('#homeCommand').focus(), 50); };

const CHAT_CACHE = '007_chat_cache_v2';
function cacheChat() {
  try { localStorage.setItem(CHAT_CACHE, JSON.stringify(state.chat.slice(-300))); } catch {}
}
function readChatCache() {
  try { return JSON.parse(localStorage.getItem(CHAT_CACHE) || '[]'); } catch { return []; }
}
function scrollChatBottom(smooth = true) {
  const el = $('#chatLog');
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
}
function renderChat() {
  const log = $('#chatLog');
  if (!state.chat.length) {
    log.innerHTML = '<div class="bubble agent">Estou pronto. Posso pesquisar empresas públicas, salvar leads, analisar páginas, organizar o CRM e preparar abordagens. Quando um canal externo estiver conectado, o envio continua passando por aprovação.</div>';
  } else {
    log.innerHTML = state.chat.map((m) => `<div class="bubble ${m.role === 'user' ? 'user' : 'agent'}">${esc(m.content)}<div class="bubbleMeta">${m.role === 'user' ? 'Você' : '007 AI'}${m.created_at ? ' · ' + esc(fmtTime(m.created_at)) : ''}</div></div>`).join('');
  }
  $('#chatCount').textContent = `${state.chat.length} mensagens`;
  scrollChatBottom(false);
}
async function loadChatHistory() {
  const cache = readChatCache();
  if (cache.length) { state.chat = cache; renderChat(); }
  try {
    const server = await api('chatHistory', 'GET', undefined, { session_id: 'default' });
    if (Array.isArray(server) && server.length) {
      state.chat = server;
      cacheChat();
      renderChat();
    }
  } catch (e) {
    if (!cache.length) toast('Histórico do runtime indisponível; usando cache local.', true);
  }
}
function appendLocalChat(role, content) {
  state.chat.push({ id: `local-${Date.now()}-${Math.random()}`, session_id: 'default', role, content, created_at: Date.now() / 1000 });
  cacheChat();
  renderChat();
}
function setChatTyping(on) {
  const old = $('#chatTyping');
  if (old) old.remove();
  if (!on) return;
  const d = document.createElement('div');
  d.id = 'chatTyping'; d.className = 'bubble agent'; d.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
  $('#chatLog').appendChild(d); scrollChatBottom();
}
async function sendChat() {
  const input = $('#chatInput');
  const message = input.value.trim();
  if (!message) return;
  input.value = ''; input.style.height = '48px';
  appendLocalChat('user', message);
  $('#chatSend').disabled = true; setChatTyping(true);
  try {
    const r = await api('chat', 'POST', { message, session_id: 'default' });
    setChatTyping(false);
    appendLocalChat('assistant', r.reply || 'Sem resposta.');
    if (r.actions?.some((x) => x.type === 'lead_discovery')) {
      toast(`${r.actions.find((x) => x.type === 'lead_discovery').count} lead(s) salvos no CRM`);
      await Promise.all([loadLeads(), loadMetrics(), loadAnalytics()]);
    }
  } catch (e) {
    setChatTyping(false);
    appendLocalChat('assistant', `Erro: ${e.message}`);
  } finally { $('#chatSend').disabled = false; }
}
$('#chatSend').onclick = sendChat;
$('#chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } });
$('#chatInput').addEventListener('input', (e) => { e.target.style.height = '48px'; e.target.style.height = Math.min(e.target.scrollHeight, 140) + 'px'; });
$$('[data-chat-suggest]').forEach((b) => b.onclick = () => { $('#chatInput').value = b.dataset.chatSuggest; $('#chatInput').focus(); });

async function loadLeads() { state.leads = await api('leads'); renderLeads(); renderSales(); renderCRM(); renderOverviewPipeline(); }
function renderLeads() {
  $('#leadCount').textContent = `${state.leads.length} lead${state.leads.length === 1 ? '' : 's'}`;
  const body = $('#leadsBody');
  if (!state.leads.length) { body.innerHTML = '<tr><td class="empty" colspan="6">Nenhum lead salvo.</td></tr>'; return; }
  body.innerHTML = state.leads.map((l) => `<tr>
    <td data-label="Lead"><b>${esc(short(l.name, 65))}</b><br>${l.url ? `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(short(l.url, 48))}</a>` : '<span class="muted">sem URL</span>'}</td>
    <td data-label="Nicho">${esc(short(l.niche, 55))}</td>
    <td data-label="Score"><span class="score">${esc(l.score)}</span>/100</td>
    <td data-label="Etapa">${badge(l.stage)}</td>
    <td data-label="Contato">${esc(short(l.contact || '—', 42))}</td>
    <td class="actions"><button class="btn small" data-lead-edit="${esc(l.id)}">Editar</button><button class="btn small primary" data-draft="${esc(l.id)}">Abordagem</button></td>
  </tr>`).join('');
  $$('[data-draft]').forEach((b) => b.onclick = () => openDraft(b.dataset.draft));
  $$('[data-lead-edit]').forEach((b) => b.onclick = () => openLeadEditor(b.dataset.leadEdit));
}
$('#leadSearch').onclick = async () => {
  const query = $('#leadQuery').value.trim();
  if (query.length < 2) return toast('Digite o que deseja pesquisar.', true);
  $('#leadSearch').disabled = true;
  try {
    const r = await api('discover', 'POST', { query, niche: $('#leadNiche').value.trim(), location: $('#leadLocation').value.trim(), limit: Number($('#leadLimit').value) });
    toast(`${r.count || 0} lead(s) encontrado(s)`);
    await Promise.all([loadLeads(), loadMetrics(), loadAnalytics(), loadActivity()]);
  } catch (e) { toast(e.message, true); }
  finally { $('#leadSearch').disabled = false; }
};
$('#leadsRefresh').onclick = loadLeads;

function openLeadEditor(id) {
  const lead = state.leads.find((x) => x.id === id); if (!lead) return;
  state.editLead = lead;
  $('#leadEditName').textContent = lead.name;
  $('#leadEditStage').value = lead.stage || 'Novo';
  $('#leadEditContact').value = lead.contact || '';
  $('#leadEditScore').value = lead.score ?? 50;
  $('#leadEditNotes').value = lead.notes || '';
  $('#leadModal').classList.add('open');
}
$('#leadEditSave').onclick = async () => {
  if (!state.editLead) return;
  try {
    await api('updateLead', 'POST', { id: state.editLead.id, stage: $('#leadEditStage').value, contact: $('#leadEditContact').value.trim(), score: Number($('#leadEditScore').value || 0), notes: $('#leadEditNotes').value });
    $('#leadModal').classList.remove('open'); toast('Lead atualizado'); await Promise.all([loadLeads(), loadAnalytics()]);
  } catch (e) { toast(e.message, true); }
};

function openDraft(id) {
  const lead = state.leads.find((x) => x.id === id); if (!lead) return;
  state.draftLead = lead;
  $('#draftLeadName').textContent = lead.name;
  const defaultService = memoryValue('default_service') || state.configs?.settings?.defaultService || '';
  $('#draftService').value = defaultService;
  $('#draftResult').classList.add('hidden'); $('#draftResult').textContent = '';
  $('#draftModal').classList.add('open');
}
$('#draftGenerate').onclick = async () => {
  if (!state.draftLead) return;
  const service = $('#draftService').value.trim(); if (!service) return toast('Descreva o serviço.', true);
  $('#draftGenerate').disabled = true;
  try {
    const r = await api('draft', 'POST', { lead_id: state.draftLead.id, service, goal: $('#draftGoal').value.trim() });
    $('#draftResult').classList.remove('hidden'); $('#draftResult').textContent = r.draft;
    toast(r.duplicate ? 'Rascunho pendente reaproveitado' : 'Rascunho criado para aprovação');
    await Promise.all([loadApprovals(), loadMetrics(), loadActivity()]);
  } catch (e) { toast(e.message, true); }
  finally { $('#draftGenerate').disabled = false; }
};

function stageKey(stage) {
  const s = String(stage || '').toLowerCase();
  if (s.includes('cliente')) return 'Cliente';
  if (s.includes('conversa')) return 'Em conversa';
  if (s.includes('qualif') || s.includes('contato')) return 'Qualificado';
  return 'Novo';
}
function renderSales() {
  const stages = ['Novo', 'Qualificado', 'Em conversa', 'Cliente'];
  $('#salesPipeline').innerHTML = stages.map((stage) => {
    const items = state.leads.filter((l) => stageKey(l.stage) === stage).slice(0, 12);
    return `<div class="lane"><div class="laneHead"><b>${stage}</b><span class="chip">${items.length}</span></div>${items.length ? items.map((l) => `<div class="leadCard"><b>${esc(short(l.name, 45))}</b><p>${esc(short(l.niche, 70))}</p><div class="row"><span class="score">${esc(l.score)}/100</span><div class="spacer"></div><button class="btn small" data-sales-draft="${esc(l.id)}">Abordagem</button></div></div>`).join('') : '<div class="empty">Sem leads</div>'}</div>`;
  }).join('');
  $$('[data-sales-draft]').forEach((b) => b.onclick = () => openDraft(b.dataset.salesDraft));
  const top = [...state.leads].sort((a, b) => b.score - a.score).slice(0, 6);
  $('#salesNext').innerHTML = top.length ? top.map((l) => `<div class="listrow"><div><b>${esc(short(l.name, 55))}</b><div class="muted">${esc(l.stage)} · ${esc(short(l.niche, 55))}</div></div><div class="meta"><span class="score">${esc(l.score)}/100</span></div></div>`).join('') : '<div class="empty">Sem leads.</div>';
}

async function loadApprovals() { state.approvals = await api('approvals'); renderApprovals(); renderMessages(); }
function parsePayload(p) { try { return typeof p === 'string' ? JSON.parse(p) : (p || {}); } catch { return {}; } }
function renderApprovals() {
  const root = $('#approvalsList');
  if (!state.approvals.length) { root.innerHTML = '<div class="card empty">Nenhuma aprovação.</div>'; return; }
  root.innerHTML = state.approvals.map((a) => { const p = parsePayload(a.payload); return `<div class="card pad" style="margin-bottom:9px"><div class="row"><b>${esc(a.kind)}</b><div class="spacer"></div>${badge(a.status)}</div><div class="muted" style="margin:5px 0">${esc(fmtTime(a.created_at))}</div><div class="code">${esc(p.text || JSON.stringify(p, null, 2))}</div>${a.status === 'pending' ? `<div class="row" style="margin-top:9px"><button class="btn danger" data-decision="rejected" data-aid="${esc(a.id)}">Rejeitar</button><div class="spacer"></div><button class="btn good" data-decision="approved" data-aid="${esc(a.id)}">Aprovar</button></div>` : ''}</div>`; }).join('');
  $$('[data-decision]').forEach((b) => b.onclick = () => decideApproval(b.dataset.aid, b.dataset.decision));
}
async function decideApproval(id, status) {
  try { await api('approval', 'POST', { id, status }); toast(status === 'approved' ? 'Rascunho aprovado' : 'Rascunho rejeitado'); await Promise.all([loadApprovals(), loadMetrics(), loadActivity()]); }
  catch (e) { toast(e.message, true); }
}
$('#approvalsRefresh').onclick = loadApprovals; $('#messagesRefresh').onclick = loadApprovals;

function renderMessages() {
  const root = $('#messageList');
  const items = state.approvals.filter((a) => a.kind === 'outreach');
  if (!items.length) { root.innerHTML = '<div class="card empty">Nenhum rascunho comercial ainda.</div>'; return; }
  const emailConnected = !!state.integrations?.email?.connected;
  root.innerHTML = items.map((a) => { const p = parsePayload(a.payload); const lead = state.leads.find((l) => l.id === p.lead_id); const defaultSubject = state.configs?.email_prefs?.subject || 'Uma ideia para sua empresa'; return `<div class="card pad" style="margin-bottom:10px"><div class="row"><div><b>${esc(lead?.name || 'Lead')}</b><div class="muted">${esc(fmtTime(a.created_at))}</div></div><div class="spacer"></div>${badge(a.status)}</div><div class="code" style="margin-top:9px">${esc(p.text || '')}</div>${a.status === 'pending' ? `<div class="row" style="margin-top:9px"><button class="btn danger" data-decision="rejected" data-aid="${esc(a.id)}">Rejeitar</button><div class="spacer"></div><button class="btn good" data-decision="approved" data-aid="${esc(a.id)}">Aprovar</button></div>` : a.status === 'approved' ? `<div class="divider"></div><div class="grid two"><div class="field"><label>E-mail do destinatário</label><input class="input" data-email-to="${esc(a.id)}" value="${esc((lead?.contact || '').includes('@') ? lead.contact : '')}" placeholder="contato@empresa.com"></div><div class="field"><label>Assunto</label><input class="input" data-email-subject="${esc(a.id)}" value="${esc(defaultSubject)}"></div></div><button class="btn primary" data-email-send="${esc(a.id)}" ${emailConnected ? '' : 'disabled'}>${emailConnected ? 'Enviar e-mail aprovado' : 'Conecte o e-mail para enviar'}</button>` : ''}</div>`; }).join('');
  $$('[data-decision]').forEach((b) => b.onclick = () => decideApproval(b.dataset.aid, b.dataset.decision));
  $$('[data-email-send]').forEach((b) => b.onclick = () => sendApprovedEmail(b.dataset.emailSend));
}
async function sendApprovedEmail(id) {
  const to = document.querySelector(`[data-email-to="${CSS.escape(id)}"]`)?.value.trim();
  const subject = document.querySelector(`[data-email-subject="${CSS.escape(id)}"]`)?.value.trim();
  if (!to || !subject) return toast('Preencha destinatário e assunto.', true);
  if (!confirm(`Enviar esta mensagem aprovada para ${to}?`)) return;
  try { await api('emailSend', 'POST', { approval_id: id, to, subject }); toast('E-mail enviado'); await loadActivity(); }
  catch (e) { toast(e.message, true); }
}

async function loadMemory() { state.memory = await api('memory'); renderMemory(); fillSettingsFromMemory(); }
function memoryValue(key) { return state.memory.find((m) => m.key === key)?.value || ''; }
function renderMemory() {
  $('#memCount').textContent = state.memory.length;
  $('#memoryList').innerHTML = state.memory.length ? state.memory.map((m) => `<div class="listrow"><div><b>${esc(m.key)}</b><div class="muted">${esc(short(m.value, 260))}</div></div><div class="meta">${esc(fmtTime(m.updated_at))}</div></div>`).join('') : '<div class="empty">Nenhuma memória.</div>';
  $('#systemPrompt').value = memoryValue('agent_system_prompt');
  $('#responseStyle').value = memoryValue('response_style') || 'balanced';
}
async function saveMemory(key, value) { await api('setMemory', 'POST', { key, value }); await loadMemory(); }
$('#memSave').onclick = async () => { const key = $('#memKey').value.trim(); if (!key) return toast('Digite uma chave.', true); try { await saveMemory(key, $('#memValue').value); toast('Memória salva'); } catch (e) { toast(e.message, true); } };
$('#memoryRefresh').onclick = loadMemory;
$('#savePrompt').onclick = async () => { try { await saveMemory('agent_system_prompt', $('#systemPrompt').value); toast('Prompt salvo'); } catch (e) { toast(e.message, true); } };
$('#saveResponseStyle').onclick = async () => { try { await saveMemory('response_style', $('#responseStyle').value); toast('Perfil salvo'); } catch (e) { toast(e.message, true); } };

async function loadConfigs() {
  const rows = await api('getConfig');
  state.configs = {};
  rows.forEach((r) => { state.configs[r.key] = r.value; });
  renderServices(); fillConfigForms();
}
async function saveConfig(key, value) { await api('setConfig', 'POST', { key, value }); state.configs[key] = value; }
function fillConfigForms() {
  const email = state.configs.email_prefs || {};
  $('#emailSubject').value = email.subject || '';
  $('#emailSignature').value = email.signature || '';
  const channels = state.configs.channels || {};
  $('#discordChannel').value = channels.discordChannel || '';
  $('#telegramChat').value = channels.telegramChat || '';
  const a = state.configs.automation_prefs || {};
  $('#autoResearch').checked = a.autoResearch !== false;
  $('#autoDraft').checked = !!a.autoDraft;
}
$('#saveEmailPrefs').onclick = async () => { try { await saveConfig('email_prefs', { subject: $('#emailSubject').value.trim(), signature: $('#emailSignature').value }); toast('Preferências salvas'); } catch (e) { toast(e.message, true); } };
$('#saveChannels').onclick = async () => { try { await saveConfig('channels', { discordChannel: $('#discordChannel').value.trim(), telegramChat: $('#telegramChat').value.trim() }); toast('Canais salvos'); } catch (e) { toast(e.message, true); } };
$('#saveAutomationPrefs').onclick = async () => { try { await saveConfig('automation_prefs', { autoResearch: $('#autoResearch').checked, autoDraft: $('#autoDraft').checked }); toast('Automações salvas'); } catch (e) { toast(e.message, true); } };

function renderServices() {
  const items = Array.isArray(state.configs.catalog) ? state.configs.catalog : [];
  $('#serviceGrid').innerHTML = items.length ? items.map((s, i) => `<div class="card pad"><div class="row"><div><b>${esc(s.name)}</b><div class="muted">${esc(s.price || 'Preço sob consulta')}</div></div><div class="spacer"></div><button class="btn small danger" data-service-remove="${i}">Remover</button></div><p class="muted">${esc(s.description || '')}</p></div>`).join('') : '<div class="card empty" style="grid-column:1/-1">Seu catálogo está vazio. Adicione os serviços que o agente pode oferecer.</div>';
  $$('[data-service-remove]').forEach((b) => b.onclick = async () => { const next = [...items]; next.splice(Number(b.dataset.serviceRemove), 1); await saveConfig('catalog', next); renderServices(); toast('Serviço removido'); });
}
$('#addService').onclick = () => $('#serviceModal').classList.add('open');
$('#serviceSave').onclick = async () => {
  const name = $('#serviceName').value.trim(); if (!name) return toast('Digite o nome do serviço.', true);
  const items = Array.isArray(state.configs.catalog) ? [...state.configs.catalog] : [];
  items.push({ name, price: $('#servicePrice').value.trim(), description: $('#serviceDescription').value.trim() });
  try { await saveConfig('catalog', items); $('#serviceModal').classList.remove('open'); renderServices(); toast('Serviço adicionado'); $('#serviceName').value = ''; $('#servicePrice').value = ''; $('#serviceDescription').value = ''; }
  catch (e) { toast(e.message, true); }
};

async function loadIntegrations() { state.integrations = await api('integrations'); renderIntegrations(); renderMessages(); }
function statusChip(connected, yes = 'Conectado', no = 'Não conectado') { return `<span class="chip ${connected ? 'green' : 'yellow'}">${connected ? yes : no}</span>`; }
function renderIntegrations() {
  const i = state.integrations || {};
  $('#integrationGrid').innerHTML = [
    ['@', 'E-mail', i.email?.connected, i.email?.connected ? `${i.email.provider} · ${i.email.from || ''}` : 'Configure SMTP nos secrets do runtime.'],
    ['◫', 'Navegador remoto', i.browser?.connected, i.browser?.connected ? 'Interação remota ativa.' : `Modo atual: ${i.browser?.mode || 'public-web'}. Pesquisa pública continua funcionando.`],
    ['D', 'Discord', i.discord?.connected, i.discord?.connected ? 'Token do bot detectado.' : 'Token não configurado.'],
    ['T', 'Telegram', i.telegram?.connected, i.telegram?.connected ? 'Bot conectado.' : 'Token não configurado.'],
  ].map(([icon, name, connected, detail]) => `<div class="card integrationCard"><div class="integrationIcon">${icon}</div><div><b>${esc(name)}</b><div class="muted">${esc(detail)}</div></div><div class="status">${statusChip(connected)}</div></div>`).join('');
  const e = i.email || {};
  $('#emailStatusChip').className = 'chip ' + (e.connected ? 'green' : 'yellow');
  $('#emailStatusChip').textContent = e.connected ? 'Conectado' : 'Não conectado';
  $('#emailStatus').innerHTML = `<div class="settingRow"><div class="settingInfo"><b>SMTP</b><small>${esc(e.connected ? `Remetente: ${e.from}` : 'Aguardando configuração no servidor')}</small></div>${statusChip(e.connected)}</div><div class="settingRow"><div class="settingInfo"><b>Envio individual</b><small>Disponível somente depois de aprovação.</small></div>${statusChip(e.connected, 'Disponível', 'Aguardando conector')}</div>`;
  $('#channelStatus').innerHTML = `<div class="settingRow"><div class="settingInfo"><b>Discord bot</b></div>${statusChip(!!i.discord?.connected)}</div><div class="settingRow"><div class="settingInfo"><b>Telegram bot</b></div>${statusChip(!!i.telegram?.connected)}</div>`;
  $('#browserModeChip').textContent = i.browser?.mode || state.health?.browser_mode || 'public-web';
  renderSecurity(); renderCapabilities();
}
$('#integrationsRefresh').onclick = loadIntegrations;

async function loadSchedules() { state.schedules = await api('schedules'); renderSchedules(); }
function renderSchedules() {
  const root = $('#scheduleList');
  if (!state.schedules.length) { root.innerHTML = '<div class="card empty">Nenhuma agenda. Crie uma rotina para pesquisa ou revisão periódica.</div>'; return; }
  root.innerHTML = state.schedules.map((s) => `<div class="card pad" style="margin-bottom:9px"><div class="row"><div><b>${esc(s.name)}</b><div class="muted">A cada ${esc(s.interval_minutes)} min · próxima: ${esc(fmtTime(s.next_run))}</div></div><div class="spacer"></div><label class="switch"><input type="checkbox" data-schedule-toggle="${esc(s.id)}" ${Number(s.enabled) ? 'checked' : ''}><span></span></label></div><div class="code" style="margin-top:9px">${esc(s.command)}</div></div>`).join('');
  $$('[data-schedule-toggle]').forEach((el) => el.onchange = async () => { try { await api('updateSchedule', 'POST', { id: el.dataset.scheduleToggle, enabled: el.checked }); toast(el.checked ? 'Agenda ativada' : 'Agenda pausada'); await Promise.all([loadSchedules(), loadMetrics()]); } catch (e) { el.checked = !el.checked; toast(e.message, true); } });
}
$('#newSchedule').onclick = () => $('#scheduleModal').classList.add('open');
$('#scheduleSave').onclick = async () => {
  const name = $('#scheduleName').value.trim(), command = $('#scheduleCommand').value.trim();
  if (!name || !command) return toast('Preencha nome e comando.', true);
  try { await api('createSchedule', 'POST', { name, command, priority: $('#schedulePriority').value, interval_minutes: Number($('#scheduleInterval').value), enabled: true }); $('#scheduleModal').classList.remove('open'); toast('Agenda criada'); await Promise.all([loadSchedules(), loadMetrics(), loadActivity()]); }
  catch (e) { toast(e.message, true); }
};
const templates = {
  prospect: { name: 'Prospecção diária', command: 'Pesquise novos clientes públicos para criação de sites no Brasil e salve os melhores leads', interval: 1440 },
  review: { name: 'Revisão de pipeline', command: 'Analise os leads qualificados do CRM e prepare um resumo das melhores oportunidades e próximos passos', interval: 720 },
  research: { name: 'Pesquisa de nicho', command: 'Pesquise oportunidades públicas no nicho configurado e organize os resultados mais relevantes', interval: 1440 },
};
$$('[data-auto-template]').forEach((b) => b.onclick = () => { const t = templates[b.dataset.autoTemplate]; $('#scheduleName').value = t.name; $('#scheduleCommand').value = t.command; $('#scheduleInterval').value = String(t.interval); $('#scheduleModal').classList.add('open'); });

async function loadAnalytics() { state.analytics = await api('analytics'); renderAnalytics(); renderOverviewPipeline(); }
function renderMetricRows(obj, rootId) {
  const root = $(rootId); const entries = Object.entries(obj || {}); const total = Math.max(1, entries.reduce((a, [, v]) => a + Number(v || 0), 0));
  root.innerHTML = entries.length ? entries.map(([k, v]) => `<div style="margin-bottom:10px"><div class="row"><b>${esc(k)}</b><div class="spacer"></div><span class="muted">${esc(v)}</span></div><div class="metricBar" style="margin-top:5px"><span style="width:${Math.max(4, Math.round(Number(v) / total * 100))}%"></span></div></div>`).join('') : '<div class="empty">Sem dados.</div>';
}
function renderAnalytics() {
  const a = state.analytics || {}; const taskTotal = Object.values(a.tasks_by_status || {}).reduce((x, y) => x + Number(y || 0), 0); const stageTotal = Object.values(a.leads_by_stage || {}).reduce((x, y) => x + Number(y || 0), 0);
  $('#analyticsKpis').innerHTML = `<div class="card kpi"><span>Tarefas</span><strong>${taskTotal}</strong><small>total</small></div><div class="card kpi"><span>Leads</span><strong>${stageTotal}</strong><small>total</small></div><div class="card kpi"><span>Score médio</span><strong>${esc(a.average_lead_score ?? 0)}</strong><small>/100</small></div><div class="card kpi"><span>Top score</span><strong>${esc(a.top_leads?.[0]?.score ?? 0)}</strong><small>${esc(short(a.top_leads?.[0]?.name || 'sem lead', 24))}</small></div>`;
  renderMetricRows(a.tasks_by_status, '#taskAnalytics'); renderMetricRows(a.leads_by_stage, '#leadAnalytics');
}
$('#analyticsRefresh').onclick = loadAnalytics;

async function loadActivity() { state.activity = await api('activity'); renderActivity(); }
function renderActivity() {
  const rows = state.activity || [];
  $('#overviewActivity').innerHTML = rows.slice(0, 7).map((x) => `<div class="listrow"><div><b>${esc(x.event)}</b><div class="muted">${esc(short(x.detail, 100))}</div></div><div class="meta">${esc(fmtTime(x.created_at))}</div></div>`).join('') || '<div class="empty">Sem atividade.</div>';
  $('#runtimeLogs').innerHTML = rows.length ? rows.map((x) => `<div class="logrow"><span>${esc(new Date(Number(x.created_at) * 1000).toLocaleTimeString('pt-BR'))}</span><span class="${x.level === 'ERROR' ? 'red' : x.level === 'OK' ? 'green' : 'muted'}">${esc(x.level)}</span><b>${esc(x.event)}</b><span class="detail">${esc(x.detail)}</span></div>`).join('') : '<div class="empty">Sem eventos.</div>';
}
$('#logsRefresh').onclick = loadActivity;

function renderOverviewPipeline() {
  const stages = state.analytics?.leads_by_stage || {};
  const entries = Object.entries(stages);
  const total = Math.max(1, entries.reduce((a, [, v]) => a + Number(v || 0), 0));
  $('#overviewPipeline').innerHTML = entries.length ? entries.map(([name, count]) => `<div style="margin-bottom:9px"><div class="row"><b>${esc(name)}</b><div class="spacer"></div><span class="muted">${esc(count)}</span></div><div class="metricBar" style="margin-top:5px"><span style="width:${Math.max(4, Math.round(Number(count) / total * 100))}%"></span></div></div>`).join('') : '<div class="empty">O pipeline aparece quando houver leads.</div>';
}
function renderCRM() {
  const stages = ['Novo', 'Qualificado', 'Em conversa', 'Cliente'];
  $('#crmKpis').innerHTML = stages.map((s) => `<div class="card kpi"><span>${s}</span><strong>${state.leads.filter((l) => stageKey(l.stage) === s).length}</strong><small>leads</small></div>`).join('');
  const body = $('#crmBody');
  body.innerHTML = state.leads.length ? state.leads.map((l) => `<tr><td data-label="Empresa"><b>${esc(short(l.name, 62))}</b></td><td data-label="Score"><span class="score">${esc(l.score)}</span>/100</td><td data-label="Etapa">${badge(l.stage)}</td><td data-label="Contato">${esc(l.contact || '—')}</td><td data-label="Observação">${esc(short(l.notes, 130))}</td><td class="actions"><button class="btn small" data-crm-edit="${esc(l.id)}">Editar</button><button class="btn small primary" data-crm-draft="${esc(l.id)}">Abordagem</button></td></tr>`).join('') : '<tr><td class="empty" colspan="6">Nenhum lead.</td></tr>';
  $$('[data-crm-edit]').forEach((b) => b.onclick = () => openLeadEditor(b.dataset.crmEdit));
  $$('[data-crm-draft]').forEach((b) => b.onclick = () => openDraft(b.dataset.crmDraft));
}
$('#crmRefresh').onclick = loadLeads;

function renderCapabilities() {
  const h = state.health || {}, i = state.integrations || {};
  const rows = [
    ['Pesquisa pública', true, 'Busca, leitura e links de páginas públicas'],
    ['CRM & leads', true, 'Descoberta, score, etapas e observações'],
    ['Chat persistente', true, 'Histórico do runtime + cópia local no aparelho'],
    ['Modelo melhorado', String(h.model || '').includes('1.5B'), String(h.model || 'carregando')],
    ['E-mail', !!i.email?.connected, i.email?.connected ? 'Envio individual aprovado disponível' : 'Aguardando conector SMTP'],
    ['Navegador interativo', !!i.browser?.connected, i.browser?.connected ? 'Sessão remota ativa' : 'Pesquisa/navegação pública ativa; login exige navegador remoto'],
  ];
  $('#capabilityList').innerHTML = rows.map(([name, ok, detail]) => `<div class="listrow"><div><b>${esc(name)}</b><div class="muted">${esc(detail)}</div></div><div class="meta">${statusChip(ok, 'Ativo', 'Opcional')}</div></div>`).join('');
}
function renderSecurity() {
  const h = state.health || {}, i = state.integrations || {};
  const items = [
    ['API do agente', !!h.control_token_configured, 'O token fica no servidor da Vercel/Hugging Face.'],
    ['SSRF / rede local', true, 'Endereços privados e locais são bloqueados pelo navegador público.'],
    ['Envio externo', true, 'Mensagens exigem aprovação explícita antes do envio.'],
    ['Segredos no frontend', true, 'O dashboard não expõe senha SMTP nem tokens de bots.'],
    ['Navegador remoto', !!i.browser?.connected, i.browser?.connected ? 'Conectado.' : 'Não conectado; modo público continua seguro.'],
    ['Conta / cadastro', true, 'Sem contornar idade, CAPTCHA, verificação ou termos da plataforma.'],
  ];
  $('#securityGrid').innerHTML = items.map(([name, ok, detail]) => `<div class="card integrationCard"><div class="integrationIcon">${ok ? '✓' : '•'}</div><div><b>${esc(name)}</b><div class="muted">${esc(detail)}</div></div><div class="status">${statusChip(ok, ok ? 'Protegido' : 'Opcional', 'Opcional')}</div></div>`).join('');
}

async function browserNavigate(mode) {
  const value = $('#browserAddress').value.trim();
  $('#browserGo').disabled = true; $('#browserStatus').textContent = 'Carregando…';
  try {
    let page;
    if (mode === 'back' || mode === 'forward') page = await api('browserAction', 'POST', { action: mode });
    else if (/^https?:\/\//i.test(value)) page = await api('browserOpen', 'POST', { url: value });
    else page = await api('browserAction', 'POST', { action: 'search', value });
    const extracted = await api('browserAction', 'POST', { action: 'extract' });
    state.browser = { ...page, ...extracted };
    renderBrowser();
  } catch (e) { $('#browserStatus').textContent = 'Erro'; toast(e.message, true); }
  finally { $('#browserGo').disabled = false; }
}
function renderBrowser() {
  const b = state.browser || {};
  $('#browserTitle').textContent = b.title || b.url || 'Página';
  $('#browserText').textContent = b.text || 'Sem texto extraído.';
  $('#browserStatus').textContent = b.status_code ? `HTTP ${b.status_code}` : (b.mode || 'Pronto');
  if (b.url) $('#browserAddress').value = b.url;
  $('#browserBack').disabled = !b.can_back; $('#browserForward').disabled = !b.can_forward;
  const ext = $('#browserExternal');
  if (b.url) { ext.href = b.url; ext.classList.remove('hidden'); } else ext.classList.add('hidden');
  const links = Array.isArray(b.links) ? b.links : [];
  $('#browserLinks').innerHTML = links.length ? links.slice(0, 50).map((l, i) => `<button class="linkItem" data-browser-link="${i}"><b>${esc(short(l.text || l.url, 70))}</b><small>${esc(short(l.url, 90))}</small></button>`).join('') : '<div class="empty">Nenhum link nesta página.</div>';
  $$('[data-browser-link]').forEach((el) => el.onclick = async () => { const link = links[Number(el.dataset.browserLink)]; if (!link?.url) return; $('#browserAddress').value = link.url; await browserNavigate('go'); });
}
$('#browserGo').onclick = () => browserNavigate('go'); $('#browserBack').onclick = () => browserNavigate('back'); $('#browserForward').onclick = () => browserNavigate('forward');
$('#browserAddress').addEventListener('keydown', (e) => { if (e.key === 'Enter') browserNavigate('go'); });

function fillSettingsFromMemory() {
  $('#defaultService').value = memoryValue('default_service');
  $('#defaultLocation').value = memoryValue('default_location');
  $('#commercialGoal').value = memoryValue('commercial_goal');
  if (!$('#leadLocation').value) $('#leadLocation').value = memoryValue('default_location');
}
$('#saveSettings').onclick = async () => {
  try {
    await Promise.all([
      api('setMemory', 'POST', { key: 'default_service', value: $('#defaultService').value.trim() }),
      api('setMemory', 'POST', { key: 'default_location', value: $('#defaultLocation').value.trim() }),
      api('setMemory', 'POST', { key: 'commercial_goal', value: $('#commercialGoal').value.trim() }),
    ]);
    toast('Configurações salvas'); await loadMemory();
  } catch (e) { toast(e.message, true); }
};
$('#exportSettings').onclick = () => {
  const payload = { exported_at: new Date().toISOString(), memory: state.memory, configs: state.configs, appearance: readAppearance() };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '007-ai-settings.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};

function readAppearance() { try { return JSON.parse(localStorage.getItem('007_appearance') || '{}'); } catch { return {}; } }
function applyAppearance() {
  const p = readAppearance();
  if (p.accent) document.documentElement.style.setProperty('--accent', p.accent);
  if (p.accent2) document.documentElement.style.setProperty('--accent2', p.accent2);
  document.body.classList.toggle('compact', !!p.compact);
  $('#compactMode').checked = !!p.compact;
  $('#motionMode').checked = p.motion !== false;
  $$('.swatch').forEach((s) => s.classList.toggle('active', s.dataset.color === (p.accent || '#7c5cff')));
}
function saveAppearance(next) { const current = readAppearance(); localStorage.setItem('007_appearance', JSON.stringify({ ...current, ...next })); applyAppearance(); }
$$('.swatch').forEach((s) => s.onclick = () => { const c = s.dataset.color; saveAppearance({ accent: c, accent2: c }); });
$('#compactMode').onchange = (e) => saveAppearance({ compact: e.target.checked });
$('#motionMode').onchange = (e) => saveAppearance({ motion: e.target.checked });

let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; state.installPrompt = e; $('#installState').textContent = 'Pronto para instalar'; $('#installState').className = 'chip green'; $('#installApp').disabled = false; });
window.addEventListener('appinstalled', () => { deferredInstall = null; $('#installState').textContent = 'Instalado'; $('#installState').className = 'chip green'; toast('007 AI instalado'); });
$('#installApp').onclick = async () => {
  if (deferredInstall) { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; return; }
  toast('Use o menu do navegador → Instalar app / Adicionar à tela inicial');
};
function updateInstallState() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
  if (standalone) { $('#installState').textContent = 'Executando como app'; $('#installState').className = 'chip green'; $('#installApp').disabled = true; }
  else if (!deferredInstall) { $('#installState').textContent = 'Menu do navegador'; $('#installState').className = 'chip'; }
}

$$('[data-close]').forEach((b) => b.onclick = () => $('#' + b.dataset.close).classList.remove('open'));
$$('.modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) m.classList.remove('open'); }));

async function refreshAll(showToast = false) {
  const ok = await loadHealth();
  if (!ok) return;
  const jobs = [loadMetrics(), loadTasks(), loadLeads(), loadApprovals(), loadMemory(), loadConfigs(), loadSchedules(), loadAnalytics(), loadActivity(), loadIntegrations()];
  await Promise.allSettled(jobs);
  renderCapabilities(); renderSecurity();
  if (showToast) toast('Tudo atualizado');
}
$('#refreshBtn').onclick = () => refreshAll(true);

async function boot() {
  applyAppearance();
  updateInstallState();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  const initialPage = new URLSearchParams(location.search).get('page') || 'overview';
  gotoPage(initialPage, false);
  await loadChatHistory();
  await refreshAll(false);
  setInterval(() => { if (document.visibilityState === 'visible') Promise.allSettled([loadHealth(), loadMetrics(), loadTasks(), loadApprovals(), loadActivity()]); }, 25000);
}

boot();
