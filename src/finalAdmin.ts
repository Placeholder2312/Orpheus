/** Dashboard panel: upload the final track MP3 and mark where each song and break starts in it. */
import { audioUrl, loadFinalTrack, saveFinalTrack, uploadMp3 } from './data';
import { formatTime } from './layout';
import { toBlocks } from './setBlocks';
import type { FinalSection, FinalTrack, Song } from './types';
import { errorMessage, esc, icon, icons } from './ui';

interface Row {
  id: string;
  kind: 'song' | 'break';
  songId?: string;
  label: string;
}

export interface FinalPanel {
  element: HTMLDetailsElement;
  update: (songs: readonly Song[], later?: readonly Song[]) => void;
}

function defaultStart(songs: readonly Song[]): string | null {
  if (!songs.length) return null;
  return songs.length >= 6 ? songs[songs.length - 6].id : songs[0].id;
}

function buildRows(songs: readonly Song[], startId: string | null, first = true): Row[] {
  const out: Row[] = [];
  let started = false;
  for (const block of toBlocks(songs)) {
    for (const song of block.songs) {
      if (!started && song.id === startId) started = true;
      if (!started) continue;
      out.push({ id: `song:${song.id}`, kind: 'song', songId: song.id, label: song.title || 'Untitled' });
    }
    if (started && block.break) {
      const last = block.songs[block.songs.length - 1];
      out.push({ id: `break:${last.id}`, kind: 'break', label: block.breakLabel || 'Break' });
    }
  }
  if (!out.length && songs.length && first) return buildRows(songs, songs[0].id, false);
  return out;
}

/** Reads the length of an MP3 without decoding it. */
function probeDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const probe = new Audio();
    probe.preload = 'metadata';
    const finish = (fn: () => void): void => {
      probe.onloadedmetadata = null;
      probe.onerror = null;
      probe.removeAttribute('src');
      URL.revokeObjectURL(url);
      fn();
    };
    probe.onloadedmetadata = () => {
      const value = probe.duration;
      if (Number.isFinite(value) && value > 0) finish(() => resolve(value));
      else finish(() => reject(new Error('Could not read the length of that MP3.')));
    };
    probe.onerror = () => finish(() => reject(new Error('Could not read that MP3.')));
    probe.src = url;
  });
}

export function createFinalPanel(password: () => string): FinalPanel {
  const element = document.createElement('details');
  element.className = 'card fold mashup-section';
  element.hidden = true;
  const heading = document.createElement('summary');
  heading.innerHTML = '<h2>Final track</h2>';
  const body = document.createElement('div');
  body.className = 'mashup-body';
  element.append(heading, body);

  const uploadWrap = document.createElement('div');
  const playerWrap = document.createElement('div');
  const rowsWrap = document.createElement('div');
  const actionsWrap = document.createElement('div');
  const audioEl = document.createElement('audio');
  audioEl.controls = true;
  audioEl.preload = 'metadata';
  audioEl.hidden = true;
  playerWrap.append(audioEl);
  body.append(uploadWrap, playerWrap, rowsWrap, actionsWrap);

  let songs: Song[] = [];
  let saved: FinalTrack | null = null;
  let audioKey = '';
  let duration = 0;
  let startSongId: string | null = null;
  let rows: Row[] = [];
  let marks = new Map<string, number>();
  let message = '';
  let busy = false;
  let dirty = false;
  const blobs = new Map<string, string>();
  const missing = new Set<string>();

  function rowStarts(): (number | null)[] {
    return rows.map((row, i) => (i === 0 ? 0 : marks.has(row.id) ? (marks.get(row.id) as number) : null));
  }

  function invalidOrder(): boolean {
    const starts = rowStarts();
    let previous = -1;
    let seen = false;
    for (const start of starts) {
      if (start === null) continue;
      if (seen && !(start > previous)) return true;
      if (duration > 0 && !(start < duration)) return true;
      previous = start;
      seen = true;
    }
    return false;
  }

  function canSave(): boolean {
    if (busy || !audioKey || !(duration > 0) || !rows.length) return false;
    const starts = rowStarts();
    if (starts.some((start) => start === null)) return false;
    return !invalidOrder();
  }

  function ensureAudio(): void {
    if (!audioKey) {
      audioEl.hidden = true;
      return;
    }
    audioEl.hidden = false;
    if (audioEl.dataset.key === audioKey) return;
    audioEl.dataset.key = audioKey;
    audioEl.pause();
    audioEl.removeAttribute('src');
    const known = blobs.get(audioKey);
    if (known) {
      audioEl.src = known;
      return;
    }
    if (missing.has(audioKey)) return;
    const key = audioKey;
    // Players get the whole file as a blob: seeking a streamed one needs byte ranges the server does not send.
    void fetch(audioUrl(key))
      .then((response) => (response.ok ? response.blob() : Promise.reject(new Error())))
      .then((blob) => {
        if (key !== audioKey) return;
        const url = blobs.get(key) ?? URL.createObjectURL(blob);
        blobs.set(key, url);
        if (audioKey === key) audioEl.src = url;
      })
      .catch(() => {
        missing.add(key);
        message = 'Could not load the recording. Reload to try again.';
        render();
      });
  }

  function applySaved(record: FinalTrack | null): void {
    saved = record;
    if (!record) return;
    audioKey = record.audio;
    duration = record.duration;
    const firstSong = record.sections.find((section) => section.kind === 'song' && section.songId && songs.some((song) => song.id === section.songId))?.songId;
    startSongId = firstSong ?? defaultStart(songs);
    rows = buildRows(songs, startSongId);
    marks = new Map();
    const breakSections = record.sections.filter((section) => section.kind === 'break');
    let breakIndex = 0;
    for (const row of rows) {
      if (row.kind === 'song') {
        const section = record.sections.find((item) => item.kind === 'song' && item.songId === row.songId);
        if (section) marks.set(row.id, section.start);
      } else {
        const section = breakSections[breakIndex++];
        if (section) marks.set(row.id, section.start);
      }
    }
  }

  function chooseStart(id: string): void {
    startSongId = id;
    rows = buildRows(songs, startSongId);
    const ids = new Set(rows.map((row) => row.id));
    for (const key of [...marks.keys()]) if (!ids.has(key)) marks.delete(key);
    dirty = true;
    message = '';
    render();
  }

  function renderUpload(): void {
    uploadWrap.innerHTML = `<label class="btn file-btn${busy ? ' is-off' : ''}">${icon(icons.upload)}<span>${audioKey ? 'Replace MP3' : 'Add final track MP3'}</span>
      <input class="sr-only" type="file" accept=".mp3,audio/mpeg" data-file ${busy ? 'disabled' : ''} /></label>`;
    uploadWrap.querySelector<HTMLInputElement>('[data-file]')?.addEventListener('change', (event) => {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      if (!file) return;
      busy = true;
      message = 'Uploading 0%';
      render();
      void (async () => {
        const length = await probeDuration(file);
        const { key } = await uploadMp3(file, password(), (fraction) => {
          message = `Uploading ${Math.round(fraction * 100)}%`;
          render();
        });
        missing.delete(key);
        const url = blobs.get(key) ?? URL.createObjectURL(file);
        blobs.set(key, url);
        audioKey = key;
        duration = length;
        audioEl.dataset.key = key;
        audioEl.src = url;
        busy = false;
        dirty = true;
        message = 'Uploaded. Play it, mark where each song starts, then save.';
        render();
      })().catch((caught: unknown) => {
        busy = false;
        message = errorMessage(caught, 'Upload failed.');
        render();
      });
    });
  }

  function renderRows(): void {
    if (!songs.length) {
      rowsWrap.innerHTML = '';
      return;
    }
    const starts = rowStarts();
    const options = songs
      .map((song) => `<option value="${esc(song.id)}"${song.id === startSongId ? ' selected' : ''}>${esc(song.title || 'Untitled')}</option>`)
      .join('');
    const canMark = !!audioKey && !busy;
    const rowHtml = rows
      .map((row, i) => {
        const start = starts[i];
        const time = start === null ? 'not marked' : formatTime(start);
        const controls =
          i === 0
            ? ''
            : `<button type="button" class="btn" data-mark="${esc(row.id)}" ${canMark ? '' : 'disabled'}>Mark here</button>
              <button type="button" class="btn mashup-square" data-step="-1" data-row="${esc(row.id)}" aria-label="One second earlier" ${start === null || busy ? 'disabled' : ''}>-1s</button>
              <button type="button" class="btn mashup-square" data-step="1" data-row="${esc(row.id)}" aria-label="One second later" ${start === null || busy ? 'disabled' : ''}>+1s</button>`;
        return `<div class="mark-row">
          <div class="mark-head"><span>${esc(row.label)}</span><strong>${esc(time)}</strong></div>${controls}</div>`;
      })
      .join('');
    rowsWrap.innerHTML = `<fieldset class="editor-step"><legend>Track starts at</legend>
        <select data-start ${busy ? 'disabled' : ''}>${options}</select></fieldset>
      ${audioKey ? `<p class="muted small">Pause where each song or break starts, then tap Mark here.</p>` : '<p class="muted small">Add the MP3 first, then mark where each song or break starts.</p>'}
      ${rowHtml}`;
    rowsWrap.querySelector<HTMLSelectElement>('[data-start]')?.addEventListener('change', (event) => {
      chooseStart((event.target as HTMLSelectElement).value);
    });
    rowsWrap.querySelectorAll<HTMLButtonElement>('[data-mark]').forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.mark!;
        const ceiling = duration > 0 ? Math.max(0, Math.floor(duration) - 1) : 0;
        const at = Math.min(ceiling, Math.max(0, Math.round(audioEl.currentTime || 0)));
        marks.set(id, at);
        dirty = true;
        message = '';
        render();
      });
    });
    rowsWrap.querySelectorAll<HTMLButtonElement>('[data-step]').forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.row!;
        const current = marks.get(id);
        if (current === undefined) return;
        const ceiling = duration > 0 ? Math.max(0, Math.floor(duration) - 1) : current;
        marks.set(id, Math.min(ceiling, Math.max(0, current + Number(button.dataset.step))));
        dirty = true;
        message = '';
        render();
      });
    });
  }

  function renderActions(): void {
    const warning = invalidOrder() ? 'Mark each start in order.' : '';
    const text = warning || message;
    const notice = text ? `<div class="notice" role="status">${esc(text)}</div>` : '';
    const saveDisabled = canSave() ? '' : 'disabled';
    actionsWrap.innerHTML = `${notice}
      <button type="button" class="primary" data-save ${saveDisabled}>${icon(icons.save)} Save</button>
      ${saved ? `<button type="button" class="btn mashup-remove" data-remove ${busy ? 'disabled' : ''}>${icon(icons.trash)} Remove final track</button>` : ''}`;
    actionsWrap.querySelector('[data-save]')?.addEventListener('click', () => saveNow());
    actionsWrap.querySelector('[data-remove]')?.addEventListener('click', () => {
      if (!window.confirm('Remove the final track?')) return;
      busy = true;
      message = '';
      render();
      void saveFinalTrack(null, password()).then(
        () => {
          saved = null;
          audioKey = '';
          duration = 0;
          marks = new Map();
          dirty = false;
          busy = false;
          message = 'Removed.';
          audioEl.pause();
          audioEl.removeAttribute('src');
          audioEl.dataset.key = '';
          render();
        },
        (caught: unknown) => {
          busy = false;
          message = errorMessage(caught, 'Could not remove it.');
          render();
        },
      );
    });
  }

  function saveNow(): void {
    const starts = rowStarts();
    if (starts.some((start) => start === null) || invalidOrder()) {
      message = 'Mark each start in order.';
      render();
      return;
    }
    const sections: FinalSection[] = rows.map((row, i) => ({
      id: row.id,
      kind: row.kind,
      ...(row.kind === 'song' && row.songId ? { songId: row.songId } : {}),
      label: (row.label || (row.kind === 'break' ? 'Break' : 'Untitled')).slice(0, 30),
      start: starts[i] as number,
    }));
    const record: FinalTrack = { audio: audioKey, duration, sections };
    busy = true;
    message = '';
    render();
    void saveFinalTrack(record, password()).then(
      (result) => {
        saved = result ?? record;
        busy = false;
        dirty = false;
        message = 'Saved';
        render();
      },
      (caught: unknown) => {
        busy = false;
        message = errorMessage(caught, 'Could not save.');
        render();
      },
    );
  }

  function render(): void {
    element.hidden = !songs.length;
    if (!songs.length) return;
    renderUpload();
    ensureAudio();
    renderRows();
    renderActions();
  }

  const loaded = loadFinalTrack().then(({ final }) => {
    if (!dirty && !busy) {
      applySaved(final);
      render();
    }
  });

  element.addEventListener('toggle', () => {
    if (!element.open) {
      audioEl.pause();
      return;
    }
    if (!dirty && !busy) {
      void loaded.then(() => loadFinalTrack()).then(({ final }) => {
        if (dirty || busy) return;
        if (JSON.stringify(final) !== JSON.stringify(saved)) {
          applySaved(final);
          render();
        }
      });
    }
  });

  function update(nextSongs: readonly Song[]): void {
    songs = [...nextSongs];
    if (!startSongId || !songs.some((song) => song.id === startSongId)) startSongId = defaultStart(songs);
    rows = buildRows(songs, startSongId);
    const ids = new Set(rows.map((row) => row.id));
    for (const key of [...marks.keys()]) if (!ids.has(key)) marks.delete(key);
    render();
  }

  return { element, update };
}
