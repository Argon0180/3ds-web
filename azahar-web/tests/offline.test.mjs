import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const template=fs.readFileSync(new URL('../web/offline-sw.js',import.meta.url),'utf8');

// Shared browser state (Cache Storage, clients) with one service worker script per version.
function browser(){
  const caches=new Map(); let online=true, network=0, failAsset=false;
  const clients=[{id:'page-old'}];
  const cacheFor=(name)=>{if(!caches.has(name))caches.set(name,new Map());const m=caches.get(name);return{
    async put(url,res){m.set(String(url),await res.text().then(t=>({t,h:[...res.headers]})))},
    async match(url,opts){const k=new URL(String(url));if(opts?.ignoreSearch)k.search='';const e=m.get(String(k));return e?new Response(e.t,{headers:e.h}):undefined}};};
  const storage={open:async n=>cacheFor(n),has:async n=>caches.has(n),keys:async()=>[...caches.keys()],delete:async n=>caches.delete(n)};
  function sw(version,files={'index.html':`page ${version}`,'engine.js':`engine ${version}`}){
    const handlers={}; let skipped=0;
    const self={location:{href:'https://example.test/offline-sw.js'},skipWaiting:async()=>{skipped++},
      clients:{claim:async()=>{},matchAll:async()=>clients},addEventListener:(t,fn)=>handlers[t]=fn};
    const fetch=async url=>{network++;if(!online)throw Error('offline');const u=new URL(String(url));
      if(u.pathname==='/offline-assets.json')return Response.json(Object.keys(files));
      const name=u.pathname.slice(1);return files[name]&&!failAsset?new Response(files[name]):new Response('missing',{status:404});};
    vm.runInNewContext(template.replace('__BUILD_VERSION__',version),{URL,Headers,Response,console,self,caches:storage,fetch});
    const run=async(type,event)=>{let p;handlers[type]({waitUntil:v=>p=v,respondWith:v=>p=v,...event});return p;};
    return {handlers,run,skipped:()=>skipped};
  }
  const get=async(w,url,extra={})=>{const r=await w.run('fetch',{request:{url,method:'GET',mode:extra.mode||'cors'},clientId:extra.clientId||'',resultingClientId:extra.resultingClientId||''});return r&&r.text();};
  return {caches,sw,get,offline:()=>online=false,online:()=>online=true,count:()=>network,fail:()=>failAsset=true};
}

test('cached page and versioned assets survive a disconnected network',async()=>{
  const b=browser(); const w=b.sw('aaa'); await w.run('install'); await w.run('activate');
  b.offline(); const before=b.count();
  assert.equal(await b.get(w,'https://example.test/engine.js?v=aaa'),'engine aaa');
  assert.equal(await b.get(w,'https://example.test/',{mode:'navigate'}),'page aaa');
  assert.equal(b.count(),before);
});
test('failed precache is removed instead of being reported as offline ready',async()=>{
  const b=browser(); b.fail(); const w=b.sw('aaa'); await assert.rejects(w.run('install')); assert.equal(b.caches.has('3ds-web-aaa'),false);
});
test('POST, API and private library requests are never handled by the offline worker',()=>{
  const b=browser(); const w=b.sw('aaa'); const respondWith=()=>assert.fail('must not intercept');
  for(const url of ['https://example.test/api/release','https://example.test/library/index.json','https://example.test/Library/x/0001.bin','https://example.test/auth/status','https://example.test/library.json'])
    w.handlers.fetch({request:{url,method:'GET'},respondWith});
  w.handlers.fetch({request:{url:'https://example.test/index.html',method:'POST'},respondWith});
});
test('a new version waits after install and switches only on the page request',async()=>{
  const b=browser(); const v1=b.sw('aaa'); await v1.run('install'); await v1.run('activate');
  const v2=b.sw('bbb'); await v2.run('install');
  assert.equal(v2.skipped(),0,'install must not skip waiting');
  let reply=null; await v2.run('message',{data:{type:'skip-waiting'},ports:[{postMessage:m=>reply=m}]});
  assert.equal(v2.skipped(),1); assert.equal(reply.version,'bbb');
});
test('pages of the previous version keep their own files after the switch; older caches are removed',async()=>{
  const b=browser(); const v1=b.sw('aaa'); await v1.run('install'); await v1.run('activate');
  b.caches.set('3ds-web-ancient',new Map());
  const v2=b.sw('bbb'); await v2.run('install'); await v2.run('activate');
  assert.ok(b.caches.has('3ds-web-aaa'),'previous version kept'); assert.ok(!b.caches.has('3ds-web-ancient'),'older removed');
  b.offline();
  assert.equal(await b.get(v2,'https://example.test/engine.js?v=aaa'),'engine aaa','versioned URL of the old page');
  assert.equal(await b.get(v2,'https://example.test/engine.js',{clientId:'page-old'}),'engine aaa','unversioned URL from an old client');
  assert.equal(await b.get(v2,'https://example.test/engine.js?v=bbb'),'engine bbb');
  assert.equal(await b.get(v2,'https://example.test/',{mode:'navigate',resultingClientId:'page-new'}),'page bbb','reload gets the new page');
  assert.equal(await b.get(v2,'https://example.test/engine.js',{clientId:'page-new'}),'engine bbb');
  b.online(); const v3=b.sw('ccc'); await v3.run('install'); await v3.run('activate');
  assert.ok(!b.caches.has('3ds-web-aaa')); assert.ok(b.caches.has('3ds-web-bbb')); assert.ok(b.caches.has('3ds-web-ccc'));
});
test('cache cleanup never touches anything but the 3ds-web-* code caches',async()=>{
  const b=browser(); b.caches.set('other-app',new Map()); const v1=b.sw('aaa'); await v1.run('install'); await v1.run('activate');
  assert.ok(b.caches.has('other-app')); assert.ok(b.caches.has('3ds-web-meta'));
});
