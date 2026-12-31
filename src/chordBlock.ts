// One song's chords: strumming, finger diagrams and a bar grid split where the chord changes.
// Edited by tapping a beat.
import { capoHtml, clampCapo, phoneCapo, setPhoneCapo } from "./capo";
import {
  atCapo,
  chordsText,
  METERS,
  moveSheet,
  segmentsOf,
  songChords,
  STRUM_PRESETS,
  withMeter,
  type Bar,
  type Sheet,
} from "./chordModel";
import { diagramSvg, TYPES, voicings } from "./chordShapes";
import { pickedShape, pickShape } from "./shapePicks";
import { saveChords } from "./data";
import { errorMessage } from "./errors";
import { chordSteps, moveChord } from "./guitar";
import { currentSheet, heardSheet } from "./chordHeard";
import { songAudioSignature } from "./audioSignature";
import { keyLabel, songKey } from "./music";
import type { Accidentals, ChordSheet, Song } from "./types";
import { esc, icon, icons } from "./ui";

const ROOTS = {
  sharp: ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"],
  flat: ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"],
};
const TYPE_LABEL: Record<string, string> = {
  "": "major",
  m: "m",
  "7": "7",
  m7: "m7",
  maj7: "maj7",
  sus2: "sus2",
  sus4: "sus4",
  add9: "add9",
  dim: "dim",
};
const PARTS = [
  "Intro",
  "Verse",
  "Pre-chorus",
  "Chorus",
  "Bridge",
  "Solo",
  "Outro",
];
const COUNT = ["1", "&", "2", "&", "3", "&", "4", "&"];

/** Eight half-beats with an arrow on each stroke; `edit` makes every cell a button. */
export function strumHtml(strum: string, edit = false): string {
  const cells = [...strum.padEnd(8, ".")]
    .map((step, i) => {
      const inner =
        step === "D"
          ? icon(icons.strumDown, 18)
          : step === "U"
            ? icon(icons.strumUp, 18)
            : '<span class="rest"></span>';
      const tag = edit
        ? `button type="button" data-step="${i}" aria-label="${COUNT[i]}: ${step === "D" ? "down" : step === "U" ? "up" : "rest"}"`
        : "span";
      return `<${tag} class="strum-cell${step === "." ? " off" : ""}${i % 2 ? " half" : ""}">${inner}<small>${COUNT[i]}</small></${edit ? "button" : "span"}>`;
    })
    .join("");
  return `<div class="strum${edit ? " editing" : ""}" role="img" aria-label="Strumming pattern">${cells}</div>`;
}

// Extras stay hidden until this phone switches them on. One choice for every song; CSS does the hiding.
const EXTRAS = { diagrams: "Diagrams", strum: "Strumming" } as const;
type Extra = keyof typeof EXTRAS;

function extraOn(extra: Extra): boolean {
  try {
    return localStorage.getItem(`orpheus.show.${extra}`) === "1";
  } catch {
    return false;
  }
}

export function extrasHtml(): string {
  return `<div class="chord-extras" role="group" aria-label="Also show">${(
    Object.keys(EXTRAS) as Extra[]
  )
    .map((extra) => {
      const on = extraOn(extra);
      document.documentElement.toggleAttribute(`data-${extra}`, on);
      return `<button type="button" data-extra="${extra}" aria-pressed="${on}">${EXTRAS[extra]}</button>`;
    })
    .join("")}</div>`;
}

export function bindExtras(root: ParentNode): void {
  root
    .querySelectorAll<HTMLButtonElement>(".chord-extras [data-extra]")
    .forEach((button) =>
      button.addEventListener("click", () => {
        const extra = button.dataset.extra as Extra;
        const on = !document.documentElement.hasAttribute(`data-${extra}`);
        try {
          localStorage.setItem(`orpheus.show.${extra}`, on ? "1" : "0");
        } catch {
          // the choice just will not be remembered
        }
        document.documentElement.toggleAttribute(`data-${extra}`, on);
        document
          .querySelectorAll(`.chord-extras [data-extra="${extra}"]`)
          .forEach((b) => b.setAttribute("aria-pressed", String(on)));
      }),
    );
}

/** Bars in part order: a heading where a part is named, then its grid. `bar` draws one bar's insides. */
function partsHtml(
  bars: Bar[],
  heading: (bar: Bar, index: number) => string,
  bar: (index: number) => string,
): string {
  const meter = bars[0]?.beats.length ?? 4;
  let out = "";
  bars.forEach((item, i) => {
    if (item.label) out += `${i ? "</div>" : ""}${heading(item, i)}`;
    if (item.label || i === 0) out += `<div class="chord-grid meter-${meter}">`;
    out += `<div class="bar">${bar(i)}</div>`;
  });
  return bars.length ? `${out}</div>` : "";
}

/** `fold` puts the bar grid in a section that starts closed. `extras` (the Diagrams and Strumming buttons) sit above what they show, ahead of the grid. */
export function chordViewHtml(sheet: Sheet, songId: string, fold = false, extras = ''): string {
  const shapes = songChords(sheet)
    .map((name) => ({ name, svg: diagramSvg(name, pickedShape(songId, name)) }))
    .filter((d) => d.svg)
    .map(
      (d) =>
        `<button type="button" class="shape" data-shape="${esc(d.name)}" aria-expanded="false" title="Change the ${esc(d.name)} shape"><span class="shape-name">${esc(d.name)}</span>${d.svg}</button>`,
    )
    .join("");
  const segments = segmentsOf(sheet.bars);
  const grid = partsHtml(
    sheet.bars,
    (bar) => `<div class="part-name">${esc(bar.label)}</div>`,
    // A chord carried over from the bar before keeps its space but is not named again.
    (i) =>
      !sheet.bars[i].beats.some(Boolean)
        ? `<span class="seg" style="grid-column:span ${sheet.bars[i].beats.length}">-</span>` // no guitar here
        : segments[i]
            .map(
              (s) =>
                // --part and --chars let the name be set as large as its share of the bar allows
                `<span class="seg" style="grid-column:span ${s.beats};--part:${s.beats / sheet.bars[i].beats.length};--chars:${Math.max(2, s.name.length + 0.6 * (s.name.split("m").length - 1))}">${s.held ? "" : esc(s.name)}</span>`,
            )
            .join(""),
  );
  const full = fold && grid ? `<details class="full-grid"><summary>${icon(icons.down, 16)} <span>Bars</span></summary>${grid}</details>` : grid;
  // The few chords the song uses, readable at a glance; the same line heads the chord sheet.
  const essentials = fold && sheet.bars.length ? `<p class="sheet-essentials">${songChords(sheet).map(esc).join(" &nbsp; ")}</p>` : "";
  const strum = sheet.strum ? `<div class="strum-main">${strumHtml(sheet.strum)}</div>` : "";
  const diagrams = shapes ? `<div class="shapes">${shapes}<div class="shape-choices" hidden></div></div>` : "";
  const content = `${essentials}${strum}${diagrams}${full}`;
  return content && `${essentials}${extras}${strum}${diagrams}${full}`;
}

/** Tap a diagram to see other places to hold that chord; the one chosen stays for this song. */
export function bindShapes(root: ParentNode, songId: string): void {
  const panel = root.querySelector<HTMLElement>(".shape-choices");
  if (!panel) return;
  const buttons = root.querySelectorAll<HTMLButtonElement>("[data-shape]");
  let open = "";
  const close = (): void => {
    open = "";
    panel.hidden = true;
    buttons.forEach((b) => b.setAttribute("aria-expanded", "false"));
  };
  buttons.forEach((button) =>
    button.addEventListener("click", () => {
      const name = button.dataset.shape!;
      const again = open === name;
      close();
      if (again) return;
      open = name;
      button.setAttribute("aria-expanded", "true");
      const mine = String(pickedShape(songId, name));
      const choices = voicings(name);
      panel.innerHTML = `<p class="label">Pick your ${esc(name)}</p>${choices.map((shape, i) => `<button type="button" class="shape" data-voicing="${i}" aria-pressed="${String(shape) === mine}">${diagramSvg(name, shape)}</button>`).join("")}`;
      panel.hidden = false;
      panel.querySelectorAll<HTMLButtonElement>("[data-voicing]").forEach((choice) =>
        choice.addEventListener("click", () => {
          const shape = choices[Number(choice.dataset.voicing)];
          pickShape(songId, name, shape);
          button.querySelector("svg")!.outerHTML = diagramSvg(name, shape);
          close();
        }),
      );
    }),
  );
}

export interface ChordBlockOptions {
  song: Song;
  entry: ChordSheet | undefined;
  accidentals: Accidentals;
  /** Shown above the chords when several songs share the card. */
  title?: string;
  /** The chords now on screen, for the strip that follows the song. */
  onShow?: (sheet: Sheet | null) => void;
  /** Detects the song's chords; without it there is no Auto fill. */
  detect?: () => Promise<void>;
}

export interface ChordBlock {
  /** Moves the chords when Lower / Higher changes. */
  move(shift: number): void;
  /** Shows newly heard chords. */
  refresh(): void;
}

/** Fills `el` with the saved chords, or with those heard in the recording until some are saved. */
export function mountChordBlock(
  el: HTMLElement,
  options: ChordBlockOptions,
): ChordBlock {
  const { song, accidentals, title, onShow, detect } = options;
  const flats = accidentals === "flat";
  let entry = options.entry;
  let shift = 0;
  let editing = false;
  let detecting = false;
  let gridOpen = false;

  const heading = title ? `<h2 class="chord-title">${esc(title)}</h2>` : "";
  const recorded = song.audioTonic ?? song.tonic;
  const written = () => currentSheet(song, entry, flats);
  const keySteps = (typedIn: number | null, by: number): number =>
    chordSteps(typedIn, song.tonic, by);

  function show(): void {
    editing = false;
    const { sheet: saved, tonic, heard } = written();
    const capo = phoneCapo(song.id, saved.capo);
    const shown = atCapo(saved, capo, keySteps(tonic, shift), flats);
    const view = chordViewHtml(shown, song.id, true, extrasHtml());
    // Chords only heard so far are not saved yet: the button says what is left to do, and Auto fill has nothing to add.
    const action = !view ? "Add chords" : heard ? "Check and save" : "Edit chords";
    const fill = detect && !heard
      ? `<button type="button" class="lyrics-edit-btn" data-chords="auto"${detecting ? " disabled" : ""}>${icon(detecting ? icons.loader : icons.listen, 14)} <span>Auto fill</span></button>`
      : "";
    el.innerHTML = `${heading}${view ? capoHtml(capo) + view : '<p class="muted small">No chords yet.</p>'}
      <div class="lyrics-head">${fill}<button type="button" class="lyrics-edit-btn" data-chords="edit">${icon(icons.edit, 14)} <span>${action}</span></button></div>`;
    el.querySelector('[data-chords="edit"]')?.addEventListener("click", () =>
      edit(),
    );
    el.querySelector('[data-chords="auto"]')?.addEventListener(
      "click",
      () => void autoFill(),
    );
    bindExtras(el);
    bindShapes(el, song.id);
    const full = el.querySelector<HTMLDetailsElement>(".full-grid");
    if (full) {
      full.open = gridOpen;
      full.addEventListener("toggle", () => (gridOpen = full.open));
    }
    el.querySelectorAll<HTMLButtonElement>("[data-capo]").forEach((button) =>
      button.addEventListener("click", () => {
        const next = clampCapo(capo + Number(button.dataset.capo));
        setPhoneCapo(song.id, next === saved.capo ? null : next);
        show();
      }),
    );
    onShow?.(view ? shown : null);
  }

  /** Opens the editor with the song's chords, detecting them first if that has not been done. */
  async function autoFill(): Promise<void> {
    const signature = songAudioSignature(song);
    let found = heardSheet(song.id, flats, signature);
    if (!found && detect) {
      detecting = true;
      show();
      try {
        await detect();
      } finally {
        detecting = false;
      }
      // the guitarist may have moved on, or started typing, while it listened
      if (!el.isConnected || editing) return;
      found = heardSheet(song.id, flats, signature);
      show();
    }
    if (found) edit(found);
  }

  /** `filled` puts the chords heard in the song into the editor; nothing is kept until Save. */
  function edit(filled?: Sheet): void {
    editing = true;
    const key = songKey(song);
    // Edit the shapes for the written capo in the set's key, whatever is being tried while playing.
    const base = written();
    const sheet = moveSheet(base.sheet, keySteps(base.tonic, 0), flats);
    if (filled) {
      const bars = moveSheet(
        filled,
        keySteps(recorded, 0) - sheet.capo,
        flats,
      ).bars;
      sheet.bars = bars.map((bar, i) => ({
        ...bar,
        label: sheet.bars[i]?.label ?? "",
      }));
    }
    let beats = sheet.bars[0]?.beats.length ?? 4;
    const emptyBar = (): Bar => ({
      label: "",
      beats: Array.from({ length: beats }, () => ""),
    });
    while (sheet.bars.length < 4) sheet.bars.push(emptyBar());
    let picked: { bar: number; beat: number } | null = null;
    let naming: number | null = null;
    let allTypes = false;
    // What the picker shows: the picked beat's own chord.
    const choice = { root: "", type: "" };
    const chosen = (name: string): void => {
      const [, root = "", type = ""] = /^([A-G][#b]?)(.*)$/.exec(name) ?? [];
      choice.root = root;
      choice.type = (TYPES as readonly string[]).includes(type) ? type : "";
    };

    el.innerHTML = `${heading}<p class="label">${filled ? "Check the chords, then Save." : "Tap a box to add a chord."}</p>
      <div class="capo-slot"></div>
      <div class="place"></div>
      <div class="grid-tools">
        <button type="button" class="btn small-btn" data-more>${icon(icons.plus, 14)} <span>4 bars</span></button>
        <button type="button" class="btn small-btn" data-wipe>${icon(icons.trash, 14)} <span>Clear all</span></button>
      </div>
      <details class="list-add options"><summary>${icon(icons.plus, 14)} <span>More options</span></summary>
        <div class="meters" role="group" aria-label="Beats in a bar">${METERS.map((n) => `<button type="button" data-meter="${n}">${n} beats</button>`).join("")}</div>
        <div class="main-strum"></div>
      </details>
      <div class="picker" hidden></div>
      <div class="error" role="alert" hidden></div>
      <div class="lyrics-actions">
        <button type="button" class="primary" data-chords="save">${icon(icons.save, 18)} <span>Save</span></button>
        <button type="button" class="btn" data-chords="cancel">Cancel</button>
      </div>`;
    const mainSlot = el.querySelector(".main-strum") as HTMLElement;
    const place = el.querySelector(".place") as HTMLElement;
    const picker = el.querySelector(".picker") as HTMLElement;
    const save = el.querySelector('[data-chords="save"]') as HTMLButtonElement;
    const error = el.querySelector(".error") as HTMLElement;

    const toggle = (
      data: string,
      value: string,
      label: string,
      on: boolean,
    ): string =>
      `<button type="button" data-${data}="${value}" aria-pressed="${on}">${label}</button>`;
    const chordButtons = (): string =>
      `<div class="picker-grid roots">${ROOTS[accidentals].map((r) => toggle("root", r, r, choice.root === r)).join("")}</div>
       <div class="picker-grid types">${TYPES.filter(
         (t) => allTypes || ["", "m", "7", choice.type].includes(t),
       )
         .map((t) => toggle("type", t, TYPE_LABEL[t], choice.type === t))
         .join(
           "",
         )}${allTypes ? "" : '<button type="button" data-alltypes>more…</button>'}</div>`;

    const capoSlot = el.querySelector(".capo-slot") as HTMLElement;

    function draw(): void {
      capoSlot.innerHTML = capoHtml(sheet.capo);
      mainSlot.innerHTML = `<p class="label">Main strumming</p>
        <div class="picker-row">${STRUM_PRESETS.map((p) => toggle("main", p.steps, p.name, sheet.strum === p.steps)).join("")}${toggle("main", "", "None", !sheet.strum)}</div>
        ${sheet.strum ? strumHtml(sheet.strum, true) : ""}`;
      el.querySelectorAll<HTMLButtonElement>("[data-meter]").forEach((b) =>
        b.setAttribute(
          "aria-pressed",
          String(Number(b.dataset.meter) === beats),
        ),
      );
      place.innerHTML = partsHtml(
        sheet.bars,
        (bar, i) =>
          `<button type="button" class="part-btn" data-part-edit="${i}">${esc(bar.label)}</button>`,
        (b) =>
          sheet.bars[b].beats
            .map(
              (name, i) =>
                `<button type="button" class="seg${name ? "" : " empty"}${picked?.bar === b && picked.beat === i ? " picked" : ""}" data-at="${b}:${i}" aria-label="Bar ${b + 1} beat ${i + 1}${name ? `, ${esc(name)}` : ""}">${esc(name)}</button>`,
            )
            .join(""),
      );
      picker.hidden = !picked && naming === null;
      if (naming !== null) {
        picker.innerHTML = `<div class="picker-head"><strong>Part starting at bar ${naming + 1}</strong><button type="button" class="btn small-btn" data-done>Cancel</button></div>
          <div class="picker-row">${PARTS.map((n) => `<button type="button" data-part="${n}">${n}</button>`).join("")}${sheet.bars[naming].label ? '<button type="button" data-part="">Remove name</button>' : ""}</div>`;
        return;
      }
      if (!picked) return;
      picker.innerHTML = `<div class="picker-head"><strong>Bar ${picked.bar + 1}, beat ${picked.beat + 1}</strong><button type="button" class="btn small-btn" data-done>Done</button></div>
        ${chordButtons()}
        <div class="picker-row picker-actions"><button type="button" data-clear>${icon(icons.close, 14)} Clear beat</button><button type="button" data-name>${icon(icons.plus, 14)} Name part</button></div>`;
    }

    /** Writes the picker's chord on the picked beat, which stays picked so root and type go in either order. */
    const put = (): void => {
      if (!picked || !choice.root) return;
      sheet.bars[picked.bar].beats[picked.beat] = choice.root + choice.type;
      if (picked.bar + 1 === sheet.bars.length) sheet.bars.push(emptyBar());
    };

    el.onclick = (event) => {
      const target = (event.target as Element).closest("button");
      if (!target || !editing) return;
      const d = target.dataset;
      if (d.capo !== undefined) {
        sheet.capo = clampCapo(sheet.capo + Number(d.capo));
      } else if (d.alltypes !== undefined) allTypes = true;
      else if (d.main !== undefined) sheet.strum = d.main;
      else if (d.step !== undefined) {
        const steps = [...sheet.strum];
        const i = Number(d.step);
        steps[i] = steps[i] === "." ? "D" : steps[i] === "D" ? "U" : ".";
        sheet.strum = steps.every((x) => x === ".") ? "" : steps.join("");
      } else if (d.meter !== undefined) {
        beats = Number(d.meter);
        sheet.bars = withMeter(sheet.bars, beats);
        picked = null;
      } else if (d.wipe !== undefined) {
        const written = sheet.bars.some((b) => b.label || b.beats.some(Boolean));
        if (written && !confirm("Clear every chord and start from scratch?")) return;
        // the bars stay, so they still line up with the song; nothing is kept until Save
        sheet.bars = sheet.bars.map(emptyBar);
        picked = null;
        naming = null;
      } else if (d.more !== undefined)
        for (let i = 0; i < 4; i++) sheet.bars.push(emptyBar());
      else if (d.at !== undefined) {
        const [bar, beat] = d.at.split(":").map(Number);
        picked = { bar, beat };
        naming = null;
        chosen(sheet.bars[bar].beats[beat]);
      } else if (d.partEdit !== undefined) {
        naming = Number(d.partEdit);
        picked = null;
      } else if (d.name !== undefined) {
        naming = picked?.bar ?? null;
        picked = null;
      } else if (d.part !== undefined && naming !== null) {
        sheet.bars[naming].label = d.part;
        naming = null;
      } else if (d.type !== undefined) {
        choice.type = d.type;
        put();
      } else if (d.root !== undefined) {
        choice.root = d.root;
        put();
      } else if (d.clear !== undefined && picked) {
        sheet.bars[picked.bar].beats[picked.beat] = "";
        chosen("");
      } else if (d.done !== undefined) {
        picked = null;
        naming = null;
      } else return;
      draw();
    };

    el.querySelector('[data-chords="cancel"]')?.addEventListener("click", show);
    save.addEventListener("click", () => {
      const value = chordsText(sheet);
      save.disabled = true;
      error.hidden = true;
      saveChords(song.id, value, song.tonic).then(
        () => {
          entry = value ? { text: value, tonic: song.tonic } : undefined;
          setPhoneCapo(song.id, null);
          show();
        },
        (caught: unknown) => {
          error.hidden = false;
          error.textContent = errorMessage(
            caught,
            "Could not save the chords.",
          );
          save.disabled = false;
        },
      );
    });
    draw();
  }

  show();
  return {
    move(next) {
      if (next === shift) return;
      shift = next;
      if (!editing) show();
    },
    refresh() {
      if (!editing && el.isConnected) show();
    },
  };
}
