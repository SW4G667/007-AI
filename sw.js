const CACHE='007-platform-v8-80';
const SHELL=['/','/index.html','/ui-v6.css?v=80','/ui-v6.js?v=80','/ui-v7.css?v=80','/ui-v7.js?v=80','/ui-v8.css?v=80','/ui-v8.js?v=80','/manifest.webmanifest?v=80','/icon.svg'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const r=e.request;
  if(r.method!=='GET')return;
  const u=new URL(r.url);
  if(u.origin!==self.location.origin||u.pathname.startsWith('/api/'))return;
  const isNavigation=r.mode==='navigate';
  e.respondWith(fetch(r,{cache:isNavigation?'no-store':'default'}).then(res=>{
    if(res.ok)caches.open(CACHE).then(c=>c.put(r,res.clone()));
    return res;
  }).catch(async()=>await caches.match(r)||(isNavigation?caches.match('/index.html'):Response.error())));
});
