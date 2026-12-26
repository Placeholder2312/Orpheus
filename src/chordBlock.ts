// One song's chords: shown as typed (moved to the playing key), edited in place.
import { saveChords } from './data';
import { errorMessage } from './errors';
import { chordSteps, isChordLine, transposeChords } from './guitar';
import { keyLabel, songKey } from './music';
import type { Accidentals, ChordSheet, Song } from './types';
import { esc, icon, icons } from './ui';

export function chordsHtml(text: string): string {
  const lines = text
    .split('\n')
    .map((line) => (isChordLine(line) ? `<b>${esc(line)}</b>` : esc(line)))
    .join('\n');
  return `<pre class="chords">${lines}</pre>`;
}

export interface ChordBlockOptions {
  song: Song;
  entry: ChordSheet | undefined;
  accidentals: Accidentals;
  /** Shown above the chords when several songs share the card. */
  title?: string;
}

/** Fills `el` and returns a function that moves the chords when Lower / Higher changes. */
export function mountChordBlock(el: HTMLElement, options: ChordBlockOptions): (shift: number) => void {
  const { song, accidentals, title } = options;
  const flats = accidentals === 'flat';
  let entry = options.entry;
  let shift = 0;
  let editing = false;

  const heading = title ? `<h2 class="chord-title">${esc(title)}</h2>` : '';

  function show(): void {
    editing = false;
    const text = entry ? transposeChords(entry.text, chordSteps(entry.tonic, song.tonic, shift), flats) : '';
    el.innerHTML = `${heading}${text ? chordsHtml(text) : '<p class="muted small">No chords yet.</p>'}
      <div class="lyrics-head"><button type="button" class="lyrics-edit-btn" data-chords="edit">${icon(icons.edit, 14)} <span>${text ? 'Edit chords' : 'Add chords'}</span></button></div>`;
    el.querySelector('[data-chords="edit"]')?.addEventListener('click', edit);
  }

  function edit(): void {
    editing = true;
    const key = songKey(song);
    // Edit in the set's key, whatever is being tried with Lower / Higher.
    const text = entry ? transposeChords(entry.text, chordSteps(entry.tonic, song.tonic, 0), flats) : '';
    const canCopy = !text && song.lyrics.trim() !== '';
    el.innerHTML = `${heading}<p class="label">Chords${key ? ` in ${esc(keyLabel(key, accidentals))}` : ''} · everyone with guitar mode sees them</p>
      <textarea class="lyrics-edit chords-edit" rows="14" wrap="off" spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="Chords">${esc(text)}</textarea>
      <div class="muted small">Put each chord line above its words.</div>
      ${canCopy ? '<button type="button" class="btn small-btn" data-chords="copy">Start from lyrics</button>' : ''}
      <div class="error" role="alert" hidden></div>
      <div class="lyrics-actions">
        <button type="button" class="primary" data-chords="save">${icon(icons.save, 18)} <span>Save</span></button>
        <button type="button" class="btn" data-chords="cancel">Cancel</button>
      </div>`;
    const area = el.querySelector('textarea') as HTMLTextAreaElement;
    const copy = el.querySelector<HTMLButtonElement>('[data-chords="copy"]');
    const save = el.querySelector('[data-chords="save"]') as HTMLButtonElement;
    const error = el.querySelector('.error') as HTMLElement;
    copy?.addEventListener('click', () => {
      area.value = song.lyrics;
      copy.remove();
      area.focus();
    });
    el.querySelector('[data-chords="cancel"]')?.addEventListener('click', show);
    save.addEventListener('click', () => {
      // Leading spaces place a chord over its word, so only empty lines and line ends are trimmed.
      const value = area.value.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/^\n+|\n+$/g, '');
      save.disabled = true;
      error.hidden = true;
      saveChords(song.id, value, song.tonic).then(
        () => {
          entry = value ? { text: value, tonic: song.tonic } : undefined;
          show();
        },
        (caught: unknown) => {
          error.hidden = false;
          error.textContent = errorMessage(caught, 'Could not save the chords.');
          save.disabled = false;
        },
      );
    });
    area.focus();
  }

  show();
  return (next: number) => {
    if (next === shift) return;
    shift = next;
    if (!editing) show();
  };
}
