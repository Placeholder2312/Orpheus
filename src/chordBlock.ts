// One song's chords: drawn as blocks over the words or as a bar grid, placed by tapping words.
import { barsOf, chordsText, hasChords, LENGTHS, moveLines, parseChords, songChords, STRUM_PRESETS, type Chord, type Line, type Word } from './chordModel';
import { diagramSvg, TYPES } from './chordShapes';
import { saveChords } from './data';
import { errorMessage } from './errors';
import { chordSteps } from './guitar';
import { keyLabel, songKey } from './music';
import type { Accidentals, ChordSheet, Song } from './types';
import { esc, icon, icons } from './ui';

const VIEW_KEY = 'orpheus.chordview';
const ROOTS = { sharp: ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'], flat: ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] };
const TYPE_LABEL: Record<string, string> = { '': 'major', m: 'm', '7': '7', m7: 'm7', maj7: 'maj7', sus2: 'sus2', sus4: 'sus4', add9: 'add9', dim: 'dim' };

function storedView(): 'words' | 'bars' {
  try {
    return localStorage.getItem(VIEW_KEY) === 'bars' ? 'bars' : 'words';
  } catch {
    return 'words';
  }
}

/** The Words / Bars switch. One choice for every song, so it lives on the page element and CSS does the rest. */
export function viewSwitchHtml(): string {
  document.documentElement.dataset.chords = storedView();
  return `<div class="chord-switch" role="group" aria-label="Chord view">${(['words', 'bars'] as const)
    .map((view) => `<button type="button" data-view="${view}" aria-pressed="${view === storedView()}">${view === 'words' ? 'Words' : 'Bars'}</button>`)
    .join('')}</div>`;
}

export function bindViewSwitch(root: ParentNode): void {
  root.querySelectorAll<HTMLButtonElement>('.chord-switch [data-view]').forEach((button) =>
    button.addEventListener('click', () => {
      const view = button.dataset.view as string;
      try {
        localStorage.setItem(VIEW_KEY, view);
      } catch {
        // the choice just will not be remembered
      }
      document.documentElement.dataset.chords = view;
      document.querySelectorAll<HTMLButtonElement>('.chord-switch [data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    }),
  );
}

const barsLabel = (bars: number): string => (bars === 0.5 ? '½' : String(bars));

/** Each chord keeps one colour through the song. */
function colours(lines: Line[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const line of lines) for (const word of line) for (const chord of word.chords) if (!map.has(chord.name)) map.set(chord.name, map.size % 6);
  return map;
}

function chip(chord: Chord, colour: Map<string, number>): string {
  return `<span class="chip hue-${colour.get(chord.name) ?? 0}">${esc(chord.name)}${chord.bars === 1 ? '' : `<small>${barsLabel(chord.bars)}</small>`}</span>`;
}

const GLYPH: Record<string, string> = { D: '↓', U: '↑', '.': '·' };
const NAME: Record<string, string> = { D: 'down', U: 'up', '.': 'rest' };

function strumChip(strum: string): string {
  const label = [...strum].map((s) => NAME[s]).join(', ');
  return `<span class="chip strum-chip" role="img" aria-label="Strum: ${label}">${[...strum].map((s) => GLYPH[s]).join('')}</span>`;
}

const PARTS = ['Intro', 'Verse', 'Pre-chorus', 'Chorus', 'Bridge', 'Solo', 'Outro'];

const COUNT = ['1', '&', '2', '&', '3', '&', '4', '&'];

/** Eight half-beats with an arrow on each stroke; `edit` makes every cell a button. */
export function strumHtml(strum: string, edit = false): string {
  const cells = [...strum.padEnd(8, '.')]
    .map((step, i) => {
      const inner = step === 'D' ? icon(icons.strumDown, 18) : step === 'U' ? icon(icons.strumUp, 18) : '<span class="rest"></span>';
      const tag = edit ? `button type="button" data-step="${i}" aria-label="${COUNT[i]}: ${step === 'D' ? 'down' : step === 'U' ? 'up' : 'rest'}"` : 'span';
      return `<${tag} class="strum-cell${step === '.' ? ' off' : ''}${i % 2 ? ' half' : ''}">${inner}<small>${COUNT[i]}</small></${edit ? 'button' : 'span'}>`;
    })
    .join('');
  return `<div class="strum${edit ? ' editing' : ''}" role="img" aria-label="Strumming pattern">${cells}</div>`;
}

/** Finger diagrams, then both views of the chords. */
/** The main pattern is the first one on a word; later ones show where the strumming changes. */
function mainStrum(lines: Line[]): string {
  for (const line of lines) for (const word of line) if (word.strum) return word.strum;
  return '';
}

export function chordViewHtml(lines: Line[]): string {
  const main = mainStrum(lines);
  let current = '';
  let seen = 0;
  const colour = colours(lines);
  const listed = songChords(lines);
  const shapes = (listed.length ? listed : [...colour.keys()])
    .map((name) => ({ name, svg: diagramSvg(name) }))
    .filter((d) => d.svg)
    .map((d) => `<figure class="shape hue-${colour.get(d.name)}"><figcaption>${esc(d.name)}</figcaption>${d.svg}</figure>`)
    .join('');
  const words = lines
    .map((line) =>
      line[0]?.list
        ? ''
        : line[0]?.label
        ? `<div class="part-name">${esc(line[0].label)}</div>`
        : line.length
        ? `<div class="words-line">${line.map((word) => `<span class="word"><span class="chips">${word.strum && word.strum !== current ? ((current = word.strum), current === main && !seen++ ? '' : strumChip(word.strum)) : ''}${word.chords.map((c) => chip(c, colour)).join('')}</span><span>${esc(word.text) || '&nbsp;'}</span></span>`).join('')}</div>`
        : '<div class="verse-gap"></div>',
    )
    .join('');
  const bars = barsOf(lines)
    .map(
      (verse) =>
        `${verse.label ? `<div class="part-name">${esc(verse.label)}</div>` : ''}<div class="bar-grid">${verse.bars
          .map(
            (bar) =>
              `<div class="bar">${bar.map((slot) => `<span class="slot hue-${colour.get(slot.name) ?? 0}${slot.held ? ' held' : ''}" style="flex-grow:${slot.size};flex-basis:0">${esc(slot.name)}</span>`).join('')}${bar.reduce((sum, s) => sum + s.size, 0) < 1 ? `<span style="flex-grow:${1 - bar.reduce((sum, s) => sum + s.size, 0)};flex-basis:0"></span>` : ''}</div>`,
          )
          .join('')}</div>`,
    )
    .join('');
  return `${main ? `<div class="strum-main"><span class="label">Strumming</span>${strumHtml(main)}</div>` : ''}${shapes ? `${listed.length ? '<span class="label">Chords in song</span>' : ''}<div class="shapes">${shapes}</div>` : ''}<div class="view-words">${words}</div><div class="view-bars">${bars}</div>`;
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
  const linesAt = (by: number): Line[] => (entry ? moveLines(parseChords(entry.text), chordSteps(entry.tonic, song.tonic, by), flats) : []);

  function show(): void {
    editing = false;
    const lines = linesAt(shift);
    const any = hasChords(lines);
    el.innerHTML = `${heading}${any ? chordViewHtml(lines) : '<p class="muted small">No chords yet.</p>'}
      <div class="lyrics-head"><button type="button" class="lyrics-edit-btn" data-chords="edit">${icon(icons.edit, 14)} <span>${any ? 'Edit chords' : 'Add chords'}</span></button></div>`;
    el.querySelector('[data-chords="edit"]')?.addEventListener('click', edit);
  }

  function edit(): void {
    editing = true;
    const key = songKey(song);
    // Edit in the set's key, whatever is being tried with Lower / Higher.
    let lines = linesAt(0);
    if (!lines.length) lines = parseChords(song.lyrics);
    const extra = (): Line => [{ text: '', chords: [] }];
    let picked: Word | null = null;
    let naming: number | null = null;
    const choice = { root: key ? ROOTS[accidentals][key.tonic] : 'C', type: key?.mode === 'minor' ? 'm' : '', bars: 1 };

    el.innerHTML = `${heading}<p class="label">Tap a word, then a chord${key ? ` · ${esc(keyLabel(key, accidentals))}` : ''}</p>
      <div class="song-chords"></div>
      <div class="main-strum"></div>
      <div class="place"></div>
      <div class="picker" hidden></div>
      <div class="error" role="alert" hidden></div>
      <div class="lyrics-actions">
        <button type="button" class="primary" data-chords="save">${icon(icons.save, 18)} <span>Save</span></button>
        <button type="button" class="btn" data-chords="cancel">Cancel</button>
      </div>`;
    const place = el.querySelector('.place') as HTMLElement;
    const picker = el.querySelector('.picker') as HTMLElement;
    const save = el.querySelector('[data-chords="save"]') as HTMLButtonElement;
    const error = el.querySelector('.error') as HTMLElement;

    function drawWords(): void {
      const colour = colours(lines);
      const button = (word: Word, l: number, w: number): string =>
        `<button type="button" class="word${word === picked ? ' picked' : ''}" data-at="${l}:${w}"><span class="chips">${word.chords.map((c) => chip(c, colour)).join('')}</span><span>${esc(word.text) || '♪'}</span></button>`;
      place.innerHTML = `<button type="button" class="btn small-btn" data-extra="start">${icon(icons.plus, 14)} <span>Intro</span></button>
        ${lines.map((line, l) => (line[0]?.list ? '' : line[0]?.label ? `<button type="button" class="part-btn" data-part-edit="${l}">${esc(line[0].label)}</button>` : line.length ? `${l === 0 || !lines[l - 1].length || lines[l - 1][0]?.list ? `<button type="button" class="part-add" data-part-add="${l}">${icon(icons.plus, 14)} <span>Name this part</span></button>` : ''}<div class="words-line">${line.map((word, w) => button(word, l, w)).join('')}${line[line.length - 1].text ? `<button type="button" class="word more" data-after="${l}" aria-label="Add a chord after this line">${icon(icons.plus, 14)}</button>` : ''}</div>` : '<div class="verse-gap"></div>')).join('')}
        <button type="button" class="btn small-btn" data-extra="end">${icon(icons.plus, 14)} <span>Instrumental</span></button>`;
    }

    function drawPicker(): void {
      picker.hidden = !picked && naming === null;
      if (naming !== null) {
        picker.innerHTML = `<div class="picker-head"><strong>Which part is this?</strong><button type="button" class="btn small-btn" data-done>Cancel</button></div>
          <div class="picker-row">${PARTS.map((n) => `<button type="button" data-part="${n}">${n}</button>`).join('')}${lines[naming]?.[0]?.label ? '<button type="button" data-part="">Remove name</button>' : ''}</div>`;
        return;
      }
      if (!picked) return;
      const used = [...colours(lines).keys()];
      const toggle = (kind: 'root' | 'type' | 'bars', value: string, label: string): string =>
        `<button type="button" data-${kind}="${value}" aria-pressed="${String(choice[kind]) === value}">${label}</button>`;
      const name = choice.root + choice.type;
      picker.innerHTML = `<div class="picker-head"><strong>${esc(picked.text) || 'Instrumental'}</strong><button type="button" class="btn small-btn" data-done>Done</button></div>
        ${picked.chords.length ? `<div class="picker-row">${picked.chords.map((c, i) => `<button type="button" class="on-word" data-remove="${i}" aria-label="Remove ${esc(c.name)}">${esc(c.name)} · ${barsLabel(c.bars)} ${icon(icons.close, 14)}</button>`).join('')}</div>` : ''}
        ${used.length ? `<div class="picker-row">${used.map((u) => `<button type="button" data-use="${esc(u)}">${esc(u)}</button>`).join('')}</div>` : ''}
        <div class="picker-grid roots">${ROOTS[accidentals].map((r) => toggle('root', r, r)).join('')}</div>
        <div class="picker-grid types">${TYPES.map((t) => toggle('type', t, TYPE_LABEL[t])).join('')}</div>
        <div class="picker-grid lengths">${LENGTHS.map((n) => toggle('bars', String(n), `${barsLabel(n)} bar${n > 1 ? 's' : ''}`)).join('')}</div>
        <button type="button" class="primary" data-add>${icon(icons.plus, 18)} <span>Add ${esc(name)}</span></button>`;
    }

    let listOpen = false;
    const listSlot = el.querySelector('.song-chords') as HTMLElement;
    const drawList = (): void => {
      const names = songChords(lines);
      const toggle = (kind: 'root' | 'type', value: string, label: string): string =>
        `<button type="button" data-s${kind}="${value}" aria-pressed="${choice[kind] === value}">${label}</button>`;
      listSlot.innerHTML = `<p class="label">Chords in song</p>
        ${names.length ? `<div class="picker-row">${names.map((n, i) => `<button type="button" class="on-word" data-sdel="${i}" aria-label="Remove ${esc(n)}">${esc(n)} ${icon(icons.close, 14)}</button>`).join('')}</div>` : ''}
        <details class="list-add"${listOpen ? ' open' : ''}><summary>${icon(icons.plus, 14)} <span>Add a chord</span></summary>
        <div class="picker-grid roots">${ROOTS[accidentals].map((r) => toggle('root', r, r)).join('')}</div>
        <div class="picker-grid types">${TYPES.map((t) => toggle('type', t, TYPE_LABEL[t])).join('')}</div>
        <button type="button" class="primary" data-sadd>${icon(icons.plus, 18)} <span>Add ${esc(choice.root + choice.type)}</span></button></details>`;
      listSlot.querySelector('details')?.addEventListener('toggle', (event) => {
        listOpen = (event.target as HTMLDetailsElement).open;
      });
    };
    listSlot.addEventListener('click', (event) => {
      const target = (event.target as Element).closest('button');
      if (!target) return;
      const d = target.dataset;
      const names = songChords(lines);
      if (d.sroot !== undefined || d.stype !== undefined || d.sadd !== undefined) listOpen = true;
      if (d.sroot !== undefined) choice.root = d.sroot;
      else if (d.stype !== undefined) choice.type = d.stype;
      else if (d.sadd !== undefined) {
        listOpen = true;
        const name = choice.root + choice.type;
        if (!names.includes(name)) names.push(name);
      } else if (d.sdel !== undefined) names.splice(Number(d.sdel), 1);
      else return;
      for (let i = lines.length - 1; i >= 0; i--) if (lines[i][0]?.list) lines.splice(i, 1);
      if (names.length) lines.unshift([{ text: '', chords: names.map((name) => ({ name, bars: 1 })), list: true }]);
      naming = null;
      picked = null;
      draw();
    });

    const mainSlot = el.querySelector('.main-strum') as HTMLElement;
    const drawMain = (): void => {
      const now = mainStrum(lines);
      mainSlot.innerHTML = `<p class="label">Main strumming</p>
        <div class="picker-row">${STRUM_PRESETS.map((p) => `<button type="button" data-main="${p.steps}" aria-pressed="${now === p.steps}">${p.name}</button>`).join('')}<button type="button" data-main="" aria-pressed="${!now}">None</button></div>
        ${now ? strumHtml(now, true) : ''}`;
    };
    mainSlot.addEventListener('click', (event) => {
      const target = (event.target as Element).closest('button');
      if (!target) return;
      const holder = lines.flat().find((word) => word.strum);
      let next = holder?.strum ?? '';
      if (target.dataset.main !== undefined) next = target.dataset.main;
      else if (target.dataset.step !== undefined) {
        const steps = [...(next || '........')];
        const i = Number(target.dataset.step);
        steps[i] = steps[i] === '.' ? 'D' : steps[i] === 'D' ? 'U' : '.';
        next = steps.every((x) => x === '.') ? '' : steps.join('');
      }
      if (holder) delete holder.strum;
      const first = lines.flat().find((word) => word.text || word.chords.length || word.label);
      if (next && first) first.strum = next;
      draw();
    });

    const draw = (): void => {
      drawMain();
      drawList();
      drawWords();
      drawPicker();
    };

    place.addEventListener('click', (event) => {
      const target = (event.target as Element).closest('button');
      if (!target) return;
      const { at, after, extra: end, partAdd, partEdit } = target.dataset;
      if (partAdd !== undefined || partEdit !== undefined) {
        naming = Number(partAdd ?? partEdit);
        picked = null;
      } else if (at) {
        naming = null;
        const [l, w] = at.split(':').map(Number);
        picked = lines[l][w];
      } else if (after) {
        picked = { text: '', chords: [] };
        lines[Number(after)].push(picked);
      } else if (end) {
        const line = extra();
        picked = line[0];
        if (end === 'start') lines.unshift(line, []);
        else lines.push([], line);
      }
      draw();
    });

    picker.addEventListener('click', (event) => {
      const target = (event.target as Element).closest('button');
      if (!target) return;
      const data = target.dataset;
      if (naming !== null) {
        if (data.part !== undefined) {
          const label = lines[naming]?.[0]?.label;
          if (!data.part) lines.splice(naming, 1);
          else if (label) lines[naming][0].label = data.part;
          else lines.splice(naming, 0, [{ text: '', chords: [], label: data.part }]);
        }
        naming = null;
        draw();
        return;
      }
      if (!picked) return;
      if (data.root !== undefined) choice.root = data.root;
      else if (data.type !== undefined) choice.type = data.type;
      else if (data.bars !== undefined) choice.bars = Number(data.bars);
      else if (data.spreset !== undefined) {
        if (data.spreset) picked.strum = data.spreset;
        else delete picked.strum;
      } else if (data.step !== undefined) {
        const steps = [...(picked.strum ?? '........')];
        const i = Number(data.step);
        steps[i] = steps[i] === '.' ? 'D' : steps[i] === 'D' ? 'U' : '.';
        if (steps.every((x) => x === '.')) delete picked.strum;
        else picked.strum = steps.join('');
      } else if (data.remove !== undefined) picked.chords.splice(Number(data.remove), 1);
      else if (data.use !== undefined) picked.chords.push({ name: data.use, bars: choice.bars });
      else if (data.add !== undefined) picked.chords.push({ name: choice.root + choice.type, bars: choice.bars });
      else picked = null; // Done
      draw();
    });

    el.querySelector('[data-chords="cancel"]')?.addEventListener('click', show);
    save.addEventListener('click', () => {
      // Instrumental spots left without a chord are dropped.
      const kept = lines
        .filter((line) => !line.length || line.some((word) => word.text || word.chords.length || word.label))
        .map((line) => line.filter((word) => word.text || word.chords.length || word.label));
      const value = hasChords(kept) ? chordsText(kept) : '';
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
