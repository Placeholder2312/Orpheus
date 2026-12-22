/** Dashboard panel: upload one joined recording for linked songs and mark where each part starts. */
import { audioUrl, decodeDuration, loadSet, saveMedley, uploadMp3 } from './data';
import { formatTime } from './layout';
import { chainFor, MAX_CHAIN, medleyId } from './medley';
import { PART_LABEL, PART_ORDER, type PartKind } from './parts';
import type { Medley, Song } from './types';
import { errorMessage, esc, icon, icons } from './ui';

interface Draft {
  keys: Partial<Record<PartKind, string>>;
  duration: number;
  marks: { start: number; next: number }[];
  message: string;
  busy: boolean;
}

/** Songs that are linked but cannot play as one, with the reason. */
function linkProblems(songs: readonly Song[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < songs.length) {
    let j = i;
    while (songs[j].transition && j < songs.length - 1) j++;
    const group = songs.slice(i, j + 1);
    if (group.length > 1 && !chainFor(songs, songs[i].id)) {
      const names = group.map((song) => song.title || 'Untitled').join(', ');
      out.push(
        group.length > MAX_CHAIN
          ? `Linked songs (${names}) will play one at a time: at most ${MAX_CHAIN} songs can play as one. Unlink one of them.`
          : `Linked songs (${names}) will play one at a time: every song needs an MP3.`,
      );
    }
    i = j + 1;
  }
  return out;
}

export function createMedleyPanel(password: () => string): { element: HTMLElement; update: (songs: readonly Song[]) => void } {
  const element = document.createElement('div');
  const drafts = new Map<string, Draft>();
  let saved: Record<string, Medley> = {};
  let chains: Song[][] = [];
  let problems: string[] = [];
  let shown = '';
  // Players get the whole file as a blob: seeking a streamed one needs byte ranges the server does not send.
  const blobs = new Map<string, string>();
  const loaded = loadSet().then(({ set }) => {
    saved = set.medleys ?? {};
  });

  function draftFor(chain: Song[]): Draft {
    const id = medleyId(chain);
    let draft = drafts.get(id);
    if (!draft) {
      const audio = saved[id]?.audio;
      draft = { keys: {}, duration: audio?.duration ?? 0, marks: chain.slice(1).map((_, i) => ({ ...(audio?.marks[i] ?? { start: 0, next: 0 }) })), message: '', busy: false };
      for (const kind of PART_ORDER) if (audio?.[kind]) draft.keys[kind] = audio[kind];
      drafts.set(id, draft);
    }
    return draft;
  }

  function cardHtml(chain: Song[]): string {
    const id = medleyId(chain);
    const draft = draftFor(chain);
    const off = draft.busy ? 'disabled' : '';
    const first = PART_ORDER.map((kind) => draft.keys[kind]).find(Boolean);
    const files = PART_ORDER.map(
      (kind) => `<label class="field"><span class="label">${PART_LABEL[kind]}${draft.keys[kind] ? ' · uploaded' : ''}</span>
        <input type="file" accept=".mp3,audio/mpeg" data-file="${kind}" ${off} /></label>`,
    ).join('');
    const marks = chain
      .slice(1)
      .map((song, i) =>
        (['start', 'next'] as const)
          .map((field) => {
            const value = draft.marks[i][field];
            const label = field === 'start' ? 'The change begins' : `${esc(song.title || `Song ${i + 2}`)} is fully in`;
            return `<div class="mark-row"><span>${label} <strong>${value ? formatTime(value) : 'not marked'}</strong></span>
              <button type="button" class="btn small-btn" data-mark="${i}" data-field="${field}" ${first ? off : 'disabled'}>Mark here</button>
              <button type="button" class="btn small-btn" data-nudge="${i}" data-field="${field}" data-step="-1" aria-label="One second earlier" ${value ? off : 'disabled'}>${icon(icons.minus, 16)}</button>
              <button type="button" class="btn small-btn" data-nudge="${i}" data-field="${field}" data-step="1" aria-label="One second later" ${value ? off : 'disabled'}>${icon(icons.plus, 16)}</button></div>`;
          })
          .join('') + `<button type="button" class="btn small-btn" data-hear="${i}" ${draft.marks[i].next ? off : 'disabled'}>Hear the change</button>`,
      )
      .join('');
    return `<section class="card medley-card" data-medley="${esc(id)}">
      <h2>Mashup: ${chain.map((song) => esc(song.title || 'Untitled')).join(' → ')}</h2>
      <p class="status-line ${saved[id]?.audio ? 'ok' : ''}">${saved[id]?.audio ? 'Singers hear your joined recording.' : 'Singers hear these songs one right after the other. This works already, nothing more to do.'}</p>
      <details class="mashup-more"${saved[id]?.audio || first ? ' open' : ''}>
        <summary>${saved[id]?.audio ? 'Change the joined recording' : 'Want a smoother mashup? Add your own joined recording'}</summary>
        <ol class="mashup-steps muted small">
          <li>Upload the joined MP3 for each recording below. All files must be the same length and sung in the performance keys.</li>
          <li>Play it, stop where the change begins and tap <strong>Mark here</strong>. Do the same where the next song is fully in.</li>
          <li>Tap <strong>Save joined recording</strong>.</li>
        </ol>
      ${files}
      ${first ? `<audio controls preload="metadata" data-key="${esc(first)}"></audio>` : ''}
      <div class="download-row">${PART_ORDER.filter((kind) => draft.keys[kind])
        .map((kind) => `<a class="btn small-btn" href="${esc(audioUrl(draft.keys[kind]!))}" download="${esc(`${chain.map((song) => song.title || 'Untitled').join(' + ')} - ${PART_LABEL[kind]}.mp3`)}">${icon(icons.download, 16)} ${PART_LABEL[kind]}</a>`)
        .join('')}</div>
      ${marks}
      ${draft.message ? `<div class="notice" role="status">${esc(draft.message)}</div>` : ''}
      <button type="button" class="primary" data-save ${first ? off : 'disabled'}>Save joined recording</button>
      ${saved[id]?.audio ? `<button type="button" class="btn" data-remove ${off}>Remove joined recording</button>` : ''}
      </details>
    </section>`;
  }

  function render(chain?: Song[]): void {
    if (!chain) {
      element.innerHTML = problems.map((text) => `<div class="warning-line">${esc(text)}</div>`).join('') + chains.map(cardHtml).join('');
      element.querySelectorAll<HTMLElement>('[data-medley]').forEach((card, i) => bind(card, chains[i]));
      return;
    }
    const card = element.querySelector<HTMLElement>(`[data-medley="${CSS.escape(medleyId(chain))}"]`);
    if (!card) return;
    const holder = document.createElement('div');
    holder.innerHTML = cardHtml(chain);
    const fresh = holder.firstElementChild as HTMLElement;
    // Keep the same player so the listening position survives, unless the file changed.
    const before = card.querySelector('audio');
    const after = fresh.querySelector('audio');
    card.replaceWith(fresh);
    if (before && after && before.dataset.key === after.dataset.key) after.replaceWith(before);
    bind(fresh, chain);
  }

  function bind(card: HTMLElement, chain: Song[]): void {
    const id = medleyId(chain);
    const draft = draftFor(chain);
    const audio = (): HTMLAudioElement | null => card.querySelector('audio');
    const player = audio();
    const key = player?.dataset.key;
    if (player && key && !player.getAttribute('src')) {
      const known = blobs.get(key);
      if (known) player.src = known;
      else {
        void fetch(audioUrl(key))
          .then((response) => (response.ok ? response.blob() : Promise.reject(new Error())))
          .then((blob) => {
            const url = blobs.get(key) ?? URL.createObjectURL(blob);
            blobs.set(key, url);
            const now = card.isConnected ? card.querySelector('audio') : element.querySelector<HTMLAudioElement>(`audio[data-key="${CSS.escape(key)}"]`);
            if (now && !now.getAttribute('src')) now.src = url;
          })
          .catch(() => {
            draft.message = 'Could not load the recording. Reload the page to try again.';
            render(chain);
          });
      }
    }
    const fail = (caught: unknown, fallback: string): void => {
      draft.message = errorMessage(caught, fallback);
      draft.busy = false;
      render(chain);
    };

    card.querySelectorAll<HTMLInputElement>('[data-file]').forEach((input) => {
      input.addEventListener('change', () => {
        const file = input.files?.[0];
        const kind = input.dataset.file as PartKind;
        if (!file) return;
        draft.busy = true;
        draft.message = `Uploading ${PART_LABEL[kind]}…`;
        render(chain);
        void (async () => {
          const duration = await decodeDuration(file);
          if (draft.duration && Object.keys(draft.keys).some((k) => k !== kind) && Math.abs(duration - draft.duration) > 1) {
            throw new Error('This file is a different length from the others.');
          }
          const { key } = await uploadMp3(file, password(), () => {});
          blobs.set(key, URL.createObjectURL(file));
          draft.keys[kind] = key;
          draft.duration = duration;
          draft.busy = false;
          draft.message = 'Uploaded. Play it, mark the changes, then save.';
          render(chain);
        })().catch((caught: unknown) => fail(caught, caught instanceof Error ? caught.message : 'Upload failed.'));
      });
    });

    const setMark = (index: number, field: 'start' | 'next', seconds: number): void => {
      const mark = draft.marks[index];
      mark[field] = Math.max(1, Math.round(seconds));
      // The next song can never start before the transition does.
      if (field === 'start' && mark.next < mark.start) mark.next = mark.start;
      if (field === 'next' && (!mark.start || mark.start > mark.next)) mark.start = mark.next;
      draft.message = '';
      render(chain);
    };
    card.querySelectorAll<HTMLButtonElement>('[data-mark]').forEach((button) => {
      button.addEventListener('click', () => setMark(Number(button.dataset.mark), button.dataset.field as 'start' | 'next', audio()?.currentTime ?? 0));
    });
    card.querySelectorAll<HTMLButtonElement>('[data-nudge]').forEach((button) => {
      button.addEventListener('click', () => {
        const index = Number(button.dataset.nudge);
        const field = button.dataset.field as 'start' | 'next';
        setMark(index, field, draft.marks[index][field] + Number(button.dataset.step));
      });
    });
    card.querySelectorAll<HTMLButtonElement>('[data-hear]').forEach((button) => {
      button.addEventListener('click', () => {
        const player = audio();
        if (!player?.getAttribute('src')) return;
        player.currentTime = Math.max(0, draft.marks[Number(button.dataset.hear)].start - 5);
        void player.play();
      });
    });

    const store = (value: Medley['audio'] | null, done: string): void => {
      draft.busy = true;
      render(chain);
      void saveMedley(id, value, password()).then(
        (medley) => {
          saved[id] = medley;
          if (!value) drafts.delete(id);
          const next = draftFor(chain);
          next.busy = false;
          next.message = done;
          render(chain);
        },
        (caught: unknown) => fail(caught, 'Could not save.'),
      );
    };
    card.querySelector('[data-save]')?.addEventListener('click', () => {
      const bad = draft.marks.some((mark, i) => !mark.next || mark.next >= draft.duration || (i > 0 && mark.start <= draft.marks[i - 1].next));
      if (bad) {
        draft.message = 'Mark where each song starts first, in order.';
        render(chain);
        return;
      }
      store({ ...draft.keys, duration: draft.duration, marks: draft.marks }, 'Saved. Singers now hear the joined recording.');
    });
    card.querySelector('[data-remove]')?.addEventListener('click', () => store(null, 'Removed. The separate songs play back to back.'));
  }

  function update(songs: readonly Song[]): void {
    void loaded.then(() => {
      const found = new Map<string, Song[]>();
      for (const song of songs) {
        const chain = chainFor(songs, song.id);
        if (chain) found.set(medleyId(chain), chain);
      }
      const signature = JSON.stringify([...found.values()].map((chain) => chain.map((song) => [song.id, song.title])));
      if (signature === shown) return;
      shown = signature;
      chains = [...found.values()];
      problems = linkProblems(songs);
      render();
    });
  }

  return { element, update };
}
