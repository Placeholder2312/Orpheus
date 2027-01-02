/** Dashboard panel: MP3s no song uses any more. They stay until deleted here. */
import { attachMiniPlayer } from './miniPlayer';
import { audioUrl, deleteBinFiles, fetchBin, type BinFile } from './data';
import type { OrpheusSet, Song } from './types';
import { errorMessage, esc } from './ui';

const PARTS = { instrumental: 'Track', vocals: 'Vocals', guitar: 'Guitar' } as const;

interface Options {
  password: () => string;
  set: () => OrpheusSet | null;
  /** Saves the set with a file put back; resolves once the dashboard shows the result. */
  save: (next: OrpheusSet, message: string) => Promise<void>;
}

/** The set with this file back on its song. A deleted song returns with everything of it still in the bin. */
export function putBack(set: OrpheusSet, file: BinFile, all: readonly BinFile[]): OrpheusSet {
  const record = file.record;
  if (!record) return set;
  const old = record.song;
  const found = set.songs.find((song) => song.id === old.id);
  const restored: Song = found
    ? { ...found }
    : { ...old, instrumental: '', vocals: '', guitar: '', transition: false };
  const files = found
    ? [file]
    : // Oldest first, so the latest file of each part wins; the chosen one wins over all.
      [...all.filter((f) => f.record?.song.id === old.id).sort((a, b) => a.record!.removedAt - b.record!.removedAt), file];
  for (const item of files) restored[item.record!.part] = item.key;
  restored.duration = old.duration;
  const recordingKey = old.audioTonic ?? old.tonic;
  restored.audioTonic = restored.tonic !== null && recordingKey !== restored.tonic ? recordingKey : null;
  return { ...set, songs: found ? set.songs.map((song) => (song.id === old.id ? restored : song)) : [...set.songs, restored] };
}

export function createBinPanel(options: Options): { element: HTMLDetailsElement; refresh: () => void } {
  const element = document.createElement('details');
  element.className = 'card bin-card';
  element.innerHTML = '<summary><span class="settings-title">Recycle bin</span></summary><div class="bin-body"></div>';
  const body = element.querySelector<HTMLElement>('.bin-body')!;
  let files: BinFile[] = [];
  let message = '';
  let busy = false;
  let seen = '';
  let token = 0;

  function nameOf(file: BinFile): string {
    if (!file.record) return file.name || 'Unnamed MP3';
    return `${file.record.song.title || 'Untitled'} · ${PARTS[file.record.part]}`;
  }

  function render(): void {
    const off = busy ? 'disabled' : '';
    const rows = files
      .map((file, i) => {
        const facts = [
          file.record ? `removed ${new Date(file.record.removedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : '',
          file.size ? `${(file.size / 1e6).toFixed(1)} MB` : '',
        ].filter(Boolean);
        return `<li class="bin-item">
          <div class="song-title">${esc(nameOf(file))}</div>
          ${facts.length ? `<div class="muted small">${esc(facts.join(' · '))}</div>` : ''}
          <audio preload="none" src="${esc(audioUrl(file.key))}"></audio>
          <div class="row">
            ${file.record ? `<button type="button" class="btn small-btn" data-back="${i}" ${off}>Put back</button>` : ''}
            <button type="button" class="btn small-btn" data-delete="${i}" ${off}>Delete forever</button>
          </div>
        </li>`;
      })
      .join('');
    body.innerHTML = `<h2>Recycle bin</h2><p class="muted small">Unused MP3s.</p>
      ${message ? `<div class="notice" role="status">${esc(message)}</div>` : ''}
      ${files.length ? `<ul class="bin-list">${rows}</ul><button type="button" class="btn" data-empty ${off}>Delete all ${files.length} forever</button>` : message ? '' : '<p class="muted small">The bin is empty.</p>'}`;

    body.querySelectorAll('audio').forEach((audio) => attachMiniPlayer(audio));
    body.querySelectorAll<HTMLButtonElement>('[data-delete]').forEach((button) => {
      button.addEventListener('click', () => {
        const file = files[Number(button.dataset.delete)];
        if (window.confirm(`Delete "${nameOf(file)}" forever? This cannot be undone.`)) void remove([file.key]);
      });
    });
    body.querySelector('[data-empty]')?.addEventListener('click', () => {
      if (window.confirm(`Delete all ${files.length} files forever? This cannot be undone.`)) void remove(files.map((file) => file.key));
    });
    body.querySelectorAll<HTMLButtonElement>('[data-back]').forEach((button) => {
      button.addEventListener('click', () => void restore(files[Number(button.dataset.back)]));
    });
  }

  async function load(): Promise<void> {
    const run = ++token;
    try {
      const found = await fetchBin(options.password());
      if (run !== token) return;
      files = found;
    } catch (caught) {
      if (run !== token) return;
      files = [];
      message = errorMessage(caught, 'Could not open the recycle bin.');
    }
    render();
  }

  async function remove(keys: string[]): Promise<void> {
    busy = true;
    message = '';
    render();
    try {
      const deleted = await deleteBinFiles(options.password(), keys);
      // The storage list can lag behind, so drop them here rather than reading it again.
      files = files.filter((file) => !deleted.includes(file.key));
      message = `Deleted ${deleted.length} file${deleted.length === 1 ? '' : 's'}.`;
    } catch (caught) {
      message = errorMessage(caught, 'Could not delete.');
    }
    busy = false;
    render();
  }

  async function restore(file: BinFile): Promise<void> {
    const set = options.set();
    if (!set || !file.record) return;
    const current = set.songs.find((song) => song.id === file.record!.song.id);
    const replaced = current?.[file.record.part];
    if (replaced && !window.confirm(`Replace the current ${PARTS[file.record.part]} of "${current.title || 'Untitled'}"? The current file moves to the bin.`)) return;
    busy = true;
    message = '';
    render();
    await options.save(putBack(set, file, files), 'Put back.');
    busy = false;
    render();
  }

  /** Reads the bin when it is open and the set has changed since it was last read. */
  function refresh(): void {
    const version = `${options.set()?.version ?? ''}:${options.password()}`;
    if (!element.open || version === seen) return;
    seen = version;
    message = '';
    void load();
  }

  element.addEventListener('toggle', () => {
    if (!element.open) seen = '';
    refresh();
  });

  return { element, refresh };
}
