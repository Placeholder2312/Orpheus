// One song's chord grid: a box per bar, split where the chord changes. Edited by tapping a beat.
import { chordsText, METERS, moveBars, parseChords, segmentsOf, withMeter, type Bar } from './chordModel';
import { saveChords } from './data';
import { errorMessage } from './errors';
import { chordSteps } from './guitar';
import { keyLabel, songKey } from './music';
import type { Accidentals, ChordSheet, Song } from './types';
import { esc, icon, icons } from './ui';

const ROOTS = { sharp: ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'], flat: ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] };
const TYPES = ['', 'm', '7', 'm7', 'maj7', 'sus2', 'sus4', 'add9', 'dim'];

export function chordGridHtml(bars: Bar[]): string {
  const beats = bars[0]?.length ?? 4;
  return `<div class="chord-grid meter-${beats}">${segmentsOf(bars)
    .map(
      (bar) =>
        // A name too long for its beats gives the bar a whole row.
        `<div class="bar${bar.some((s) => s.name.length > 2 * s.beats) ? ' wide' : ''}">${bar.map((s) => `<span class="seg${s.held ? ' held' : ''}" style="grid-column:span ${s.beats}">${esc(s.name)}</span>`).join('')}</div>`,
    )
    .join('')}</div>`;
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
  const barsAt = (by: number): Bar[] => (entry ? moveBars(parseChords(entry.text), chordSteps(entry.tonic, song.tonic, by), flats) : []);

  function show(): void {
    editing = false;
    const bars = barsAt(shift);
    el.innerHTML = `${heading}${bars.length ? chordGridHtml(bars) : '<p class="muted small">No chords yet.</p>'}
      <div class="lyrics-head"><button type="button" class="lyrics-edit-btn" data-chords="edit">${icon(icons.edit, 14)} <span>${bars.length ? 'Edit chords' : 'Add chords'}</span></button></div>`;
    el.querySelector('[data-chords="edit"]')?.addEventListener('click', edit);
  }

  function edit(): void {
    editing = true;
    const key = songKey(song);
    // Edit in the set's key, whatever is being tried with Lower / Higher.
    let bars = barsAt(0).map((bar) => [...bar]);
    let beats = bars[0]?.length ?? 4;
    const emptyBar = (): Bar => Array.from({ length: beats }, () => '');
    while (bars.length < 8) bars.push(emptyBar());
    let picked: { bar: number; beat: number } | null = null;
    let type = key?.mode === 'minor' ? 'm' : '';

    el.innerHTML = `${heading}<p class="label">Tap the beat where a chord starts${key ? ` · ${esc(keyLabel(key, accidentals))}` : ''}</p>
      <div class="meters" role="group" aria-label="Beats in a bar">${METERS.map((n) => `<button type="button" data-meter="${n}">${n} beats</button>`).join('')}</div>
      <div class="grid-slot"></div>
      <button type="button" class="btn small-btn" data-more>${icon(icons.plus, 14)} <span>4 bars</span></button>
      <div class="picker" hidden></div>
      <div class="error" role="alert" hidden></div>
      <div class="lyrics-actions">
        <button type="button" class="primary" data-chords="save">${icon(icons.save, 18)} <span>Save</span></button>
        <button type="button" class="btn" data-chords="cancel">Cancel</button>
      </div>`;
    const slot = el.querySelector('.grid-slot') as HTMLElement;
    const picker = el.querySelector('.picker') as HTMLElement;
    const save = el.querySelector('[data-chords="save"]') as HTMLButtonElement;
    const error = el.querySelector('.error') as HTMLElement;

    function draw(): void {
      el.querySelectorAll<HTMLButtonElement>('[data-meter]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.meter) === beats)));
      slot.innerHTML = `<div class="chord-grid meter-${beats}">${bars
        .map(
          (bar, b) =>
            `<div class="bar${bar.some((name) => name.length > 3) ? ' wide' : ''}">${bar.map((name, i) => `<button type="button" class="seg${picked?.bar === b && picked.beat === i ? ' picked' : ''}" data-at="${b}:${i}" aria-label="Bar ${b + 1} beat ${i + 1}${name ? `, ${esc(name)}` : ''}">${esc(name)}</button>`).join('')}</div>`,
        )
        .join('')}</div>`;
      picker.hidden = !picked;
      if (!picked) return;
      const chord = bars[picked.bar][picked.beat];
      picker.innerHTML = `<div class="picker-head"><strong>Bar ${picked.bar + 1}, beat ${picked.beat + 1}</strong><button type="button" class="btn small-btn" data-done>Done</button></div>
        <div class="picker-grid types">${TYPES.map((t) => `<button type="button" data-type="${t}" aria-pressed="${t === type}">${t || 'major'}</button>`).join('')}</div>
        <div class="picker-grid roots">${ROOTS[accidentals].map((r) => `<button type="button" data-root="${r}" aria-pressed="${chord === r + type}">${r}</button>`).join('')}</div>
        <button type="button" class="btn" data-clear>${icon(icons.close, 16)} <span>Clear beat</span></button>`;
    }

    el.querySelector('.meters')?.addEventListener('click', (event) => {
      const meter = (event.target as Element).closest<HTMLButtonElement>('[data-meter]');
      if (!meter) return;
      beats = Number(meter.dataset.meter);
      bars = withMeter(bars, beats);
      picked = null;
      draw();
    });
    el.querySelector('[data-more]')?.addEventListener('click', () => {
      for (let i = 0; i < 4; i++) bars.push(emptyBar());
      draw();
    });
    slot.addEventListener('click', (event) => {
      const at = (event.target as Element).closest<HTMLButtonElement>('[data-at]')?.dataset.at;
      if (!at) return;
      const [bar, beat] = at.split(':').map(Number);
      picked = { bar, beat };
      draw();
    });
    picker.addEventListener('click', (event) => {
      const button = (event.target as Element).closest('button');
      if (!button || !picked) return;
      const { bar, beat } = picked;
      if (button.dataset.type !== undefined) type = button.dataset.type;
      else if (button.dataset.root !== undefined) {
        bars[bar][beat] = button.dataset.root + type;
        // On to the next bar, where the next chord usually goes.
        if (bar + 1 === bars.length) bars.push(emptyBar());
        picked = { bar: bar + 1, beat: 0 };
      } else if (button.dataset.clear !== undefined) bars[bar][beat] = '';
      else picked = null; // Done
      draw();
    });

    el.querySelector('[data-chords="cancel"]')?.addEventListener('click', show);
    save.addEventListener('click', () => {
      const value = chordsText(bars);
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
    draw();
  }

  show();
  return (next: number) => {
    if (next === shift) return;
    shift = next;
    if (!editing) show();
  };
}
