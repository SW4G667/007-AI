(() => {
  const addNav = (page, icon, label, beforePage = 'analytics') => {
    if (document.querySelector(`[data-page="${page}"]`)) return;
    const nav = document.querySelector('#nav');
    if (!nav) return;
    const button = document.createElement('button');
    button.className = 'navbtn';
    button.dataset.page = page;
    button.innerHTML = `${icon} <span>${label}</span>`;
    const before = nav.querySelector(`[data-page="${beforePage}"]`);
    if (before) nav.insertBefore(button, before); else nav.appendChild(button);
    button.addEventListener('click', () => gotoPage(page));
  };

  addNav('payments', '▰', 'Pagamentos');
  addNav('finance', '◒', 'Financeiro');

  const root = document.querySelector('#dynamicPages');
  if (root && !document.querySelector('#page-payments')) {
    root.insertAdjacentHTML('beforeend', `
      <section class="page" id="page-payments">
        <div class="pageTitle"><div><h1>Pagamentos</h1><p>Estado do checkout e do provedor de cobrança.</p></div><span class="pill" id="paymentPill">MagnusPay</span></div>
        <div class="grid2">
          <div class="card"><h2>MagnusPay</h2><div id="paymentState" class="kv"><div><span>Status</span><b>Verificando…</b></div></div><p class="muted">A interface foi preparada para PIX copia e cola, sem QR Code.</p></div>
          <div class="card"><h2>Fluxo de entrega</h2><p class="muted">Pagamento confirmado → tarefa de produção → projeto → ZIP disponível para entrega.</p><div class="notice warn">Cobranças reais permanecem desativadas neste runtime. A ativação de produção exige uma conta de comerciante elegível e um responsável adulto.</div></div>
        </div>
      </section>
      <section class="page" id="page-finance">
        <div class="pageTitle"><div><h1>Financeiro</h1><p>Métricas operacionais do funil, sem movimentação de dinheiro pelo painel.</p></div></div>
        <div class="stats" id="financeStats"></div>
      </section>`);
  }

  async function loadPaymentStatus() {
    const state = document.querySelector('#paymentState');
    if (!state) return;
    try {
      const p = await api('paymentsStatus');
      state.innerHTML = `
        <div><span>Provedor</span><b>${esc(p.provider || 'MagnusPay')}</b></div>
        <div><span>Produção</span><b>${p.live_enabled ? 'Ativa' : 'Desativada'}</b></div>
        <div><span>Formato PIX</span><b>${esc(p.display_mode || 'pix-copy-paste')}</b></div>`;
    } catch (error) {
      state.innerHTML = `<div><span>Status</span><b>${esc(error.message)}</b></div>`;
    }
  }

  function renderFinance() {
    const el = document.querySelector('#financeStats');
    if (!el) return;
    const leads = Number(S?.metrics?.leads || S?.leads?.length || 0);
    const qualified = Number(S?.metrics?.qualified || (S?.leads || []).filter(x => Number(x.score) >= 70).length || 0);
    const projects = Number(S?.projects?.length || 0);
    const tasks = Number(S?.metrics?.tasks || S?.tasks?.length || 0);
    el.innerHTML = `
      <article><span>♟</span><div><small>Leads</small><strong>${leads}</strong><p>no CRM</p></div></article>
      <article><span>✓</span><div><small>Qualificados</small><strong>${qualified}</strong><p>score ≥ 70</p></div></article>
      <article><span>⬡</span><div><small>Projetos</small><strong>${projects}</strong><p>gerados</p></div></article>
      <article><span>▤</span><div><small>Tarefas</small><strong>${tasks}</strong><p>processadas</p></div></article>`;
  }

  const originalGoto = gotoPage;
  gotoPage = function(id) {
    originalGoto(id);
    if (id === 'payments') loadPaymentStatus();
    if (id === 'finance') renderFinance();
  };

  async function reconcileEmailIntegration() {
    try {
      const e = await api('emailStatus');
      if (!S.integrations) S.integrations = {};
      S.integrations.email = {
        connected: !!e.connected,
        mode: 'SMTP/IMAP com senha de aplicativo',
        provider: e.connected ? (e.email || 'E-mail') : 'não configurado'
      };
      if (typeof renderIntegrations === 'function') renderIntegrations();
    } catch (_) {}
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  setTimeout(() => {
    reconcileEmailIntegration();
    loadPaymentStatus();
    renderFinance();
  }, 1200);
})();
