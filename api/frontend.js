import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
const VERSION='114';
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

function script(out,path){
  const escaped=path.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  if(out.includes(path))return out.replace(new RegExp(escaped+'\\?v=\\d+','g'),`${path}?v=${VERSION}`);
  return out.replace('</body>',`  <script src="${path}?v=${VERSION}" defer></script>\n</body>`);
}
function injectV9(html,requestedRoute){
  let out=String(html||'');
  const chatFirst=!requestedRoute;
  const route=ROUTES.has(String(requestedRoute||''))?String(requestedRoute):'office';
  if(chatFirst)out=out.replace('<body>','<body class="chatFirst">');
  out=out.replace(/<title>[^<]*<\/title>/i,'<title>Octopus — Agent Workspace</title>');
  out=out.replace(/\/ui-v6\.css\?v=\d+/g,`/ui-v6.css?v=${VERSION}`);
  out=out.replace(/\/ui-v6\.js\?v=\d+/g,`/ui-v6.js?v=${VERSION}`);
  out=out.replace(/\/manifest\.webmanifest\?v=\d+/g,`/manifest.webmanifest?v=${VERSION}`);
  if(out.includes('/ui-v7.css'))out=out.replace(/\/ui-v7\.css\?v=\d+/g,`/ui-v7.css?v=${VERSION}`);
  else out=out.replace('</head>',`  <link rel="stylesheet" href="/ui-v7.css?v=${VERSION}" />\n</head>`);
  if(out.includes('/ui-v9.css'))out=out.replace(/\/ui-v9\.css\?v=\d+/g,`/ui-v9.css?v=${VERSION}`);
  else out=out.replace('</head>',`  <link rel="stylesheet" href="/ui-v9.css?v=${VERSION}" />\n</head>`);
  if(out.includes('/ui-v10-office.css'))out=out.replace(/\/ui-v10-office\.css\?v=\d+/g,`/ui-v10-office.css?v=${VERSION}`);
  else out=out.replace('</head>',`  <link rel="stylesheet" href="/ui-v10-office.css?v=${VERSION}" />\n</head>`);
  out=out.replace('</head>',`  <link rel="stylesheet" href="/ui-v11-premium.css?v=${VERSION}" />\n</head>`);
  out=out.replace('</head>',`  <link rel="stylesheet" href="/ui-v12-chat-first.css?v=${VERSION}" />\n</head>`);
  out=out.replace('</head>',`  <link rel="stylesheet" href="/ui-v13-css-symbols.css?v=${VERSION}" />\n</head>`);
  out=script(out,'/ui-v7.js');
  out=script(out,'/ui-v9.js');
  out=script(out,'/ui-v9-chat.js');
  out=script(out,'/ui-v9-office-state.js');
  out=script(out,'/ui-v10-office-3d.js');
  out=script(out,'/ui-v11-voice.js');
  // Keep these entry points in sync even while the legacy shell HTML still comes from HF.
  out=out.replace(
    '<div class="pageHeadActions"><button class="softBtn" data-route="browser">Abrir Browser</button><button class="softBtn" data-compose="1">Dar tarefa</button></div>',
    '<div class="pageHeadActions"><button class="accentBtn" id="officeTalkTeam">Falar com a equipe</button><button class="softBtn" data-route="agents">Ver agentes</button><button class="softBtn" data-route="browser">Abrir Browser</button><button class="softBtn" data-compose="1">Dar tarefa</button></div>'
  );
  out=out.replace('<div class="workHead"><div><b>Assistente</b>', '<div class="workHead"><div><b id="workPanelTitle">Equipe</b>');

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
    // Serve the shell from this exact deployment, independently of HF availability.
    const asset=await readFile(join(process.cwd(),'hf-space',spec[0]));
    const body=key==='index'?Buffer.from(injectV9(asset.toString('utf8'),req.query?.view),'utf8'):asset;
    res.statusCode=200;
    res.setHeader('Content-Type',spec[1]);
    res.setHeader('Cache-Control',spec[2]);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-007-Frontend','v10-office-99');
    res.end(body);
  }catch(error){
    res.status(502).json({error:'Frontend asset bridge unavailable',asset:key,message:error?.message||'bridge error'});
  }
}
