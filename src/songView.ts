import { fetchAudioBytes, loadSet } from './data';
import { formatTime } from './layout';
import { songKeyLabel } from './music';
import { TrackPlayer, type PlayerState } from './player';
import type { OrpheusSet, Song } from './types';
import { errorMessage, esc, icon, icons, topBar } from './ui';

export function mountSong(root: HTMLElement, songId: string): () => void {
  let alive = true;
  let player: TrackPlayer | null = null;
  let song: Song | null = null;
  let accidentals: OrpheusSet['accidentals'] = 'sharp';
  let dragging = false;

  root.innerHTML = `${topBar('set')}<main class="page"><div class="card row muted">${icon(icons.loader)} Loading song…</div></main>`;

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

  function updateControls(state?: PlayerState): void {
    if (!alive || !player || !song) return;
    const button = document.getElementById('play-button');
    const playIcon = document.getElementById('play-icon');
    const playText = document.getElementById('play-text');
    const status = document.getElementById('player-status');
    if (button) (button as HTMLButtonElement).disabled = state === 'loading';
    if (playIcon && state) playIcon.innerHTML = icon(state === 'playing' ? icons.pause : icons.play, 24);
    if (playText && state) {
      playText.textContent = state === 'loading' ? 'Loading…' : state === 'playing' ? 'Pause' : 'Play';
    }
    if (status && state) {
      status.textContent = stateLabel(state);
      status.className = state === 'error' ? 'error' : 'muted small';
    }
  }

  function renderSong(): void {
    if (!alive || !song) return;
    const keyText = songKeyLabel(song, accidentals);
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
          <div class="key-display">${esc(keyText)}</div>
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
    if (!playButton || !seek || !player) return;

    playButton.addEventListener('click', () => {
      if (!player) return;
      const errorEl = document.getElementById('player-error');
      if (errorEl) {
        errorEl.hidden = true;
        errorEl.textContent = '';
      }
      void player.toggle(() => fetchAudioBytes(song?.instrumental ?? ''));
    });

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
    let lastTimeUpdate = 0;
    player = new TrackPlayer(found.instrumental, {
      onState: (state) => {
        if (!alive) return;
        updateControls(state);
        if (state === 'error') {
          const text = document.getElementById('player-error');
          if (text) {
            text.hidden = false;
            text.textContent = 'Could not play this song. Check the connection or upload the MP3 again.';
          }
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
        const text = document.getElementById('player-error');
        if (text) {
          text.hidden = false;
          text.textContent = errorMessage(message, 'Playback failed.');
        }
      },
    });
    renderSong();
    updateControls('idle');
  })();

  return () => {
    alive = false;
    player?.destroy();
    player = null;
  };
}
