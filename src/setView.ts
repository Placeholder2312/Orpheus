import {
  downloadAudioToCache,
  downloadSongAudio,
  medleyKeys,
  isSongAudioCached,
  loadSet,
  pruneAudioCache,
  allSongs,
  songAudioKeys,
} from './data';
import { BOX_GAP, formatTime, layoutSet, type SetView } from './layout';
import { getStoredShift, keyLabel, songKey, songKeyLabel } from './music';
import { shiftKey } from './key';
import { errorMessage, esc, icon, icons, topBar } from './ui';
import type { OrpheusSet } from './types';

export function mountSet(root: HTMLElement): () => void {
  let alive = true;
  let currentSet: OrpheusSet | null = null;
  let downloading = false;
  let resizeObserver: ResizeObserver | null = null;

  const VIEW_KEY = 'orpheus:set-view';
  let view: SetView = 'horizontal';
  let animateTimer = 0;
  try {
    if (localStorage.getItem(VIEW_KEY) === 'vertical') view = 'vertical';
  } catch {
    // storage unavailable; default view
  }

  /** Places every box for the current view. With `animate`, boxes glide from where they were. */
  function fitStrip(animate = false): void {
    const strip = document.getElementById('set-strip');
    const track = document.getElementById('set-track');
    if (!strip || !track) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (animate && !reduced) {
      strip.classList.add('animating');
      window.clearTimeout(animateTimer);
      animateTimer = window.setTimeout(() => strip.classList.remove('animating'), 520);
    }
    strip.classList.toggle('vertical', view === 'vertical');
    if (view === 'vertical') strip.scrollLeft = 0;
    const boxes = Array.from(track.querySelectorAll<HTMLElement>('.song-box'));
    // Songs joined by a transition sit closer together than the rest, with the chip on the join.
    const extraGaps: number[] = boxes.map(() => 0);
    track.querySelectorAll<HTMLElement>('.transition-tape').forEach((tape) => {
      const i = Number(tape.dataset.after);
      if (i >= 0 && i < extraGaps.length) extraGaps[i] = -(BOX_GAP - 2);
    });
    const layout = layoutSet(
      view,
      boxes.map((box) => Number(box.dataset.duration) || 0),
      strip.clientWidth,
      extraGaps,
    );
    track.style.width = `${layout.width}px`;
    track.style.height = `${layout.height}px`;
    track.querySelectorAll<HTMLElement>('.transition-tape').forEach((tape) => {
      const i = Number(tape.dataset.after);
      const a = layout.boxes[i];
      const b = layout.boxes[i + 1];
      if (!a || !b) {
        tape.hidden = true;
        return;
      }
      tape.hidden = false;
      const w = tape.offsetWidth;
      const h = tape.offsetHeight;
      if (view === 'horizontal') {
        tape.style.left = `${(a.left + a.width + b.left) / 2 - w / 2}px`;
        tape.style.top = `${a.top + a.height / 2 - h / 2}px`;
      } else {
        tape.style.left = `${a.left + a.width / 2 - w / 2}px`;
        tape.style.top = `${(a.top + a.height + b.top) / 2 - h / 2}px`;
      }
    });
    boxes.forEach((box, i) => {
      const rect = layout.boxes[i];
      box.style.left = `${rect.left}px`;
      box.style.top = `${rect.top}px`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;
    });
    updateViewButton();
  }

  function updateViewButton(): void {
    const button = document.getElementById('view-toggle');
    if (!button) return;
    const next = view === 'horizontal' ? 'vertical' : 'horizontal';
    button.innerHTML = `${icon(next === 'vertical' ? icons.rows : icons.columns)} <span>${next === 'vertical' ? 'Vertical' : 'Horizontal'}</span>`;
    button.setAttribute('aria-label', `Switch to ${next} view`);
  }

  function toggleView(): void {
    view = view === 'horizontal' ? 'vertical' : 'horizontal';
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      // storage unavailable; view still switches
    }
    fitStrip(true);
  }

  if (navigator.storage && typeof navigator.storage.persist === 'function') {
    void navigator.storage.persist().catch(() => {});
  }

  async function refreshChecks(): Promise<void> {
    if (!alive || !currentSet) return;
    const elements = Array.from(root.querySelectorAll<HTMLElement>('.box-saved'));
    for (const el of elements) {
      const song = currentSet.songs.find((item) => item.id === el.dataset.song);
      if (!song) continue;
      const cached = await isSongAudioCached(song);
      if (!alive) return;
      el.hidden = !cached;
    }
  }

  function songsWithAudio(): OrpheusSet['songs'] {
    return (currentSet ? allSongs(currentSet) : []).filter((song) => songAudioKeys(song).length > 0);
  }

  function allAudioKeys(): string[] {
    const joined = currentSet ? medleyKeys(currentSet) : [];
    return Array.from(new Set([...songsWithAudio().flatMap((song) => songAudioKeys(song)), ...joined]));
  }

  async function missingSongs(): Promise<OrpheusSet['songs']> {
    const missing: OrpheusSet['songs'] = [];
    for (const song of songsWithAudio()) {
      if (!(await isSongAudioCached(song))) missing.push(song);
    }
    return missing;
  }

  /** One-line "is the whole set safe to play with no signal" readout. */
  async function updateStatus(syncing = false): Promise<void> {
    const el = document.getElementById('offline-status');
    if (!el || !alive) return;
    const total = songsWithAudio().length;
    if (total === 0) {
      el.hidden = true;
      return;
    }
    const missing = (await missingSongs()).length;
    if (!alive) return;
    el.hidden = false;
    const done = total - missing;
    if (missing === 0) {
      el.className = 'offline-status ready';
      el.innerHTML = `${icon(icons.check, 13)} <span>Ready offline · all ${total} song${total === 1 ? '' : 's'} saved</span>`;
    } else if (syncing) {
      el.className = 'offline-status busy';
      el.innerHTML = `<span>Saving for offline · ${done} of ${total} saved…</span>`;
    } else {
      const online = navigator.onLine;
      // Without a connection there is nothing to do yet, so stay calm.
      el.className = online ? 'offline-status missing' : 'offline-status busy';
      el.innerHTML = `${online ? icon(icons.alert, 18) : ''} <span>${missing} of ${total} song${total === 1 ? '' : 's'} not saved offline${online ? ' · tap Save offline' : ' · connect to save them'}</span>`;
    }
  }

  /** Saves joined medley recordings too; a failure never blocks the songs themselves. */
  async function saveMedleyAudio(): Promise<string> {
    let failure = '';
    for (const key of currentSet ? medleyKeys(currentSet) : []) {
      try {
        await downloadAudioToCache(key);
      } catch (caught) {
        failure = errorMessage(caught, 'Download failed.');
      }
    }
    return failure;
  }

  /** Quietly saves any song that is not stored yet, once online and not on mobile data. */
  async function autoSync(): Promise<void> {
    if (downloading || !alive || !currentSet || !navigator.onLine) {
      await updateStatus();
      return;
    }
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; type?: string } }).connection;
    if (connection?.saveData || connection?.type === 'cellular') {
      await updateStatus();
      return;
    }
    void saveMedleyAudio();
    const missing = await missingSongs();
    if (!missing.length) {
      await updateStatus();
      return;
    }
    downloading = true;
    await updateStatus(true);
    for (const song of missing) {
      if (!alive) return;
      try {
        await downloadSongAudio(song);
      } catch {
        // stays marked as missing; retried next time the app is online
      }
      await refreshChecks();
      await updateStatus(true);
    }
    downloading = false;
    await refreshChecks();
    await updateStatus();
  }

  const onOnline = (): void => {
    // The set on screen is still the saved copy, so say how to get the latest one.
    const label = root.querySelector('.offline-banner span:not(.offline-dot)');
    if (label) label.textContent = 'Back online · reload for the latest set';
    void autoSync();
  };
  const onOffline = (): void => {
    if (!downloading) void updateStatus();
  };
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);

  function setProgress(done: number, total: number, label: string): void {
    const wrap = document.getElementById('offline-progress');
    const bar = document.getElementById('offline-bar');
    const text = document.getElementById('offline-label');
    if (wrap) wrap.hidden = false;
    if (text) text.textContent = label;
    if (bar) bar.style.width = `${total > 0 ? Math.round((done / total) * 100) : 0}%`;
  }

  function showOnlineError(message: string): void {
    const el = document.getElementById('offline-error');
    if (!el) return;
    el.hidden = false;
    el.textContent = message;
  }

  async function handleDownload(): Promise<void> {
    if (downloading || !currentSet) return;
    const songs = allSongs(currentSet).filter((song) => songAudioKeys(song).length > 0);
    const doneEl = document.getElementById('offline-done');
    const errorEl = document.getElementById('offline-error');
    const progressWrap = document.getElementById('offline-progress');
    const button = document.getElementById('download-offline') as HTMLButtonElement | null;
    const buttonLabel = button?.querySelector('span');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    if (doneEl) doneEl.hidden = true;
    if (!songs.length) {
      if (errorEl) {
        errorEl.hidden = false;
        errorEl.textContent = 'No songs with audio to download yet.';
      }
      return;
    }
    downloading = true;
    if (button) button.disabled = true;
    if (buttonLabel) buttonLabel.textContent = 'Downloading…';
    let completed = 0;
    let failed = 0;
    let firstError = '';
    const total = songs.length;
    for (const song of songs) {
      if (!alive) return;
      setProgress(completed, total, `Downloading ${completed + 1} of ${total}: ${song.title || 'Untitled'}`);
      try {
        await downloadSongAudio(song);
      } catch (caught) {
        failed++;
        if (!firstError) firstError = errorMessage(caught, 'Download failed.');
      }
      completed++;
      await refreshChecks();
      if (!alive) return;
      setProgress(completed, total, `Saved ${completed} of ${total}…`);
    }
    const medleyFailure = await saveMedleyAudio();
    if (medleyFailure) showOnlineError(`The joined recording was not saved. ${medleyFailure}`);
    downloading = false;
    if (button) button.disabled = false;
    if (buttonLabel) buttonLabel.textContent = 'Save offline';
    if (progressWrap) progressWrap.hidden = true;
    if (failed > 0) {
      showOnlineError(`Saved ${total - failed} of ${total}; ${failed} failed. ${firstError}`);
    } else if (doneEl) {
      doneEl.hidden = false;
      doneEl.textContent = `Saved ${total} song${total === 1 ? '' : 's'} for offline.`;
    }
    await refreshChecks();
    await updateStatus();
  }

  async function load(): Promise<void> {
    const result = await loadSet();
    if (!alive) return;
    currentSet = result.set;
    const { set, offline } = result;
    const tapes = set.songs
      .map((song, index) =>
        song.transition && index < set.songs.length - 1
          ? `<span class="transition-tape" data-after="${index}" aria-label="Transition into ${esc(set.songs[index + 1].title || 'the next song')}">${icon(icons.next, 12)}</span>`
          : '',
      )
      .join('');
    const boxes = set.songs
      .map((song) => {
        const key = songKey(song);
        const shift = getStoredShift(song.id);
        const keyText = key ? keyLabel(shiftKey(key, shift), set.accidentals) : '';
        const shiftBadge = key && shift !== 0 ? ` <span class="box-shift">${shift > 0 ? '+' : ''}${shift}</span>` : '';
        const savedCheck = songAudioKeys(song).length
          ? `<span class="box-saved" data-song="${esc(song.id)}" title="Saved offline" aria-label="Saved offline" hidden>${icon(icons.check, 16)}</span>`
          : '';
        return `<a class="song-box" href="/song/${encodeURIComponent(song.id)}" data-nav data-duration="${song.duration > 0 ? song.duration : 0}">
          <span class="box-top">
            <span class="box-start" title="Song length">${song.duration > 0 ? formatTime(song.duration) : '–:––'}</span>
            ${savedCheck}
          </span>
          <span class="box-title">${esc(song.title || 'Untitled')}</span>
          ${keyText ? `<span class="box-key">${esc(keyText)}${shiftBadge}</span>` : ''}
          <span class="box-singers">${song.singers.length ? esc(song.singers.join(', ')) : ''}</span>
        </a>`;
      })
      .join('');
    const hasAudio = allSongs(set).some((song) => songAudioKeys(song).length > 0);
    const community = set.community ?? [];
    const communityList = community
      .map((song) => {
        const keyText = songKeyLabel(song, set.accidentals);
        const meta = [song.duration > 0 ? formatTime(song.duration) : '', keyText !== 'No key' ? keyText : '', song.addedBy ? `added by ${song.addedBy}` : ''].filter(Boolean).join(' · ');
        return `<li><a class="community-item" href="/song/${encodeURIComponent(song.id)}" data-nav><span class="community-title">${esc(song.title || 'Untitled')}</span><span class="muted small">${esc(meta)}</span></a></li>`;
      })
      .join('');
    root.innerHTML = `${topBar('set')}
      <main class="page">
        <div class="screen-head">
          <div>
            <h1>Set</h1>
            <p class="muted small">${set.songs.length} song${set.songs.length === 1 ? '' : 's'}${offline ? ' · offline copy' : ''}</p>
          </div>
          <a class="btn icon-btn admin-link" href="/admin" data-nav aria-label="Admin" title="Admin">${icon(icons.admin, 18)}</a>
        </div>
        <div class="set-actions"><button type="button" class="btn" id="download-offline" ${hasAudio ? '' : 'disabled'}>${icon(icons.download)} <span>Save offline</span></button>
          ${set.songs.length ? '<button type="button" class="btn" id="view-toggle"></button>' : ''}
        </div>
        <div class="offline-status" id="offline-status" role="status" hidden></div>
        ${offline ? `<div class="offline-banner" role="status"><span class="offline-dot" aria-hidden="true"></span><span>${result.error ? "Can't reach the server" : 'Offline'} · using your saved set</span>${result.error ? `<span class="offline-code">${esc(result.error)}</span>` : ''}</div>` : ''}
        <div class="card" id="offline-progress" hidden>
          <div class="muted small" id="offline-label"></div>
          <div class="progress"><span id="offline-bar"></span></div>
        </div>
        <div class="error" id="offline-error" role="alert" hidden></div>
        <div class="notice" id="offline-done" role="status" hidden></div>
        <div class="strip-wrap">
          ${set.songs.length ? `<div class="set-strip" id="set-strip" aria-label="Set order"><div class="set-track" id="set-track">${boxes}${tapes}</div></div>` : `<div class="empty muted">No songs yet. <a href="/admin" data-nav>Open Admin</a> to build the set.</div>`}
        </div>
        <section class="community${community.length ? '' : ' empty'}">
          ${community.length ? `<h2 class="community-title-head">Singers' songs</h2><ul class="community-list">${communityList}</ul>` : ''}
          <a class="community-add" href="/add" data-nav>${icon(icons.plus, 12)} <span>Add a song</span></a>
        </section>
      </main>`;
    document.getElementById('download-offline')?.addEventListener('click', () => {
      void handleDownload();
    });
    document.getElementById('view-toggle')?.addEventListener('click', toggleView);
    fitStrip();
    resizeObserver?.disconnect();
    const stripEl = document.getElementById('set-strip');
    if (stripEl && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => fitStrip(false));
      resizeObserver.observe(stripEl);
    }
    void refreshChecks();
    void updateStatus();
    if (!offline) {
      void pruneAudioCache(allAudioKeys());
      void autoSync();
    }
  }

  void load();
  return () => {
    alive = false;
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    resizeObserver?.disconnect();
    window.clearTimeout(animateTimer);
  };
}
