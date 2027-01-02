/** The final track screen: the setlist on top, the mega MP3 playing below it. */
import { audioUrl, getCachedAudio } from './data';
import { formatTime } from './layout';
import { songKeyLabel } from './music';
import type { FinalTrack, OrpheusSet } from './types';
import { esc, icon, icons } from './ui';
import { WakeLockHolder } from './wakeLock';

export function mountFinalTrack(host: HTMLElement, record: FinalTrack, set: OrpheusSet, onBack: () => void): () => void {
  const wake = new WakeLockHolder();
  const audio = new Audio();
  audio.preload = 'auto';
  const listeners = new AbortController();
  const signal = listeners.signal;
  let blobUrl = '';
  let disposed = false;
  let finished = false;
  let current = -1;
  let total = record.duration;

  const songById = new Map(set.songs.map((song) => [song.id, song]));
  let songNumber = 0;
  const rowsHtml = record.sections
    .map((section, i) => {
      if (section.kind === 'break') {
        return `<li class="stage-row final-row" data-section="${i}" role="button" tabindex="0"><span class="stage-n"></span><span class="stage-name">${esc(section.label || 'Break')}</span><span class="stage-k"></span></li>`;
      }
      songNumber++;
      const song = section.songId ? songById.get(section.songId) : undefined;
      const title = song ? song.title || 'Untitled' : section.label || 'Untitled';
      const key = song ? songKeyLabel(song, set.accidentals) : '';
      return `<li class="stage-row final-row" data-section="${i}" role="button" tabindex="0"><span class="stage-n">${songNumber}</span><span class="stage-name">${esc(title)}</span><span class="stage-k">${esc(key)}</span></li>`;
    })
    .join('');

  host.innerHTML = `<main class="page stage stage-sing final-stage">
    <h1 class="stage-h1">Final track</h1>
    <ol class="stage-list final-list">${rowsHtml}</ol>
    <div class="stage-bar final-bar">
      <p class="notice" data-status role="status"></p>
      <div class="final-controls">
        <button type="button" class="primary play-btn" data-toggle aria-label="Play">${icon(icons.play, 22)}</button>
        <input type="range" data-seek min="0" max="${Math.max(1, Math.round(record.duration))}" step="1" value="0" aria-label="Position in the final track" />
        <p class="muted small" data-time>0:00 / ${formatTime(record.duration)}</p>
      </div>
      <button type="button" class="btn stage-back" data-back>${icon(icons.back, 18)}<span>Back</span></button>
    </div>
  </main>`;

  const list = host.querySelector<HTMLElement>('.final-list') as HTMLElement;
  const rows = Array.from(host.querySelectorAll<HTMLElement>('.final-row'));
  const toggle = host.querySelector<HTMLButtonElement>('[data-toggle]') as HTMLButtonElement;
  const seek = host.querySelector<HTMLInputElement>('[data-seek]') as HTMLInputElement;
  const timeEl = host.querySelector<HTMLElement>('[data-time]') as HTMLElement;
  const status = host.querySelector<HTMLElement>('[data-status]') as HTMLElement;
  const back = host.querySelector<HTMLButtonElement>('[data-back]') as HTMLButtonElement;

  function sectionAt(time: number): number {
    const sections = record.sections;
    let lo = 0;
    let hi = sections.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sections[mid].start <= time) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  }

  function paintToggle(playing: boolean): void {
    toggle.innerHTML = icon(playing ? icons.pause : icons.play, 22);
    toggle.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  function syncTime(): void {
    const time = Math.min(Math.max(0, audio.currentTime || 0), total);
    if (document.activeElement !== seek || !seek.matches(':active')) seek.value = String(Math.floor(time));
    timeEl.textContent = `${formatTime(time)} / ${formatTime(total)}`;
    const next = sectionAt(time);
    if (next === current) return;
    if (current >= 0) rows[current]?.classList.remove('is-current');
    rows[next]?.classList.add('is-current');
    current = next;
    if (!finished) rows[next]?.scrollIntoView({ block: 'nearest' });
  }

  function seekTo(index: number): void {
    const section = record.sections[index];
    if (!section) return;
    if (finished) {
      finished = false;
      status.textContent = '';
    }
    try {
      audio.currentTime = section.start;
    } catch {
      // audio is not ready yet
    }
    syncTime();
    if (audio.paused) void audio.play().catch(() => {});
  }

  function showError(): void {
    status.textContent = 'Could not load the final track. Check your connection.';
    toggle.disabled = true;
    seek.disabled = true;
    wake.set(false);
    audio.pause();
  }

  function cleanup(): void {
    if (disposed) return;
    disposed = true;
    listeners.abort();
    wake.dispose();
    audio.pause();
    audio.removeAttribute('src');
    try {
      audio.load();
    } catch {
      // nothing to unload
    }
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
      blobUrl = '';
    }
  }

  list.addEventListener(
    'click',
    (event) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>('[data-section]');
      if (row) seekTo(Number(row.dataset.section));
    },
    { signal },
  );
  list.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const row = (event.target as HTMLElement).closest<HTMLElement>('[data-section]');
      if (!row) return;
      event.preventDefault();
      seekTo(Number(row.dataset.section));
    },
    { signal },
  );
  toggle.addEventListener(
    'click',
    () => {
      if (audio.paused) {
        if (finished || audio.ended) {
          finished = false;
          status.textContent = '';
          try {
            audio.currentTime = 0;
          } catch {
            // ignore
          }
        }
        void audio.play().catch(() => {});
      } else {
        audio.pause();
      }
    },
    { signal },
  );
  seek.addEventListener(
    'input',
    () => {
      const value = Number(seek.value);
      if (audio.readyState > 0) {
        try {
          audio.currentTime = value;
        } catch {
          // ignore
        }
      }
      timeEl.textContent = `${formatTime(value)} / ${formatTime(total)}`;
      if (finished) {
        finished = false;
        status.textContent = '';
      }
      if (audio.readyState > 0) syncTime();
    },
    { signal },
  );
  back.addEventListener(
    'click',
    () => {
      cleanup();
      onBack();
    },
    { signal },
  );
  audio.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) total = audio.duration;
    seek.max = String(Math.max(1, Math.round(total)));
    syncTime();
  }, { signal });
  audio.addEventListener('timeupdate', () => syncTime(), { signal });
  audio.addEventListener('play', () => {
    wake.set(true);
    paintToggle(true);
  }, { signal });
  audio.addEventListener('pause', () => {
    wake.set(false);
    paintToggle(false);
  }, { signal });
  audio.addEventListener('ended', () => {
    finished = true;
    wake.set(false);
    paintToggle(false);
    status.textContent = 'Finished';
  }, { signal });
  audio.addEventListener('error', () => {
    if (!disposed && blobUrl) showError();
  }, { signal });

  void (async () => {
    try {
      const key = record.audio;
      let blob: Blob;
      const cached = await getCachedAudio(key);
      if (cached) {
        blob = await cached.blob();
      } else {
        const response = await fetch(audioUrl(key));
        if (!response.ok) throw new Error('Could not load audio.');
        blob = await response.blob();
      }
      if (disposed) return;
      blobUrl = URL.createObjectURL(blob);
      audio.src = blobUrl;
      syncTime();
    } catch {
      if (!disposed) showError();
    }
  })();

  return cleanup;
}
