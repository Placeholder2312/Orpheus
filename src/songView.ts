import { onKeys } from './keys';
import { allSongs, fetchAudioBytes, loadSetFast, saveLyrics, saveSingers, saveMarkers } from './data';
import { drawWaveform, PLACEHOLDER_PEAKS } from './waveform';
import { loadReferences } from './data';
import { referenceToSong } from './referenceModel';
import { attachMiniPlayer } from './miniPlayer';
import { saveEach } from './saveEach';
import { mountChordBlock, type ChordBlock } from './chordBlock';
import { mashupBars } from './mashupBars';
import { mountStrip, type Strip } from './chordStrip';
import { barAt, readGrid, type Grid } from './beats';
import type { Sheet } from './chordModel';
import { clampCrop, readCrop, writeCrop, type Crop } from './crop';
import { seedAnalysis, shareAnalysis } from './analysisSync';
import { songAudioSignature } from './audioSignature';
import { mountFollow, type Follow } from './chordFollow';
import { mountFloat, type Float } from './floatPlayer';
import { canGenerate, isGuitarMode } from './guitar';
import { mountTabs, tabsCardHtml } from './tabsPad';
import { mountMetronome, type Metronome } from './metronome';
import { countIn, countInOn, setCountIn } from './countIn';
import { shiftKey } from './key';
import { formatTime } from './layout';
import {
  clampShift,
  MAX_SHIFT,
  MIN_SHIFT,
  getStoredPosition,
  getStoredShift,
  keyLabel,
  songKey,
  storePosition,
  storeShift,
  baseShift,
} from './music';
import { TrackPlayer, type PlayerLoad, type PlayerState } from './player';
import { defaultMix, readMix, volumeToGain, writeMix, type MixLevels } from './mix';
import { PART_LABEL, PART_ORDER, partKey, type PartKind } from './parts';
import { RootTone, Tanpura, rootFrequency, rootNoteName } from './tone';
import type { OrpheusSet, Song } from './types';
import { sectionAt } from './medley';
import { MEDLEY_RATE } from './medley';
import {
  buildMedley,
  forgetFailures,
  markLoading,
  medleyControlsHtml,
  medleyLoaders,
  medleyPlan,
  medleySections,
  fullMix,
  medleyMoreHtml,
  keyStripHtml,
  recordFailure,
  storeChoice,
  type MedleyState,
} from './medleyView';
import { errorMessage, esc, icon, icons, topBar } from './ui';

const ARTWORK = [
  { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
  { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
];

/** Pasted lyrics are often messy; tidy spacing, then show stanzas with hanging-indent lines. */
export function lyricsBodyHtml(raw: string): string {
  const text = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+$/, ''))
    .join('\n')
    .replace(/^\n+|\n+$/g, '')
    .replace(/\n{3,}/g, '\n\n');
  if (!text) return '';
  const stanzas = text
    .split('\n\n')
    .map(
      (stanza) =>
        `<p class="ly-stanza">${stanza
          .split('\n')
          .map((line) => `<span class="ly-line">${esc(line.replace(/^[ \t]+/, '')) || '&nbsp;'}</span>`)
          .join('')}</p>`,
    )
    .join('');
  return `<div class="lyrics">${stanzas}</div>`;
}

/** The lyrics card: reading view with an Edit button, or an Add button when the song has none yet. */
function lyricsCardHtml(raw: string): string {
  const body = lyricsBodyHtml(raw);
  const label = body ? 'Edit lyrics' : 'Add lyrics';
  return `<section class="card lyrics-card" id="lyrics-card">
    ${body || '<p class="muted small">No lyrics yet.</p>'}
    <div class="lyrics-head"><button type="button" class="lyrics-edit-btn" id="lyrics-edit">${icon(icons.edit, 14)} <span>${label}</span></button></div>
  </section>`;
}

function toneHalfHtml(iconNode: typeof icons.volume, main: string, sub: string): string {
  return `<span class="tone-main">${icon(iconNode, 20)}<span>${esc(main)}</span></span><span class="tone-sub">${esc(sub)}</span>`;
}
const tanpuraHtml = (on: boolean): string => toneHalfHtml(icons.music, 'Tanpura', on ? 'Tap to stop' : 'Tap to start');

export function mountSong(root: HTMLElement, songId: string): () => void {
  let alive = true;
  let player: TrackPlayer | null = null;
  let song: Song | null = null;
  let medley: MedleyState | null = null; // set when linked songs are played as one
  let section = { song: 0, inChange: false };
  let repeat: number | null = null; // the change being repeated
  let lowMemory = ''; // medley id, when this phone had to fall back to one song at a time
  let accidentals: OrpheusSet['accidentals'] = 'sharp';
  let a4 = 440;
  let shift = 0;
  let mix: MixLevels = defaultMix();
  const muted: Record<PartKind, boolean> = { vocals: false, guitar: false, track: false };
  let dragging = false;
  let wavePeaks: Float32Array | null = null;
  let wakeLock: WakeLockSentinel | null = null;
  let lastTimeUpdate = 0;
  let lastSavedAt = 0;
  let startPosition = 0;
  let sheets: OrpheusSet['chords'] = {};
  let chordBlocks: ChordBlock[] = [];
  // A Mashup's chords, followed bar by bar across all its songs.
  let mashStrip: Strip | null = null;
  let mashShown: (Sheet | null)[] = [];
  let mashFollow: { grid: Grid; origin: number[] } | null = null;
  let mashBar = -1;
  let follow: Follow | null = null;
  let mini: Float | null = null;
  /** A reference song's tracks after the three the main player holds; each plays on its own. */
  let extraTracks: { name: string; key: string }[] = [];
  /** Reference songs are edited in Admin only: the song page's saves are for songs in the set. */
  let isReference = false;
  let refNames: Partial<Record<PartKind, string>> = {};
  const extraUrls = new Map<string, string>();
  const pauseExtras = (except?: HTMLAudioElement): void => {
    root.querySelectorAll<HTMLAudioElement>('.ref-extra audio').forEach((audio) => {
      if (audio !== except) audio.pause();
    });
  };
  function bindExtras(): void {
    root.querySelectorAll<HTMLAudioElement>('.ref-extra audio').forEach((audio) => {
      attachMiniPlayer(audio);
      audio.addEventListener('play', () => {
        pauseExtras(audio);
        if (player?.isPlaying) player.pause();
      });
      const key = audio.dataset.key!;
      const known = extraUrls.get(key);
      if (known) {
        audio.src = known;
        return;
      }
      // loaded whole: a streamed file cannot be sought, since the server sends no byte ranges
      void fetchAudioBytes(key).then(
        (bytes) => {
          if (!alive) return;
          const url = extraUrls.get(key) ?? URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
          extraUrls.set(key, url);
          audio.src = url;
        },
        () => {
          const row = audio.closest('.ref-track-row');
          if (alive && row) row.insertAdjacentHTML('beforeend', '<div class="error">Could not load this track.</div>');
        },
      );
    });
  }
  let metronome: Metronome | null = null;
  /** Cancels the count-in that is running, if one is. */
  let counting: (() => void) | null = null;
  /** False until the song has been started on this visit; a count-in then begins at its in point, not where it was left. */
  let marks: { t: number }[] = [];
  let markNear = false;
  let cut: Crop | null = null;
  let shownSheet: Sheet | null = null;
  let beatAudio: [AudioBuffer, AudioBuffer[]] | null = null;
  const pitchHref = `/pitch?song=${encodeURIComponent(songId)}`;
  const rootTone = new RootTone();
  const tanpura = new Tanpura();
  let tonePointer: number | null = null;

  root.innerHTML = `${topBar('set', pitchHref)}<main class="page"><div class="card row muted">${icon(icons.loader)} Loading song…</div></main>`;

  async function acquireWakeLock(): Promise<void> {
    if (!('wakeLock' in navigator) || wakeLock || document.visibilityState !== 'visible') return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      const lock = wakeLock;
      lock.addEventListener('release', () => {
        if (wakeLock === lock) wakeLock = null;
      });
    } catch {
      wakeLock = null;
    }
  }

  async function releaseWakeLock(): Promise<void> {
    const lock = wakeLock;
    wakeLock = null;
    if (!lock) return;
    try {
      await lock.release();
    } catch {
      // already released
    }
  }

  function onVisibility(): void {
    if (document.visibilityState !== 'visible') {
      stopRootTone();
      return;
    }
    if (player?.isPlaying) void acquireWakeLock();
  }

  function setMediaMetadata(current: Song): void {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: current.title || 'Untitled',
        artist: current.singers.length ? current.singers.join(', ') : 'Orpheus',
        album: 'Orpheus',
        artwork: ARTWORK,
      });
    } catch {
      // media session unavailable
    }
  }

  function setMediaPlayback(state: PlayerState): void {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState =
        state === 'playing' ? 'playing' : state === 'paused' || state === 'loading' ? 'paused' : 'none';
    } catch {
      // ignore
    }
  }

  function clearMediaSession(): void {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
      for (const action of ['play', 'pause', 'seekto', 'previoustrack', 'nexttrack'] as const) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch {
          // action unsupported
        }
      }
    } catch {
      // ignore
    }
  }

  function renderMissing(): void {
    if (!alive) return;
    root.innerHTML = `${topBar('set')}<main class="page">
      <section class="card">
        <h1>Song not found</h1>
        <p class="muted">This song is not in the current set.</p>
        <a class="btn" href="/" data-nav>${icon(icons.back)} Back to set</a>
      </section>
    </main>`;
  }

  function stateLabel(state: PlayerState): string {
    if (state === 'loading') return 'Loading and decoding audio…';
    if (state === 'playing') return 'Playing';
    if (state === 'paused') return 'Paused';
    if (state === 'ended') return 'Finished';
    if (state === 'error') return 'Could not play';
    return 'Ready';
  }

  /** The song whose key applies now: in a medley, the part being played. */
  function keySong(): Song | null {
    return medley ? medley.chain[section.song] : song;
  }

  function shiftFor(index: number): number {
    return clampShift(shift + (medley?.offsets[index] ?? 0));
  }

  /** Lower / Higher, plus any change made to the playing song alone. */
  function currentShift(): number {
    return medley ? shiftFor(section.song) : shift;
  }

  function effectiveKeyText(): string {
    const current = keySong();
    if (!current) return 'No key';
    const key = songKey(current);
    if (!key) return 'No key';
    return keyLabel(shiftKey(key, currentShift()), accidentals);
  }

  /** The key the recording itself is in, when the admin has said it differs from the performance key. */
  function mp3KeyHtml(): string {
    const current = keySong();
    const key = current ? songKey(current) : null;
    if (!current || !key || current.audioTonic == null || current.audioTonic === key.tonic) return '';
    return `<p class="muted small">MP3 key: ${esc(keyLabel({ tonic: current.audioTonic, mode: key.mode }, accidentals))}</p>`;
  }

  function shiftText(): string {
    const current = keySong();
    if (!current) return '';
    const key = songKey(current);
    if (!key) return 'No key set for this song';
    const original = keyLabel(key, accidentals);
    const total = currentShift();
    if (total === 0) return '';
    const steps = Math.abs(total);
    return `Just trying: ${total > 0 ? 'up' : 'down'} ${steps} semitone${steps === 1 ? '' : 's'}. Performance key is ${original}.`;
  }

  /** The first sung note as it sounds now, when the admin has set it: the same one Practice plays. */
  function startPitchClass(): number | null {
    const current = keySong();
    if (!current || current.startPc === undefined) return null;
    return (((current.startPc + baseShift(current) + currentShift()) % 12) + 12) % 12;
  }

  function noteHalfHtml(pc: number | null): string {
    if (pc === null) return toneHalfHtml(icons.volume, 'Note', 'No key set');
    return toneHalfHtml(icons.volume, rootNoteName(pc, accidentals), startPitchClass() === null ? 'Hold · key note' : 'Hold · first note');
  }

  /** Sa for the tanpura: the key's own note, not the first sung note. */
  function tanpuraPitchClass(): number | null {
    const current = keySong();
    const key = current ? songKey(current) : null;
    return key ? shiftKey(key, currentShift()).tonic : rootPitchClass();
  }

  function stopTanpura(): void {
    if (!tanpura.playing) return;
    tanpura.stop();
    const button = document.getElementById('tanpura-button');
    if (button) {
      button.innerHTML = tanpuraHtml(false);
      button.setAttribute('aria-pressed', 'false');
    }
  }

  function rootPitchClass(): number | null {
    const first = startPitchClass();
    if (first !== null) return first;
    const current = keySong();
    if (!current) return null;
    const key = songKey(current);
    return key ? shiftKey(key, currentShift()).tonic : null;
  }

  function stopRootTone(): void {
    tonePointer = null;
    rootTone.stop();
  }

  async function startRootTone(): Promise<void> {
    const pc = rootPitchClass();
    if (pc === null) return;
    try {
      await rootTone.start(rootFrequency(pc, a4));
    } catch {
      stopRootTone();
    }
  }

  function updateRootToneButton(): void {
    const button = document.getElementById('root-tone-button') as HTMLButtonElement | null;
    if (!button) return;
    const pc = rootPitchClass();
    const hint = document.getElementById('root-tone-hint');
    const drone = document.getElementById('tanpura-button') as HTMLButtonElement | null;
    if (pc === null) {
      button.innerHTML = noteHalfHtml(null);
      button.disabled = true;
      if (drone) drone.disabled = true;
      stopTanpura();
      if (hint) hint.textContent = '';
      return;
    }
    button.innerHTML = noteHalfHtml(pc);
    const idle = !!player && !player.isBusy && !player.isPlaying;
    button.disabled = !idle;
    if (drone) drone.disabled = !idle && !tanpura.playing;
    const sa = tanpuraPitchClass();
    if (tanpura.playing && sa !== null) tanpura.retune(rootFrequency(sa, a4));
    if (hint) hint.textContent = '';
  }

  /** A mashup's keys in playing order, as one line. */
  function allKeysHtml(current: MedleyState): string {
    const labels = current.chain.map((item, i) => {
      const key = songKey(item);
      return key ? keyLabel(shiftKey(key, shiftFor(i)), accidentals) : 'No key';
    });
    // the same key all the way through is said once
    const shown = new Set(labels).size === 1 ? [labels[0]] : labels;
    return shown.map((label) => `<span>${esc(label)}</span>`).join(' → ');
  }

  function syncShiftUi(): void {
    if (!alive || !song) return;
    const keyEl = document.getElementById('key-display');
    if (keyEl) keyEl.textContent = effectiveKeyText();
    const allKeys = document.getElementById('all-keys');
    if (allKeys && medley) allKeys.innerHTML = allKeysHtml(medley);
    const textEl = document.getElementById('shift-text');
    if (textEl) textEl.textContent = shiftText();
    const key = songKey(keySong() ?? song);
    const down = document.getElementById('shift-down') as HTMLButtonElement | null;
    const up = document.getElementById('shift-up') as HTMLButtonElement | null;
    if (down) down.disabled = !key || shift <= MIN_SHIFT;
    if (up) up.disabled = !key || shift >= MAX_SHIFT;
    moveChords();
    updateRootToneButton();
    syncSongKeys();
  }

  function syncSongKeys(): void {
    if (!medley) return;
    const texts = new Set<string>();
    medley.chain.forEach((item, i) => {
      const key = songKey(item);
      const label = document.querySelector(`[data-song-key="${i}"]`);
      const text = key ? keyLabel(shiftKey(key, shiftFor(i)), accidentals) : 'No key';
      if (label) label.textContent = text;
      texts.add(text);
      const strip = document.querySelector(`[data-strip-key="${i}"]`);
      if (strip) strip.textContent = text;
      const seg = document.querySelector(`[data-seg="${i}"]`);
      seg?.classList.toggle('now', i === section.song);
      seg?.setAttribute('aria-current', String(i === section.song));
      document.querySelectorAll<HTMLButtonElement>(`[data-offset="${i}"]`).forEach((button) => {
        const next = shift + medley!.offsets[i] + Number(button.dataset.step);
        button.disabled = next < MIN_SHIFT || next > MAX_SHIFT;
      });
    });
    // the same key all the way: the strip only needs the song names
    document.querySelectorAll<HTMLElement>('[data-strip-key]').forEach((label) => (label.hidden = texts.size <= 1));
    const reset = document.getElementById('song-keys-reset');
    if (reset) reset.hidden = !medley.offsets.some(Boolean);
    // Pitch check follows the song that is playing.
    const pitch = document.querySelector<HTMLAnchorElement>('a[href^="/pitch"]');
    if (pitch) pitch.setAttribute('href', `/pitch?song=${encodeURIComponent(medley.chain[section.song].id)}`);
  }

  /** Lower / Higher moved, or one song's key changed: save it and tell the player. */
  function applySongKeys(): void {
    if (!medley) return;
    // Each song remembers its key, so the Set screen and Pitch check agree.
    medley.chain.forEach((item, i) => storeShift(item.id, shiftFor(i)));
    player?.setPlan(medleyPlan(medley));
  }

  function showError(message: string): void {
    const text = document.getElementById('player-error');
    if (!text) return;
    text.hidden = false;
    text.textContent = message;
  }

  function applyMix(): void {
    if (!player) return;
    for (const kind of PART_ORDER) player.setVolume(kind, muted[kind] ? 0 : volumeToGain(mix[kind]));
  }

  function setMuted(kind: PartKind, isMuted: boolean): void {
    muted[kind] = isMuted;
    const name = PART_LABEL[kind].toLowerCase();
    const button = document.getElementById(`mute-${kind}`);
    if (button) {
      button.setAttribute('aria-pressed', String(isMuted));
      button.setAttribute('aria-label', isMuted ? `Unmute ${name}` : `Mute ${name}`);
      button.innerHTML = `${icon(isMuted ? icons.volumeOff : icons.volume, 18)}<span>${isMuted ? 'Unmute' : 'Mute'}</span>`;
    }
    applyMix();
  }

  /** Linked songs on a phone that loads one recording at a time: tapping another part's Unmute switches to it. */
  function switchMedleyPart(kind: PartKind): void {
    const current = medley;
    if (!current || kind === current.chosen || player?.isBusy) return;
    current.chosen = kind;
    storeChoice(current.id, kind);
    // A new player drops the old recording from memory before the next one is loaded.
    const at = player?.currentTime() ?? 0;
    setRepeat(null);
    player?.destroy();
    wavePeaks = null;
    player = createPlayer();
    player.setShift(shift);
    player.setPlan(medleyPlan(current));
    player.seek(at);
    startPosition = at;
    applyMix();
    // Words being typed stay on screen.
    const editing = document.getElementById('lyrics-save') ? document.getElementById('lyrics-card') : null;
    renderSong();
    if (editing) document.getElementById('lyrics-card')?.replaceWith(editing);
    updateControls('idle');
  }

  /** Parts that get a slider: only the ones the song has. */
  function mixerParts(current: Song): PartKind[] {
    if (medley) return medley.parts;
    // a reference song lists its tracks in the order and under the names given in Admin
    const order: readonly PartKind[] = isReference ? ['track', 'vocals', 'guitar'] : PART_ORDER;
    return order.filter((kind) => partKey(current, kind) !== '');
  }

  function renderMixer(): string {
    if (!song) return '';
    const row = (kind: PartKind) => {
      const label = esc((isReference && refNames[kind]) || PART_LABEL[kind]);
      return `
      <div class="mix-row">
        <span class="mix-label" id="mix-${kind}-label">${label}</span>
        <input class="mix-slider" id="mix-${kind}" type="range" min="0" max="100" step="1" value="${mix[kind]}" aria-labelledby="mix-${kind}-label" />
        <button type="button" class="mix-mute" id="mute-${kind}" aria-pressed="false" aria-label="Mute ${label.toLowerCase()}">${icon(icons.volume, 18)}<span>Mute</span></button>
      </div>`;
    };
    // Order is Vocals, Guitar, Track.
    return `<div class="mixer">
      ${mixerParts(song).map(row).join('')}
    </div>`;
  }

  function attachMixer(): void {
    const bind = (kind: PartKind) => {
      const slider = document.getElementById(`mix-${kind}`) as HTMLInputElement | null;
      if (!slider) return;
      slider.addEventListener('input', () => {
        if (medley && !fullMix(medley) && kind !== medley.chosen) {
          switchMedleyPart(kind);
          return;
        }
        mix[kind] = Number(slider.value);
        if (muted[kind]) setMuted(kind, false);
        applyMix();
      });
      slider.addEventListener('change', () => {
        if (song) writeMix(song.id, mix);
      });
      document.getElementById(`mute-${kind}`)?.addEventListener('click', () => {
        if (medley && !fullMix(medley) && kind !== medley.chosen) {
          switchMedleyPart(kind);
          return;
        }
        setMuted(kind, !muted[kind]);
      });
    };
    if (!song) return;
    mixerParts(song).forEach((kind) => {
      bind(kind);
      if (muted[kind]) setMuted(kind, true); // a redrawn mixer must still say what is muted
    });
  }

  function updateControls(state?: PlayerState): void {
    if (!alive || !player || !song) return;
    if (!state) return;
    if (state === 'loading' || state === 'playing') {
      stopRootTone();
      stopTanpura();
    }
    mini?.state(state === 'playing', state === 'loading');
    const button = document.getElementById('play-button') as HTMLButtonElement | null;
    const playIcon = document.getElementById('play-icon');
    const playText = document.getElementById('play-text');
    const status = document.getElementById('player-status');
    if (button) button.disabled = state === 'loading';
    if (playIcon) playIcon.innerHTML = icon(state === 'loading' ? icons.loader : state === 'playing' ? icons.pause : icons.play, 24);
    if (playText) playText.textContent = state === 'loading' ? 'Loading…' : state === 'playing' ? 'Pause' : 'Play';
    if (status) {
      status.textContent = stateLabel(state);
      // the Play button already shows the state; only a failure needs words
      status.className = state === 'error' ? 'error' : 'sr-only';
    }
    updateRootToneButton();
  }

  function stopCount(): void {
    counting?.();
    counting = null;
  }

  /** Plays through `start`; with the count-in on, every start and resume gets one bar of clicks first. At the beginning or end of the song it starts from the in point. */
  function playCounted(current: TrackPlayer, load: PlayerLoad, id: string, start: () => void): void {
    const from = cut?.start ?? 0;
    const at = current.currentTime();
    const atEdge = at <= from + 0.3 || (current.duration > 0 && at >= current.duration - 0.2);
    if (current.isPlaying) return start();
    if (!countInOn()) {
      // with the metronome going, the song waits for its beat instead
      current.startIn = metronome?.align(current.currentTime()) ?? null;
      return start();
    }
    if (atEdge) current.seek(from);
    metronome?.quiet(true);
    const button = document.getElementById('play-button') as HTMLButtonElement | null;
    counting = countIn({
      player: current,
      load,
      songId: id,
      show: (count) => {
        const face = document.getElementById('play-icon');
        const text = document.getElementById('play-text');
        if (face) face.innerHTML = `<span class="stage-count-num">${count || '…'}</span>`;
        if (text) text.textContent = 'Cancel';
        if (button) button.disabled = false;
      },
      play: () => {
        counting = null;
        start();
      },
    });
  }

  function togglePlayback(): void {
    if (!player || !song) return;
    if (player.isBusy) return;
    pauseExtras();
    if (counting) {
      stopCount();
      metronome?.quiet(false);
      updateControls('idle');
      return;
    }
    const errorEl = document.getElementById('player-error');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    if (medley) {
      const current = player;
      if (!current.duration) markLoading(medley.id, true);
      const playing = medley;
      const load = medleyLoaders(playing, () => current.setPlan(medleyPlan(playing)), (message) => {
        const notice = document.getElementById('player-notice');
        if (notice) {
          notice.hidden = false;
          notice.textContent = message;
        }
      });
      playCounted(current, load, playing.id, () => void current.toggle(load));
      return;
    }
    if (cut && !player.isPlaying) {
      const at = player.currentTime();
      if (at < cut.start - 0.05 || at >= cut.end - 0.2) player.seek(cut.start);
    }
    const current = player;
    const load = songLoaders();
    playCounted(current, load, song.id, () => void current.toggle(load));
  }

  function songLoaders(): PlayerLoad {
    const keyOf = (kind: PartKind): (() => Promise<ArrayBuffer>) | null => {
      const key = song ? partKey(song, kind) : '';
      return key ? () => fetchAudioBytes(key) : null;
    };
    return { vocals: keyOf('vocals'), guitar: keyOf('guitar'), track: keyOf('track') };
  }

  function medleyLyricsHtml(current: MedleyState): string {
    // No visible headings: the lyrics read in one go and the coloured edge changes only between songs.
    const body = medleySections(current)
      .map((part) => {
        const text = lyricsBodyHtml(part.text);
        if (!text) return '';
        return `<div class="medley-part medley-song-${part.index % 2}" data-section="${part.key}" role="group" aria-label="${esc(part.heading)}">${text}</div>`;
      })
      .join('') || '<p class="muted small">No lyrics yet.</p>';
    return `<section class="card lyrics-card" id="lyrics-card">${body}
      <div class="lyrics-head"><button type="button" class="lyrics-edit-btn" id="lyrics-edit">${icon(icons.edit, 14)} <span>Edit lyrics</span></button></div>
    </section>`;
  }

  function openMedleyEditor(current: MedleyState): void {
    const card = document.getElementById('lyrics-card');
    if (!card) return;
    const parts = medleySections(current);
    card.innerHTML = `<p class="label">Edit lyrics · everyone will see your changes</p>
      ${parts.map((part) => `<label class="label" for="ly-${part.key}">${esc(part.heading)}</label><textarea id="ly-${part.key}" class="lyrics-edit" rows="10" spellcheck="false">${esc(part.text)}</textarea>`).join('')}
      <div id="lyrics-error" class="error" role="alert" hidden></div>
      <div class="lyrics-actions">
        <button type="button" class="primary" id="lyrics-save">${icon(icons.save, 18)} <span>Save</span></button>
        <button type="button" class="btn" id="lyrics-cancel">Cancel</button>
      </div>`;
    const save = document.getElementById('lyrics-save') as HTMLButtonElement;
    document.getElementById('lyrics-cancel')?.addEventListener('click', closeLyricsEditor);
    save.addEventListener('click', () => {
      // Each box is that song's own lyrics, so both pages always show the same words.
      const changed: { item: Song; value: string }[] = [];
      let emptied = false;
      for (const part of parts) {
        const area = document.getElementById(`ly-${part.key}`) as HTMLTextAreaElement;
        const value = area.value.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();
        const item = current.chain[part.index];
        if (value === item.lyrics.trim()) continue;
        if (!value) emptied = true;
        else changed.push({ item, value });
      }
      const fail = (message: string): void => {
        const errorEl = document.getElementById('lyrics-error');
        if (errorEl) {
          errorEl.hidden = false;
          errorEl.textContent = message;
        }
        save.disabled = false;
      };
      if (emptied) {
        fail('The lyrics cannot be empty. Cancel to keep the old ones.');
        return;
      }
      save.disabled = true;
      void (async () => {
        await saveEach(changed, ({ item }) => item.title || 'Untitled', async ({ item, value }) => {
          item.lyrics = await saveLyrics(item.id, value);
        });
        if (alive) closeLyricsEditor();
      })().catch((caught: unknown) => {
        if (alive) fail(errorMessage(caught, 'Could not save the lyrics.'));
      });
    });
  }

  function bindLyricsEdit(): void {
    document.getElementById('lyrics-edit')?.addEventListener('click', openLyricsEditor);
  }

  function closeLyricsEditor(): void {
    const card = document.getElementById('lyrics-card');
    if (!card || !song) return;
    card.outerHTML = medley ? medleyLyricsHtml(medley) : lyricsCardHtml(song.lyrics);
    bindLyricsEdit();
  }

  /** Lets a singer change the shared lyrics, for example to drop a verse. */
  function openLyricsEditor(): void {
    if (medley) {
      openMedleyEditor(medley);
      return;
    }
    const card = document.getElementById('lyrics-card');
    if (!card || !song) return;
    card.innerHTML = `<label class="label" for="lyrics-text">${song.lyrics.trim() ? 'Edit' : 'Add'} lyrics · everyone will see your changes</label>
      <textarea id="lyrics-text" class="lyrics-edit" rows="14" spellcheck="false">${esc(song.lyrics)}</textarea>
      <div class="muted small">Keep a blank line between verses.${song.lyrics.trim() ? ' Delete a verse to remove it.' : ''}</div>
      <div id="lyrics-error" class="error" role="alert" hidden></div>
      <div class="lyrics-actions">
        <button type="button" class="primary" id="lyrics-save">${icon(icons.save, 18)} <span>Save</span></button>
        <button type="button" class="btn" id="lyrics-cancel">Cancel</button>
      </div>`;
    const text = document.getElementById('lyrics-text') as HTMLTextAreaElement;
    const save = document.getElementById('lyrics-save') as HTMLButtonElement;
    const errorEl = document.getElementById('lyrics-error');
    document.getElementById('lyrics-cancel')?.addEventListener('click', closeLyricsEditor);
    save.addEventListener('click', () => {
      const value = text.value.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();
      const fail = (message: string): void => {
        if (errorEl) {
          errorEl.hidden = false;
          errorEl.textContent = message;
        }
        save.disabled = false;
      };
      if (!value) {
        fail(song?.lyrics.trim() ? 'The lyrics cannot be empty. Cancel to keep the old ones.' : 'Type or paste the lyrics first.');
        return;
      }
      save.disabled = true;
      if (errorEl) errorEl.hidden = true;
      void saveLyrics(song?.id ?? '', value).then(
        (saved) => {
          if (!alive || !song) return;
          song.lyrics = saved;
          closeLyricsEditor();
        },
        (caught: unknown) => {
          if (alive) fail(errorMessage(caught, 'Could not save the lyrics.'));
        },
      );
    });
    text.focus();
  }

  function applyShift(next: number): void {
    if (!song) return;
    const clamped = clampShift(next);
    if (clamped === shift) return;
    shift = clamped;
    stopRootTone();
    storeShift(song.id, shift);
    player?.setShift((medley ? 0 : baseShift(song)) + shift);
    applySongKeys();
    const notice = document.getElementById('shift-notice');
    if (notice) notice.hidden = true;
    syncShiftUi();
  }

  /** Guitar mode: one block of chords per song on this page. */
  function mountChordCard(): void {
    chordBlocks = [];
    follow?.dispose();
    follow = null;
    mashStrip?.remove();
    mashStrip = null;
    mashShown = [];
    mashFollow = null;
    mashBar = -1;
    const card = document.getElementById('chords-card');
    if (!card || !song) return;
    const songs = medley ? medley.chain : [song];
    chordBlocks = songs.map((item, index) => {
      const block = card.appendChild(document.createElement('div'));
      block.className = 'chord-block';
      return mountChordBlock(block, {
        song: item,
        entry: sheets?.[item.id],
        accidentals,
        title: medley ? item.title || 'Untitled' : undefined,
        detect: medley || !canGenerate() ? undefined : async () => follow?.detect(),
        onShow: (sheet) => {
          shownSheet = sheet;
          follow?.sheet(sheet);
          if (medley) {
            mashShown[index] = sheet;
            followMashup();
          }
        },
      });
    });
    moveChords();
    if (!medley) {
      follow = mountFollow(card, {
        songId: song.id,
        signature: songAudioSignature(song),
        manualSheet: !!sheets?.[song.id]?.text.trim(),
        time: () => player?.currentTime() ?? 0,
        playing: () => !!player?.isPlaying,
        seek: (t) => player?.seek(t),
        changed: (share = true) => {
          chordBlocks.forEach((block) => block.refresh());
          if (share) shareAnalysis(song?.id ?? songId);
        },
        load: async () => player?.preload(songLoaders()),
      });
      follow.sheet(shownSheet);
      if (beatAudio) follow.audio(...beatAudio);
    }
  }

  /** Gives the Mashup's strip and bar highlight their bars, timed across the whole recording. */
  function followMashup(): void {
    const current = medley;
    if (!current) return;
    const starts = [0, ...current.marks.map((mark) => mark.next)];
    const built = mashupBars(
      current.chain.map((item, i) => {
        const crop = readCrop(item);
        return { sheet: mashShown[i] ?? { capo: 0, strum: '', bars: [] }, grid: readGrid(item.id), offset: starts[i] ?? 0, from: crop?.start ?? 0, to: crop?.end ?? (item.duration || Infinity) };
      }),
    );
    mashFollow = built ? { grid: built.grid, origin: built.origin } : null;
    if (!built) {
      mashStrip?.remove();
      mashStrip = null;
      return;
    }
    mashStrip ??= mountStrip((el) => document.querySelector('#play-button')?.before(el), (t) => player?.seek(t));
    mashStrip.show(built.sheet, built.grid);
  }

  function tickMashup(time: number): void {
    if (!mashFollow) return;
    mashStrip?.tick(time);
    const spot = barAt(mashFollow.grid, mashFollow.grid.meter ?? 4, time);
    const at = spot ? (mashFollow.origin[spot.bar] ?? -1) : -1;
    if (at === mashBar) return;
    mashBar = at;
    const card = document.getElementById('chords-card');
    card?.querySelector('.bar.now')?.classList.remove('now');
    card?.querySelectorAll<HTMLElement>('.chord-grid .bar')[at]?.classList.add('now');
  }

  function moveChords(): void {
    chordBlocks.forEach((block, i) => block.move(medley ? shiftFor(i) : shift));
  }

  /** One box per song, so a mashup can change each song's singers. */
  function openSingersEditor(): void {
    const box = document.getElementById('singers-box');
    if (!box || !song) return;
    const items = medley ? medley.chain : [song];
    const before = box.innerHTML;
    box.innerHTML = `${items.map((item, i) => `<label class="label" for="singers-${i}">${esc(items.length > 1 ? item.title || 'Untitled' : 'Singers')} · everyone will see this</label><input id="singers-${i}" type="text" autocomplete="off" placeholder="Names, separated by commas" value="${esc(item.singers.join(', '))}" />`).join('')}
      <div id="singers-error" class="error" role="alert" hidden></div>
      <div class="lyrics-actions"><button type="button" class="primary" id="singers-save">${icon(icons.save, 18)} <span>Save</span></button><button type="button" class="btn" id="singers-cancel">Cancel</button></div>`;
    document.getElementById('singers-cancel')?.addEventListener('click', () => {
      box.innerHTML = before;
      document.getElementById('singers-edit')?.addEventListener('click', openSingersEditor);
    });
    const save = document.getElementById('singers-save') as HTMLButtonElement;
    save.addEventListener('click', () => {
      save.disabled = true;
      void (async () => {
        for (const [i, item] of items.entries()) {
          const value = (document.getElementById(`singers-${i}`) as HTMLInputElement).value;
          const names = value.split(',').map((name) => name.trim()).filter(Boolean);
          if (names.join() !== item.singers.join()) item.singers = await saveSingers(item.id, names);
        }
        const line = items.length > 1 && song ? song.singers : items[0].singers;
        box.innerHTML = `<p class="muted">${line.length ? esc(line.join(', ')) : 'No singers'}</p><button type="button" class="lyrics-edit-btn" id="singers-edit" aria-label="Edit singers">${icon(icons.edit, 14)} <span>Edit singers</span></button>`;
        document.getElementById('singers-edit')?.addEventListener('click', openSingersEditor);
      })().catch((caught: unknown) => {
        const error = document.getElementById('singers-error');
        if (error) {
          error.hidden = false;
          error.textContent = errorMessage(caught, 'Could not save the singers.');
        }
        save.disabled = false;
      });
    });
  }

  function renderSong(): void {
    if (!alive || !song) return;
    const total = song.duration > 0 ? song.duration : 0;
    // One recording at a time: the others show as muted until chosen, like a normal song's mixer.
    if (medley && !fullMix(medley)) for (const kind of medley.parts) muted[kind] = kind !== medley.chosen;
    const rootPc = rootPitchClass();
    const rootHint = '';
    root.innerHTML = `${topBar('set', pitchHref)}
      <main class="page${isReference ? ' is-reference' : ''}">
        <section class="song-head">
          ${medley ? `<div class="kicker">Mashup · ${medley.chain.length} songs</div>` : ''}
          <h1>${esc(song.title || 'Untitled')}</h1>
          <div id="singers-box"><p class="muted">${song.singers.length ? esc(song.singers.join(', ')) : 'No singers'}</p><button type="button" class="lyrics-edit-btn" id="singers-edit" aria-label="Edit singers">${icon(icons.edit, 14)} <span>Edit singers</span></button></div>
          ${lowMemory ? '<div class="warning-line">This phone is low on memory, so these songs open one at a time. <button type="button" class="btn small-btn" id="medley-retry">Try together again</button></div>' : ''}
          <div class="muted small key-caption">Key</div>
          ${medley ? `<div class="all-keys" id="all-keys">${allKeysHtml(medley)}</div>` : `<div class="key-display" id="key-display">${esc(effectiveKeyText())}</div>${mp3KeyHtml()}`}
          <div class="shift-text" id="shift-text">${esc(shiftText())}</div>
          <div class="shift-row">
            <button type="button" class="shift-btn" id="shift-down" aria-label="Lower the key one semitone">${icon(icons.minus)} <span>Lower</span></button>
            <button type="button" class="shift-btn" id="shift-up" aria-label="Raise the key one semitone">${icon(icons.plus)} <span>Higher</span></button>
          </div>
          <div id="shift-notice" class="warning-line" role="status" hidden></div>
        </section>
        <section class="card root-tone-card">
          <div class="tone-split" role="group" aria-label="Reference sounds">
            <button type="button" class="tone-half tone-note" id="root-tone-button" aria-describedby="root-tone-hint" ${rootPc === null ? 'disabled' : ''}>${noteHalfHtml(rootPc)}</button>
            <button type="button" class="tone-half tone-tanpura" id="tanpura-button" aria-pressed="false" ${rootPc === null ? 'disabled' : ''}>${tanpuraHtml(false)}</button>
          </div>
          <div id="root-tone-hint" class="muted small">${esc(rootHint)}</div>
        </section>
        <section class="card player">
          <button type="button" class="primary play-btn" id="play-button">
            <span id="play-icon">${icon(icons.play, 24)}</span>
            <span id="play-text">Play</span>
          </button>
          <div class="wave-wrap"><canvas id="wave" class="wave" aria-hidden="true"></canvas>${medley ? '' : '<div id="marks" class="marks"></div>'}</div>
          <input id="seek" class="seek" type="range" min="0" max="${total}" step="0.01" value="${Math.min(startPosition, total)}" aria-label="Seek" />
          ${medley ? keyStripHtml(medley) : ''}
          <div class="time-row muted small"><span id="current-time">${formatTime(startPosition)}</span><span id="total-time">${formatTime(total)}</span></div>
          <div id="player-status" class="sr-only" role="status">Ready</div>
          <div id="player-error" class="error" role="alert" hidden></div>
          ${medley ? medleyControlsHtml(medley) : ''}
          <details class="fold song-tools">
            <summary>Count-in, metronome, markers</summary>
          ${
            medley
              ? ''
              : `<div class="mark-tools">
            <button type="button" class="mark-btn" id="cut-in" aria-label="Start the song here">${icon(icons.cutIn, 20)}<span>Start here</span></button>
            <button type="button" class="mark-btn" id="mark-button" aria-label="Add marker">${icon(icons.pin, 20)}<span>Add marker</span></button>
            <button type="button" class="mark-btn" id="cut-out" aria-label="End the song here">${icon(icons.cutOut, 20)}<span>End here</span></button>
          </div>`
          }
          <div class="practice">
            <button type="button" class="mix-mute metro-toggle count-toggle" aria-pressed="${countInOn()}" aria-label="Count in before the song">${icon(icons.timing, 18)}<span>Count in</span></button>
          </div>
          </details>
          ${renderMixer()}
          <div id="player-notice" class="warning-line" role="status" hidden></div>
        </section>
        ${medley ? medleyMoreHtml(medley, `/song/${encodeURIComponent(songId)}?single=1`) : ''}
        ${isGuitarMode() ? '<section class="card lyrics-card" id="chords-card"></section>' : ''}
        ${medley ? medleyLyricsHtml(medley) : lyricsCardHtml(song.lyrics)}
        ${isGuitarMode() && !medley ? `<section class="card tabs-card">${tabsCardHtml()}</section>` : ''}
        ${extraTracks.length ? `<section class="card ref-extra"><h2>More tracks</h2><p class="muted small">Each plays on its own, not in time with the player above.</p>${extraTracks.map((track) => `<div class="ref-track-row"><div>${esc(track.name)}</div><audio preload="metadata" data-key="${esc(track.key)}"></audio></div>`).join('')}</section>` : ''}
      </main>`;
    mountChordCard();
    if (isGuitarMode() && !medley) mountTabs(songId);
    bindExtras();

    document.getElementById('singers-edit')?.addEventListener('click', openSingersEditor);
    bindLyricsEdit();
    const playButton = document.getElementById('play-button');
    const seek = document.getElementById('seek') as HTMLInputElement | null;
    const shiftDown = document.getElementById('shift-down');
    const shiftUp = document.getElementById('shift-up');
    const rootButton = document.getElementById('root-tone-button') as HTMLButtonElement | null;
    if (!playButton || !seek || !player) return;
    mini?.remove();
    const playerCard = document.getElementById('seek');
    mini = isGuitarMode() && playerCard ? mountFloat(playerCard, togglePlayback, (t) => player?.seek(t)) : null;

    metronome?.dispose();
    metronome = null;
    const practice = document.querySelector('.player .practice');
    if (practice)
      metronome = mountMetronome(practice, { songId: medley ? (medley.joined ? medley.id : `${medley.id}:free`) : songId, name: 'Metronome', playing: () => !!player?.isPlaying && !player.isWaiting, time: () => player?.currentTime() ?? 0 });

    const countToggle = document.querySelector<HTMLButtonElement>('.count-toggle');
    countToggle?.addEventListener('click', () => {
      const on = !countInOn();
      setCountIn(on);
      countToggle.setAttribute('aria-pressed', String(on));
      if (!on && counting) {
        stopCount();
        metronome?.quiet(false);
        updateControls('idle');
      }
    });

    paintWave(startPosition, player.duration || song.duration || 0);

    playButton.addEventListener('click', togglePlayback);
    shiftDown?.addEventListener('click', () => applyShift(shift - 1));
    shiftUp?.addEventListener('click', () => applyShift(shift + 1));

    const tanpuraButton = document.getElementById('tanpura-button') as HTMLButtonElement | null;
    tanpuraButton?.addEventListener('click', () => {
      if (tanpura.playing) {
        stopTanpura();
        return;
      }
      const sa = tanpuraPitchClass();
      if (sa === null) return;
      tanpuraButton.innerHTML = tanpuraHtml(true);
      tanpuraButton.setAttribute('aria-pressed', 'true');
      void tanpura.start(rootFrequency(sa, a4)).catch(stopTanpura);
    });

    if (rootButton) {
      rootButton.addEventListener('contextmenu', (event) => event.preventDefault());
      rootButton.addEventListener('pointerdown', (event) => {
        if (rootButton.disabled || tonePointer !== null) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        event.preventDefault();
        tonePointer = event.pointerId;
        try {
          rootButton.setPointerCapture(event.pointerId);
        } catch {
          // pointer capture unavailable
        }
        void startRootTone();
      });
      const endPointer = (event: PointerEvent) => {
        if (tonePointer === null || event.pointerId !== tonePointer) return;
        try {
          if (rootButton.hasPointerCapture(event.pointerId)) {
            rootButton.releasePointerCapture(event.pointerId);
          }
        } catch {
          // already released
        }
        stopRootTone();
      };
      rootButton.addEventListener('pointerup', endPointer);
      rootButton.addEventListener('pointercancel', endPointer);
      rootButton.addEventListener('lostpointercapture', (event) => {
        if (tonePointer === event.pointerId) stopRootTone();
      });
      rootButton.addEventListener('keydown', (event) => {
        if ((event.key === ' ' || event.key === 'Enter') && !event.repeat && !rootButton.disabled) {
          event.preventDefault();
          if (tonePointer === null) {
            tonePointer = -1;
            void startRootTone();
          }
        }
      });
      rootButton.addEventListener('keyup', (event) => {
        if ((event.key === ' ' || event.key === 'Enter') && tonePointer === -1) {
          event.preventDefault();
          stopRootTone();
        }
      });
      rootButton.addEventListener('blur', () => {
        if (tonePointer === -1) stopRootTone();
      });
    }

    seek.addEventListener('pointerdown', () => {
      dragging = true;
    });
    paintMarks();
    document.getElementById('marks')?.addEventListener('click', (event) => {
      const t = (event.target as HTMLElement).closest<HTMLElement>('[data-t]')?.dataset.t;
      if (t !== undefined && player) player.seek(Number(t));
    });
    for (const which of ['in', 'out'] as const) {
      document.getElementById(`cut-${which}`)?.addEventListener('click', () => {
        const length = player?.duration || song?.duration || 0;
        if (!song || !length) return;
        const at = Math.round((player?.currentTime() ?? 0) * 100) / 100;
        const now = readCrop(song);
        // Tapping again on the spot where it is set puts that end back.
        const start = which === 'in' ? (now && Math.abs(now.start - at) < 1.5 ? 0 : at) : (now?.start ?? 0);
        const end = which === 'out' ? (now && Math.abs(now.end - at) < 1.5 ? length : at) : (now?.end ?? length);
        void writeCrop(song.id, clampCrop(start, end, length)).then((shared) => {
          const notice = document.getElementById('player-notice');
          if (!alive || !notice) return;
          notice.hidden = shared;
          if (!shared) notice.textContent = 'Trim saved on this device only. It will be sent again next time the set loads.';
        });
        paintMarks();
      });
    }
    document.getElementById('mark-button')?.addEventListener('click', () => {
      const at = Math.round((player?.currentTime() ?? 0) * 10) / 10;
      const before = marks;
      marks = markNear ? marks.filter((m) => Math.abs(m.t - at) >= 1.5) : [...marks, { t: at }].sort((a, b) => a.t - b.t);
      paintMarks();
      saveMarkers(songId, marks).catch((caught: unknown) => {
        marks = before;
        paintMarks();
        showError(errorMessage(caught, 'Could not save the marker.'));
      });
    });
    seek.addEventListener('input', () => {
      if (!player) return;
      const value = Number(seek.value);
      if (!dragging) player.seek(value);
      const current = document.getElementById('current-time');
      if (current) current.textContent = formatTime(value);
    });
    seek.addEventListener('change', () => {
      dragging = false;
      if (player) player.seek(Number(seek.value));
    });
    seek.addEventListener('pointerup', () => {
      if (dragging && player) {
        dragging = false;
        player.seek(Number(seek.value));
      }
    });
    syncShiftUi();
    attachMixer();
    attachMedley();
  }

  function playFrom(seconds: number): void {
    if (!player || player.isBusy) return;
    stopCount();
    player.seek(seconds);
    if (!player.isPlaying) togglePlayback();
  }

  function setRepeat(index: number | null): void {
    repeat = index;
    // the section may be closed, so its title says when something is on
    const summary = document.getElementById('more-summary');
    if (summary) summary.textContent = index === null ? 'More options' : 'More options · Repeating';
    document.querySelectorAll<HTMLButtonElement>('[data-change]').forEach((button) => {
      const on = Number(button.dataset.change) === index;
      button.setAttribute('aria-pressed', String(on));
      button.textContent = on ? 'Stop repeating' : `Repeat key change${medley && medley.marks.length > 1 ? ` ${Number(button.dataset.change) + 1}` : ''}`;
    });
  }

  function attachMedley(): void {
    document.getElementById('medley-retry')?.addEventListener('click', () => {
      forgetFailures(lowMemory);
      start();
    });
    if (!medley) return;
    const current = medley;
    const changeKeys = (): void => {
      stopRootTone();
      applySongKeys();
      syncShiftUi();
    };
    document.querySelectorAll<HTMLButtonElement>('[data-offset]').forEach((button) => {
      button.addEventListener('click', () => {
        const index = Number(button.dataset.offset);
        current.offsets[index] += Number(button.dataset.step);
        changeKeys();
      });
    });
    document.getElementById('song-keys-reset')?.addEventListener('click', () => {
      current.offsets.fill(0);
      changeKeys();
    });
    document.querySelectorAll<HTMLButtonElement>('[data-jump]').forEach((button) => {
      button.addEventListener('click', () => {
        setRepeat(null);
        const index = Number(button.dataset.jump);
        playFrom(index === 0 ? 0 : current.marks[index - 1].next);
      });
    });
    document.querySelectorAll<HTMLButtonElement>('[data-change]').forEach((button) => {
      button.addEventListener('click', () => {
        const index = Number(button.dataset.change);
        if (repeat === index) {
          setRepeat(null);
          return;
        }
        setRepeat(index);
        playFrom(Math.max(0, current.marks[index].start - 10));
      });
    });
  }

  /** Follows the music through the medley: key, hold-to-hear note and lyrics. */
  function followSection(time: number): void {
    if (!medley) return;
    if (repeat !== null && player?.isPlaying && time >= medley.marks[repeat].next + 10) {
      player.seek(Math.max(0, medley.marks[repeat].start - 10));
      return;
    }
    const next = sectionAt(medley.marks, time);
    if (next.song === section.song && next.inChange === section.inChange) return;
    const songChanged = next.song !== section.song;
    section = next;
    stopRootTone();
    syncShiftUi();
    const target = document.querySelector<HTMLElement>(`[data-section="song-${next.song}"]`);
    const card = document.getElementById('lyrics-card');
    // Only move the page when the singer is already reading the lyrics.
    if (songChanged && target && card && player?.isPlaying && card.getBoundingClientRect().top < window.innerHeight * 0.5) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  /** Pins under the seek bar, one for each marker. The button adds one here, or removes the one you are on. */
  function paintMarks(): void {
    const row = document.getElementById('marks');
    const length = player?.duration || song?.duration || 0;
    cut = song && !medley ? readCrop(song) : null;
    document.getElementById('cut-in')?.classList.toggle('near', !!cut && cut.start > 0);
    document.getElementById('cut-out')?.classList.toggle('near', !!cut && !!length && cut.end < length - 0.05);
    const shade = cut && length ? `<span class="cut" style="left:0;width:${(cut.start / length) * 100}%"></span><span class="cut" style="right:0;width:${(1 - cut.end / length) * 100}%"></span>` : '';
    if (row) {
      row.innerHTML = length
        ? shade + marks.map((m) => {
            const at = Math.min(100, (m.t / length) * 100);
            // the seek thumb travels 8px in from each end, so the pin's tip follows it
            return `<button type="button" class="mark" data-t="${m.t}" style="left:calc(${at}% + ${8 - at * 0.16}px)" aria-label="Marker at ${formatTime(m.t)}">${icon(icons.pin, 20)}</button>`;
          }).join('')
        : '';
    }
    nearMarker(Number((document.getElementById('seek') as HTMLInputElement | null)?.value ?? 0));
  }

  function nearMarker(time: number): void {
    const near = marks.some((m) => Math.abs(m.t - time) < 1.5);
    const button = document.getElementById('mark-button');
    if (near === markNear && button?.classList.contains('near') === near) return;
    markNear = near;
    button?.classList.toggle('near', near);
    const text = near ? 'Remove marker' : 'Add marker';
    button?.setAttribute('aria-label', text);
    const word = button?.querySelector('span');
    if (word) word.textContent = text;
  }

  function paintWave(time: number, duration: number): void {
    const canvas = document.getElementById('wave') as HTMLCanvasElement | null;
    // until the real waveform is worked out, a flat row of equal bars holds its place (never a fake audio shape)
    if (canvas) drawWaveform(canvas, wavePeaks ?? PLACEHOLDER_PEAKS, duration > 0 ? time / duration : 0);
  }

  function createPlayer(): TrackPlayer {
    return new TrackPlayer({
      onAudio: (beat, harmony) => {
        beatAudio = [beat, harmony];
        follow?.audio(beat, harmony);
      },
      onWaveform: (peaks) => {
        wavePeaks = peaks;
        const seekEl = document.getElementById('seek') as HTMLInputElement | null;
        paintWave(Number(seekEl?.value ?? 0), Number(seekEl?.max ?? 0));
      },
      onState: (state) => {
        if (!alive) return;
        updateControls(state);
        setMediaPlayback(state);
        // Loading finished without the tab dying, so the next visit can trust this memory level.
        if (medley && (state === 'playing' || state === 'paused' || state === 'error')) markLoading(medley.id, false);
        if (state === 'playing') void acquireWakeLock();
        else if (state === 'paused' || state === 'ended' || state === 'error') void releaseWakeLock();
        if (state === 'error') {
          showError('Could not play this song. Check the connection or upload the MP3 again.');
        }
      },
      onTime: (time, duration) => {
        if (!alive) return;
        paintWave(time, duration || song?.duration || 0);
        followSection(time);
        follow?.tick(time);
        tickMashup(time);
        nearMarker(time);
        if (cut && player && time >= cut.end) {
          player.pause();
          player.seek(cut.start);
        }
        mini?.time(time, duration || song?.duration || 0);
        if (dragging) return;
        const seek = document.getElementById('seek') as HTMLInputElement | null;
        const current = document.getElementById('current-time');
        const total = document.getElementById('total-time');
        if (seek) {
          const length = duration || song?.duration || 0;
          seek.max = String(length);
          seek.value = String(Math.min(time, length));
        }
        if (song) {
          const stamp = performance.now();
          if (stamp - lastSavedAt > 1500) {
            lastSavedAt = stamp;
            storePosition(song.id, time, duration || song.duration);
          }
        }
        if (current) {
          const now = performance.now();
          if (now - lastTimeUpdate > 80 || time === 0) {
            lastTimeUpdate = now;
            current.textContent = formatTime(time);
          }
        }
        if (total) total.textContent = formatTime(duration || song?.duration || 0);
      },
      onError: (message) => {
        if (!alive) return;
        showError(errorMessage(message, 'Playback failed.'));
        // Not a download problem: assume memory, and load less next time.
        if (medley && !/\[[PD]-/.test(message)) {
          recordFailure(medley.id);
          showError(`${message} Tap the Set tab and open the song again to load less.`);
        }
      },
      onNotice: (message) => {
        if (!alive) return;
        const notice = document.getElementById('player-notice');
        if (notice) {
          notice.hidden = false;
          notice.textContent = message;
        }
      },
    }, medley ? MEDLEY_RATE : undefined);
  }

  async function load(): Promise<void> {
    const { set } = await loadSetFast();
    if (!alive) return;
    accidentals = set.accidentals;
    sheets = set.chords;
    marks = set.markers?.[songId] ?? [];
    seedAnalysis(set, songId);
    a4 = set.a4;
    let found = allSongs(set).find((item) => item.id === songId);
    if (!found) {
      // a reference song: its first three tracks play as the backing, vocals and guitar recordings
      const { references } = await loadReferences();
      if (!alive) return;
      const reference = references.find((item) => item.id === songId);
      isReference = !!reference;
      extraTracks = reference?.tracks.slice(3) ?? [];
      refNames = reference ? { track: reference.tracks[0]?.name, vocals: reference.tracks[1]?.name, guitar: reference.tracks[2]?.name } : {};
      if (reference) found = referenceToSong(reference);
    }
    if (!found) {
      renderMissing();
      return;
    }
    if (!new URLSearchParams(location.search).has('single')) medley = buildMedley(set, found.id);
    // a Mashup's metronome follows the beat of its joined recording, worked out once by the admin's Process songs
    if (medley) seedAnalysis(set, medley.id);
    if (medley && medley.level === 2) {
      lowMemory = medley.id;
      medley = null;
    }
    const shown = medley ? medley.song : found;
    song = shown;
    shift = getStoredShift(shown.id);
    mix = readMix(shown.id);
    section = { song: 0, inChange: false };
    player = createPlayer();
    player.setShift((medley ? 0 : baseShift(found)) + shift);
    if (medley) player.setPlan(medleyPlan(medley));
    startPosition = getStoredPosition(shown.id, shown.duration);
    if (medley) section = sectionAt(medley.marks, startPosition);
    if (startPosition > 0) player.seek(startPosition);
    applyMix();
    renderSong();
    updateControls('idle');
    setMediaMetadata(song);
    document.addEventListener('visibilitychange', onVisibility);
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.setActionHandler('play', () => {
          if (player && !player.isPlaying && !player.isBusy) togglePlayback();
        });
        navigator.mediaSession.setActionHandler('pause', () => {
          if (player?.isPlaying) player.pause();
        });
      } catch {
        // action handlers unsupported
      }
    }
  }

  function start(): void {
    stopCount();
    player?.destroy();
    player = null;
    lowMemory = '';
    medley = null;
    void load();
  }

  const onPageHide = (): void => {
    if (medley) markLoading(medley.id, false); // leaving normally is not a crash
  };
  window.addEventListener('pagehide', onPageHide);
  const jump = (seconds: number): void => {
    if (!player || player.isBusy || !player.duration) return;
    player.seek(Math.max(0, Math.min(player.duration, player.currentTime() + seconds)));
  };
  const removeKeys = onKeys({ Space: togglePlayback, ArrowLeft: () => jump(-5), ArrowRight: () => jump(5) });
  void load();

  return () => {
    stopCount();
    pauseExtras();
    extraUrls.forEach((url) => URL.revokeObjectURL(url));
    follow?.dispose();
    mashStrip?.remove();
    metronome?.dispose();
    mini?.remove();
    onPageHide();
    window.removeEventListener('pagehide', onPageHide);
    removeKeys();
    alive = false;
    document.removeEventListener('visibilitychange', onVisibility);
    if (song && player) storePosition(song.id, player.currentTime(), player.duration || song.duration);
    stopRootTone();
    rootTone.destroy();
    tanpura.stop();
    void releaseWakeLock();
    clearMediaSession();
    player?.destroy();
    player = null;
  };
}
