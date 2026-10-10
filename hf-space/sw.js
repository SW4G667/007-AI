const CACHE='007-platform-v10-100';
const SHELL=['/','/office','/ui-v6.css?v=100','/ui-v6.js?v=100','/ui-v7.css?v=100','/ui-v7.js?v=100','/ui-v9.css?v=100','/ui-v9.js?v=100','/ui-v9-chat.js?v=100','/ui-v9-office-state.js?v=100','/ui-v10-office.css?v=100','/ui-v10-office-3d.js?v=100','/manifest.webmanifest?v=100','/icon.svg'];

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
  event.respondWith(
    fetch(request,{cache:navigation?'no-store':'no-cache'})
      .then(response=>{
        if(response.ok)caches.open(CACHE).then(cache=>cache.put(request,response.clone()));
        return response;
      })
      .catch(async()=>{
        const cached=await caches.match(request);
        if(cached)return cached;
        if(navigation)return caches.match('/');
        return Response.error();
      })
  );
});


