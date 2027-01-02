/** The final track screen: the setlist on top, the synced MP3s and full set lyrics below it. */
import { audioUrl, getCachedAudio } from './data';
import { formatTime } from './layout';
import { songKeyLabel } from './music';
import { lyricsBodyHtml } from './songView';
import type { FinalTrack, OrpheusSet } from './types';
import { esc, icon, icons } from './ui';
import { WakeLockHolder } from './wakeLock';

const DRIFT_LIMIT = 0.2;
const TRACK_LABEL = { vocals: 'Vocals', instruments: 'Instruments' } as const;
type TrackKind = keyof typeof TRACK_LABEL;

async function loadBlob(key: string): Promise<Blob> {
  const cached = await getCachedAudio(key);
  if (cached) return cached.blob();
  const response = await fetch(audioUrl(key), { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error('Could not load audio.');
  return response.blob();
}

function safeDuration(audio: HTMLAudioElement): number {
  return Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number.POSITIVE_INFINITY;
}

export function mountFinalTrack(host: HTMLElement, record: FinalTrack, set: OrpheusSet, onBack: () => void): () => void {
  const wake = new WakeLockHolder();
  const dual = !!record.vocals && !!record.instruments;
  const master = new Audio();
  master.preload = 'auto';
  const follower = dual ? new Audio() : null;
  if (follower) follower.preload = 'auto';
  const masterKey = dual ? (record.instruments as string) : record.audio || '';
  const followerKey = dual ? (record.vocals as string) : '';
  const listeners = new AbortController();
  const signal = listeners.signal;
  let blobUrls: string[] = [];
  let disposed = false;
  let finished = false;
  let current = -1;
  let total = record.duration;

  const songById = new Map(set.songs.map((song) => [song.id, song]));
  let songNumber = 0;
  const rowsHtml = record.sections
    .map((section, i) => {
      if (section.kind === 'break') {
        return `<li class="final-row-item"><button type="button" class="final-row is-break" data-section="${i}"><span class="stage-n" aria-hidden="true"></span><span class="stage-name">${esc(section.label || 'Break')}</span><span class="stage-k" aria-hidden="true"></span></button></li>`;
      }
      songNumber++;
      const song = section.songId ? songById.get(section.songId) : undefined;
      const title = song ? song.title || 'Untitled' : section.label || 'Untitled';
      const key = song ? songKeyLabel(song, set.accidentals) : '';
      return `<li class="final-row-item"><button type="button" class="final-row" data-section="${i}"><span class="stage-n">${songNumber}</span><span class="stage-name">${esc(title)}</span><span class="stage-k">${esc(key)}</span></button></li>`;
    })
    .join('');
  const lyricsHtml = record.sections
    .map((section) => (section.kind === 'song' && section.songId ? songById.get(section.songId) : undefined))
    .filter((song): song is NonNullable<typeof song> => !!song)
    .map((song) => {
      const body = lyricsBodyHtml(song.lyrics ?? '');
      return `<section class="final-lyrics-song"><h3 class="final-lyrics-title">${esc(song.title || 'Untitled')}</h3>${body || '<p class="muted small">No lyrics.</p>'}</section>`;
    })
    .join('');
  const muteHtml = dual
    ? `<div class="final-mutes">
        ${(['vocals', 'instruments'] as const)
          .map((kind) => `<button type="button" class="btn" data-mute="${kind}" aria-pressed="true" aria-label="Mute ${TRACK_LABEL[kind]}"><span class="mute-fill" aria-hidden="true"></span><span class="mute-text">${TRACK_LABEL[kind]} on</span></button>`)
          .join('')}
      </div>`
    : '';
  const songCount = record.sections.filter((section) => section.kind === 'song').length;

  host.innerHTML = `<main class="page final-stage">
    <header class="final-head">
      <button type="button" class="stage-back final-back" data-back>${icon(icons.back, 18)}<span>Back</span></button>
      <div class="final-heading">
        <h1 class="stage-h1" tabindex="-1">Final track</h1>
        <p class="muted small final-meta">${songCount} song${songCount === 1 ? '' : 's'} · ${formatTime(record.duration)}</p>
      </div>
    </header>
    <ol class="stage-list final-list" aria-label="Setlist">${rowsHtml}</ol>
    <section class="stage-lyrics final-lyrics" aria-label="Lyrics" tabindex="0">${lyricsHtml || '<p class="muted small">No lyrics in the set.</p>'}</section>
    <div class="stage-bar final-bar">
      <p class="notice final-status" data-status role="status"></p>
      <div class="final-controls">
        <button type="button" class="primary play-btn final-play" data-toggle aria-label="Play">${icon(icons.play, 24)}</button>
        ${muteHtml}
        <input type="range" class="seek final-seek" data-seek min="0" max="${Math.max(1, Math.round(record.duration))}" step="1" value="0" aria-label="Position in the final track" />
        <p class="muted small final-time" data-time>0:00 / ${formatTime(record.duration)}</p>
      </div>
    </div>
  </main>`;

  const list = host.querySelector<HTMLElement>('.final-list') as HTMLElement;
  const rows = Array.from(host.querySelectorAll<HTMLElement>('.final-row'));
  const toggle = host.querySelector<HTMLButtonElement>('[data-toggle]') as HTMLButtonElement;
  const seek = host.querySelector<HTMLInputElement>('[data-seek]') as HTMLInputElement;
  const timeEl = host.querySelector<HTMLElement>('[data-time]') as HTMLElement;
  const status = host.querySelector<HTMLElement>('[data-status]') as HTMLElement;
  const back = host.querySelector<HTMLButtonElement>('[data-back]') as HTMLButtonElement;
  host.querySelector<HTMLElement>('.final-heading .stage-h1')?.focus({ preventScroll: true });

  function followerFor(kind: TrackKind): HTMLAudioElement | null {
    if (!dual) return null;
    return kind === 'vocals' ? follower : master;
  }

  function paintMute(kind: TrackKind): void {
    const player = followerFor(kind);
    const button = host.querySelector<HTMLButtonElement>(`[data-mute="${kind}"]`);
    if (!player || !button) return;
    const on = !player.muted;
    const text = button.querySelector('.mute-text');
    if (text) text.textContent = `${TRACK_LABEL[kind]} ${on ? 'on' : 'off'}`;
    button.style.setProperty('--vol', String(on ? player.volume : 0));
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', `${on ? 'Mute' : 'Unmute'} ${TRACK_LABEL[kind]}`);
  }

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
    const time = Math.min(Math.max(0, master.currentTime || 0), total);
    if (document.activeElement !== seek || !seek.matches(':active')) seek.value = String(Math.floor(time));
    timeEl.textContent = `${formatTime(time)} / ${formatTime(total)}`;
    const next = sectionAt(time);
    if (next === current) return;
    if (current >= 0) {
      rows[current]?.classList.remove('is-current');
      rows[current]?.removeAttribute('aria-current');
    }
    rows[next]?.classList.add('is-current');
    rows[next]?.setAttribute('aria-current', 'true');
    current = next;
    if (!finished) rows[next]?.scrollIntoView({ block: 'nearest' });
  }

  function seekBoth(value: number): void {
    const time = Math.max(0, value);
    try {
      master.currentTime = Math.min(time, safeDuration(master));
    } catch {
      // audio is not ready yet
    }
    if (follower) {
      try {
        follower.currentTime = Math.min(time, safeDuration(follower));
      } catch {
        // audio is not ready yet
      }
    }
  }

  function alignFollower(force = false): void {
    if (!follower || disposed || master.paused || follower.ended || follower.readyState < 1) return;
    const drift = follower.currentTime - master.currentTime;
    if (!force && Math.abs(drift) <= DRIFT_LIMIT) return;
    try {
      follower.currentTime = Math.min(master.currentTime, safeDuration(follower));
    } catch {
      // ignore
    }
  }

  function pauseBoth(): void {
    master.pause();
    follower?.pause();
  }

  function playBoth(): void {
    const jobs: Promise<void>[] = [master.play()];
    if (follower) jobs.push(follower.play());
    void Promise.allSettled(jobs).then((results) => {
      if (disposed) return;
      if (results.some((result) => result.status === 'rejected') && (master.error || follower?.error)) showError();
      alignFollower(true);
    });
  }

  function seekTo(index: number): void {
    const section = record.sections[index];
    if (!section) return;
    if (finished) {
      finished = false;
      status.textContent = '';
    }
    seekBoth(section.start);
    syncTime();
    if (master.paused) playBoth();
  }

  function showError(): void {
    status.dataset.tone = 'error';
    status.setAttribute('role', 'alert');
    status.textContent = 'Could not load the final track. Check your connection.';
    toggle.disabled = true;
    seek.disabled = true;
    host.querySelectorAll<HTMLButtonElement>('[data-mute]').forEach((button) => (button.disabled = true));
    wake.set(false);
    pauseBoth();
  }

  function cleanup(): void {
    if (disposed) return;
    disposed = true;
    listeners.abort();
    wake.dispose();
    for (const audio of [master, follower]) {
      if (!audio) continue;
      audio.pause();
      audio.removeAttribute('src');
      try {
        audio.load();
      } catch {
        // nothing to unload
      }
    }
    for (const url of blobUrls) URL.revokeObjectURL(url);
    blobUrls = [];
  }

  list.addEventListener(
    'click',
    (event) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>('[data-section]');
      if (row) seekTo(Number(row.dataset.section));
    },
    { signal },
  );
  toggle.addEventListener(
    'click',
    () => {
      if (master.paused) {
        if (finished || master.ended) {
          finished = false;
          status.textContent = '';
          seekBoth(0);
          syncTime();
        }
        playBoth();
      } else {
        pauseBoth();
      }
    },
    { signal },
  );
  host.querySelectorAll<HTMLButtonElement>('[data-mute]').forEach((button) => {
    const kind = button.dataset.mute as TrackKind;
    let startX = 0;
    let dragging = false;
    let pressed = false;
    const setVolume = (clientX: number): void => {
      const player = followerFor(kind);
      if (!player) return;
      const rect = button.getBoundingClientRect();
      const level = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      player.volume = level;
      player.muted = level === 0;
      paintMute(kind);
    };
    button.addEventListener(
      'pointerdown',
      (event) => {
        pressed = true;
        dragging = false;
        startX = event.clientX;
        button.setPointerCapture(event.pointerId);
      },
      { signal },
    );
    button.addEventListener(
      'pointermove',
      (event) => {
        if (!pressed) return;
        if (!dragging && Math.abs(event.clientX - startX) > 8) dragging = true;
        if (dragging) setVolume(event.clientX);
      },
      { signal },
    );
    const end = (): void => {
      pressed = false;
    };
    button.addEventListener('pointerup', end, { signal });
    button.addEventListener('pointercancel', end, { signal });
    button.addEventListener(
      'click',
      () => {
        if (dragging) {
          dragging = false;
          return;
        }
        const player = followerFor(kind);
        if (!player) return;
        if (player.muted || player.volume === 0) {
          player.muted = false;
          if (player.volume === 0) player.volume = 1;
        } else {
          player.muted = true;
        }
        paintMute(kind);
      },
      { signal },
    );
  });
  seek.addEventListener(
    'input',
    () => {
      const value = Number(seek.value);
      seekBoth(value);
      timeEl.textContent = `${formatTime(value)} / ${formatTime(total)}`;
      if (finished) {
        finished = false;
        status.textContent = '';
      }
      if (master.readyState > 0) syncTime();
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
  master.addEventListener(
    'loadedmetadata',
    () => {
      if (Number.isFinite(master.duration) && master.duration > 0) total = master.duration;
      seek.max = String(Math.max(1, Math.round(total)));
      syncTime();
    },
    { signal },
  );
  master.addEventListener(
    'timeupdate',
    () => {
      alignFollower();
      syncTime();
    },
    { signal },
  );
  master.addEventListener(
    'play',
    () => {
      wake.set(true);
      paintToggle(true);
      if (follower && follower.paused && !finished) void follower.play().catch(() => {});
    },
    { signal },
  );
  master.addEventListener(
    'pause',
    () => {
      wake.set(false);
      paintToggle(false);
      follower?.pause();
    },
    { signal },
  );
  master.addEventListener(
    'ended',
    () => {
      finished = true;
      wake.set(false);
      paintToggle(false);
      follower?.pause();
      status.textContent = 'Finished';
    },
    { signal },
  );
  master.addEventListener(
    'error',
    () => {
      if (!disposed && master.getAttribute('src')) showError();
    },
    { signal },
  );
  if (follower) {
    follower.addEventListener(
      'error',
      () => {
        if (!disposed && follower.getAttribute('src')) showError();
      },
      { signal },
    );
    follower.addEventListener(
      'ended',
      () => {
        if (disposed) return;
        // The master clock decides when the show ends; a follower that runs short simply stops.
        if (master.ended) {
          finished = true;
          wake.set(false);
          paintToggle(false);
          status.textContent = 'Finished';
        }
      },
      { signal },
    );
  }

  syncTime();
  toggle.disabled = true;
  status.textContent = 'Loading...';
  void (async () => {
    try {
      const keys = dual ? [masterKey, followerKey] : [masterKey];
      const blobs = await Promise.all(keys.map((key) => loadBlob(key)));
      if (disposed) return;
      blobUrls = blobs.map((blob) => URL.createObjectURL(blob));
      master.src = blobUrls[0];
      if (follower && blobUrls[1]) follower.src = blobUrls[1];
      paintMute('vocals');
      paintMute('instruments');
      toggle.disabled = false;
      if (status.textContent === 'Loading...') status.textContent = '';
    } catch {
      if (!disposed) showError();
    }
  })();

  return cleanup;
}
