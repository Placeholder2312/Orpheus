import { loadSet } from './data';
import { boxWidth, formatTime, songStartTimes } from './layout';
import { esc, icon, icons, topBar } from './ui';

export function mountSet(root: HTMLElement): () => void {
  let alive = true;
  let currentSet: Awaited<ReturnType<typeof loadSet>> | null = null;

  async function render(): Promise<void> {
    const result = await loadSet();
    if (!alive) return;
    currentSet = result;
    const { set, offline } = result;
    const starts = songStartTimes(set.songs);
    const boxes = set.songs
      .map((song, index) => {
        const width = boxWidth(song.duration);
        return `<a class="song-box" href="/song/${encodeURIComponent(song.id)}" data-nav style="width:${width}px">
          <span class="box-start">${formatTime(starts[index])}</span>
          <span class="box-title">${esc(song.title || 'Untitled')}</span>
          <span class="box-singers">${song.singers.length ? esc(song.singers.join(', ')) : '<span class="muted">No singers</span>'}</span>
        </a>`;
      })
      .join('');
    root.innerHTML = `${topBar('set')}
      <main class="page">
        <div class="screen-head">
          <div>
            <h1>Set</h1>
            <p class="muted small">${set.songs.length} song${set.songs.length === 1 ? '' : 's'}${offline ? ' · offline copy' : ''}</p>
          </div>
          <button type="button" class="btn" id="download-offline" disabled>${icon(icons.download)} <span>Download for offline</span></button>
        </div>
        ${offline ? `<div class="warning-line">${icon(icons.alert, 16)} Offline — showing the last saved set.</div>` : ''}
        <div class="strip-wrap">
          ${set.songs.length ? `<div class="set-strip" id="set-strip" aria-label="Set order">${boxes}</div>` : `<div class="empty muted">No songs yet. <a href="/admin" data-nav>Open Admin</a> to build the set.</div>`}
        </div>
      </main>`;
  }

  void render();
  return () => {
    alive = false;
    void currentSet;
  };
}
