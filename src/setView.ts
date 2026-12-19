import { downloadAudioToCache, isAudioCached, loadSet } from './data';
import { BOX_GAP, fitBoxWidths, formatTime, songStartTimes } from './layout';
import { getStoredShift, keyLabel, songKey } from './music';
import { shiftKey } from './key';
import { errorMessage, esc, icon, icons, topBar } from './ui';
import type { OrpheusSet } from './types';

export function mountSet(root: HTMLElement): () => void {
  let alive = true;
  let currentSet: OrpheusSet | null = null;
  let downloading = false;
  let resizeObserver: ResizeObserver | null = null;

  function fitStrip(): void {
    const strip = document.getElementById('set-strip');
    if (!strip) return;
    const boxes = Array.from(strip.querySelectorAll<HTMLElement>('.song-box'));
    const widths = fitBoxWidths(
      boxes.map((box) => Number(box.dataset.duration) || 0),
      strip.clientWidth - 4,
      BOX_GAP,
    );
    boxes.forEach((box, i) => {
      box.style.width = `${widths[i]}px`;
    });
  }

  if (navigator.storage && typeof navigator.storage.persist === 'function') {
    void navigator.storage.persist().catch(() => {});
  }

  async function refreshChecks(): Promise<void> {
    if (!alive) return;
    const elements = Array.from(root.querySelectorAll<HTMLElement>('.box-saved'));
    const keys = Array.from(new Set(elements.map((el) => el.dataset.key ?? '').filter(Boolean)));
    for (const key of keys) {
      const cached = await isAudioCached(key);
      if (!alive) return;
      for (const el of elements) {
        if (el.dataset.key === key) el.hidden = !cached;
      }
    }
  }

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
    const songs = currentSet.songs.filter((song) => song.instrumental);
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
        await downloadAudioToCache(song.instrumental);
      } catch (caught) {
        failed++;
        if (!firstError) firstError = errorMessage(caught, 'Download failed.');
      }
      completed++;
      await refreshChecks();
      if (!alive) return;
      setProgress(completed, total, `Saved ${completed} of ${total}…`);
    }
    downloading = false;
    if (button) button.disabled = false;
    if (buttonLabel) buttonLabel.textContent = 'Download for offline';
    if (progressWrap) progressWrap.hidden = true;
    if (failed > 0) {
      showOnlineError(`Saved ${total - failed} of ${total}; ${failed} failed. ${firstError}`);
    } else if (doneEl) {
      doneEl.hidden = false;
      doneEl.textContent = `Saved ${total} song${total === 1 ? '' : 's'} for offline.`;
    }
    await refreshChecks();
  }

  async function load(): Promise<void> {
    const result = await loadSet();
    if (!alive) return;
    currentSet = result.set;
    const { set, offline } = result;
    const starts = songStartTimes(set.songs);
    const boxes = set.songs
      .map((song, index) => {
        const key = songKey(song);
        const shift = getStoredShift(song.id);
        const keyText = key ? keyLabel(shiftKey(key, shift), set.accidentals) : '';
        const shiftBadge = key && shift !== 0 ? ` <span class="box-shift">${shift > 0 ? '+' : ''}${shift}</span>` : '';
        const savedCheck = song.instrumental
          ? `<span class="box-saved" data-key="${esc(song.instrumental)}" title="Saved offline" aria-label="Saved offline" hidden>${icon(icons.check, 16)}</span>`
          : '';
        return `<a class="song-box" href="/song/${encodeURIComponent(song.id)}" data-nav data-duration="${song.duration > 0 ? song.duration : 0}">
          <span class="box-top">
            <span class="box-start">${formatTime(starts[index])}</span>
            ${savedCheck}
          </span>
          <span class="box-title">${esc(song.title || 'Untitled')}</span>
          ${keyText ? `<span class="box-key">${esc(keyText)}${shiftBadge}</span>` : ''}
          <span class="box-singers">${song.singers.length ? esc(song.singers.join(', ')) : ''}</span>
        </a>`;
      })
      .join('');
    const hasAudio = set.songs.some((song) => song.instrumental);
    root.innerHTML = `${topBar('set')}
      <main class="page">
        <div class="screen-head">
          <div>
            <h1>Set</h1>
            <p class="muted small">${set.songs.length} song${set.songs.length === 1 ? '' : 's'}${offline ? ' · offline copy' : ''}</p>
          </div>
          <button type="button" class="btn" id="download-offline" ${hasAudio ? '' : 'disabled'}>${icon(icons.download)} <span>Download for offline</span></button>
        </div>
        ${offline ? `<div class="warning-line">${icon(icons.alert, 16)} Offline — showing the last saved set.</div>` : ''}
        <div class="card" id="offline-progress" hidden>
          <div class="muted small" id="offline-label"></div>
          <div class="progress"><span id="offline-bar"></span></div>
        </div>
        <div class="error" id="offline-error" role="alert" hidden></div>
        <div class="notice" id="offline-done" role="status" hidden></div>
        <div class="strip-wrap">
          ${set.songs.length ? `<div class="set-strip" id="set-strip" aria-label="Set order">${boxes}</div>` : `<div class="empty muted">No songs yet. <a href="/admin" data-nav>Open Admin</a> to build the set.</div>`}
        </div>
      </main>`;
    document.getElementById('download-offline')?.addEventListener('click', () => {
      void handleDownload();
    });
    fitStrip();
    resizeObserver?.disconnect();
    const stripEl = document.getElementById('set-strip');
    if (stripEl && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => fitStrip());
      resizeObserver.observe(stripEl);
    }
    void refreshChecks();
  }

  void load();
  return () => {
    alive = false;
    resizeObserver?.disconnect();
  };
}
