import { fetchAudioBytes, loadSet } from './data';
import { shiftKey } from './key';
import { formatTime } from './layout';
import {
  clampShift,
  getStoredShift,
  keyLabel,
  songKey,
  storeShift,
} from './music';
import { TrackPlayer, type PlayerState } from './player';
import type { OrpheusSet, Song } from './types';
import { errorMessage, esc, icon, icons, topBar } from './ui';

const ARTWORK = [
  { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
  { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
];

export function mountSong(root: HTMLElement, songId: string): () => void {
  let alive = true;
  let player: TrackPlayer | null = null;
  let song: Song | null = null;
  let accidentals: OrpheusSet['accidentals'] = 'sharp';
  let shift = 0;
  let dragging = false;
  let wakeLock: WakeLockSentinel | null = null;
  let lastTimeUpdate = 0;

  root.innerHTML = `${topBar('set')}<main class="page"><div class="card row muted">${icon(icons.loader)} Loading song…</div></main>`;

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
    if (document.visibilityState === 'visible' && player?.isPlaying) void acquireWakeLock();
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
    if (!key) return 'Set a key in Admin to shift';
    const original = keyLabel(key, accidentals);
    const yours = keyLabel(shiftKey(key, shift), accidentals);
    return `Original ${original} → Yours ${yours}`;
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
    if (down) down.disabled = !key || shift <= -4;
    if (up) up.disabled = !key || shift >= 4;
  }

  function showError(message: string): void {
    const text = document.getElementById('player-error');
    if (!text) return;
    text.hidden = false;
    text.textContent = message;
  }

  function updateControls(state?: PlayerState): void {
    if (!alive || !player || !song) return;
    if (!state) return;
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
  }

  function togglePlayback(): void {
    if (!player || !song) return;
    if (player.isBusy) return;
    const errorEl = document.getElementById('player-error');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    void player.toggle(() => fetchAudioBytes(song?.instrumental ?? ''));
  }

  function applyShift(next: number): void {
    if (!song) return;
    const clamped = clampShift(next);
    if (clamped === shift) return;
    shift = clamped;
    storeShift(song.id, shift);
    player?.setShift(shift);
    const notice = document.getElementById('shift-notice');
    if (notice) notice.hidden = true;
    syncShiftUi();
  }

  function renderSong(): void {
    if (!alive || !song) return;
    const total = song.duration > 0 ? song.duration : 0;
    root.innerHTML = `${topBar('set')}
      <main class="page">
        <div class="screen-head">
          <a class="btn" href="/" data-nav>${icon(icons.back)} Set</a>
          <a class="btn" href="/pitch?song=${encodeURIComponent(song.id)}" data-nav>${icon(icons.mic)} Pitch</a>
        </div>
        <section class="song-head">
          <h1>${esc(song.title || 'Untitled')}</h1>
          <p class="muted">${song.singers.length ? esc(song.singers.join(', ')) : 'No singers'}</p>
          <div class="key-display" id="key-display">${esc(effectiveKeyText())}</div>
          <div class="shift-row">
            <button type="button" class="icon-btn" id="shift-down" aria-label="Lower key one semitone" title="Lower key">${icon(icons.minus)}</button>
            <div class="shift-text" id="shift-text">${esc(shiftText())}</div>
            <button type="button" class="icon-btn" id="shift-up" aria-label="Raise key one semitone" title="Raise key">${icon(icons.plus)}</button>
          </div>
          <div id="shift-notice" class="warning-line" role="status" hidden></div>
        </section>
        <section class="card player">
          <button type="button" class="primary play-btn" id="play-button">
            <span id="play-icon">${icon(icons.play, 24)}</span>
            <span id="play-text">Play</span>
          </button>
          <input id="seek" class="seek" type="range" min="0" max="${total}" step="0.01" value="0" aria-label="Seek" />
          <div class="time-row muted small"><span id="current-time">0:00</span><span id="total-time">${formatTime(total)}</span></div>
          <div id="player-status" class="muted small" role="status">Ready</div>
          <div id="player-error" class="error" role="alert" hidden></div>
        </section>
      </main>`;

    const playButton = document.getElementById('play-button');
    const seek = document.getElementById('seek') as HTMLInputElement | null;
    const shiftDown = document.getElementById('shift-down');
    const shiftUp = document.getElementById('shift-up');
    if (!playButton || !seek || !player) return;

    playButton.addEventListener('click', togglePlayback);
    shiftDown?.addEventListener('click', () => applyShift(shift - 1));
    shiftUp?.addEventListener('click', () => applyShift(shift + 1));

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
  }

  void (async () => {
    const { set } = await loadSet();
    if (!alive) return;
    accidentals = set.accidentals;
    const found = set.songs.find((item) => item.id === songId);
    if (!found) {
      renderMissing();
      return;
    }
    song = found;
    shift = getStoredShift(found.id);
    player = new TrackPlayer({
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
        if (!alive || dragging) return;
        const seek = document.getElementById('seek') as HTMLInputElement | null;
        const current = document.getElementById('current-time');
        const total = document.getElementById('total-time');
        if (seek) {
          seek.max = String(duration || 0);
          seek.value = String(Math.min(time, duration || 0));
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
        const notice = document.getElementById('shift-notice');
        if (notice) {
          notice.hidden = false;
          notice.textContent = message;
        }
      },
    });
    player.setShift(shift);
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
    void releaseWakeLock();
    clearMediaSession();
    player?.destroy();
    player = null;
  };
}
