const { chromium } = require('playwright');
const { createServer } = require('node:http');
const { readFile, mkdir } = require('node:fs/promises');
const { join } = require('node:path');
const assert = require('node:assert/strict');

// Exercise the committed UI with the existing runtime's read-only endpoints.
// POSTs are blocked so this test cannot send messages, change settings or create jobs.
const upstream = 'https://v0-aa-delta-puce.vercel.app';
async function main() {
  const { default: frontend } = await import('../api/frontend.js');
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET') { res.writeHead(405).end(); return; }
        if (url.pathname === '/api/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': connected\n\n'); return; }
        const response = await fetch(upstream + url.pathname + url.search, { signal: AbortSignal.timeout(20000) });
        res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') || 'application/json' });
        res.end(Buffer.from(await response.arrayBuffer())); return;
      }
      if (url.pathname === '/' || url.pathname === '/office') {
        req.query = { view: 'office' }; res.status = n => { res.statusCode = n; return res; }; res.json = v => res.end(JSON.stringify(v));
        await frontend(req, res); return;
      }
      const file = url.pathname.slice(1);
      if (!/^[\w.-]+$/.test(file)) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type', file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/json');
      res.end(await readFile(join(process.cwd(), 'hf-space', file)));
    } catch (e) { res.writeHead(502).end(JSON.stringify({ error: e.message })); }
  });
  await new Promise(resolve => server.listen(4173, '127.0.0.1', resolve));
  await mkdir('/tmp/office-evidence', { recursive: true });
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  try {
    for (const mode of ['webgl', 'software']) {
      const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, hasTouch: true, serviceWorkers: 'block' });
      if (mode === 'software') await context.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (kind, ...args) { return /webgl/.test(kind) ? null : original.call(this, kind, ...args); };
      });
      const page = await context.newPage(); const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto('http://127.0.0.1:4173/office', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelectorAll('.office3dAgent').length === 4, { timeout: 35000 });
      await page.waitForFunction(() => !!document.querySelector('.office3dAgent')?.style.transform);
      assert.equal(await page.title(), '007 Workspace');
      const assignedStation = await page.locator('.office3dAgent').first().getAttribute('style');
      await page.evaluate(() => window.S.agents.reverse());
      await page.waitForTimeout(1500);
      assert.equal(await page.locator('.office3dAgent').first().getAttribute('style'), assignedStation, 'Agent keeps its desk when backend order changes');
      await page.evaluate(() => window.S.agents.reverse());
      for (const [name, width, height] of [['desktop',1365,900],['portrait',390,844],['landscape',844,390]]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(350);
        const geometry = await page.evaluate(() => {
          const r = document.querySelector('#office3dCanvas').getBoundingClientRect();
          return { w: r.width, h: r.height, viewport: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth + 1 };
        });
        assert.equal(geometry.overflow, false, name + ': horizontal overflow');
        assert.ok(Math.abs(geometry.w - width) < 2 && Math.abs(geometry.h - height) < 2, JSON.stringify(geometry));
        assert.equal(await page.locator('#office3dCoffee').count(), 0, 'No manual coffee control');
        if (name === 'portrait') {
          const sizes = await page.locator('.office3dAgent').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().width));
          assert.ok(sizes.every(w => w <= 80), 'Agent labels stay compact: ' + sizes);
        }
        await page.evaluate(() => {
          window.S.coordination.push({ id: 'visual-coordination-test-' + Date.now(), event_type: 'delegation', from_agent_id: window.S.agents[0].id,
            to_agent_id: window.S.agents[1].id, summary: 'Podemos revisar esta etapa juntos.', created_at: Date.now() / 1000 });
        });
        const expectedBubble=page.locator('.office3dAgent').first().locator('.office3dBubble');
        await page.waitForFunction(() => document.querySelector('.office3dAgent .office3dBubble')?.textContent?.includes('Podemos revisar esta etapa juntos.'));
        assert.ok((await expectedBubble.innerText()).includes('Podemos revisar esta etapa juntos.'), 'Visible speech reflects the persisted exchange');
        await page.screenshot({ path: '/tmp/office-evidence/' + mode + '-' + name + '-scene.png' });
        await page.locator('.office3dAgent').first().tap();
        await page.waitForFunction(() => document.querySelector('#workPanel').classList.contains('open'));
        await page.waitForFunction(() => { const r=document.querySelector('#workPanel').getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1; });
        await page.locator('#conversationButton').tap();
        await page.locator('#conversationDrawer.open').waitFor({ state: 'visible' });
        await page.locator('#conversationButton').tap();
        await page.locator('#conversationDrawer').waitFor({ state: 'hidden' });
        assert.ok((await page.locator('#chatInput').boundingBox()).width > 220, 'Chat composer must occupy the drawer width');
        await page.evaluate(() => {
          const h=document.querySelector('#chatMessages');
          window.S.messages=Array.from({length:24},(_,i)=>({id:'scroll-fixture-'+i,role:'assistant',content:'Mensagem de teste '+i+' '.repeat(180),created_at:Date.now()/1000+i}));
          renderChat();h.scrollTop=90;
          window.S.messages.push({id:'scroll-fixture-new',role:'assistant',content:'Atualização sem deslocar a leitura',created_at:Date.now()/1000+30});
          renderChat();
        });
        assert.equal(await page.locator('#chatMessages').evaluate(h=>Math.round(h.scrollTop)),90,'Live chat preserves manual scroll position');
        await page.screenshot({ path: '/tmp/office-evidence/' + mode + '-' + name + '-chat.png' });
        await page.locator('#minimizeChat').tap();
        await page.waitForFunction(() => {const r=document.querySelector('#workPanel').getBoundingClientRect();return r.right<=0||r.top>=innerHeight});
        await page.waitForFunction(() => !document.querySelector('#workPanel').classList.contains('open'));
        for (const [id, tab] of [['office3dTasks','tasks'],['office3dBrowser','browser']]) {
          await page.locator('#' + id).tap();
          await page.waitForFunction(tab => document.querySelector('[data-work-panel="' + tab + '"]').classList.contains('active'), tab);
          if(tab==='browser'){
            assert.ok(await page.locator('#workBrowserAddress').isVisible(),'Browser address is available inside office drawer');
            await page.locator('#workBrowserAddress').fill('https://example.org');
            await page.evaluate(()=>{window.S.browser={...window.S.browser,url:'https://agent.example'};renderWorkBrowser()});
            assert.equal(await page.locator('#workBrowserAddress').inputValue(),'https://example.org','Polling cannot overwrite the address being edited');
          }
          await page.locator('#minimizeChat').tap();
        await page.waitForFunction(() => {const r=document.querySelector('#workPanel').getBoundingClientRect();return r.right<=0||r.top>=innerHeight});
        }
        const before = await page.locator('.office3dAgent').first().getAttribute('style');
        const startX = width * (name === 'portrait' ? .1 : .7), endX = width * (name === 'portrait' ? .5 : .4);
        assert.equal(await page.evaluate(([x,y]) => document.elementFromPoint(x,y)?.id, [startX,height*.84]), 'office3dCanvas');
        await page.mouse.move(startX, height * .84); await page.mouse.down();
        await page.mouse.move(endX, height * .84, { steps: 8 }); await page.mouse.up();
        await page.waitForTimeout(300);
        assert.notEqual(await page.locator('.office3dAgent').first().getAttribute('style'), before, 'camera must rotate');
        await page.screenshot({ path: '/tmp/office-evidence/' + mode + '-' + name + '.png' });
        console.log('PASS', mode, name, '4 live agents, coordination speech, chat, close, tasks, browser, rotation, bounds');
      }
      assert.deepEqual(errors, [], 'No app runtime errors');
      await context.close();
    }
  } finally { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
main().catch(e => { console.error(e); process.exit(1); });
