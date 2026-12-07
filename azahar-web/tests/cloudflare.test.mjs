import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../cloudflare/worker.js';
test('game uploads never touch D1',async()=>{const res=await worker.fetch(new Request('https://test/api/release',{method:'POST',body:'ROM'}),{});assert.equal(res.status,405);});
test('metadata is one bounded query; absent binding fails closed',async()=>{assert.equal((await worker.fetch(new Request('https://test/api/release'),{})).status,503);let queries=0;const env={DB:{prepare(sql){assert.match(sql,/WHERE id = 1$/);queries++;return{first:async()=>({version:'test'})};}}};const res=await worker.fetch(new Request('https://test/api/release'),env);assert.deepEqual(await res.json(),{version:'test'});assert.equal(queries,1);});
