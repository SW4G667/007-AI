const CACHE='007-ai-shell-v33';
const SHELL=['/','/index.html','/ui-v5.css?v=33','/ui-v5.js?v=33','/manifest.webmanifest?v=33','/icon.svg'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET')return;const u=new URL(r.url);if(u.origin!==self.location.origin||u.pathname.startsWith('/api/'))return;e.respondWith(fetch(r).then(res=>{if(res.ok)caches.open(CACHE).then(c=>c.put(r,res.clone()));return res}).catch(async()=>await caches.match(r)||await caches.match(u.pathname+u.search)||r.mode==='navigate'&&await caches.match('/index.html')||Response.error()))});
