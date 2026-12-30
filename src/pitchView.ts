import { allSongs, loadSetFast } from './data';
import type { KeyGuess } from './key';
import {
  getStoredShift,
  isInKey,
  keyLabel,
  shiftedKeyFor,
} from './music';
import { drawGraph, followLow, pushPoint, startLow, type LivePoint } from './graph';
import { DialState, describeCents, drawDial } from './dial';
import { midiToName, noteFrequency } from './note';
import { WakeLockHolder } from './wakeLock';
import { RootTone, rootNoteName } from './tone';
import pitchWorkletUrl from './pitch-worklet?worker&url';
import type { OrpheusSet, Song } from './types';
import { AppError, errorMessage } from './errors';
import { esc, icon, icons, topBar } from './ui';

function describeMicError(caught: unknown): string {
  const name = caught instanceof DOMException ? caught.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return `Microphone permission was denied. Allow microphone access for this site in Chrome, then tap Start mic again. [M-${name}]`;
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return `No microphone was found on this device. [M-${name}]`;
  }
  if (name === 'NotReadableError') {
    return `The microphone is busy or could not be opened. [M-${name}]`;
  }
  return errorMessage(caught, 'Could not start the microphone.');
}

export function mountPitch(root: HTMLElement): () => void {
  let alive = true;
  let set: OrpheusSet | null = null;
  let selectedId = '';
  let micOn = false;
  const wake = new WakeLockHolder();
  let micBusy = false;
  let micRun = 0;
  let context: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let worklet: AudioWorkletNode | null = null;
  let mute: GainNode | null = null;
  let silenceTimer = 0;
  let lastMidi: number | null = null;
  let showingNote = false;
  let points: LivePoint[] = [];
  let low = startLow(null);
  let frame = 0;
  let resizeObserver: ResizeObserver | null = null;
  const dial = new DialState();
  let lastFrameAt = 0;
  let dialTimer = 0;
  const rootTone = new RootTone();
  let notePointer: number | null = null;
  let activeNoteButton: HTMLButtonElement | null = null;
  let noteHeld = false;
  let octave = 4;

  function updateReadout(): void {
    const centsEl = document.getElementById('pitch-cents');
    const hzEl = document.getElementById('pitch-hz');
    const noteEl = document.getElementById('pitch-note');
    const text = dial.live ? describeCents(dial.cents) : 'Sing a note';
    if (centsEl && centsEl.textContent !== text) centsEl.textContent = text;
    if (centsEl) centsEl.classList.toggle('in-tune', dial.inTune);
    const hz = dial.live ? `${Math.round(dial.hz)} Hz` : '\u00a0';
    if (hzEl && hzEl.textContent !== hz) hzEl.textContent = hz;
    const name = dial.live ? midiToName(dial.note) : '';
    if (noteEl && noteEl.textContent !== name) noteEl.textContent = name;
  }

  function drawNow(): void {
    const dialCanvas = document.getElementById('pitch-dial') as HTMLCanvasElement | null;
    if (dialCanvas) {
      const names = Array.from({ length: 12 }, (_, i) => rootNoteName(i, set?.accidentals ?? 'sharp'));
      const nowMs = performance.now();
      dial.step(lastFrameAt ? (nowMs - lastFrameAt) / 1000 : 0);
      lastFrameAt = nowMs;
      drawDial(dialCanvas, dial, names, currentKey()?.tonic ?? null);
      updateReadout();
    }
    const canvas = document.getElementById('pitch-graph') as HTMLCanvasElement | null;
    if (!canvas) return;
    drawGraph(canvas, { points, now: context?.currentTime ?? points[points.length - 1]?.time ?? 0, low, key: currentKey() });
  }

  function loop(): void {
    frame = 0;
    if (!alive || !micOn) return;
    drawNow();
    frame = requestAnimationFrame(loop);
  }

  function resetGraph(): void {
    points = [];
    low = startLow(currentKey());
    drawNow();
  }

  root.innerHTML = `${topBar('pitch')}<main class="page"><div class="card row muted">${icon(icons.loader)} Loading…</div></main>`;

  function currentSong(): Song | null {
    return (set ? allSongs(set) : []).find((song) => song.id === selectedId) ?? null;
  }

  function currentKey(): KeyGuess | null {
    const song = currentSong();
    if (!song) return null;
    return shiftedKeyFor(song, getStoredShift(song.id));
  }

  function syncNoteMarks(): void {
    const tonic = currentKey()?.tonic ?? null;
    for (const button of document.querySelectorAll<HTMLButtonElement>('.note-btn')) {
      const pitchClass = Number(button.dataset.pitchClass);
      button.classList.toggle('tonic', tonic !== null && pitchClass === tonic);
    }
  }

  function updateKeyIndicator(): void {
    const el = document.getElementById('key-indicator');
    if (!el) return;
    document.querySelector('.pitch-readout')?.classList.toggle('mic-paused', micOn && noteHeld);
    if (!micOn) {
      el.className = 'key-indicator neutral';
      el.textContent = 'Mic off';
      return;
    }
    if (noteHeld) {
      el.className = 'key-indicator paused';
      el.innerHTML = `${icon(icons.micOff, 20)} Mic paused while the note plays`;
      return;
    }
    if (!showingNote || lastMidi === null) {
      el.className = 'key-indicator neutral';
      el.textContent = 'Waiting for voice…';
      return;
    }
    const song = currentSong();
    const key = currentKey();
    if (!song) {
      el.className = 'key-indicator neutral';
      el.textContent = 'No song selected';
      return;
    }
    if (!key) {
      el.className = 'key-indicator neutral';
      el.textContent = 'No key set';
      return;
    }
    if (isInKey(lastMidi, key)) {
      el.className = 'key-indicator in-key';
      el.textContent = 'In key';
    } else {
      el.className = 'key-indicator out-of-key';
      el.textContent = 'Out of key';
    }
  }

  function updateKeyText(): void {
    syncNoteMarks();
    const el = document.getElementById('pitch-key');
    if (!el) return;
    const song = currentSong();
    if (!song) {
      el.textContent = 'No song selected. Note and cents still work.';
      updateKeyIndicator();
      return;
    }
    const key = currentKey();
    const accidentals = set?.accidentals ?? 'sharp';
    if (!key) {
      el.textContent = `${song.title || 'Untitled'} has no key set; in-key check unavailable.`;
    } else {
      const shift = getStoredShift(song.id);
      const shiftText = shift === 0 ? '' : ` · shifted ${shift > 0 ? '+' : ''}${shift}`;
      el.textContent = `${song.title || 'Untitled'} · ${keyLabel(key, accidentals)}${shiftText}`;
    }
    updateKeyIndicator();
  }

  function resetPitchDisplay(): void {
    showingNote = false;
    lastMidi = null;
    dial.setTarget(null);
    updateKeyIndicator();
  }

  function startNote(button: HTMLButtonElement, pitchClass: number): void {
    if (noteHeld) return;
    noteHeld = true;
    activeNoteButton = button;
    button.classList.add('active');
    window.clearTimeout(silenceTimer);
    window.clearTimeout(dialTimer);
    resetPitchDisplay();
    updateKeyIndicator();
    void rootTone
      .start(noteFrequency(pitchClass, octave, set?.a4 ?? 440))
      .catch(() => stopNote());
  }

  function stopNote(): void {
    notePointer = null;
    if (!noteHeld) return;
    noteHeld = false;
    rootTone.stop();
    activeNoteButton?.classList.remove('active');
    activeNoteButton = null;
    updateKeyIndicator();
  }

  function updateOctave(): void {
    const value = document.getElementById('octave-value');
    if (value) value.textContent = `Octave ${octave}`;
    const down = document.getElementById('octave-down') as HTMLButtonElement | null;
    const up = document.getElementById('octave-up') as HTMLButtonElement | null;
    if (down) down.disabled = octave <= 2;
    if (up) up.disabled = octave >= 6;
  }

  function changeOctave(delta: number): void {
    const next = Math.min(6, Math.max(2, octave + delta));
    if (next === octave) return;
    if (noteHeld) stopNote();
    octave = next;
    updateOctave();
  }

  function bindNoteButton(button: HTMLButtonElement, pitchClass: number): void {
    button.addEventListener('contextmenu', (event) => event.preventDefault());
    button.addEventListener('pointerdown', (event) => {
      if (notePointer !== null) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      notePointer = event.pointerId;
      try {
        button.setPointerCapture(event.pointerId);
      } catch {
        // pointer capture unavailable
      }
      startNote(button, pitchClass);
    });
    const endPointer = (event: PointerEvent) => {
      if (notePointer === null || event.pointerId !== notePointer) return;
      try {
        if (button.hasPointerCapture(event.pointerId)) {
          button.releasePointerCapture(event.pointerId);
        }
      } catch {
        // already released
      }
      stopNote();
    };
    button.addEventListener('pointerup', endPointer);
    button.addEventListener('pointercancel', endPointer);
    button.addEventListener('lostpointercapture', (event) => {
      if (notePointer === event.pointerId) stopNote();
    });
    button.addEventListener('keydown', (event) => {
      if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
        event.preventDefault();
        if (notePointer === null) {
          notePointer = -1;
          startNote(button, pitchClass);
        }
      }
    });
    button.addEventListener('keyup', (event) => {
      if ((event.key === ' ' || event.key === 'Enter') && notePointer === -1) {
        event.preventDefault();
        stopNote();
      }
    });
    button.addEventListener('blur', () => {
      if (notePointer === -1) stopNote();
    });
  }

  function onPitch(midi: number, time: number): void {
    if (noteHeld) return;
    lastMidi = midi;
    low = followLow(low, midi);
    pushPoint(points, { time, midi });
    showingNote = true;
    dial.setTarget(midi);
    window.clearTimeout(dialTimer);
    dialTimer = window.setTimeout(() => dial.setTarget(null), 300);
    updateKeyIndicator();
    window.clearTimeout(silenceTimer);
    silenceTimer = window.setTimeout(() => {
      if (micOn) resetPitchDisplay();
    }, 700);
  }

  function updateMicButton(): void {
    const text = document.getElementById('mic-text');
    if (text) text.textContent = micOn ? 'Stop mic' : micBusy ? 'Starting…' : 'Start mic';
  }

  function showMicError(message: string): void {
    const el = document.getElementById('mic-error');
    if (!el) return;
    el.hidden = false;
    el.textContent = message;
  }

  function syncSelect(): void {
    const select = document.getElementById('pitch-song') as HTMLSelectElement | null;
    if (select) select.value = selectedId;
  }

  async function startMic(): Promise<void> {
    if (micBusy || micOn) return;
    const errorEl = document.getElementById('mic-error');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showMicError('Microphone is not supported in this browser. [M-UNSUPPORTED]');
      return;
    }
    if (!window.isSecureContext) {
      showMicError('Microphone needs HTTPS or localhost. [M-INSECURE]');
      return;
    }
    const run = ++micRun;
    micBusy = true;
    updateMicButton();
    let acquired: MediaStream | null = null;
    let createdCtx: AudioContext | null = null;
    try {
      const ctx = new AudioContext();
      createdCtx = ctx;
      const resume = ctx.resume().catch(() => {});
      acquired = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (!alive || run !== micRun) {
        acquired.getTracks().forEach((track) => track.stop());
        void ctx.close().catch(() => {});
        return;
      }
      if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') {
        throw new AppError('M-WORKLET', 'AudioWorklet is not supported in this browser.');
      }
      await ctx.audioWorklet.addModule(pitchWorkletUrl);
      await resume;
      if (!alive || run !== micRun) {
        acquired.getTracks().forEach((track) => track.stop());
        void ctx.close().catch(() => {});
        return;
      }
      const src = ctx.createMediaStreamSource(acquired);
      const node = new AudioWorkletNode(ctx, 'pitch-processor');
      const silent = ctx.createGain();
      silent.gain.value = 0;
      node.port.onmessage = (event: MessageEvent<{ midi: number; t: number }>) => {
        if (alive && micOn && run === micRun) onPitch(event.data.midi, event.data.t);
      };
      src.connect(node);
      node.connect(silent);
      silent.connect(ctx.destination);
      context = ctx;
      stream = acquired;
      source = src;
      worklet = node;
      mute = silent;
      createdCtx = null;
      acquired = null;
      micOn = true;
      wake.set(true);
      micBusy = false;
      points = [];
      lastFrameAt = 0;
      if (!frame) frame = requestAnimationFrame(loop);
      updateMicButton();
      updateKeyIndicator();
    } catch (caught) {
      acquired?.getTracks().forEach((track) => track.stop());
      if (createdCtx) void createdCtx.close().catch(() => {});
      if (!alive || run !== micRun) return;
      micOn = false;
      showMicError(describeMicError(caught));
    } finally {
      if (run === micRun) {
        micBusy = false;
        if (alive) updateMicButton();
      }
    }
  }

  function stopMic(): void {
    wake.set(false);
    micRun++;
    micBusy = false;
    micOn = false;
    window.clearTimeout(silenceTimer);
    window.clearTimeout(dialTimer);
    dial.reset();
    lastFrameAt = 0;
    if (worklet) {
      try {
        worklet.port.onmessage = null;
      } catch {
        // already detached
      }
    }
    try {
      source?.disconnect();
    } catch {
      // already disconnected
    }
    try {
      worklet?.disconnect();
    } catch {
      // already disconnected
    }
    try {
      mute?.disconnect();
    } catch {
      // already disconnected
    }
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    source = null;
    worklet = null;
    mute = null;
    const oldContext = context;
    context = null;
    if (oldContext) void oldContext.close().catch(() => {});
    resetPitchDisplay();
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    points = [];
    drawNow();
    updateMicButton();
    const errorEl = document.getElementById('mic-error');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
  }

  function render(): void {
    if (!alive || !set) return;
    const options = [
      `<option value=""${selectedId === '' ? ' selected' : ''}>No song</option>`,
      ...allSongs(set).map(
        (song) =>
          `<option value="${esc(song.id)}"${song.id === selectedId ? ' selected' : ''}>${esc(song.title || 'Untitled')}${song.singers.length ? ` — ${esc(song.singers.join(', '))}` : ''}</option>`,
      ),
    ].join('');
    const noteButtons = Array.from({ length: 12 }, (_, pitchClass) => {
      const name = rootNoteName(pitchClass, set?.accidentals ?? 'sharp');
      return `<button type="button" class="note-btn" data-pitch-class="${pitchClass}" aria-label="Hold to hear ${esc(name)}">${esc(name)}</button>`;
    }).join('');
    const fromSong = new URLSearchParams(location.search).get('song');
    const backSong = fromSong ? allSongs(set).find((song) => song.id === fromSong) : undefined;
    root.innerHTML = `${topBar('pitch')}
      <main class="page">
        <div class="screen-head">
          <div>
            <h1>Pitch</h1>
            <p class="muted small">Sing and watch the note. Use this on a separate phone from the track.</p>
          </div>
        </div>
        <section class="card">
          <label class="field">
            <span class="label">Song</span>
            <select id="pitch-song" ${allSongs(set).length ? '' : 'disabled'}>${options}</select>
          </label>
          <div class="muted small" id="pitch-key"></div>
          ${backSong ? `<a class="back-link" href="/song/${encodeURIComponent(backSong.id)}" data-nav>${icon(icons.back, 16)} Back to ${esc(backSong.title || 'song')}</a>` : ''}
        </section>
        <section class="card">
          <button type="button" class="primary mic-btn" id="mic-button">${icon(icons.mic, 24)} <span id="mic-text">Start mic</span></button>
          <div class="error" id="mic-error" role="alert" hidden></div>
        </section>
        <section class="card pitch-readout">
          <div class="sr-only" id="pitch-note" aria-live="polite"></div>
          <canvas id="pitch-dial" class="pitch-dial" aria-label="Tuner dial: needle left is flat, right is sharp"></canvas>
          <div class="pitch-cents" id="pitch-cents">Sing a note</div>
          <div class="muted small pitch-hz" id="pitch-hz">&nbsp;</div>
          <div class="key-indicator neutral" id="key-indicator" role="status">Mic off</div>
        </section>
        <section class="card note-picker">
          <div class="note-picker-head">
            <span class="note-picker-label">Hold to hear a note</span>
            <div class="octave-stepper" role="group" aria-label="Octave">
              <button type="button" class="octave-btn" id="octave-down" aria-label="Lower octave">−</button>
              <span class="octave-value" id="octave-value" aria-live="polite">Octave 4</span>
              <button type="button" class="octave-btn" id="octave-up" aria-label="Raise octave">+</button>
            </div>
          </div>
          <div class="note-grid">${noteButtons}</div>
        </section>
        <section class="card graph-card">
          <canvas id="pitch-graph" class="pitch-graph" aria-label="Your pitch over the last few seconds"></canvas>
          <div class="muted small graph-hint">Your voice is the blue line. Shaded rows are the notes of the song's scale; the brightest is the root.</div>
        </section>
      </main>`;
    const select = document.getElementById('pitch-song');
    select?.addEventListener('change', () => {
      selectedId = (select as HTMLSelectElement).value;
      updateKeyText();
      resetGraph();
    });
    document.getElementById('mic-button')?.addEventListener('click', () => {
      if (micOn || micBusy) stopMic();
      else void startMic();
    });
    root.querySelectorAll<HTMLButtonElement>('.note-btn').forEach((button) => {
      bindNoteButton(button, Number(button.dataset.pitchClass));
    });
    document.getElementById('octave-down')?.addEventListener('click', () => changeOctave(-1));
    document.getElementById('octave-up')?.addEventListener('click', () => changeOctave(1));
    updateOctave();
    syncSelect();
    updateKeyText();
    low = startLow(currentKey());
    const canvas = document.getElementById('pitch-graph');
    resizeObserver?.disconnect();
    if (canvas && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => drawNow());
      resizeObserver.observe(canvas);
    }
    drawNow();
  }

  void (async () => {
    const { set: loaded } = await loadSetFast();
    if (!alive) return;
    set = loaded;
    const params = new URLSearchParams(location.search);
    const requested = params.get('song');
    const chosen = requested ? allSongs(loaded).find((song) => song.id === requested) : undefined;
    selectedId = chosen?.id ?? '';
    render();
  })();

  return () => {
    alive = false;
    if (frame) cancelAnimationFrame(frame);
    resizeObserver?.disconnect();
    stopNote();
    rootTone.destroy();
    stopMic();
    wake.dispose();
  };
}
