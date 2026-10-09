const CACHE='007-platform-v9-91';
const SHELL=['/','/index.html','/ui-v6.css?v=91','/ui-v6.js?v=91','/ui-v7.css?v=91','/ui-v7.js?v=91','/ui-v9.css?v=91','/ui-v9.js?v=91','/ui-v9-office-state.js?v=91','/manifest.webmanifest?v=91','/icon.svg'];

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

  // Navigation and HTML are always network-first. Versioned static assets may use
  // the response cache only as an offline fallback; an old deployment can no longer
  // pin the application shell indefinitely.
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
