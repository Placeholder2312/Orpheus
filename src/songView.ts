import { allSongs, fetchAudioBytes, loadSet, saveLyrics } from './data';
import { drawWaveform } from './waveform';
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
import { TrackPlayer, type PlayerState } from './player';
import { defaultMix, readMix, volumeToGain, writeMix, type MixLevels } from './mix';
import { PART_LABEL, PART_ORDER, partKey, type PartKind } from './parts';
import { RootTone, rootFrequency, rootNoteName } from './tone';
import type { OrpheusSet, Song } from './types';
import { errorMessage, esc, icon, icons, topBar } from './ui';

const ARTWORK = [
  { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
  { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
];

/** Pasted lyrics are often messy; tidy spacing, then show stanzas with hanging-indent lines. */
function lyricsBodyHtml(raw: string): string {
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

function rootButtonHtml(label: string): string {
  return `${icon(icons.volume, 20)}<span>${esc(label)}</span>`;
}

export function mountSong(root: HTMLElement, songId: string): () => void {
  let alive = true;
  let player: TrackPlayer | null = null;
  let song: Song | null = null;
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
  const pitchHref = `/pitch?song=${encodeURIComponent(songId)}`;
  const rootTone = new RootTone();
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

  function effectiveKeyText(): string {
    if (!song) return 'No key';
    const key = songKey(song);
    if (!key) return 'No key';
    return keyLabel(shiftKey(key, shift), accidentals);
  }

  function shiftText(): string {
    if (!song) return '';
    const key = songKey(song);
    if (!key) return 'No key set for this song';
    const original = keyLabel(key, accidentals);
    if (shift === 0) return '';
    const steps = Math.abs(shift);
    return `Original ${original} · ${shift > 0 ? 'up' : 'down'} ${steps} semitone${steps === 1 ? '' : 's'}`;
  }

  function rootPitchClass(): number | null {
    if (!song) return null;
    const key = songKey(song);
    return key ? shiftKey(key, shift).tonic : null;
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
    if (pc === null) {
      button.innerHTML = rootButtonHtml('Hold to hear —');
      button.disabled = true;
      if (hint) hint.textContent = 'No key set for this song.';
      return;
    }
    button.innerHTML = rootButtonHtml(`Hold to hear ${rootNoteName(pc, accidentals)}`);
    button.disabled = !player || player.isBusy || player.isPlaying;
    if (hint) hint.textContent = '';
  }

  function syncShiftUi(): void {
    if (!alive || !song) return;
    const keyEl = document.getElementById('key-display');
    if (keyEl) keyEl.textContent = effectiveKeyText();
    const textEl = document.getElementById('shift-text');
    if (textEl) textEl.textContent = shiftText();
    const key = songKey(song);
    const down = document.getElementById('shift-down') as HTMLButtonElement | null;
    const up = document.getElementById('shift-up') as HTMLButtonElement | null;
    if (down) down.disabled = !key || shift <= MIN_SHIFT;
    if (up) up.disabled = !key || shift >= MAX_SHIFT;
    updateRootToneButton();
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

  /** Parts that get a slider: only the ones the song has. */
  function mixerParts(current: Song): PartKind[] {
    return PART_ORDER.filter((kind) => partKey(current, kind) !== '');
  }

  function renderMixer(): string {
    if (!song) return '';
    const row = (kind: PartKind) => {
      const label = PART_LABEL[kind];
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
      ${mixerParts(song).includes('vocals') ? '<p class="muted small mix-help">Vocals is the singer\'s voice. Turn it down to sing it yourself, or up to follow along.</p>' : ''}
    </div>`;
  }

  function attachMixer(): void {
    const bind = (kind: PartKind) => {
      const slider = document.getElementById(`mix-${kind}`) as HTMLInputElement | null;
      if (!slider) return;
      slider.addEventListener('input', () => {
        mix[kind] = Number(slider.value);
        if (muted[kind]) setMuted(kind, false);
        applyMix();
      });
      slider.addEventListener('change', () => {
        if (song) writeMix(song.id, mix);
      });
      document.getElementById(`mute-${kind}`)?.addEventListener('click', () => {
        setMuted(kind, !muted[kind]);
      });
    };
    if (song) mixerParts(song).forEach(bind);
  }

  function updateControls(state?: PlayerState): void {
    if (!alive || !player || !song) return;
    if (!state) return;
    if (state === 'loading' || state === 'playing') stopRootTone();
    const button = document.getElementById('play-button') as HTMLButtonElement | null;
    const playIcon = document.getElementById('play-icon');
    const playText = document.getElementById('play-text');
    const status = document.getElementById('player-status');
    if (button) button.disabled = state === 'loading';
    if (playIcon) playIcon.innerHTML = icon(state === 'playing' ? icons.pause : icons.play, 24);
    if (playText) playText.textContent = state === 'loading' ? 'Loading…' : state === 'playing' ? 'Pause' : 'Play';
    if (status) {
      status.textContent = stateLabel(state);
      status.className = state === 'error' ? 'error' : 'muted small';
    }
    updateRootToneButton();
  }

  function togglePlayback(): void {
    if (!player || !song) return;
    if (player.isBusy) return;
    const errorEl = document.getElementById('player-error');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    const keyOf = (kind: PartKind): (() => Promise<ArrayBuffer>) | null => {
      const key = song ? partKey(song, kind) : '';
      return key ? () => fetchAudioBytes(key) : null;
    };
    void player.toggle({ vocals: keyOf('vocals'), guitar: keyOf('guitar'), track: keyOf('track') });
  }

  function bindLyricsEdit(): void {
    document.getElementById('lyrics-edit')?.addEventListener('click', openLyricsEditor);
  }

  function closeLyricsEditor(): void {
    const card = document.getElementById('lyrics-card');
    if (!card || !song) return;
    card.outerHTML = lyricsCardHtml(song.lyrics);
    bindLyricsEdit();
  }

  /** Lets a singer change the shared lyrics, for example to drop a verse. */
  function openLyricsEditor(): void {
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
    player?.setShift(baseShift(song) + shift);
    const notice = document.getElementById('shift-notice');
    if (notice) notice.hidden = true;
    syncShiftUi();
  }

  function renderSong(): void {
    if (!alive || !song) return;
    const total = song.duration > 0 ? song.duration : 0;
    const rootPc = rootPitchClass();
    const rootLabel = rootPc === null ? 'Hold to hear —' : `Hold to hear ${rootNoteName(rootPc, accidentals)}`;
    const rootHint = rootPc === null ? 'No key set for this song.' : '';
    root.innerHTML = `${topBar('set', pitchHref)}
      <main class="page">
        <section class="song-head">
          <h1>${esc(song.title || 'Untitled')}</h1>
          <p class="muted">${song.singers.length ? esc(song.singers.join(', ')) : 'No singers'}</p>
          <div class="muted small key-caption">Your key</div>
          <div class="key-display" id="key-display">${esc(effectiveKeyText())}</div>
          <div class="shift-text" id="shift-text">${esc(shiftText())}</div>
          <div class="shift-row">
            <button type="button" class="shift-btn" id="shift-down" aria-label="Lower the key one semitone">${icon(icons.minus)} <span>Lower</span></button>
            <button type="button" class="shift-btn" id="shift-up" aria-label="Raise the key one semitone">${icon(icons.plus)} <span>Higher</span></button>
          </div>
          <div id="shift-notice" class="warning-line" role="status" hidden></div>
        </section>
        <section class="card root-tone-card">
          <button type="button" class="root-tone-btn" id="root-tone-button" aria-describedby="root-tone-hint" ${rootPc === null ? 'disabled' : ''}>${rootButtonHtml(rootLabel)}</button>
          <div id="root-tone-hint" class="muted small">${esc(rootHint)}</div>
        </section>
        <section class="card player">
          <button type="button" class="primary play-btn" id="play-button">
            <span id="play-icon">${icon(icons.play, 24)}</span>
            <span id="play-text">Play</span>
          </button>
          <canvas id="wave" class="wave" aria-hidden="true"></canvas>
          <input id="seek" class="seek" type="range" min="0" max="${total}" step="0.01" value="${Math.min(startPosition, total)}" aria-label="Seek" />
          <div class="time-row muted small"><span id="current-time">${formatTime(startPosition)}</span><span id="total-time">${formatTime(total)}</span></div>
          <div id="player-status" class="muted small" role="status">Ready</div>
          <div id="player-error" class="error" role="alert" hidden></div>
          ${renderMixer()}
          <div id="player-notice" class="warning-line" role="status" hidden></div>
        </section>
        ${lyricsCardHtml(song.lyrics)}
      </main>`;

    bindLyricsEdit();
    const playButton = document.getElementById('play-button');
    const seek = document.getElementById('seek') as HTMLInputElement | null;
    const shiftDown = document.getElementById('shift-down');
    const shiftUp = document.getElementById('shift-up');
    const rootButton = document.getElementById('root-tone-button') as HTMLButtonElement | null;
    if (!playButton || !seek || !player) return;

    playButton.addEventListener('click', togglePlayback);
    shiftDown?.addEventListener('click', () => applyShift(shift - 1));
    shiftUp?.addEventListener('click', () => applyShift(shift + 1));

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
  }

  void (async () => {
    const { set } = await loadSet();
    if (!alive) return;
    accidentals = set.accidentals;
    a4 = set.a4;
    const found = allSongs(set).find((item) => item.id === songId);
    if (!found) {
      renderMissing();
      return;
    }
    song = found;
    shift = getStoredShift(found.id);
    mix = readMix(found.id);
    const paintWave = (time: number, duration: number): void => {
      const canvas = document.getElementById('wave') as HTMLCanvasElement | null;
      if (canvas) drawWaveform(canvas, wavePeaks, duration > 0 ? time / duration : 0);
    };
    player = new TrackPlayer({
      onWaveform: (peaks) => {
        wavePeaks = peaks;
        const seekEl = document.getElementById('seek') as HTMLInputElement | null;
        paintWave(Number(seekEl?.value ?? 0), Number(seekEl?.max ?? 0));
      },
      onState: (state) => {
        if (!alive) return;
        updateControls(state);
        setMediaPlayback(state);
        if (state === 'playing') void acquireWakeLock();
        else if (state === 'paused' || state === 'ended' || state === 'error') void releaseWakeLock();
        if (state === 'error') {
          showError('Could not play this song. Check the connection or upload the MP3 again.');
        }
      },
      onTime: (time, duration) => {
        if (!alive) return;
        paintWave(time, duration || song?.duration || 0);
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
      },
      onNotice: (message) => {
        if (!alive) return;
        const notice = document.getElementById('player-notice');
        if (notice) {
          notice.hidden = false;
          notice.textContent = message;
        }
      },
    });
    player.setShift(baseShift(found) + shift);
    startPosition = getStoredPosition(found.id, found.duration);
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
  })();

  return () => {
    alive = false;
    document.removeEventListener('visibilitychange', onVisibility);
    if (song && player) storePosition(song.id, player.currentTime(), player.duration || song.duration);
    stopRootTone();
    rootTone.destroy();
    void releaseWakeLock();
    clearMediaSession();
    player?.destroy();
    player = null;
  };
}
