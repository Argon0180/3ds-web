import test from 'node:test';
import assert from 'node:assert/strict';

let Processor;
globalThis.AudioWorkletProcessor = class {
  constructor() {
    this.sent = [];
    this.port = { postMessage: (m) => this.sent.push(m), onmessage: null };
  }
};
globalThis.registerProcessor = (_name, processor) => { Processor = processor; };
const { createAudioController, describeAudio, FIX_GESTURES, LEGACY_GESTURES } = await import('../web/gaemboy3ds-audio.js');

const STATE = 64;
const RING = 1024;
const RING_FRAMES = 4096;
function makeRing(frames, value) {
  const buffer = new SharedArrayBuffer(RING + RING_FRAMES * 4);
  const i32 = new Int32Array(buffer);
  const i16 = new Int16Array(buffer);
  for (let f = 0; f < frames; f++) { i16[(RING >> 1) + f * 2] = value; i16[(RING >> 1) + f * 2 + 1] = -value; }
  Atomics.store(i32, (STATE + 348) >> 2, frames);
  Atomics.store(i32, (STATE + 352) >> 2, 0);
  return { buffer, i32 };
}

test('worklet reports ring positions, underruns and output peak about once a second', () => {
  globalThis.sampleRate = 1024;
  const p = new Processor();
  // Before the ring is attached it still reports, so a running context is visible.
  for (let i = 0; i < 8; i++) p.process([], [[new Float32Array(128), new Float32Array(128)]]);
  assert.equal(p.sent.length, 1);
  assert.equal(p.sent[0].type, 'stats');
  assert.equal(p.sent[0].ready, false);
  assert.equal(p.sent[0].write, null);

  const { buffer } = makeRing(100, 16384);
  p.port.onmessage({ data: { type: 'init', buffer, state: STATE, ringPtr: RING, ringFrames: RING_FRAMES, srcRate: 1024 } });
  for (let i = 0; i < 8; i++) p.process([], [[new Float32Array(128), new Float32Array(128)]]);
  const s = p.sent[1];
  assert.equal(s.ready, true);
  assert.equal(s.write, 100);
  assert.equal(s.read, 99); // the last frame is kept for interpolation
  assert.equal(s.available, 1);
  assert.equal(s.peak, 0.5);
  assert.equal(s.underruns, 1024 - 99);
  assert.equal(s.trims, 0);
  assert.equal(s.outFrames, 2048);
});

test('worklet counts latency trims and silences output when muted', () => {
  globalThis.sampleRate = 1000;
  const p = new Processor();
  const { buffer } = makeRing(1000, 8192);
  p.port.onmessage({ data: { type: 'init', buffer, state: STATE, ringPtr: RING, ringFrames: RING_FRAMES, srcRate: 1000 } });
  p.port.onmessage({ data: { type: 'mute', muted: true } });
  const left = new Float32Array(128);
  p.process([], [[left, new Float32Array(128)]]);
  assert.equal(p.trims, 1);
  assert.equal(p.trimmedFrames, 1000 - 150);
  assert.ok(left.every((v) => v === 0));
  assert.equal(p.peak, 0);
});

function fakeAudio({ resumeRejects = false, addModuleRejects = false } = {}) {
  const calls = [];
  class Ctx {
    constructor(opts) {
      this.opts = opts;
      this.state = 'suspended';
      this.sampleRate = 48000;
      this.baseLatency = 0.005;
      this.listeners = [];
      this.audioWorklet = {
        addModule: (url) => {
          calls.push(`addModule ${url}`);
          return addModuleRejects ? Promise.reject(new Error('nope')) : Promise.resolve();
        },
      };
      this.destination = {};
      calls.push('new AudioContext');
      Ctx.last = this;
    }
    addEventListener(type, fn) { if (type === 'statechange') this.listeners.push(fn); }
    setState(state) { this.state = state; for (const fn of this.listeners) fn(); }
    resume() {
      calls.push('resume');
      if (resumeRejects) return Promise.reject(Object.assign(new Error('not allowed'), { name: 'NotAllowedError' }));
      this.setState('running');
      return Promise.resolve();
    }
    close() { calls.push('close'); }
  }
  class Node {
    constructor() {
      this.posted = [];
      this.port = { postMessage: (m) => this.posted.push(m), onmessage: null };
      Node.last = this;
    }
    connect() { calls.push('connect'); }
  }
  const nav = { audioSession: { type: 'auto' } };
  return { calls, Ctx, Node, nav };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('fix: context is created and resumed inside the gesture, before addModule, with playback session', async () => {
  const f = fakeAudio();
  const a = createAudioController({ fix: true, AudioContextCtor: f.Ctx, AudioWorkletNodeCtor: f.Node, nav: f.nav, now: () => 1000 });
  assert.deepEqual(a.gestureEvents, FIX_GESTURES);
  a.gesture('touchend');
  // Synchronously, in this order: no await between creating and resuming.
  assert.deepEqual(f.calls.slice(0, 3), ['new AudioContext', 'resume', 'addModule ./gaemboy3ds-audio.js']);
  assert.equal(f.nav.audioSession.type, 'playback');
  await tick();
  const s = a.snapshot();
  assert.equal(s.state, 'running');
  assert.equal(s.resumes[0].trigger, 'touchend');
  assert.equal(s.resumes[0].result, 'ok');
  assert.equal(s.addModule.status, 'ok');
  assert.deepEqual(s.session, { available: true, type: 'playback', requested: 'playback', error: null });
  assert.deepEqual(s.states.map((x) => x.state), ['suspended', 'running']);
  // Worklet gets the mute flag, then the ring once attached.
  a.attach({ type: 'init', ringPtr: 1 });
  assert.deepEqual(f.Node.last.posted.map((m) => m.type), ['mute', 'init']);
  f.Node.last.port.onmessage({ data: { type: 'stats', ready: true, write: 5, read: 3, available: 2, underruns: 0, trims: 0, peak: 0.25, muted: false } });
  assert.equal(a.snapshot().worklet.peak, 0.25);
  assert.match(describeAudio(a.snapshot()).worklet, /書込 5 \/ 読出 3.*最大振幅 0\.250/);
});

test('fix: an interrupted context is resumed on the next gesture and when visible again', async () => {
  const f = fakeAudio();
  const a = createAudioController({ fix: true, AudioContextCtor: f.Ctx, AudioWorkletNodeCtor: f.Node, nav: f.nav });
  a.unlock('デモ');
  await tick();
  f.Ctx.last.setState('interrupted');
  assert.equal(a.snapshot().interruptions, 1);
  a.gesture('click');
  await tick();
  assert.equal(a.snapshot().state, 'running');
  f.Ctx.last.setState('suspended');
  a.visible('画面に復帰');
  await tick();
  const s = a.snapshot();
  assert.deepEqual(s.resumes.map((r) => r.trigger), ['デモ', 'click', '画面に復帰']);
  assert.deepEqual(s.states.map((x) => x.state), ['suspended', 'running', 'interrupted', 'running', 'suspended', 'running']);
  // Already running: gestures do not call resume again.
  a.gesture('click');
  assert.equal(a.snapshot().resumes.length, 3);
});

test('fix: a refused resume is recorded with its error and the state', async () => {
  const f = fakeAudio({ resumeRejects: true });
  const logs = [];
  const a = createAudioController({ fix: true, AudioContextCtor: f.Ctx, AudioWorkletNodeCtor: f.Node, nav: {}, log: (l) => logs.push(l) });
  a.gesture('pointerup(touch)');
  await tick();
  const s = a.snapshot();
  assert.equal(s.resumes[0].result, 'error');
  assert.match(s.resumes[0].error, /NotAllowedError/);
  assert.equal(s.resumes[0].after, 'suspended');
  assert.equal(s.session.available, false);
  assert.ok(logs.some((l) => l.includes('audioSession: なし')));
  const text = describeAudio(s);
  assert.match(text.resumes, /失敗 1/);
  assert.match(text.session, /なし/);
});

test('fix: addModule failure is recorded and the next gesture retries with a new context', async () => {
  const f = fakeAudio({ addModuleRejects: true });
  const a = createAudioController({ fix: true, AudioContextCtor: f.Ctx, AudioWorkletNodeCtor: f.Node, nav: f.nav });
  a.gesture('click');
  await tick();
  assert.equal(a.snapshot().addModule.status, 'error');
  assert.match(a.snapshot().addModule.error, /nope/);
  assert.equal(a.context, null);
  assert.match(describeAudio(a.snapshot()).worklet, /addModule 失敗/);
  a.gesture('click');
  assert.equal(f.calls.filter((c) => c === 'new AudioContext').length, 2);
});

test('?audiofix=0: previous behaviour (no resume in the gesture, no session change, pointerdown only)', async () => {
  const f = fakeAudio();
  const a = createAudioController({ fix: false, AudioContextCtor: f.Ctx, AudioWorkletNodeCtor: f.Node, nav: f.nav });
  assert.deepEqual(a.gestureEvents, LEGACY_GESTURES);
  a.gesture('pointerdown');
  assert.equal(a.context, null, 'document gestures do not create the context without the fix');
  a.unlock('デモ');
  assert.deepEqual(f.calls, ['new AudioContext', 'addModule ./gaemboy3ds-audio.js']);
  assert.equal(f.nav.audioSession.type, 'auto');
  assert.deepEqual(a.snapshot().session, { available: true, type: 'auto', requested: null, error: null });
  a.visible('画面に復帰');
  assert.equal(a.snapshot().resumes.length, 0);
  a.gesture('pointerdown');
  await tick();
  assert.equal(a.snapshot().resumes[0].trigger, 'pointerdown');
  assert.match(describeAudio(a.snapshot()).context, /修正なし/);
});

test('disabled audio is muted and gestures do not resume it', async () => {
  const f = fakeAudio();
  const a = createAudioController({ fix: true, AudioContextCtor: f.Ctx, AudioWorkletNodeCtor: f.Node, nav: f.nav });
  a.setEnabled(false);
  a.gesture('click');
  await tick();
  assert.deepEqual(f.Node.last.posted, [{ type: 'mute', muted: true }]);
  f.Ctx.last.setState('suspended');
  a.gesture('click');
  assert.equal(a.snapshot().resumes.length, 1);
});

test('describeAudio before any gesture', () => {
  const a = createAudioController({ fix: true, AudioContextCtor: class {}, nav: {} });
  const text = describeAudio(a.snapshot());
  assert.match(text.context, /未作成/);
  assert.equal(text.history, '—');
  assert.match(text.resumes, /まだ呼んでいません/);
  assert.match(text.worklet, /報告なし/);
});

function withSuspend(f) {
  f.Ctx.prototype.suspend = function suspend() {
    f.calls.push('suspend');
    this.setState('suspended');
    return Promise.resolve();
  };
}

test('leaving the page suspends the sound and records why; coming back resumes it', async () => {
  const f = fakeAudio();
  withSuspend(f);
  const logs = [];
  const a = createAudioController({ fix: true, AudioContextCtor: f.Ctx, AudioWorkletNodeCtor: f.Node, nav: f.nav, log: (l) => logs.push(l) });
  a.unlock('タップ');
  await tick();
  assert.equal(a.context.state, 'running');
  assert.equal(f.nav.audioSession.type, 'playback'); // the silent-switch fix is kept
  a.hide('画面を離れた（visibilitychange）');
  await tick();
  assert.equal(a.context.state, 'suspended');
  assert.equal(a.hidden, true);
  // Nothing may restart it while the page is hidden.
  a.gesture('click');
  a.visible('x');
  assert.equal(a.context.state, 'suspended');
  a.hide('pagehide'); // already suspended: not suspended twice
  const s = a.snapshot();
  assert.equal(s.suspends.length, 1);
  assert.equal(s.suspends[0].trigger, '画面を離れた（visibilitychange）');
  assert.equal(s.suspends[0].result, 'ok');
  assert.ok(logs.some((l) => /suspend（画面を離れた（visibilitychange））成功 running → suspended/.test(l)));
  assert.ok(logs.some((l) => /AudioContext running → suspended/.test(l)));
  assert.match(describeAudio(s).suspends, /1 回 · 最後: 画面を離れた.*成功（running → suspended）/);
  a.show('画面に復帰（visibilitychange）');
  await tick();
  assert.equal(a.context.state, 'running');
  assert.equal(a.snapshot().resumes.at(-1).trigger, '画面に復帰（visibilitychange）');
  assert.equal(f.nav.audioSession.type, 'playback');
});

test('if iOS refuses to resume without a gesture on return, the next tap resumes', async () => {
  const f = fakeAudio();
  withSuspend(f);
  const a = createAudioController({ fix: true, AudioContextCtor: f.Ctx, AudioWorkletNodeCtor: f.Node, nav: f.nav });
  a.unlock('タップ');
  await tick();
  a.hide('pagehide');
  await tick();
  const ok = f.Ctx.prototype.resume;
  f.Ctx.last.resume = () => Promise.reject(Object.assign(new Error('not allowed'), { name: 'NotAllowedError' }));
  a.show('pageshow');
  await tick();
  assert.equal(a.context.state, 'suspended');
  assert.equal(a.snapshot().resumes.at(-1).result, 'error');
  f.Ctx.last.resume = ok;
  a.gesture('pointerup(touch)');
  await tick();
  assert.equal(a.context.state, 'running');
});

test('?audiofix=0 also stops the sound in the background and resumes what it suspended', async () => {
  const f = fakeAudio();
  withSuspend(f);
  const a = createAudioController({ fix: false, AudioContextCtor: f.Ctx, AudioWorkletNodeCtor: f.Node, nav: f.nav });
  a.unlock('ゲーム起動');
  a.resume('ゲーム準備完了');
  await tick();
  assert.equal(a.context.state, 'running');
  a.hide('画面を離れた（visibilitychange）');
  await tick();
  assert.equal(a.context.state, 'suspended');
  a.show('画面に復帰（visibilitychange）');
  await tick();
  assert.equal(a.context.state, 'running');
  assert.equal(f.nav.audioSession.type, 'auto'); // unchanged without the fix
});

test('hide/show before any context exists do nothing', () => {
  const a = createAudioController({ fix: true, AudioContextCtor: class {}, nav: {} });
  assert.equal(a.hide('pagehide'), null);
  assert.equal(a.show('pageshow'), null);
  assert.equal(describeAudio(a.snapshot()).suspends, 'まだ止めていません');
});
