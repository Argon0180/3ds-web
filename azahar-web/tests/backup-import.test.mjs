import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSaveArchive} from '../web/gaemboy3ds-archive.js';
import {parseBackup} from '../web/parse-backup.js';
const make = async name => new Uint8Array(await createSaveArchive([{name,data:new Uint8Array([1,2,3]),modified:new Date()}]).arrayBuffer());
test('exported Japanese save survives import byte-for-byte',async()=>{ const b=await make('Azahar/sdmc/セーブ.dat'); const [e]=parseBackup(b.buffer); assert.equal(e.name,'Azahar/sdmc/セーブ.dat'); assert.deepEqual([...e.data],[1,2,3]); });
test('corruption and truncated archives are rejected',async()=>{ const b=await make('Azahar/a'); const c=b.slice(); c[38]^=1; assert.throws(()=>parseBackup(c.buffer)); assert.throws(()=>parseBackup(b.slice(0,-1).buffer)); });
test('unsafe destination from an otherwise valid export is rejected',async()=>{ const b=await make('C:/evil'); assert.throws(()=>parseBackup(b.buffer)); });
