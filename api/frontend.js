const HUB = 'https://huggingface.co/spaces/china12n/007-ai-agent-runtime/resolve/main';
const ASSETS = {
  index: ['index.html','text/html; charset=utf-8','no-cache'],
  css: ['ui-v6.css','text/css; charset=utf-8','public, max-age=300, s-maxage=86400, stale-while-revalidate=604800'],
  js: ['ui-v6.js','application/javascript; charset=utf-8','public, max-age=300, s-maxage=86400, stale-while-revalidate=604800'],
  manifest: ['manifest.webmanifest','application/manifest+json; charset=utf-8','public, max-age=300, s-maxage=86400'],
  sw: ['sw.js','application/javascript; charset=utf-8','no-cache'],
  icon: ['icon.svg','image/svg+xml; charset=utf-8','public, max-age=86400, s-maxage=604800'],
};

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
    const upstream = await fetch(`${HUB}/${encodeURIComponent(spec[0])}?download=true`, {
      headers: {Accept:'*/*'},
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok) {
      res.status(upstream.status).json({error:'Frontend asset unavailable',asset:key});
      return;
    }
    const body = Buffer.from(await upstream.arrayBuffer());
    res.statusCode = 200;
    res.setHeader('Content-Type', spec[1]);
    res.setHeader('Cache-Control', spec[2]);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.end(body);
  } catch (error) {
    res.status(502).json({error:'Frontend asset bridge unavailable',asset:key});
  }
}
