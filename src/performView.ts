import { fetchAudioBytes, isSongAudioCached, loadSet } from './data';
import { formatTime } from './layout';
import { readMix, volumeToGain } from './mix';
import { baseShift, getStoredShift, keyLabel, songKey } from './music';
import { shiftKey } from './key';
import { partsOf, partKey, type PartKind } from './parts';
import { TrackPlayer, type PlayerState } from './player';
import { lyricsBodyHtml } from './songView';
import { RootTone, rootFrequency } from './tone';
import type { OrpheusSet, Song } from './types';
import { esc, icon, icons } from './ui';
import { WakeLockHolder } from './wakeLock';

const SETTINGS_KEY = 'orpheus.perform.v1';
const MAX_GAP = 120;
const NOTE_START_MS = 700;
const NOTE_LENGTH_MS = 2600;

interface Settings {
  guide: boolean;
  note: boolean;
  gap: number;
  /** Pause after a given song (by id), when it differs from the usual one. */
  gaps: Record<string, number>;
}

function cleanGap(value: unknown, fallback: number): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(0, Math.min(MAX_GAP, n)) : fallback;
}

function readSettings(): Settings {
  const fallback: Settings = { guide: false, note: true, gap: 5, gaps: {} };
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<Settings> | null;
    const gaps: Record<string, number> = {};
    for (const [id, value] of Object.entries(raw?.gaps ?? {})) gaps[id] = cleanGap(value, fallback.gap);
    return { guide: raw?.guide === true, note: raw?.note !== false, gap: cleanGap(raw?.gap, fallback.gap), gaps };
  } catch {
    return fallback;
  }
}

function writeSettings(settings: Settings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // settings simply are not remembered
  }
}

type Phase = 'loading' | 'ready' | 'live' | 'interlude' | 'done';

/** The final performance: every song in the set, one after another, on one calm screen. */
export function mountPerform(root: HTMLElement): () => void {
  let alive = true;
  let phase: Phase = 'loading';
  let set: OrpheusSet | null = null;
  let songs: Song[] = [];
  let settings = readSettings();
  let index = 0;
  let player: TrackPlayer | null = null;
  let playerState: PlayerState = 'idle';
  let countdown = 0;
  let gapTotal = 0;
  let held = false;
  let tick = 0;
  let noteTimers: number[] = [];
  let skipTimer = 0;
  let showStartedAt = 0;
  const tone = new RootTone();
  const wake = new WakeLockHolder();

  const total = (): number => songs.reduce((sum, song) => sum + (song.duration || 0), 0);
  const a4 = (): number => set?.a4 ?? 440;

  function performanceKey(song: Song) {
    const key = songKey(song);
    return key ? shiftKey(key, getStoredShift(song.id)) : null;
  }

  function keyText(song: Song): string {
    const key = performanceKey(song);
    return key ? keyLabel(key, set?.accidentals ?? 'sharp') : '';
  }

  /** Seconds to wait after song i; songs joined by a transition never wait. */
  function gapFor(i: number): number {
    const song = songs[i];
    if (!song || song.transition) return 0;
    return settings.gaps[song.id] ?? settings.gap;
  }

  function ribbonHtml(current: number): string {
    const all = total() || songs.length;
    return `<div class="ribbon" id="ribbon" aria-hidden="true">${songs
      .map((song, i) => {
        const weight = total() ? Math.max(song.duration || 0, all * 0.02) : 1;
        const linked = i > 0 && songs[i - 1].transition;
        const state = i < current ? 'done' : i === current ? 'now' : '';
        return `<span class="ribbon-seg ${state}${linked ? ' linked' : ''}" style="flex:${weight} 1 0"><span class="ribbon-fill"></span></span>`;
      })
      .join('')}</div>`;
  }

  function paintRibbon(fraction: number): void {
    const segs = document.querySelectorAll<HTMLElement>('.ribbon-seg');
    segs.forEach((seg, i) => {
      const fill = seg.firstElementChild as HTMLElement | null;
      if (!fill) return;
      const done = i < index || phase === 'done';
      fill.style.width = done ? '100%' : i === index ? `${Math.max(0, Math.min(1, fraction)) * 100}%` : '0%';
    });
  }

  // ---------- screens ----------

  async function renderReady(): Promise<void> {
    phase = 'ready';
    const first = songs[0];
    const rows = songs
      .map((song, i) => {
        const row = `<li class="stage-row"><span class="stage-n">${i + 1}</span><span class="stage-name">${esc(song.title || 'Untitled')}</span><span class="stage-k">${esc(keyText(song))}</span></li>`;
        if (i === songs.length - 1) return row;
        const gap = song.transition
          ? '<li class="stage-gap"><span class="muted small">Flows straight into the next song</span></li>'
          : `<li class="stage-gap" data-gap-after="${esc(song.id)}"><span class="muted small">Pause</span><button type="button" class="gap-step" data-step="-1" aria-label="Shorter pause">${icon(icons.minus, 16)}</button><output class="gap-val">${gapFor(i) === 0 ? 'none' : `${gapFor(i)} s`}</output><button type="button" class="gap-step" data-step="1" aria-label="Longer pause">${icon(icons.plus, 16)}</button></li>`;
        return row + gap;
      })
      .join('');
    root.innerHTML = `<main class="page stage stage-ready">
      <a class="stage-back" href="/" data-nav>${icon(icons.back, 18)}<span>Set</span></a>
      <h1 class="stage-h1">Performance</h1>
      <p class="muted">${songs.length} song${songs.length === 1 ? '' : 's'} · ${formatTime(total())} · opens with ${esc(first.title || 'Untitled')}</p>
      ${ribbonHtml(-1)}
      <ol class="stage-list">${rows}</ol>
      <div class="stage-options">
        <label class="check-field"><input type="checkbox" id="opt-guide" ${settings.guide ? 'checked' : ''}><span>Play the guide vocals</span></label>
        <label class="check-field"><input type="checkbox" id="opt-note" ${settings.note ? 'checked' : ''}><span>Play the starting note between songs</span></label>
        <label class="field"><span class="label">Usual pause between songs (seconds)</span>
          <input type="number" id="opt-gap" inputmode="numeric" min="0" max="${MAX_GAP}" step="1" value="${settings.gap}">
        </label>
        <p class="muted small">Tap + or − in the list above to change the pause after one song. 0 means no pause.</p>
      </div>
      <p class="muted small" id="stage-saved"></p>
      <button type="button" class="primary play-btn" id="begin">${icon(icons.play, 22)} <span>Begin the show</span></button>
    </main>`;
    document.getElementById('opt-guide')?.addEventListener('change', (e) => {
      settings = { ...settings, guide: (e.target as HTMLInputElement).checked };
      writeSettings(settings);
    });
    document.getElementById('opt-note')?.addEventListener('change', (e) => {
      settings = { ...settings, note: (e.target as HTMLInputElement).checked };
      writeSettings(settings);
    });
    document.getElementById('opt-gap')?.addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      settings = { ...settings, gap: cleanGap(input.value, settings.gap) };
      input.value = String(settings.gap);
      writeSettings(settings);
      refreshGapLabels();
    });
    document.querySelectorAll<HTMLElement>('[data-gap-after]').forEach((row) => {
      row.querySelectorAll<HTMLButtonElement>('.gap-step').forEach((button) =>
        button.addEventListener('click', () => {
          const id = row.dataset.gapAfter ?? '';
          const i = songs.findIndex((song) => song.id === id);
          const next = cleanGap(gapFor(i) + Number(button.dataset.step), settings.gap);
          settings = { ...settings, gaps: { ...settings.gaps, [id]: next } };
          writeSettings(settings);
          refreshGapLabels();
        }),
      );
    });
    document.getElementById('begin')?.addEventListener('click', () => {
      void tone.prime().catch(() => {});
      showStartedAt = Date.now();
      wake.set(true);
      startSong(0);
    });
    paintRibbon(0);
    void checkSaved();
  }

  function refreshGapLabels(): void {
    document.querySelectorAll<HTMLElement>('[data-gap-after]').forEach((row) => {
      const i = songs.findIndex((song) => song.id === row.dataset.gapAfter);
      const out = row.querySelector('.gap-val');
      if (out) out.textContent = gapFor(i) === 0 ? 'none' : `${gapFor(i)} s`;
    });
  }

  async function checkSaved(): Promise<void> {
    const flags = await Promise.all(songs.map((song) => isSongAudioCached(song).catch(() => false)));
    if (!alive) return;
    const missing = flags.filter((ok) => !ok).length;
    const line = document.getElementById('stage-saved');
    if (line) {
      line.textContent = missing
        ? `${missing} song${missing === 1 ? ' is' : 's are'} not saved on this phone yet. Use Download & sync on the Set screen first.`
        : 'Every song is saved on this phone.';
    }
  }

  function renderLive(): void {
    phase = 'live';
    const song = songs[index];
    const next = songs[index + 1];
    const lyrics = (song.lyrics ?? '').trim();
    root.innerHTML = `<main class="stage stage-live">
      <div class="stage-top">
        <button type="button" class="stage-end" id="end-show">End show</button>
        <span class="muted small" id="stage-left"></span>
      </div>
      ${ribbonHtml(index)}
      <section class="stage-now">
        <p class="stage-count muted">${index + 1} of ${songs.length}</p>
        <h1 class="stage-title">${esc(song.title || 'Untitled')}</h1>
        <div class="stage-keyline"><span class="stage-key">${esc(keyText(song) || 'No key')}</span><span class="stage-time"><span id="st-cur">0:00</span> / ${formatTime(song.duration || 0)}</span></div>
        <p class="stage-notice" id="stage-notice" hidden></p>
      </section>
      <section class="stage-lyrics" id="stage-lyrics" tabindex="0">${lyrics ? lyricsBodyHtml(lyrics) : '<p class="muted">No lyrics for this song.</p>'}</section>
      <footer class="stage-bar">
        <p class="stage-next muted">${next ? `Next: ${esc(next.title || 'Untitled')}${keyText(next) ? ` · ${esc(keyText(next))}` : ''}` : 'Last song of the show'}</p>
        <div class="stage-controls">
          <button type="button" class="stage-round" id="st-prev" aria-label="Back">${icon(icons.skipBack, 24)}</button>
          <button type="button" class="primary stage-play" id="st-play" aria-label="Pause">${icon(icons.pause, 34)}</button>
          <button type="button" class="stage-round" id="st-next" aria-label="Next song">${icon(icons.skipForward, 24)}</button>
        </div>
      </footer>
    </main>`;
    document.getElementById('end-show')?.addEventListener('click', () => {
      if (confirm('End the show?')) finish();
    });
    document.getElementById('st-play')?.addEventListener('click', () => void togglePlay());
    document.getElementById('st-prev')?.addEventListener('click', goBack);
    document.getElementById('st-next')?.addEventListener('click', goNext);
    paintRibbon(0);
    paintLeft(0);
  }

  const RING = 2 * Math.PI * 52;

  function renderInterlude(): void {
    phase = 'interlude';
    const song = songs[index];
    const key = keyText(song);
    root.innerHTML = `<main class="stage stage-live stage-between">
      <div class="stage-top">
        <button type="button" class="stage-end" id="end-show">End show</button>
        <span class="muted small" id="stage-left"></span>
      </div>
      ${ribbonHtml(index)}
      <section class="stage-wait">
        <p class="muted">Next song</p>
        <h1 class="stage-title">${esc(song.title || 'Untitled')}</h1>
        <div class="stage-key">${esc(key || 'No key')}</div>
        <div class="stage-ring" id="ring">
          <svg viewBox="0 0 120 120" aria-hidden="true"><circle class="ring-track" cx="60" cy="60" r="52"/><circle class="ring-bar" id="ring-bar" cx="60" cy="60" r="52" stroke-dasharray="${RING.toFixed(1)}" stroke-dashoffset="0"/></svg>
          <span class="ring-num" id="ring-num">${countdown}</span>
        </div>
        <p class="muted small" id="note-line">&nbsp;</p>
      </section>
      <footer class="stage-bar">
        <div class="stage-controls two">
          <button type="button" id="hold">${icon(icons.pause, 20)} <span>Hold</span></button>
          <button type="button" class="primary" id="go-now">${icon(icons.play, 20)} <span>Start now</span></button>
        </div>
      </footer>
    </main>`;
    document.getElementById('end-show')?.addEventListener('click', () => {
      if (confirm('End the show?')) finish();
    });
    document.getElementById('go-now')?.addEventListener('click', () => startSong(index));
    document.getElementById('hold')?.addEventListener('click', () => {
      held = !held;
      document.getElementById('ring')?.classList.toggle('held', held);
      const hold = document.getElementById('hold');
      if (hold) hold.innerHTML = held ? `${icon(icons.play, 20)} <span>Resume countdown</span>` : `${icon(icons.pause, 20)} <span>Hold</span>`;
    });
    paintRibbon(0);
    paintLeft(0);
  }

  function renderDone(): void {
    phase = 'done';
    wake.set(false);
    const minutes = Math.max(1, Math.round((Date.now() - showStartedAt) / 60000));
    root.innerHTML = `<main class="page stage stage-done">
      <h1 class="stage-h1 stage-wrap">That’s a wrap</h1>
      <p class="muted">${songs.length} song${songs.length === 1 ? '' : 's'} · about ${minutes} minute${minutes === 1 ? '' : 's'} on stage</p>
      ${ribbonHtml(songs.length)}
      <div class="stage-end-actions">
        <button type="button" class="primary big-btn" id="again">${icon(icons.play, 20)} <span>Run it again</span></button>
        <a class="btn big-btn" href="/" data-nav>Back to the set</a>
      </div>
    </main>`;
    paintRibbon(1);
    document.getElementById('again')?.addEventListener('click', () => void renderReady());
  }

  // ---------- playback ----------

  function clearTimers(): void {
    window.clearInterval(tick);
    window.clearTimeout(skipTimer);
    noteTimers.forEach((t) => window.clearTimeout(t));
    noteTimers = [];
    tone.stop();
  }

  function paintLeft(currentSeconds: number): void {
    const el = document.getElementById('stage-left');
    if (!el) return;
    let left = 0;
    songs.forEach((song, i) => {
      if (i > index) left += song.duration || 0;
      else if (i === index && phase === 'live') left += Math.max(0, (song.duration || 0) - currentSeconds);
      else if (i === index) left += song.duration || 0;
    });
    el.textContent = `${formatTime(left)} left in the show`;
  }

  function showNotice(message: string): void {
    const el = document.getElementById('stage-notice');
    if (!el) return;
    el.textContent = message;
    el.hidden = !message;
  }

  function setPlayIcon(): void {
    const button = document.getElementById('st-play');
    if (!button) return;
    const busy = playerState === 'loading';
    const on = playerState === 'playing' || busy;
    button.innerHTML = icon(on ? icons.pause : icons.play, 34);
    button.setAttribute('aria-label', on ? 'Pause' : 'Play');
    button.classList.toggle('busy', busy);
  }

  function loaders(song: Song) {
    const keyOf = (kind: PartKind) => {
      const key = partKey(song, kind);
      return key ? () => fetchAudioBytes(key) : null;
    };
    return { vocals: keyOf('vocals'), guitar: keyOf('guitar'), track: keyOf('track') };
  }

  function startSong(i: number): void {
    clearTimers();
    player?.destroy();
    player = null;
    index = Math.max(0, Math.min(songs.length - 1, i));
    const song = songs[index];
    renderLive();
    const created = new TrackPlayer({
      onState: (state) => {
        if (!alive || player !== created) return;
        playerState = state;
        setPlayIcon();
        setMedia(state);
        if (state === 'ended') songEnded();
        if (state === 'error') {
          showNotice(`Couldn't play ${song.title || 'this song'}. Moving on.`);
          skipTimer = window.setTimeout(() => songEnded(), 2500);
        }
      },
      onTime: (time, duration) => {
        if (!alive || player !== created) return;
        const length = duration || song.duration || 0;
        const cur = document.getElementById('st-cur');
        if (cur) cur.textContent = formatTime(time);
        paintRibbon(length > 0 ? time / length : 0);
        paintLeft(time);
      },
      onError: (message) => showNotice(message),
      onNotice: (message) => showNotice(message),
    });
    player = created;
    const mix = readMix(song.id);
    const parts = partsOf(song);
    const onlyVocals = parts.length === 1 && parts[0] === 'vocals';
    created.setVolume('vocals', settings.guide || onlyVocals ? volumeToGain(mix.vocals) : 0);
    created.setVolume('guitar', volumeToGain(mix.guitar));
    created.setVolume('track', volumeToGain(mix.track));
    created.setShift(baseShift(song) + getStoredShift(song.id));
    void created.toggle(loaders(song));
    setMediaMetadata(song);
    // Warm the next song so the change is quick, without decoding it yet.
    const next = songs[index + 1];
    if (next) {
      for (const kind of partsOf(next)) {
        const key = partKey(next, kind);
        if (key) void fetchAudioBytes(key).catch(() => {});
      }
    }
  }

  async function togglePlay(): Promise<void> {
    if (!player) return;
    if (playerState === 'playing' || playerState === 'loading') player.pause();
    else await player.toggle(loaders(songs[index]));
  }

  function songEnded(): void {
    if (!alive || (phase !== 'live')) return;
    if (index >= songs.length - 1) {
      finish();
      return;
    }
    advance();
  }

  /** Moves to the next song: straight on for linked songs and a zero pause, else with a short wait. */
  function advance(): void {
    const wait = gapFor(index);
    const target = index + 1;
    player?.destroy();
    player = null;
    clearTimers();
    if (wait === 0) {
      startSong(target);
      return;
    }
    index = target;
    countdown = wait;
    gapTotal = wait;
    held = false;
    renderInterlude();
    const song = songs[index];
    const key = performanceKey(song);
    if (settings.note && key) {
      noteTimers.push(
        window.setTimeout(() => {
          void tone.start(rootFrequency(key.tonic, a4())).catch(() => {});
          const line = document.getElementById('note-line');
          if (line) line.textContent = `Starting note ${keyLabel(key, set?.accidentals ?? 'sharp').split(' ')[0]}`;
        }, NOTE_START_MS),
        window.setTimeout(() => {
          tone.stop();
          const line = document.getElementById('note-line');
          if (line) line.innerHTML = '&nbsp;';
        }, NOTE_START_MS + NOTE_LENGTH_MS),
      );
    }
    tick = window.setInterval(() => {
      if (held) return;
      countdown -= 1;
      const num = document.getElementById('ring-num');
      const bar = document.getElementById('ring-bar');
      if (num) num.textContent = String(Math.max(0, countdown));
      if (bar) bar.setAttribute('stroke-dashoffset', String(RING * (1 - Math.max(0, countdown) / Math.max(1, gapTotal))));
      if (countdown <= 0) startSong(index);
    }, 1000);
    const bar = document.getElementById('ring-bar');
    if (bar) bar.setAttribute('stroke-dashoffset', '0');
  }

  function goNext(): void {
    if (phase !== 'live') return;
    if (index >= songs.length - 1) {
      if (confirm('That was the last song. End the show?')) finish();
      return;
    }
    advance();
  }

  function goBack(): void {
    if (phase !== 'live') return;
    const time = player?.currentTime() ?? 0;
    startSong(time > 4 || index === 0 ? index : index - 1);
  }

  function finish(): void {
    clearTimers();
    player?.destroy();
    player = null;
    clearMedia();
    renderDone();
  }

  // ---------- lock screen / headphone buttons ----------

  function setMediaMetadata(song: Song): void {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: song.title || 'Untitled', artist: 'Orpheus' });
      navigator.mediaSession.setActionHandler('play', () => void togglePlay());
      navigator.mediaSession.setActionHandler('pause', () => void togglePlay());
      navigator.mediaSession.setActionHandler('nexttrack', goNext);
      navigator.mediaSession.setActionHandler('previoustrack', goBack);
    } catch {
      // not supported
    }
  }

  function setMedia(state: PlayerState): void {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = state === 'playing' ? 'playing' : 'paused';
    } catch {
      // ignore
    }
  }

  function clearMedia(): void {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
      for (const action of ['play', 'pause', 'nexttrack', 'previoustrack'] as const) navigator.mediaSession.setActionHandler(action, null);
    } catch {
      // ignore
    }
  }

  // ---------- start ----------

  async function start(): Promise<void> {
    root.innerHTML = '<main class="page stage"><p class="muted">Getting the set ready...</p></main>';
    const result = await loadSet();
    if (!alive) return;
    set = result.set;
    songs = set.songs.filter((song) => partsOf(song).length > 0);
    if (!songs.length) {
      root.innerHTML = `<main class="page stage"><a class="stage-back" href="/" data-nav>${icon(icons.back, 18)}<span>Set</span></a><h1 class="stage-h1">Performance</h1><p class="muted">The set has no songs with audio yet.</p></main>`;
      return;
    }
    void renderReady();
  }

  void start();

  return () => {
    alive = false;
    clearTimers();
    player?.destroy();
    player = null;
    clearMedia();
    wake.dispose();
  };
}
