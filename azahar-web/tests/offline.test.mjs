import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const source=fs.readFileSync(new URL('../web/offline-sw.js',import.meta.url),'utf8');
function harness(failAsset=false){
  const handlers={}, stores=new Map(); let online=true, network=0;
  const cache={async put(url,response){stores.set(String(url),response)},async match(url){const key=new URL(String(url));key.search='';return stores.get(String(key))?.clone()}};
  const context={URL,Headers,Response,console,self:{location:{href:'https://example.test/offline-sw.js'},clients:{claim:async()=>{}},addEventListener:(type,fn)=>handlers[type]=fn},caches:{open:async()=>cache,keys:async()=>[],delete:async()=>{stores.clear();}},fetch:async url=>{network++;if(!online)throw Error('offline');if(String(url).endsWith('offline-assets.json'))return Response.json(['index.html','engine.wasm']);return new Response('asset',{status:failAsset?404:200});}};
  vm.runInNewContext(source,context);
  return {handlers,stores,offline:()=>online=false,count:()=>network};
}
test('cached page and versioned WASM survive a disconnected network',async()=>{const h=harness();let p;h.handlers.install({waitUntil:v=>p=v});await p;h.offline();const before=h.count();h.handlers.fetch({request:{url:'https://example.test/engine.wasm?v=26',method:'GET',mode:'cors'},respondWith:v=>p=v});const res=await p;assert.equal(await res.text(),'asset');assert.equal(res.headers.get('Cross-Origin-Embedder-Policy'),'require-corp');assert.equal(h.count(),before);h.handlers.fetch({request:{url:'https://example.test/',method:'GET',mode:'navigate'},respondWith:v=>p=v});assert.equal((await p).status,200);});
test('failed precache is removed instead of being reported as offline ready',async()=>{const h=harness(true);let p;h.handlers.install({waitUntil:v=>p=v});await assert.rejects(p);assert.equal(h.stores.size,0);});
test('POST and API responses are never cached by the offline worker',()=>{const h=harness();const respondWith=()=>assert.fail('must not intercept');h.handlers.fetch({request:{url:'https://example.test/api/release',method:'GET'},respondWith});h.handlers.fetch({request:{url:'https://example.test/index.html',method:'POST'},respondWith});});
