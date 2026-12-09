// Plays the emulator's audio ring (stereo s16 at the 3DS DSP rate, in shared wasm memory) and
// resamples it linearly to the AudioContext rate. Underruns output silence; excess latency is
// trimmed so audio stays close to the picture.
//
// The same file is also imported by the page for createAudioController(): the processor is only
// registered inside an AudioWorkletGlobalScope, so importing it from a window is harmless.
const OFF_WRITE = 348;
const OFF_READ = 352;

if (typeof AudioWorkletProcessor !== 'undefined' && typeof registerProcessor === 'function') {
  class Gaemboy3DSAudio extends AudioWorkletProcessor {
    constructor() {
      super();
      this.ready = false;
      this.muted = false;
      this.pos = 0;
      // Diagnostics, reported to the page about once a second (see reportStats).
      this.underruns = 0; // output frames filled with silence because the ring was empty
      this.trims = 0; // times the reader skipped ahead to cap latency
      this.trimmedFrames = 0; // source frames dropped by those skips
      this.outFrames = 0; // output frames produced since the processor started
      this.peak = 0; // largest |sample| written since the last report
      this.sinceReport = 0;
      this.port.onmessage = ({ data }) => {
        if (data.type === 'init') {
          this.i32 = new Int32Array(data.buffer);
          this.i16 = new Int16Array(data.buffer);
          this.base = data.state;
          this.ringPtr = data.ringPtr;
          this.ringFrames = data.ringFrames;
          this.step = data.srcRate / sampleRate;
          this.ready = true;
        } else if (data.type === 'mute') {
          this.muted = data.muted;
        }
      };
    }

    reportStats() {
      let write = null;
      let read = null;
      if (this.ready) {
        write = Atomics.load(this.i32, (this.base + OFF_WRITE) >> 2) >>> 0;
        read = Atomics.load(this.i32, (this.base + OFF_READ) >> 2) >>> 0;
      }
      this.port.postMessage({
        type: 'stats', ready: this.ready, muted: this.muted, sampleRate,
        write, read, available: this.ready ? (write - read) >>> 0 : null,
        underruns: this.underruns, trims: this.trims, trimmedFrames: this.trimmedFrames,
        outFrames: this.outFrames, peak: Math.round(this.peak * 10000) / 10000,
      });
      this.peak = 0;
      this.sinceReport = 0;
    }

    process(_inputs, outputs) {
      const out = outputs[0];
      const left = out[0];
      const right = out[1] || out[0];
      this.outFrames += left.length;
      this.sinceReport += left.length;
      if (this.ready) this.render(left, right);
      if (this.sinceReport >= sampleRate) this.reportStats();
      return true;
    }

    render(left, right) {
      const writeIdx = (this.base + OFF_WRITE) >> 2;
      const readIdx = (this.base + OFF_READ) >> 2;
      const write = Atomics.load(this.i32, writeIdx) >>> 0;
      let read = Atomics.load(this.i32, readIdx) >>> 0;
      let avail = (write - read) >>> 0;
      // Keep latency under ~150 ms: skip ahead if the producer ran far in front.
      const maxLag = Math.floor(0.15 * sampleRate * this.step);
      if (avail > maxLag) {
        this.trims++;
        this.trimmedFrames += avail - maxLag;
        read = (read + (avail - maxLag)) >>> 0;
        avail = maxLag;
        this.pos = 0;
      }
      const ring = this.ringPtr >> 1;
      const frames = this.ringFrames;
      let peak = this.peak;
      for (let i = 0; i < left.length; i++) {
        const idx = Math.floor(this.pos);
        if (idx + 1 >= avail) {
          left[i] = 0;
          right[i] = 0;
          this.underruns++;
          continue;
        }
        const frac = this.pos - idx;
        const a = ring + (((read + idx) % frames) * 2);
        const b = ring + (((read + idx + 1) % frames) * 2);
        const l = this.i16[a] + (this.i16[b] - this.i16[a]) * frac;
        const r = this.i16[a + 1] + (this.i16[b + 1] - this.i16[a + 1]) * frac;
        left[i] = this.muted ? 0 : l / 32768;
        right[i] = this.muted ? 0 : r / 32768;
        const m = Math.max(Math.abs(left[i]), Math.abs(right[i]));
        if (m > peak) peak = m;
        this.pos += this.step;
      }
      this.peak = peak;
      const consumed = Math.min(Math.floor(this.pos), avail);
      this.pos -= consumed;
      Atomics.store(this.i32, readIdx, (read + consumed) | 0);
    }
  }

  registerProcessor('gaemboy3ds-audio', Gaemboy3DSAudio);
}

// ---------------------------------------------------------------- page side
// Owns the AudioContext for the game audio and records everything needed to tell why an iPhone
// stays silent: context state changes, every resume() and what triggered it, the worklet module
// load, navigator.audioSession and the worklet's own counters.
//
// fix = true (default) applies the iOS fixes: the context is created and resumed synchronously
// inside the user gesture (before any await), from activation-triggering events (pointerup,
// touchend, click, keydown — a touch pointerdown is not one), audioSession.type is set to
// 'playback', and an interrupted/suspended context is resumed on the next gesture or when the
// page becomes visible again. fix = false (?audiofix=0) keeps the previous behaviour so both can
// be compared on the same device; the diagnostics are recorded either way.
//
// Leaving the page (another app, another tab, the home screen) suspends the context in both modes:
// with the 'playback' session iOS would otherwise keep playing in the background. hide() records
// why; show() resumes it on return, and if iOS refuses that without a gesture the next tap does.
const KEEP = 40;
export const FIX_GESTURES = ['pointerup', 'touchend', 'click', 'keydown'];
export const LEGACY_GESTURES = ['pointerdown'];

export function createAudioController({
  fix = true,
  moduleUrl = './gaemboy3ds-audio.js',
  AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext,
  AudioWorkletNodeCtor = globalThis.AudioWorkletNode,
  nav = globalThis.navigator,
  log = () => {},
  now = () => performance.now(),
  onChange = () => {},
} = {}) {
  let ctx = null;
  let node = null;
  let initMsg = null;
  let enabled = true;
  let hidden = false;
  let pausedByPage = false;
  const t = () => Math.round(now()) / 1000;
  const errText = (e) => (e && (e.name || e.message) ? `${e.name || 'Error'}: ${e.message || ''}`.trim() : String(e));
  const sessionInfo = () => {
    const s = nav && nav.audioSession;
    return { available: !!s, type: s ? s.type ?? null : null, requested: null, error: null };
  };
  const d = {
    fix,
    created: null,
    createError: null,
    state: 'none',
    sampleRate: null,
    baseLatency: null,
    outputLatency: null,
    states: [],
    resumes: [],
    suspends: [],
    addModule: { status: 'none', error: null, ms: null },
    session: sessionInfo(),
    interruptions: 0,
    worklet: null,
    workletAt: null,
  };
  const push = (list, item) => {
    list.push(item);
    if (list.length > KEEP) list.splice(0, list.length - KEEP);
  };

  function configureSession() {
    const s = nav && nav.audioSession;
    d.session = sessionInfo();
    if (!s) {
      log('[audio] navigator.audioSession: なし');
      return;
    }
    const before = s.type;
    if (fix) {
      d.session.requested = 'playback';
      try {
        s.type = 'playback';
      } catch (e) {
        d.session.error = errText(e);
      }
    }
    d.session.type = s.type ?? null;
    log(`[audio] navigator.audioSession.type: ${before}${fix ? ` → ${d.session.type}` : '（変更しない）'}` +
      `${d.session.error ? ` 失敗 ${d.session.error}` : ''}`);
  }

  function recordState(cause) {
    if (!ctx) return;
    const prev = d.state;
    d.state = ctx.state;
    d.baseLatency = ctx.baseLatency ?? null;
    d.outputLatency = ctx.outputLatency ?? null;
    if (cause === 'statechange' && prev === d.state) return;
    push(d.states, { t: t(), state: d.state, cause });
    log(`[audio] AudioContext ${prev} → ${d.state}（${cause}）`);
    if (d.state === 'interrupted') d.interruptions++;
    onChange();
  }

  function resume(trigger) {
    if (!ctx) return null;
    const context = ctx;
    const entry = { t: t(), trigger, before: context.state, result: 'pending', after: null, error: null };
    push(d.resumes, entry);
    let p;
    try {
      p = context.resume();
    } catch (e) {
      entry.result = 'error';
      entry.error = errText(e);
      entry.after = context.state;
      log(`[audio] resume（${trigger}）例外 ${entry.error}`);
      onChange();
      return null;
    }
    onChange();
    return Promise.resolve(p).then(() => {
      entry.result = 'ok';
      entry.after = context.state;
      log(`[audio] resume（${trigger}）成功 ${entry.before} → ${entry.after}`);
    }, (e) => {
      entry.result = 'error';
      entry.error = errText(e);
      entry.after = context.state;
      log(`[audio] resume（${trigger}）失敗 ${entry.error}（状態 ${entry.after}）`);
    }).finally(onChange);
  }

  async function loadModule() {
    const context = ctx;
    const t0 = now();
    d.addModule = { status: 'pending', error: null, ms: null };
    try {
      await context.audioWorklet.addModule(moduleUrl);
    } catch (e) {
      d.addModule = { status: 'error', error: errText(e), ms: Math.round(now() - t0) };
      log(`[audio] addModule 失敗: ${d.addModule.error}`);
      // Let the next gesture try again with a fresh context.
      if (ctx === context) {
        ctx = null;
        d.state = 'none';
        try { context.close(); } catch { /* already closed */ }
      }
      onChange();
      return;
    }
    if (ctx !== context) return;
    d.addModule = { status: 'ok', error: null, ms: Math.round(now() - t0) };
    log(`[audio] addModule 成功（${d.addModule.ms} ms）`);
    try {
      node = new AudioWorkletNodeCtor(context, 'gaemboy3ds-audio', { outputChannelCount: [2] });
      node.port.onmessage = ({ data }) => {
        if (data && data.type === 'stats') {
          d.worklet = data;
          d.workletAt = t();
          onChange();
        }
      };
      node.connect(context.destination);
      node.port.postMessage({ type: 'mute', muted: !enabled });
      if (initMsg) node.port.postMessage(initMsg);
    } catch (e) {
      d.addModule = { status: 'error', error: `AudioWorkletNode: ${errText(e)}`, ms: d.addModule.ms };
      log(`[audio] ${d.addModule.error}`);
    }
    onChange();
  }

  function create(trigger) {
    if (ctx) return;
    if (!AudioContextCtor) {
      d.createError = 'AudioContext に未対応';
      log(`[audio] ${d.createError}`);
      onChange();
      return;
    }
    // audioSession.type must be set before audio starts for iOS to pick the playback category.
    configureSession();
    try {
      ctx = new AudioContextCtor({ latencyHint: 'interactive' });
    } catch (e) {
      d.createError = errText(e);
      log(`[audio] AudioContext を作れません: ${d.createError}`);
      onChange();
      return;
    }
    d.createError = null;
    d.created = { t: t(), trigger };
    d.sampleRate = ctx.sampleRate;
    log(`[audio] AudioContext 作成（${trigger}）${ctx.sampleRate} Hz・修正${fix ? 'あり' : 'なし（?audiofix=0）'}`);
    const context = ctx;
    const onState = () => { if (ctx === context) recordState('statechange'); };
    if (typeof context.addEventListener === 'function') context.addEventListener('statechange', onState);
    else context.onstatechange = onState;
    recordState('作成');
    // iOS: resume() must run inside the gesture itself — after an await it no longer counts.
    if (fix) resume(trigger);
    loadModule();
  }

  const resumeIfNeeded = (trigger) => {
    if (hidden) return;
    if (enabled && ctx.state !== 'running' && ctx.state !== 'closed') resume(trigger);
  };

  function suspend(trigger) {
    const context = ctx;
    const entry = { t: t(), trigger, before: context.state, result: 'pending', after: null, error: null };
    push(d.suspends, entry);
    let p;
    try {
      p = context.suspend();
    } catch (e) {
      entry.result = 'error';
      entry.error = errText(e);
      entry.after = context.state;
      log(`[audio] suspend（${trigger}）例外 ${entry.error}`);
      onChange();
      return null;
    }
    onChange();
    return Promise.resolve(p).then(() => {
      entry.result = 'ok';
      entry.after = context.state;
      log(`[audio] suspend（${trigger}）成功 ${entry.before} → ${entry.after}`);
    }, (e) => {
      entry.result = 'error';
      entry.error = errText(e);
      entry.after = context.state;
      log(`[audio] suspend（${trigger}）失敗 ${entry.error}（状態 ${entry.after}）`);
    }).finally(onChange);
  }

  return {
    get context() { return ctx; },
    get node() { return node; },
    fix,
    gestureEvents: fix ? FIX_GESTURES : LEGACY_GESTURES,
    // Called synchronously from a control's own gesture (demo, file, library, audio button).
    unlock(trigger) {
      if (!ctx) create(trigger);
      else resumeIfNeeded(trigger);
    },
    // Document-level gesture listener. Without the fix only an existing context is resumed, as
    // before; with it the first gesture anywhere also creates the context, so games started
    // after an await (the private library) still get an unlocked context.
    gesture(trigger) {
      if (!ctx) {
        if (fix) create(trigger);
        return;
      }
      resumeIfNeeded(trigger);
    },
    // Not a gesture: iOS may refuse, but after an interruption it is often allowed. Recorded.
    visible(trigger) {
      if (fix && ctx) resumeIfNeeded(trigger);
    },
    // The page went to the background (visibilitychange hidden, pagehide): stop the sound there.
    // Only the audio is suspended; the emulation itself is left as it is.
    hide(trigger) {
      hidden = true;
      if (!ctx || ctx.state === 'closed' || ctx.state === 'suspended') return null;
      pausedByPage = true;
      return suspend(trigger);
    },
    // Back on screen (visible, pageshow). A context this page suspended is resumed in both modes;
    // if iOS needs a gesture the result is recorded and the next tap resumes it (gesture()).
    show(trigger) {
      hidden = false;
      if (!ctx) return null;
      const ours = pausedByPage;
      pausedByPage = false;
      if (ours || fix) resumeIfNeeded(trigger);
      return null;
    },
    get hidden() { return hidden; },
    resume,
    attach(msg) {
      initMsg = msg;
      if (node) node.port.postMessage(msg);
    },
    setEnabled(on) {
      enabled = on;
      if (node) node.port.postMessage({ type: 'mute', muted: !on });
    },
    snapshot() {
      if (ctx) {
        d.state = ctx.state;
        d.baseLatency = ctx.baseLatency ?? null;
        d.outputLatency = ctx.outputLatency ?? null;
      }
      return JSON.parse(JSON.stringify({ ...d, enabled, at: t() }));
    },
  };
}

// Short Japanese texts for the 詳細情報 table, from snapshot().
export function describeAudio(s) {
  const ms = (v) => (v == null ? '—' : `${(v * 1000).toFixed(0)} ms`);
  const context = s.createError ? `作成失敗: ${s.createError}`
    : !s.created ? (s.fix ? '未作成（まだ画面を操作していません）' : '未作成（修正なし: ゲームを起動する操作で作成）')
      : `${s.state} · ${s.sampleRate} Hz · 遅延 ${ms(s.baseLatency)}` +
        `${s.outputLatency ? ` / 出力 ${ms(s.outputLatency)}` : ''} · 修正${s.fix ? 'あり' : 'なし'}` +
        `${s.interruptions ? ` · 中断 ${s.interruptions} 回` : ''}`;
  const history = s.states.slice(-6).map((h) => `${h.t.toFixed(1)}s ${h.state}`).join(' → ') || '—';
  const count = (r) => s.resumes.filter((x) => x.result === r).length;
  const last = s.resumes[s.resumes.length - 1];
  const lastText = last
    ? `最後: ${last.trigger} → ${last.result === 'ok' ? '成功' : last.result === 'error' ? `失敗 ${last.error}` : '応答待ち'}` +
      `（${last.before} → ${last.after ?? '?'}）`
    : 'まだ呼んでいません';
  const resumes = `成功 ${count('ok')} · 失敗 ${count('error')} · 待ち ${count('pending')} · ${lastText}`;
  const sus = s.suspends || [];
  const lastSus = sus[sus.length - 1];
  const suspends = !lastSus ? 'まだ止めていません'
    : `${sus.length} 回 · 最後: ${lastSus.trigger} → ` +
      `${lastSus.result === 'ok' ? '成功' : lastSus.result === 'error' ? `失敗 ${lastSus.error}` : '応答待ち'}` +
      `（${lastSus.before} → ${lastSus.after ?? '?'}）`;
  const sess = s.session;
  const session = !sess.available ? 'なし（このブラウザーは未対応）'
    : `type = ${sess.type ?? '—'}${sess.requested ? `（${sess.requested} を要求）` : '（変更しない）'}` +
      `${sess.error ? ` · 失敗 ${sess.error}` : ''}`;
  const mod = s.addModule;
  const moduleText = mod.status === 'ok' ? `成功（${mod.ms} ms）`
    : mod.status === 'error' ? `失敗: ${mod.error}` : mod.status === 'pending' ? '読み込み中' : '—';
  const w = s.worklet;
  const worklet = !w ? `addModule ${moduleText} · Workletからの報告なし`
    : `addModule ${moduleText} · ${w.ready ? `書込 ${w.write} / 読出 ${w.read}（残り ${w.available}）` : 'リング未接続'}` +
      ` · 不足 ${w.underruns} · 切詰 ${w.trims} · 最大振幅 ${w.peak.toFixed(3)}${w.muted ? ' · 消音中' : ''}` +
      ` · ${Math.max(0, s.at - s.workletAt).toFixed(1)} 秒前`;
  return { context, history, resumes, suspends, session, worklet };
}
