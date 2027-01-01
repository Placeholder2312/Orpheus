import {
  addCommunitySong,
  getSingerName,
  loadSet,
  looksLikeMp3,
  setSingerName,
  uploadCommunityAudio,
} from './data';
import { lazyImport } from './lazy';
import { AI_MAX_SECONDS, AI_WARN_SECONDS, isModelCached, modelSizeLabel } from './aiModel';
import type { AiMessage } from './aiWorker';
import { AppError, errorMessage } from './errors';
import { formatTime } from './layout';
import { keyLabel } from './music';
import { trimMp3 } from './mp3Trim';
import { trimChannels } from './stems';
import type { KeyAnalysisResult } from './keyAudio';
import type { StemMessage } from './stemsWorker';
import { esc, icon, icons, topBar } from './ui';
import { WakeLockHolder } from './wakeLock';
import { fetchYouTubeAudio, isYouTubeUrl } from './youtube';
import type { Accidentals } from './types';

const MAX_SECONDS = 12 * 60;
const MAX_BYTES = 20 * 1024 * 1024;
const DISCLAIMER = 'Disclaimer: AUTO DETECTED SCALE GALAT HO SAKTA HAIII';
const NOTES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const NOTES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

type Step = 'form' | 'confirm' | 'working' | 'review' | 'saving' | 'done';

interface Prepared {
  requestId: string;
  uploadedAudio?: { instrumental: string; vocals: string };
  track: Uint8Array<ArrayBuffer>;
  vocals: Uint8Array<ArrayBuffer> | null;
  duration: number;
  mono: boolean;
  analysis: KeyAnalysisResult | null;
}

function titleFromName(name: string): string {
  return name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

function readDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const done = (value: number): void => {
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(value) ? value : 0);
    };
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => done(audio.duration);
    audio.onerror = () => done(0);
    audio.src = url;
  });
}

async function decodeStereo(bytes: ArrayBuffer): Promise<{ left: Float32Array; right: Float32Array; rate: number }> {
  const context = new OfflineAudioContext(2, 1, 44100);
  let buffer: AudioBuffer;
  try {
    buffer = await context.decodeAudioData(bytes);
  } catch {
    throw new AppError('W-DECODE', 'This file could not be read as audio. Try an MP3 or M4A file.');
  }
  const left = buffer.getChannelData(0).slice();
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1).slice() : left.slice();
  return { left, right, rate: buffer.sampleRate };
}

export function mountAdd(root: HTMLElement): () => void {
  let alive = true;
  let step: Step = 'form';
  let accidentals: Accidentals = 'sharp';
  let a4 = 440;

  let file: File | null = null;
  let fileSeconds = 0;
  let title = '';
  let cutStart = 0; // seconds kept from the start of the file (set with the slider)
  let cutEnd = 0; // seconds where the kept part ends; 0 until the length is known
  let split = true;
  let ai = false; // optional high quality (AI) separation
  let aiConfirmed = false; // the singer agreed to the model download
  let aiFailed = false; // the last attempt used AI and failed, so offer the quick method
  let wake: WakeLockHolder | null = null;
  let name = getSingerName();
  const passcode = '';
  let error = '';
  let youtubeUrl = '';
  let fetching = false;
  let urlController: AbortController | null = null;

  let prepared: Prepared | null = null;
  let tonic = '';
  let mode: 'major' | 'minor' = 'major';
  let progressLabel = '';
  let progressFraction = 0;
  let worker: Worker | null = null;
  let run = 0;

  void loadSet().then(({ set }) => {
    accidentals = set.accidentals;
    a4 = set.a4;
  });

  const names = (): string[] => (accidentals === 'flat' ? NOTES_FLAT : NOTES_SHARP);

  function setProgress(label: string, fraction: number): void {
    progressLabel = label;
    progressFraction = Math.min(1, Math.max(0, fraction));
    const labelEl = document.getElementById('add-progress-label');
    const bar = document.getElementById('add-progress-bar');
    if (labelEl) labelEl.textContent = label;
    if (bar) bar.style.width = `${Math.round(progressFraction * 100)}%`;
  }

  function errorHtml(): string {
    return error ? `<div class="error" role="alert">${esc(error)}</div>` : '';
  }

  function render(): void {
    if (!alive) return;
    let body = '';
    if (step === 'form') body = formHtml();
    else if (step === 'confirm') body = confirmHtml();
    else if (step === 'working' || step === 'saving') body = workingHtml();
    else if (step === 'review') body = reviewHtml();
    else body = doneHtml();
    root.innerHTML = `${topBar('add')}<main class="page add-page">${body}</main>`;
    bind();
  }

  function formHtml(): string {
    return `<div class="screen-head"><div><h1>Add a song</h1><p class="muted small">Pick an audio file or paste a YouTube link.</p></div></div>
      <section class="card add-card">
        <button type="button" class="btn big-btn" id="add-pick">${icon(icons.upload, 20)} <span>${file ? 'Choose another file' : 'Choose audio file'}</span></button>
        <input id="add-file" type="file" accept="audio/*,.mp3,.m4a,.wav" hidden />
        ${file ? `<p class="muted small" id="add-file-info">${esc(file.name)}${fileSeconds ? ` · ${formatTime(fileSeconds)}` : ''}</p>` : ''}
        <div class="youtube-add">
          <label class="field"><span class="label">Or use a YouTube link</span><input id="add-url" type="url" inputmode="url" autocomplete="off" placeholder="https://www.youtube.com/watch?v=..." value="${esc(youtubeUrl)}" /></label>
          <button type="button" class="btn" id="add-url-go">${icon(icons.download, 18)} <span>Download from YouTube</span></button>
          <p class="muted small">Downloads the audio as an MP3, separates vocals and backing, then lets you check the scale before adding.</p>
        </div>
        <label class="field"><span class="label">Song title</span><input id="add-title" type="text" maxlength="80" autocomplete="off" value="${esc(title)}" /></label>
        ${cutHtml()}
        <label class="check-field"><input id="add-split" type="checkbox"${split ? ' checked' : ''} /><span>Separate vocals and backing</span></label>
        <label class="check-field ai-option"><input id="add-ai" type="checkbox"${ai ? ' checked' : ''}${split ? '' : ' disabled'} /><span>High quality vocals (AI, slow)</span></label>
        <p class="muted small ai-note"${ai && split ? '' : ' hidden'}>Cleaner vocals. Downloads about ${modelSizeLabel()} once. Takes a few minutes.${ai && fileSeconds > AI_WARN_SECONDS ? ' This song is long, so it will take a while.' : ''}</p>
        <label class="field"><span class="label">Your name (optional)</span><input id="add-name" type="text" maxlength="40" autocomplete="off" value="${esc(name)}" /></label>
        ${errorHtml()}
        ${aiFailed ? '<button type="button" class="btn" id="add-quick">Use the quick method instead</button>' : ''}
        <button type="button" class="primary" id="add-next" ${file ? '' : 'disabled'}>Next</button>
      </section>`;
  }

  /** Two sliders to keep just part of the song. Hidden until the file's length is known. */
  function cutHtml(): string {
    const total = Math.floor(fileSeconds);
    if (total < 2) return '';
    return `<details class="fold cut-fold"${cutStart > 0 || cutEnd < total ? ' open' : ''}><summary>Use only part of the song</summary><div class="field cut-field">
      <span class="label">Part of the song to use: <strong id="cut-label">${formatTime(cutStart)} to ${formatTime(cutEnd)}</strong></span>
      <label class="cut-row"><span class="muted small">Start</span><input id="add-start" type="range" min="0" max="${total}" step="1" value="${cutStart}" aria-label="Start of the part to use" /></label>
      <label class="cut-row"><span class="muted small">End</span><input id="add-end" type="range" min="0" max="${total}" step="1" value="${cutEnd}" aria-label="End of the part to use" /></label>
      <span class="muted small">Drag to cut off the beginning or end. Leave both as they are to use the whole song.</span>
    </div></details>`;
  }

  function confirmHtml(): string {
    return `<div class="screen-head"><div><h1>Download the AI model?</h1><p class="muted small">High quality vocals need a one-time download.</p></div></div>
      <section class="card add-card">
        <p>The model is about <strong>${modelSizeLabel()}</strong>. It is saved on this phone, so you only download it once. Use Wi-Fi if you can.</p>
        <button type="button" class="primary" id="add-ai-go">Download and continue</button>
        <button type="button" class="btn" id="add-ai-quick">Use the quick method instead</button>
        <button type="button" class="btn" id="add-ai-back">Back</button>
      </section>`;
  }

  function workingHtml(): string {
    const title = step === 'saving' ? 'Adding your song' : fetching ? 'Getting the audio' : 'Getting it ready';
    const note = fetching
      ? 'Fetching the MP3 from YouTube. Keep this page open.'
      : `Keep this page open. It runs on your phone.${ai && split && step === 'working' ? ' High quality can take a few minutes, so keep the screen on.' : ''}`;
    return `<div class="screen-head"><div><h1>${title}</h1><p class="muted small">${note}</p></div></div>
      <section class="card add-card">
        <div class="muted small" id="add-progress-label" role="status">${esc(progressLabel)}</div>
        <div class="progress"><span id="add-progress-bar" style="width:${Math.round(progressFraction * 100)}%"></span></div>
        ${step === 'working' ? '<button type="button" class="btn" id="add-cancel">Cancel</button>' : ''}
      </section>`;
  }

  function reviewHtml(): string {
    const p = prepared;
    if (!p) return '';
    const options = [`<option value="">Not sure</option>`]
      .concat(names().map((n, i) => `<option value="${i}"${tonic === String(i) ? ' selected' : ''}>${n}</option>`))
      .join('');
    let detected = '';
    if (p.analysis && p.analysis.status === 'ok') {
      detected = `Detected: <strong>${esc(keyLabel(p.analysis.best, accidentals))}</strong>`;
    } else {
      detected = 'Could not tell the scale.';
    }
    const kind = p.vocals ? 'Vocals and backing' : 'One track';
    return `<div class="screen-head"><div><h1>Check and add</h1><p class="muted small">${kind} · ${formatTime(p.duration)}</p></div></div>
      <section class="card add-card">
        ${p.mono && split ? `<div class="warning-line">${icon(icons.alert, 16)} <span>This song is mono, so vocals can't be separated. It is added as one track.</span></div>` : ''}
        <label class="field"><span class="label">Song title</span><input id="add-title" type="text" maxlength="80" autocomplete="off" value="${esc(title)}" /></label>
        <div class="analysis-line">${detected}</div>
        <div class="warning-line">${icon(icons.alert, 16)} <span>${DISCLAIMER}</span></div>
        <div class="field-row">
          <label class="field grow"><span class="label">Scale</span><select id="add-tonic">${options}</select></label>
          <label class="field grow"><span class="label">Mode</span><select id="add-mode"><option value="major"${mode === 'major' ? ' selected' : ''}>major</option><option value="minor"${mode === 'minor' ? ' selected' : ''}>minor</option></select></label>
        </div>
        ${errorHtml()}
        <div class="lyrics-actions"><button type="button" class="primary" id="add-save">${icon(icons.save, 18)} <span>Add to Singers' songs</span></button><button type="button" class="btn" id="add-restart">Start over</button></div>
      </section>`;
  }

  function doneHtml(): string {
    return `<div class="screen-head"><div><h1>Added</h1><p class="muted small">"${esc(title)}" is in Singers' songs.</p></div></div>
      <section class="card add-card">
        <a class="primary link-btn" href="/" data-nav>Back to the set</a>
        <button type="button" class="btn" id="add-another">Add another song</button>
      </section>`;
  }

  function bind(): void {
    const byId = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;
    byId('add-pick')?.addEventListener('click', () => byId<HTMLInputElement>('add-file')?.click());
    byId<HTMLInputElement>('add-file')?.addEventListener('change', (event) => {
      const picked = (event.target as HTMLInputElement).files?.[0];
      if (!picked) return;
      file = picked;
      fileSeconds = 0;
      cutStart = 0;
      cutEnd = 0;
      title = title.trim() ? title : titleFromName(picked.name);
      error = '';
      render();
      void readDuration(picked).then((seconds) => {
        if (file !== picked || !alive) return;
        fileSeconds = seconds;
        cutStart = 0;
        cutEnd = Math.floor(seconds);
        render();
      });
    });
    byId<HTMLInputElement>('add-url')?.addEventListener('input', (e) => (youtubeUrl = (e.target as HTMLInputElement).value));
    byId<HTMLInputElement>('add-url')?.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key !== 'Enter') return;
      e.preventDefault();
      void downloadFromYouTube();
    });
    byId('add-url-go')?.addEventListener('click', () => void downloadFromYouTube());
    byId<HTMLInputElement>('add-title')?.addEventListener('input', (e) => (title = (e.target as HTMLInputElement).value));
    const moveCut = (which: 'start' | 'end'): void => {
      const startEl = byId<HTMLInputElement>('add-start');
      const endEl = byId<HTMLInputElement>('add-end');
      if (!startEl || !endEl) return;
      let from = Number(startEl.value);
      let to = Number(endEl.value);
      // Keep at least one second between the two handles.
      if (to - from < 1) {
        if (which === 'start') from = Math.max(0, to - 1);
        else to = Math.min(Number(endEl.max), from + 1);
      }
      cutStart = from;
      cutEnd = to;
      startEl.value = String(from);
      endEl.value = String(to);
      const label = byId('cut-label');
      if (label) label.textContent = `${formatTime(from)} to ${formatTime(to)}`;
    };
    byId<HTMLInputElement>('add-start')?.addEventListener('input', () => moveCut('start'));
    byId<HTMLInputElement>('add-end')?.addEventListener('input', () => moveCut('end'));
    byId<HTMLInputElement>('add-split')?.addEventListener('change', (e) => {
      split = (e.target as HTMLInputElement).checked;
      const aiBox = byId<HTMLInputElement>('add-ai');
      if (aiBox) aiBox.disabled = !split;
      const note = document.querySelector<HTMLElement>('.ai-note');
      if (note) note.hidden = !(ai && split);
    });
    byId<HTMLInputElement>('add-ai')?.addEventListener('change', (e) => {
      ai = (e.target as HTMLInputElement).checked;
      aiFailed = false;
      render();
    });
    byId('add-quick')?.addEventListener('click', () => useQuickMethod());
    byId('add-ai-quick')?.addEventListener('click', () => useQuickMethod());
    byId('add-ai-go')?.addEventListener('click', () => {
      aiConfirmed = true;
      void prepare();
    });
    byId('add-ai-back')?.addEventListener('click', () => {
      step = 'form';
      render();
    });
    byId<HTMLInputElement>('add-name')?.addEventListener('input', (e) => (name = (e.target as HTMLInputElement).value));
    byId('add-next')?.addEventListener('click', () => void prepare());
    byId('add-cancel')?.addEventListener('click', cancel);
    byId<HTMLSelectElement>('add-tonic')?.addEventListener('change', (e) => (tonic = (e.target as HTMLSelectElement).value));
    byId<HTMLSelectElement>('add-mode')?.addEventListener('change', (e) => (mode = (e.target as HTMLSelectElement).value === 'minor' ? 'minor' : 'major'));
    byId('add-save')?.addEventListener('click', () => void save());
    byId('add-restart')?.addEventListener('click', reset);
    byId('add-another')?.addEventListener('click', reset);
  }

  /** Drops AI mode and carries on with the same file and settings. */
  function useQuickMethod(): void {
    ai = false;
    aiFailed = false;
    aiConfirmed = false;
    void prepare();
  }

  function stopWake(): void {
    wake?.dispose();
    wake = null;
  }

  function cancelFetch(): void {
    urlController?.abort();
    urlController = null;
    fetching = false;
  }

  async function downloadFromYouTube(): Promise<void> {
    if (fetching) return;
    error = '';
    const link = youtubeUrl.trim();
    if (!isYouTubeUrl(link)) {
      error = errorMessage(new AppError('W-URL', link ? 'That does not look like a YouTube link.' : 'Paste a YouTube link first.'));
      render();
      return;
    }
    const token = ++run;
    cancelFetch();
    const controller = new AbortController();
    urlController = controller;
    fetching = true;
    step = 'working';
    setProgress('Fetching audio from YouTube', 0.08);
    render();
    try {
      const { file: picked, title: videoTitle } = await fetchYouTubeAudio(link, {
        signal: controller.signal,
        onProgress: (fraction) => {
          if (token !== run) return;
          setProgress('Downloading audio from YouTube', 0.08 + fraction * 0.32);
        },
      });
      if (token !== run || !alive) return;
      urlController = null;
      fetching = false;
      file = picked;
      fileSeconds = await readDuration(picked);
      if (token !== run || !alive) return;
      title = title.trim() ? title : videoTitle.trim() || titleFromName(picked.name);
      cutStart = 0;
      cutEnd = Math.floor(fileSeconds);
      await prepare();
    } catch (caught) {
      if (token !== run || !alive) return;
      urlController = null;
      fetching = false;
      step = 'form';
      error = controller.signal.aborted ? '' : errorMessage(caught, 'Could not fetch audio from YouTube.');
      render();
    }
  }

  function reset(): void {
    run++;
    cancelFetch();
    worker?.terminate();
    worker = null;
    stopWake();
    aiConfirmed = false;
    aiFailed = false;
    file = null;
    fileSeconds = 0;
    title = '';
    youtubeUrl = '';
    cutStart = 0;
    cutEnd = 0;
    prepared = null;
    tonic = '';
    error = '';
    step = 'form';
    render();
  }

  function cancel(): void {
    run++;
    cancelFetch();
    worker?.terminate();
    worker = null;
    stopWake();
    step = 'form';
    error = '';
    render();
  }

  function runWorker(left: Float32Array, right: Float32Array, rate: number, token: number): Promise<Extract<StemMessage, { type: 'done' }>> {
    return new Promise((resolve, reject) => {
      const created = new Worker(new URL('./stemsWorker.ts', import.meta.url), { type: 'module' });
      worker = created;
      created.onmessage = (event: MessageEvent<StemMessage>) => {
        if (token !== run) return;
        const message = event.data;
        if (message.type === 'progress') setProgress(message.label, 0.1 + message.fraction * 0.75);
        else if (message.type === 'done') {
          created.terminate();
          resolve(message);
        } else {
          created.terminate();
          reject(new AppError('W-WORKER', message.message));
        }
      };
      created.onerror = () => {
        created.terminate();
        reject(new AppError('W-WORKER', 'Audio processing stopped unexpectedly.'));
      };
      created.postMessage({ left, right, sampleRate: rate, split }, [left.buffer, right.buffer]);
    });
  }

  function runAiWorker(left: Float32Array, right: Float32Array, token: number): Promise<Extract<AiMessage, { type: 'done' }>> {
    return new Promise((resolve, reject) => {
      const created = new Worker(new URL('./aiWorker.ts', import.meta.url), { type: 'module' });
      worker = created;
      created.onmessage = (event: MessageEvent<AiMessage>) => {
        if (token !== run) return;
        const message = event.data;
        if (message.type === 'progress') setProgress(message.label, message.fraction);
        else if (message.type === 'done') {
          created.terminate();
          resolve(message);
        } else {
          created.terminate();
          reject(new AppError(message.code, message.message));
        }
      };
      created.onerror = () => {
        created.terminate();
        reject(new AppError('W-WORKER', 'The AI method stopped unexpectedly. The phone may have run out of memory.'));
      };
      created.postMessage({ left, right, sampleRate: 44100 }, [left.buffer, right.buffer]);
    });
  }

  async function prepare(): Promise<void> {
    if (!file) return;
    error = '';
    title = title.trim();
    if (!title) {
      error = 'Give the song a title.';
      render();
      return;
    }
    // Sliders at their ends mean "use everything" (end 0 = to the end of the file).
    const start = cutStart;
    const end = cutEnd > 0 && cutEnd < Math.floor(fileSeconds) ? cutEnd : 0;
    const useAi = split && ai;
    if (useAi && !aiConfirmed && !(await isModelCached())) {
      step = 'confirm';
      render();
      return;
    }
    const token = ++run;
    step = 'working';
    aiFailed = false;
    setProgress('Reading the file', 0.02);
    render();
    if (useAi) {
      wake ??= new WakeLockHolder();
      wake.set(true);
    }
    try {
      const source = await file.arrayBuffer();
      let result: Prepared;
      if (!split && start === 0 && looksLikeMp3(new Uint8Array(source, 0, Math.min(4, source.byteLength)))) {
        // Plain MP3 with no start cut: cut the end losslessly, no re-encoding.
        const cut = end > 0 ? trimMp3(new Uint8Array(source), end) : null;
        const track = cut ? (cut.data as Uint8Array<ArrayBuffer>) : new Uint8Array(source.slice(0));
        const duration = cut ? cut.seconds : fileSeconds || (await readDuration(file));
        result = { requestId: '', track, vocals: null, duration, mono: false, analysis: null };
      } else {
        setProgress('Opening the audio', 0.05);
        const decoded = await decodeStereo(source);
        if (token !== run) return;
        const [left, right] = trimChannels([decoded.left, decoded.right], decoded.rate, start, end);
        const seconds = left.length / decoded.rate;
        if (seconds < 1) throw new AppError('W-SHORT', 'That is too short. Check the sliders.');
        if (seconds > MAX_SECONDS) throw new AppError('W-LONG', 'That is longer than 12 minutes. Use the sliders to cut it.');
        if (useAi && seconds > AI_MAX_SECONDS) {
          throw new AppError('W-LONG', 'The AI method handles songs up to 6 minutes. Use the sliders to cut it, or use the quick method.');
        }
        const done = useAi
          ? await runAiWorker(left.slice(), right.slice(), token)
          : await runWorker(left.slice(), right.slice(), decoded.rate, token);
        if (token !== run) return;
        result = { requestId: '', track: done.track, vocals: done.vocals, duration: seconds, mono: done.mono, analysis: null };
      }
      if (result.track.length > MAX_BYTES || (result.vocals?.length ?? 0) > MAX_BYTES) {
        throw new AppError('W-BIG', 'The result is over 20 MB. Use the sliders to make it shorter.');
      }
      setProgress('Finding the scale', 0.9);
      try {
        const { analyzeParts } = await lazyImport(() => import('./keyAudioClient'));
        const parts = [{ bytes: result.track.slice().buffer, weight: 1 }];
        if (result.vocals) parts.push({ bytes: result.vocals.slice().buffer, weight: 0.5 });
        result.analysis = await analyzeParts(parts, { a4 });
      } catch {
        result.analysis = null; // the scale can still be picked by hand
      }
      if (token !== run) return;
      result.requestId = `c${crypto.randomUUID().replace(/-/g, '')}`;
      prepared = result;
      if (result.analysis && result.analysis.status === 'ok') {
        tonic = String(result.analysis.best.tonic);
        mode = result.analysis.best.mode;
      } else {
        tonic = '';
      }
      step = 'review';
    } catch (caught) {
      if (token !== run) return;
      error = errorMessage(caught, 'Could not prepare this file.');
      aiFailed = useAi;
      step = 'form';
    } finally {
      if (token === run) stopWake();
    }
    render();
  }

  async function save(): Promise<void> {
    const p = prepared;
    if (!p) return;
    if (!navigator.onLine) {
      error = 'You need to be online to add the song.';
      render();
      return;
    }
    title = title.trim();
    if (!title) {
      error = 'Give the song a title.';
      render();
      return;
    }
    error = '';
    step = 'saving';
    setProgress('Uploading', 0.1);
    render();
    try {
      let instrumental = p.uploadedAudio?.instrumental ?? '';
      let vocals = p.uploadedAudio?.vocals ?? '';
      if (!instrumental) {
        instrumental = await uploadCommunityAudio(p.track, passcode);
        p.uploadedAudio = { instrumental, vocals };
      }
      setProgress('Uploading', 0.55);
      if (p.vocals && !vocals) {
        vocals = await uploadCommunityAudio(p.vocals, passcode);
        p.uploadedAudio = { instrumental, vocals };
      }
      setProgress('Saving', 0.9);
      const picked = tonic === '' ? null : Number(tonic);
      await addCommunitySong(
        { id: p.requestId, title, addedBy: name.trim(), tonic: picked, mode: picked === null ? null : mode, instrumental, vocals, duration: p.duration },
        passcode,
      );
      setSingerName(name.trim());
      prepared = null;
      step = 'done';
    } catch (caught) {
      error = errorMessage(caught, 'Could not add the song.');
      step = 'review';
    }
    render();
  }

  render();
  return () => {
    alive = false;
    run++;
    cancelFetch();
    worker?.terminate();
    stopWake();
  };
}
