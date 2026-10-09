const CACHE='007-platform-v6-40';
const SHELL=['/','/index.html','/ui-v6.css?v=40','/ui-v6.js?v=40','/manifest.webmanifest?v=40','/icon.svg'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET')return;const u=new URL(r.url);if(u.origin!==self.location.origin||u.pathname.startsWith('/api/'))return;e.respondWith(fetch(r).then(res=>{if(res.ok)caches.open(CACHE).then(c=>c.put(r,res.clone()));return res}).catch(async()=>await caches.match(r)||(r.mode==='navigate'?caches.match('/index.html'):Response.error())))})
