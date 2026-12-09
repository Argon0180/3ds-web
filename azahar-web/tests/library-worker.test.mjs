import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import worker, {normalizePassphrase} from '../../cloudflare/library-worker.js';

const PASS='ABCD-EFGH-JKLM-NPQR-STUV-WXYZ';
const seen=[];
const env={
  LIBRARY_PASS_SHA256:createHash('sha256').update(normalizePassphrase(PASS)).digest('hex'),
  LIBRARY_SESSION_KEY:'k'.repeat(48),
  ASSETS:{fetch:async req=>{seen.push(req);const p=new URL(req.url).pathname;
    if(p==='/library/index.json')return new Response('{"items":[]}',{headers:{'Cache-Control':'public, max-age=31536000'}});
    if(p==='/library/0123abcd/0000.bin')return new Response('PART',{headers:{'Content-Length':'4'}});
    if(p==='/licenses/a.txt')return new Response('license');
    return new Response('nope',{status:404});}},
};
const O='https://lib.test';
const call=(path,init={},e=env)=>worker.fetch(new Request(O+path,init),e);
async function login(pass=PASS,headers={Origin:O}){
  return call('/auth/login',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify({passphrase:pass})});
}
const cookieOf=res=>res.headers.get('Set-Cookie').split(';')[0];

test('without a session no list, manifest or part is served, whatever the spelling of the path',async()=>{
  seen.length=0;
  for(const p of ['/library/index.json','/library/0123abcd/manifest.json','/library/0123abcd/0000.bin','/Library/index.json','/LIBRARY/0123abcd/0000.bin','/library','/library/','/library.json'])
    assert.ok([401,404].includes((await call(p)).status),p);
  for(const p of ['/%6Cibrary/index.json','/library%2Findex.json','/x/../library/index.json','//library/index.json','/library/./index.json','/library\\index.json'])
    assert.equal((await worker.fetch(new Request(O+'/'),env).then(()=>call(p))).status>=400,true,p);
  assert.equal(seen.filter(r=>new URL(r.url).pathname.toLowerCase().includes('library')).length,0,'asset store never asked');
});
test('wrong passphrase, cross-site login and missing secrets are refused',async()=>{
  assert.equal((await login('WRONG')).status,401);
  assert.equal((await login(PASS,{Origin:'https://evil.test'})).status,403);
  assert.equal((await login(PASS,{})).status,403);
  assert.equal((await call('/library/index.json',{},{ASSETS:env.ASSETS})).status,503);
  assert.equal((await call('/auth/login',{method:'POST',headers:{Origin:O},body:'{}'},{...env,LIBRARY_PASS_SHA256:''})).status,503);
});
test('a valid login sets a host-only, HttpOnly, Secure, SameSite=Strict cookie and unlocks the library',async()=>{
  const res=await login(PASS.toLowerCase().replace(/-/g,' '));
  assert.equal(res.status,200);
  const set=res.headers.get('Set-Cookie');
  for(const flag of ['__Host-gb3ds_lib=','Path=/','Secure','HttpOnly','SameSite=Strict']) assert.ok(set.includes(flag),flag);
  seen.length=0;
  const part=await call('/library/0123abcd/0000.bin',{headers:{Cookie:cookieOf(res),Range:'bytes=0-1','If-None-Match':'x'}});
  assert.equal(part.status,200); assert.equal(await part.text(),'PART');
  assert.equal(part.headers.get('Cache-Control'),'private, no-store, max-age=0');
  assert.equal(part.headers.get('Content-Type'),'application/octet-stream');
  assert.equal(seen[0].headers.get('Cookie'),null,'cookie not forwarded'); assert.equal(seen[0].headers.get('Range'),null);
  const index=await call('/library/index.json',{headers:{Cookie:cookieOf(res)}});
  assert.equal(index.headers.get('Cache-Control'),'private, no-store, max-age=0','public cache header replaced');
  assert.equal((await call('/auth/status',{headers:{Cookie:cookieOf(res)}}).then(r=>r.json())).loggedIn,true);
  assert.equal((await call('/library/0123abcd/0000.bin',{method:'POST',headers:{Cookie:cookieOf(res)}})).status,405);
});
test('tampered, expired or foreign-key cookies are rejected; logout clears the cookie',async()=>{
  const good=cookieOf(await login());
  const [name,value]=good.split('='); const [v,exp,sig]=value.split('.');
  for(const c of [`${name}=${v}.${Number(exp)+1}.${sig}`,`${name}=${v}.${exp}.${sig.slice(0,-2)}AA`,`${name}=v1.1.${sig}`,`${name}=`])
    assert.equal((await call('/library/index.json',{headers:{Cookie:c}})).status,401,c);
  assert.equal((await call('/library/index.json',{headers:{Cookie:good}},{...env,LIBRARY_SESSION_KEY:'z'.repeat(48)})).status,401);
  const out=await call('/auth/logout',{method:'POST',headers:{Origin:O,Cookie:good}});
  assert.match(out.headers.get('Set-Cookie'),/Max-Age=0/);
});
test('other non-exempt paths pass through to static assets',async()=>{
  const res=await call('/licenses/a.txt'); assert.equal(await res.text(),'license'); assert.equal(res.headers.get('X-GB3DS-Gate'),'1');
});
