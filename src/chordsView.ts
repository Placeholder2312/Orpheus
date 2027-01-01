// Guitar mode's chord sheet: every song's chords in set order on one page.
import { phoneCapo } from "./capo";
import {
  bindExtras,
  bindShapes,
  chordViewHtml,
  extrasHtml,
} from "./chordBlock";
import { currentSheet } from "./chordHeard";
import { atCapo } from "./chordModel";
import { loadSetFast } from "./data";
import { chordSteps } from "./guitar";
import { getStoredShift, keyLabel, songKey } from "./music";
import type { OrpheusSet, Song } from "./types";
import { esc, icon, icons, topBar } from "./ui";
import { WakeLockHolder } from "./wakeLock";

export function mountChords(root: HTMLElement): () => void {
  let alive = true;
  const awake = new WakeLockHolder();
  root.innerHTML = `${topBar("set")}<main class="page"><div class="card row muted">${icon(icons.loader)} Loading chords…</div></main>`;

  function songHtml(set: OrpheusSet, song: Song): string {
    const flats = set.accidentals === "flat";
    const shift = getStoredShift(song.id);
    const key = songKey(song);
    const playing = key
      ? keyLabel(
          { ...key, tonic: (((key.tonic + shift) % 12) + 12) % 12 },
          set.accidentals,
        )
      : "";
    // A written sheet wins; otherwise the chords the app heard, in the key of the recording.
    const { sheet: written, tonic } = currentSheet(song, set.chords?.[song.id], flats);
    const href = `/song/${encodeURIComponent(song.id)}`;
    const capo = phoneCapo(song.id, written.capo);
    const view = written.bars.length
      ? chordViewHtml(atCapo(written, capo, chordSteps(tonic, song.tonic, shift), flats), song.id, true)
      : "";
    return `<section class="card sheet-song" id="c-${esc(song.id)}">
      <a class="sheet-head" href="${href}" data-nav><span class="chord-title">${esc(song.title || "Untitled")}</span><span class="sheet-key">${esc(playing)}${view && capo ? ` · Capo ${capo}` : ""}</span></a>
      ${view || `<a class="muted small" href="${href}" data-nav>Add chords</a>`}
    </section>`;
  }

  void loadSetFast().then(({ set }) => {
    if (!alive) return;
    const extras = [...(set.later ?? []), ...(set.community ?? [])];
    const all = [...set.songs, ...extras];
    const jumps = all
      .map(
        (song) =>
          `<button type="button" data-jump="c-${esc(song.id)}">${esc(song.title || "Untitled")}</button>`,
      )
      .join("");
    const main = set.songs
      .map(
        (song, i) =>
          songHtml(set, song) +
          (song.breakAfter && i < set.songs.length - 1
            ? `<div class="sheet-break">${esc(song.breakLabel || "Break")}</div>`
            : ""),
      )
      .join("");
    root.innerHTML = `${topBar("set")}<main class="page">
      <h1>Chord sheet</h1>${extrasHtml()}
      ${all.length ? `<nav class="sheet-jumps" aria-label="Jump to a song">${jumps}</nav>` : '<p class="muted">No songs yet.</p>'}
      ${main}
      ${extras.length ? `<div class="sheet-break">Extra songs</div>${extras.map((song) => songHtml(set, song)).join("")}` : ""}
    </main>`;
    bindExtras(root);
    root
      .querySelectorAll<HTMLElement>(".sheet-song")
      .forEach((section) => bindShapes(section, section.id.slice(2)));
    root
      .querySelectorAll<HTMLButtonElement>("[data-jump]")
      .forEach((button) =>
        button.addEventListener("click", () =>
          document
            .getElementById(button.dataset.jump ?? "")
            ?.scrollIntoView({ block: "start" }),
        ),
      );
    awake.set(true);
  });

  return () => {
    alive = false;
    awake.dispose();
  };
}
