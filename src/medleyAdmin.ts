/** Dashboard panel: upload one joined recording for linked songs and mark where each part starts. */
import { attachMiniPlayer } from './miniPlayer';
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

export interface MedleyPanel {
  element: HTMLDetailsElement;
  /** `later`: songs saved for later, so a kept recording can still name them. */
  update: (songs: readonly Song[], later?: readonly Song[]) => void;
  /** The recordings as they are now, including ones saved since the page opened. */
  recordings: () => Record<string, Medley>;
}

export function createMedleyPanel(password: () => string): MedleyPanel {
  const element = document.createElement('details');
  element.className = 'card fold mashup-section';
  element.hidden = true;
  const body = document.createElement('div');
  body.className = 'mashup-body';
  const heading = document.createElement('summary');
  element.append(heading, body);
  const drafts = new Map<string, Draft>();
  const openFolds = new Set<string>();
  let saved: Record<string, Medley> = {};
  let chains: Song[][] = [];
  let problems: string[] = [];
  let titles = new Map<string, string>();
  let shown = '';
  // Players get the whole file as a blob: seeking a streamed one needs byte ranges the server does not send.
  const blobs = new Map<string, string>();
  // A file that failed to load is not asked for again: redrawing the card would loop, and it could never be opened.
  const missing = new Set<string>();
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
    const names = chain.map((song) => song.title || 'Untitled');
    const files = PART_ORDER.map((kind) => {
      const key = draft.keys[kind];
      const part = PART_LABEL[kind];
      return `<div class="mashup-file">
        <label class="btn file-btn${draft.busy ? ' is-off' : ''}">${icon(icons.upload)}<span>${key ? `Replace ${part.toLowerCase()}` : `Add ${part.toLowerCase()}`}</span>
          <input class="sr-only" type="file" accept=".mp3,audio/mpeg" data-file="${kind}" ${off} /></label>
        ${key ? `<a class="btn mashup-square" href="${esc(audioUrl(key))}" download="${esc(`${names.join(' + ')} - ${part}.mp3`)}" aria-label="Download ${part}" title="Download ${part}">${icon(icons.download)}</a>` : '<span class="mashup-square"></span>'}
      </div>`;
    }).join('');
    const marks = chain
      .slice(1)
      .map((song, i) =>
        (['start', 'next'] as const)
          .map((field) => {
            const value = draft.marks[i][field];
            const label = field === 'start' ? 'Change begins' : `${esc(song.title || `Song ${i + 2}`)} is fully in`;
            return `<div class="mark-row">
              <div class="mark-head"><span>${label}</span><strong>${value ? formatTime(value) : '–:––'}</strong></div>
              <button type="button" class="btn" data-mark="${i}" data-field="${field}" ${first ? off : 'disabled'}>Mark here</button>
              <button type="button" class="btn mashup-square" data-nudge="${i}" data-field="${field}" data-step="-1" aria-label="One second earlier" ${value ? off : 'disabled'}>${icon(icons.minus)}</button>
              <button type="button" class="btn mashup-square" data-nudge="${i}" data-field="${field}" data-step="1" aria-label="One second later" ${value ? off : 'disabled'}>${icon(icons.plus)}</button></div>`;
          })
          .join('') + `<button type="button" class="btn" data-hear="${i}" ${draft.marks[i].next ? off : 'disabled'}>${icon(icons.play)} Hear the change</button>`,
      )
      .join('');
    const step = (title: string, content: string) => `<fieldset class="editor-step"><legend>${title}</legend>${content}</fieldset>`;
    const message = draft.message ? `<div class="notice" role="status">${esc(draft.message)}</div>` : '';
    return `<section class="medley-card" data-medley="${esc(id)}">
      <details class="mashup-more fold" data-fold="${esc(id)}"${openFolds.has(id) ? ' open' : ''}>
        <summary><span class="mashup-info"><span class="song-title">${names.map(esc).join(' → ')}</span>
          <span class="status-line ${saved[id]?.audio ? 'ok' : ''}">${saved[id]?.audio ? 'Using your joined recording' : 'Plays one song after the other'}</span></span></summary>
        ${step('1. Files', `${files}${draft.busy ? message : ''}`)}
        ${first ? step('2. Mark the change', `<audio preload="metadata" data-key="${esc(first)}"></audio>
          <p class="muted small">Pause at the change, then tap Mark here.</p>
          ${marks}`) : ''}
        ${draft.busy ? '' : message}
        ${first ? `<button type="button" class="primary" data-save ${off}>${icon(icons.save)} Save</button>` : ''}
        ${saved[id]?.audio ? `<button type="button" class="btn mashup-remove" data-remove ${off}>${icon(icons.trash)} Remove recording</button>` : ''}
      </details>
    </section>`;
  }

  /** Recordings whose songs are no longer linked that way. Nothing plays them; only the trainer removes them. */
  const keptIds = (): string[] => {
    const active = new Set(chains.map(medleyId));
    return Object.keys(saved).filter((id) => saved[id]?.audio && !active.has(id));
  };
  const namesOf = (id: string): string[] => id.split('+').map((song) => titles.get(song) ?? 'Removed song');

  function keptHtml(): string {
    const ids = keptIds();
    if (!ids.length) return '';
    const rows = ids
      .map((id) => {
        const names = namesOf(id).join(' → ');
        const files = PART_ORDER.map((kind) => {
          const key = saved[id].audio?.[kind];
          return key ? `<a class="btn small-btn" href="${esc(audioUrl(key))}" download="${esc(`${namesOf(id).join(' + ')} - ${PART_LABEL[kind]}.mp3`)}">${icon(icons.download, 16)} <span>${PART_LABEL[kind]}</span></a>` : '';
        }).join('');
        return `<li class="kept-recording"><div class="song-title">${esc(names)}</div><div class="kept-actions">${files}<button type="button" class="btn small-btn danger" data-drop="${esc(id)}">${icon(icons.trash, 16)} <span>Remove</span></button></div></li>`;
      })
      .join('');
    return `<h3 class="kept-head">Kept from earlier Mashups</h3><p class="muted small">Not played now. Link the same songs in the same order to use one again.</p><ul class="kept-list">${rows}</ul>`;
  }

  function render(chain?: Song[]): void {
    if (!chain) {
      element.hidden = !chains.length && !problems.length && !keptIds().length;
      heading.innerHTML = `<h2>Mashups${chains.length ? ` (${chains.length})` : ''}</h2>`;
      body.innerHTML = problems.map((text) => `<div class="warning-line">${esc(text)}</div>`).join('') + chains.map(cardHtml).join('') + keptHtml();
      element.querySelectorAll<HTMLElement>('[data-medley]').forEach((card, i) => bind(card, chains[i]));
      element.querySelectorAll<HTMLButtonElement>('[data-drop]').forEach((button) => {
        button.addEventListener('click', () => {
          const id = button.dataset.drop!;
          if (!window.confirm(`Remove the joined recording for ${namesOf(id).join(' + ')}?`)) return;
          button.disabled = true;
          void saveMedley(id, null, password()).then(
            () => {
              delete saved[id];
              drafts.delete(id);
              render();
            },
            (caught: unknown) => {
              button.disabled = false;
              window.alert(errorMessage(caught, 'Could not remove it.'));
            },
          );
        });
      });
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
    const fold = card.querySelector('details');
    fold?.addEventListener('toggle', () => {
      if (!fold.open) {
        openFolds.delete(id);
        return;
      }
      openFolds.add(id);
      // one Mashup open at a time, and none left playing behind it
      element.querySelectorAll<HTMLDetailsElement>('details.mashup-more[open]').forEach((other) => {
        if (other === fold) return;
        other.open = false;
        other.querySelector('audio')?.pause();
      });
    });
    const player = audio();
    if (player) attachMiniPlayer(player, { wave: false });
    const key = player?.dataset.key;
    if (player && key && !missing.has(key) && !player.getAttribute('src')) {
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
            missing.add(key);
            draft.message = 'Could not load the recording. Reload to try again. If it still fails, replace or remove it.';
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

  function update(songs: readonly Song[], later: readonly Song[] = []): void {
    void loaded.then(() => {
      titles = new Map([...songs, ...later].map((song) => [song.id, song.title || 'Untitled']));
      const found = new Map<string, Song[]>();
      for (const song of songs) {
        const chain = chainFor(songs, song.id);
        if (chain) found.set(medleyId(chain), chain);
      }
      const signature = JSON.stringify([[...found.values()].map((chain) => chain.map((song) => [song.id, song.title])), [...titles]]);
      if (signature === shown) return;
      shown = signature;
      chains = [...found.values()];
      problems = linkProblems(songs);
      render();
    });
  }

  return { element, update, recordings: () => saved };
}
