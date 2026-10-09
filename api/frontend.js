const HUB = 'https://huggingface.co/spaces/china12n/007-ai-agent-runtime/resolve/main';
const ASSETS = {
  index: ['index.html','text/html; charset=utf-8','no-cache'],
  css: ['ui-v6.css','text/css; charset=utf-8','public, max-age=120, s-maxage=300, stale-while-revalidate=600'],
  js: ['ui-v6.js','application/javascript; charset=utf-8','public, max-age=120, s-maxage=300, stale-while-revalidate=600'],
  css7: ['ui-v7.css','text/css; charset=utf-8','public, max-age=120, s-maxage=300, stale-while-revalidate=600'],
  js7: ['ui-v7.js','application/javascript; charset=utf-8','public, max-age=120, s-maxage=300, stale-while-revalidate=600'],
  manifest: ['manifest.webmanifest','application/manifest+json; charset=utf-8','public, max-age=120, s-maxage=300'],
  sw: ['sw.js','application/javascript; charset=utf-8','no-cache'],
  icon: ['icon.svg','image/svg+xml; charset=utf-8','public, max-age=86400, s-maxage=604800'],
};

function injectV7(html) {
  let out = String(html || '');
  if (!out.includes('/ui-v7.css')) {
    out = out.replace('</head>', '  <link rel="stylesheet" href="/ui-v7.css?v=50" />\n</head>');
  }
  if (!out.includes('/ui-v7.js')) {
    out = out.replace('</body>', '  <script src="/ui-v7.js?v=50" defer></script>\n</body>');
  }
  return out.replace(/<title>[^<]*<\/title>/i, '<title>007 Workspace V7</title>');
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow','GET');
    res.status(405).end();
    return;
  }
  const key = String(req.query?.asset || 'index');
  const spec = ASSETS[key];
  if (!spec) {
    res.status(404).json({error:'Unknown asset'});
    return;
  }
  try {
    const upstream = await fetch(`${HUB}/${encodeURIComponent(spec[0])}?download=true&v=50`, {
      headers: {Accept:'*/*'},
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
    if (!upstream.ok) {
      res.status(upstream.status).json({error:'Frontend asset unavailable',asset:key});
      return;
    }
    let body;
    if (key === 'index') body = Buffer.from(injectV7(await upstream.text()), 'utf8');
    else body = Buffer.from(await upstream.arrayBuffer());
    res.statusCode = 200;
    res.setHeader('Content-Type', spec[1]);
    res.setHeader('Cache-Control', spec[2]);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-007-Frontend','v7');
    res.end(body);
  } catch (error) {
    res.status(502).json({error:'Frontend asset bridge unavailable',asset:key});
  }
}
