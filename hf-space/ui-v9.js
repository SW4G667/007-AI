/* 007 Workspace V9 — chat stability overlay.
   This layer intentionally focuses on reliable chat/streaming/routing UX before the Office redesign. */
(function () {
  if (window.__workspaceV9Loaded) return;
  window.__workspaceV9Loaded = true;

  const STREAM_PREFIX = 'stream:';
  const seenStreamEvents = new Set();
  const routeSet = new Set([
    'office', 'home', 'agents', 'tasks', 'automations', 'projects',
    'browser', 'files', 'crm', 'integrations', 'notifications', 'team', 'settings'
  ]);

  function uid() {
    return crypto.randomUUID ? crypto.randomUUID() : `v9_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  }

  function upsertById(target, row) {
    if (!row || !row.id) return;
    const index = target.findIndex(x => x.id === row.id);
    if (index >= 0) target[index] = { ...target[index], ...row };
    else target.push(row);
  }

  function parseDetail(value) {
    if (value && typeof value === 'object') return value;
    try { return JSON.parse(String(value || '{}')); } catch { return {}; }
  }

  function inlineMarkdown(raw) {
    let text = esc(raw);
    const code = [];
    text = text.replace(/`([^`\n]+)`/g, (_, value) => {
      const token = `\u0000CODE${code.length}\u0000`;
      code.push(`<code>${value}</code>`);
      return token;
    });
    text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, href) => {
      const safeHref = href.replace(/&amp;/g, '&');
      if (!/^https?:\/\//i.test(safeHref)) return label;
      return `<a href="${esc(safeHref)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    text = text.replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,!?])/g, '$1<em>$2</em>');
    text = text.replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,!?])/g, '$1<em>$2</em>');
    text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, index) => code[Number(index)] || '');
    return text;
  }

  function splitTableRow(line) {
    let value = String(line || '').trim();
    if (value.startsWith('|')) value = value.slice(1);
    if (value.endsWith('|')) value = value.slice(0, -1);
    return value.split('|').map(cell => cell.trim());
  }

  function isTableDivider(line) {
    const cells = splitTableRow(line);
    return cells.length > 1 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
  }

  function safeMarkdown(raw) {
    const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];

    for (let i = 0; i < lines.length;) {
      const line = lines[i];

      if (/^\s*```/.test(line)) {
        const language = line.trim().slice(3).trim().replace(/[^a-z0-9_+#.-]/gi, '').slice(0, 30);
        const code = [];
        i += 1;
        while (i < lines.length && !/^\s*```/.test(lines[i])) {
          code.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        out.push(`<pre><code${language ? ` data-language="${esc(language)}"` : ''}>${esc(code.join('\n'))}</code></pre>`);
        continue;
      }

      if (i + 1 < lines.length && line.includes('|') && isTableDivider(lines[i + 1])) {
        const head = splitTableRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(splitTableRow(lines[i]));
          i += 1;
        }
        out.push(
          '<div class="mdTableWrap"><table><thead><tr>' +
          head.map(cell => `<th>${inlineMarkdown(cell)}</th>`).join('') +
          '</tr></thead><tbody>' +
          rows.map(row => '<tr>' + head.map((_, index) => `<td>${inlineMarkdown(row[index] || '')}</td>`).join('') + '</tr>').join('') +
          '</tbody></table></div>'
        );
        continue;
      }

      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        const level = Math.min(6, heading[1].length);
        out.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
        i += 1;
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
          i += 1;
        }
        out.push('<ul>' + items.map(item => `<li>${inlineMarkdown(item)}</li>`).join('') + '</ul>');
        continue;
      }

      if (/^\s*\d+[.)]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
          i += 1;
        }
        out.push('<ol>' + items.map(item => `<li>${inlineMarkdown(item)}</li>`).join('') + '</ol>');
        continue;
      }

      if (/^\s*>\s?/.test(line)) {
        const quote = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quote.push(lines[i].replace(/^\s*>\s?/, ''));
          i += 1;
        }
        out.push(`<blockquote>${quote.map(value => inlineMarkdown(value)).join('<br>')}</blockquote>`);
        continue;
      }

      if (!line.trim()) {
        i += 1;
        continue;
      }

      const paragraph = [line.trim()];
      i += 1;
      while (
        i < lines.length && lines[i].trim() && !/^\s*```/.test(lines[i]) &&
        !/^(#{1,6})\s+/.test(lines[i]) && !/^\s*[-*+]\s+/.test(lines[i]) &&
        !/^\s*\d+[.)]\s+/.test(lines[i]) && !/^\s*>\s?/.test(lines[i]) &&
        !(i + 1 < lines.length && lines[i].includes('|') && isTableDivider(lines[i + 1]))
      ) {
        paragraph.push(lines[i].trim());
        i += 1;
      }
      out.push(`<p>${paragraph.map(value => inlineMarkdown(value)).join('<br>')}</p>`);
    }

    return out.join('');
  }

  function modelLabel(message) {
    const agent = (S.agents || []).find(item => item.id === message.agent_id);
    if (agent) return agent.display_model || agent.name || agent.model || 'Assistente';
    return message.model_id ? String(message.model_id).split('/').pop() : 'Assistente';
  }

  function visibleMessages() {
    const rows = (S.messages || [])
      .filter(message => message.role === 'user' || message.role === 'assistant')
      .sort((a, b) => Number(a.created_at || 0) - Number(b.created_at || 0));
    const finalJobs = new Set(rows.filter(message => message.role === 'assistant' && !String(message.id || '').startsWith(STREAM_PREFIX) && message.job_id).map(message => message.job_id));
    return rows.filter(message => !String(message.id || '').startsWith(STREAM_PREFIX) || !message.job_id || !finalJobs.has(message.job_id));
  }

  renderChat = function renderChatV9() {
    const host = $('#chatMessages');
    if (!host) return;
    const rows = visibleMessages().slice(-120);
    if (!rows.length) {
      host.innerHTML = '<div class="chatEmpty v9Empty"><span>✦</span><b>O que você quer fazer?</b><p>Mensagens simples usam um único agente. Tarefas complexas acionam ferramentas e especialistas quando necessário.</p></div>';
      return;
    }
    host.innerHTML = rows.map(message => {
      if (message.role === 'user') return `<article class="message user v9Message"><div class="msgBody">${esc(message.content)}</div><small>${time(message.created_at)}</small></article>`;
      const streaming = String(message.id || '').startsWith(STREAM_PREFIX) || message.status === 'streaming';
      return `<article class="message v9Message ${streaming ? 'streaming' : ''}" data-message="${esc(message.id)}"><span class="msgAvatar">✦</span><div class="assistantMessage"><div class="msgBody mdBody">${safeMarkdown(message.content || '')}${streaming ? '<span class="streamCaret" aria-label="Respondendo"></span>' : ''}</div><div class="msgMeta">${esc(modelLabel(message))} · ${streaming ? 'respondendo…' : time(message.created_at)}${message.status === 'failed' ? ' · incompleta' : ''}</div></div></article>`;
    }).join('');
    requestAnimationFrame(() => { host.scrollTop = host.scrollHeight; });
  };

  function processStreamEvents() {
    if (!Array.isArray(S.jobEvents) || !S.jobEvents.length) return;
    let changed = false;
    for (const event of S.jobEvents) {
      if (!event?.id || seenStreamEvents.has(event.id)) continue;
      if (!String(event.event_type || '').startsWith('message_stream') && event.event_type !== 'message_chunk') continue;
      seenStreamEvents.add(event.id);
      const detail = parseDetail(event.detail);
      const messageId = String(detail.message_id || '');
      if (!messageId) continue;
      const tempId = STREAM_PREFIX + messageId;
      const job = (S.jobs || []).find(item => item.id === event.job_id);
      const created = Number(event.created_at || Date.now() / 1000);
      let message = (S.messages || []).find(item => item.id === tempId);
      if (event.event_type === 'message_stream_started' && !message) {
        message = {id: tempId, role: 'assistant', content: '', status: 'streaming', job_id: event.job_id, conversation_id: detail.conversation_id || job?.conversation_id || S.session, agent_id: event.agent_id || job?.agent_id, model_id: event.model_id || job?.model, created_at: created};
        S.messages.push(message); changed = true; continue;
      }
      if (event.event_type === 'message_chunk') {
        if (!message) {
          message = {id: tempId, role: 'assistant', content: '', status: 'streaming', job_id: event.job_id, conversation_id: detail.conversation_id || job?.conversation_id || S.session, agent_id: event.agent_id || job?.agent_id, model_id: event.model_id || job?.model, created_at: created};
          S.messages.push(message);
        }
        message.content = String(message.content || '') + String(detail.delta || '');
        message.status = 'streaming'; changed = true; continue;
      }
      if (event.event_type === 'message_stream_reset') {
        if (message) { message.content = ''; message.status = 'streaming'; changed = true; }
        continue;
      }
      if (event.event_type === 'message_stream_canceled') {
        if (message) { message.status = 'failed'; changed = true; }
        continue;
      }
      if (event.event_type === 'message_stream_completed' && message) { message.status = 'completed'; changed = true; }
    }
    if (changed) renderChat();
  }

  const baseSendChat = typeof sendChat === 'function' ? sendChat : null;
  sendChat = async function sendChatV9(textOverride) {
    const input = $('#chatInput');
    const text = String(textOverride ?? input?.value ?? '').trim();
    if (!text) return;
    if (!S.session) { if (baseSendChat) return baseSendChat(textOverride); return; }
    if (textOverride == null && input) input.value = '';
    openChat(true);
    const tempId = 'tmp_' + uid();
    const temp = {id: tempId, session_id: S.session, conversation_id: S.session, role: 'user', content: text, status: 'saving', created_at: Date.now() / 1000};
    S.messages.push(temp); renderChat();
    if (typeof setChatBusy === 'function') setChatBusy(true, 'Enviando…');
    const requestId = 'web_' + uid();
    try {
      const selected = $('#chatModel')?.value || 'auto';
      const job = await api('createJobV6', 'POST', {message: text, session_id: S.session, agent_id: null, model: selected, autonomy: $('#chatAutonomy')?.value || 'balanced', idempotency_key: requestId, client_request_id: requestId});
      S.messages = S.messages.filter(message => message.id !== tempId);
      if (job.message) upsertById(S.messages, job.message);
      upsertById(S.jobs, job); S.activeJob = job.id;
      if (typeof setChatBusy === 'function') setChatBusy(true, 'Iniciando…');
      renderChat();
      if (typeof renderJobs === 'function') renderJobs();
      if (typeof renderHomeJobs === 'function') renderHomeJobs();
      if (typeof renderWorkTasks === 'function') renderWorkTasks();
      if (typeof renderOffice === 'function') renderOffice();
      if ($('[data-work-panel="chat"]') && $('[data-work-tab="chat"]')) setWorkTab('chat');
    } catch (error) {
      temp.status = 'failed';
      if (typeof setChatBusy === 'function') setChatBusy(false);
      renderChat(); toast(error, true);
    }
  };

  function scrubSyntheticProgress() {
    $$('.runStripMain small, #workPanelStatus, .compactRow p, #workTasks .panelCard p').forEach(node => {
      const value = node.textContent || '';
      const cleaned = value.replace(/\s*·\s*\d{1,3}%/g, '').replace(/^\d{1,3}%\s*·\s*/g, '');
      if (cleaned !== value) node.textContent = cleaned;
    });
  }

  function chooseInitialRoute() {
    const params = new URLSearchParams(location.search);
    const requested = params.get('view');
    const legacy = params.get('page');
    let route = requested && routeSet.has(requested) ? requested : null;
    if (!route && legacy && ['overview', 'agent', 'leads', 'browser'].includes(legacy)) route = 'office';
    if (!route) route = 'office';
    try { setRoute(route, false); } catch {}
  }

  chooseInitialRoute();
  clearInterval(S.v9StreamPump);
  S.v9StreamPump = setInterval(() => { processStreamEvents(); scrubSyntheticProgress(); }, 90);

  const runtime = $('#runtimeText');
  if (runtime && runtime.textContent === 'Conectando…') runtime.textContent = 'Conectando';
  const internalButton = $('#toggleInternal');
  if (internalButton) {
    internalButton.textContent = 'Oculto';
    internalButton.disabled = true;
    internalButton.setAttribute('aria-label', 'Coordenação interna oculta');
  }

  setTimeout(() => { chooseInitialRoute(); processStreamEvents(); renderChat(); scrubSyntheticProgress(); }, 160);
})();
