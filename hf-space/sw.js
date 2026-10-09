const CACHE='007-platform-v8-81';
const SHELL=['/','/index.html','/ui-v6.css?v=81','/ui-v6.js?v=81','/ui-v7.css?v=81','/ui-v7.js?v=81','/manifest.webmanifest?v=81','/icon.svg'];

self.addEventListener('install',event=>{
  event.waitUntil(
    caches.open(CACHE)
      .then(cache=>cache.addAll(SHELL))
      .then(()=>self.skipWaiting())
  );
});

self.addEventListener('activate',event=>{
  event.waitUntil(
    caches.keys()
      .then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key))))
      .then(()=>self.clients.claim())
  );
});

self.addEventListener('fetch',event=>{
  const request=event.request;
  if(request.method!=='GET')return;
  const url=new URL(request.url);
  if(url.origin!==self.location.origin||url.pathname.startsWith('/api/'))return;
  const navigation=request.mode==='navigate';

  // Network-first keeps UI fixes fresh. Cache is only a PWA/offline fallback.
  event.respondWith(
    fetch(request,{cache:navigation?'no-store':'no-cache'})
      .then(response=>{
        if(response.ok)caches.open(CACHE).then(cache=>cache.put(request,response.clone()));
        return response;
      })
      .catch(async()=>{
        const cached=await caches.match(request);
        if(cached)return cached;
        if(navigation)return caches.match('/index.html');
        return Response.error();
      })
  );
});
