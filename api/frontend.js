const HUB='https://huggingface.co/spaces/china12n/007-ai-agent-runtime/resolve/main';
const VERSION='91';
const ROUTES=new Set(['home','office','agents','tasks','automations','projects','browser','files','crm','integrations','notifications','team','settings']);
const ASSETS={
  index:['index.html','text/html; charset=utf-8','no-cache'],
  css:['ui-v6.css','text/css; charset=utf-8','public, max-age=60, s-maxage=120, stale-while-revalidate=180'],
  js:['ui-v6.js','application/javascript; charset=utf-8','public, max-age=60, s-maxage=120, stale-while-revalidate=180'],
  css7:['ui-v7.css','text/css; charset=utf-8','no-cache'],
  js7:['ui-v7.js','application/javascript; charset=utf-8','no-cache'],
  manifest:['manifest.webmanifest','application/manifest+json; charset=utf-8','no-cache'],
  icon:['icon.svg','image/svg+xml; charset=utf-8','public, max-age=86400, s-maxage=604800']
};

function injectV9(html,requestedRoute){
  let out=String(html||'');
  const route=ROUTES.has(String(requestedRoute||''))?String(requestedRoute):'office';
  out=out.replace(/<title>[^<]*<\/title>/i,'<title>007 Workspace</title>');
  out=out.replace(/\/ui-v6\.css\?v=\d+/g,`/ui-v6.css?v=${VERSION}`);
  out=out.replace(/\/ui-v6\.js\?v=\d+/g,`/ui-v6.js?v=${VERSION}`);
  out=out.replace(/\/manifest\.webmanifest\?v=\d+/g,`/manifest.webmanifest?v=${VERSION}`);
  if(out.includes('/ui-v7.css'))out=out.replace(/\/ui-v7\.css\?v=\d+/g,`/ui-v7.css?v=${VERSION}`);
  else out=out.replace('</head>',`  <link rel="stylesheet" href="/ui-v7.css?v=${VERSION}" />\n</head>`);
  if(out.includes('/ui-v9.css'))out=out.replace(/\/ui-v9\.css\?v=\d+/g,`/ui-v9.css?v=${VERSION}`);
  else out=out.replace('</head>',`  <link rel="stylesheet" href="/ui-v9.css?v=${VERSION}" />\n</head>`);
  if(out.includes('/ui-v7.js'))out=out.replace(/\/ui-v7\.js\?v=\d+/g,`/ui-v7.js?v=${VERSION}`);
  else out=out.replace('</body>',`  <script src="/ui-v7.js?v=${VERSION}" defer></script>\n</body>`);
  if(out.includes('/ui-v9.js'))out=out.replace(/\/ui-v9\.js\?v=\d+/g,`/ui-v9.js?v=${VERSION}`);
  else out=out.replace('</body>',`  <script src="/ui-v9.js?v=${VERSION}" defer></script>\n</body>`);
  if(out.includes('/ui-v9-office-state.js'))out=out.replace(/\/ui-v9-office-state\.js\?v=\d+/g,`/ui-v9-office-state.js?v=${VERSION}`);
  else out=out.replace('</body>',`  <script src="/ui-v9-office-state.js?v=${VERSION}" defer></script>\n</body>`);

  // Server-render the requested first screen. This removes the old Home -> Office
  // hydration flash while still preserving explicit deep links on refresh.
  out=out.replace(/class="nav active"/g,'class="nav"').replace(/class="page active"/g,'class="page"');
  out=out.replace(new RegExp(`class="nav" data-route="${route}"`),`class="nav active" data-route="${route}"`);
  out=out.replace(new RegExp(`class="page" data-page="${route}"`),`class="page active" data-page="${route}"`);
  return out;
}

export default async function handler(req,res){
  if(req.method!=='GET'){res.setHeader('Allow','GET');res.status(405).end();return;}
  const key=String(req.query?.asset||'index');
  const spec=ASSETS[key];
  if(!spec){res.status(404).json({error:'Unknown asset'});return;}
  try{
    // Legacy shell/assets still come from the currently running HF Space. Recovery
    // assets are deployed with Vercel itself (see vercel.json), so a preview never
    // depends on production HF already containing code from this branch.
    const upstream=await fetch(`${HUB}/${encodeURIComponent(spec[0])}?download=true&v=${VERSION}`,{
      headers:{Accept:'*/*'},redirect:'follow',signal:AbortSignal.timeout(12000)
    });
    if(!upstream.ok){res.status(upstream.status).json({error:'Frontend asset unavailable',asset:key});return;}
    const body=key==='index'?Buffer.from(injectV9(await upstream.text(),req.query?.view),'utf8'):Buffer.from(await upstream.arrayBuffer());
    res.statusCode=200;
    res.setHeader('Content-Type',spec[1]);
    res.setHeader('Cache-Control',spec[2]);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-007-Frontend','v9-stability-91');
    res.end(body);
  }catch(error){
    res.status(502).json({error:'Frontend asset bridge unavailable',asset:key,message:error?.message||'bridge error'});
  }
}
