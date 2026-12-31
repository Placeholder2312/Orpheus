// Guitar mode: the song as a row of beat boxes grouped in bars. The box being played is white and
// stays on the left and names the chord sounding ("-" when there is none); other boxes name a chord
// only where it starts.
import { barStart, type Grid } from "./beats";
import type { Sheet } from "./chordModel";
import { esc } from "./ui";

export interface Strip {
  show(sheet: Sheet | null, grid: Grid | null): void;
  tick(time: number): void;
  remove(): void;
}

/** Long chord names get smaller type so they stay inside their box. */
const size = (name: string): string => (name.length > 5 ? "xs" : name.length > 3 ? "s" : "");

function barsHtml(bars: string[][]): string {
  let playing = "";
  let n = 0;
  return bars
    .map((beats, i) => {
      const silent = !beats.some(Boolean);
      if (silent) playing = "";
      const cells = beats.map((chord, j) => {
        const name = silent ? (j === 0 ? "-" : "") : chord !== playing ? chord : "";
        if (chord) playing = chord;
        const what = silent ? ", no guitar" : name ? `, ${esc(name)}` : "";
        return `<button type="button" class="strip-cell" data-size="${size(name)}" data-beat="${n++}" data-chord="${esc(playing || "-")}" aria-label="Bar ${i + 1} beat ${j + 1}${what}">${esc(name)}</button>`;
      });
      return `<div class="strip-bar">${cells.join("")}</div>`;
    })
    .join("");
}

export function mountStrip(
  place: (strip: HTMLElement) => void,
  seek?: (time: number) => void,
): Strip {
  const strip = document.createElement("div");
  strip.className = "chord-strip";
  strip.hidden = true;
  strip.innerHTML =
    '<div class="strip-head"></div><div class="strip-track"></div>';
  const head = strip.firstElementChild as HTMLElement;
  const track = strip.lastElementChild as HTMLElement;
  place(strip);
  let cells: HTMLElement[] = [];
  let times: number[] = [];
  let signature = "";
  let current = -1;
  let last = 0;
  let shownX = NaN;
  let shownChord = "\0";
  let shownSheet: Sheet | null = null;
  let shownGrid: Grid | null = null;

  /** The beat being played; -1 before the first. */
  const beatAt = (time: number): number => {
    let lo = -1;
    let hi = cells.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (times[mid] <= time) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  /** The track slides continuously under a fixed box that names the chord sounding now. */
  function tick(time: number): void {
    last = time;
    const beat = beatAt(time);
    current = beat;
    const at = Math.max(0, beat);
    const from = times[at] ?? 0;
    const length =
      (times[at + 1] ?? from + (from - (times[at - 1] ?? from - 0.5))) - from;
    const frac =
      beat < 0 || length <= 0 ? 0 : Math.min(1, (time - from) / length);
    const left = cells[at]?.offsetLeft ?? 0;
    const x =
      Math.round(
        (left +
          frac * ((cells[at + 1]?.offsetLeft ?? left) - left) -
          (cells[0]?.offsetLeft ?? 0)) *
          2,
      ) / 2;
    if (x !== shownX) {
      shownX = x;
      track.style.transform = `translate3d(${-x}px,0,0)`;
    }
    // before the first beat the box names what the song opens with
    const chord = cells[at]?.dataset.chord ?? "";
    if (chord !== shownChord) {
      shownChord = chord;
      head.textContent = chord;
      head.dataset.size = size(chord);
    }
  }

  if (seek) {
    strip.addEventListener("click", (event) => {
      const at = (event.target as HTMLElement).closest<HTMLElement>(
        "[data-beat]",
      )?.dataset.beat;
      if (at !== undefined) seek(Math.max(0, times[Number(at)]));
    });
  }

  return {
    show(sheet, grid) {
      // the page asks twice a second; the boxes are only worked out again when something is new
      if (sheet && grid && sheet === shownSheet && grid === shownGrid) return tick(last);
      shownSheet = sheet;
      shownGrid = grid;
      strip.hidden = !sheet?.bars.length || !grid;
      if (!sheet || !grid || !sheet.bars.length) {
        signature = "";
        times = [];
        cells = [];
        current = -1;
        track.innerHTML = "";
        return;
      }
      const meter = sheet.bars[0].beats.length;
      // Bars with no guitar, including the ones after the last chord, still get boxes so the count-in is visible.
      const bars = sheet.bars.map((bar) => bar.beats);
      while (bars.length < Math.min(400, grid.bars?.length ?? 0))
        bars.push(Array.from({ length: meter }, () => ""));
      // each bar is split by its own number of beats, so one odd bar cannot push the rest out of step
      times = bars.flatMap((beats, i) => {
        const from = barStart(grid, meter, i);
        const beat = (barStart(grid, meter, i + 1) - from) / beats.length;
        return beats.map((_, j) => from + j * beat);
      });
      const next = bars.map((beats) => beats.join(",")).join("|");
      if (next !== signature) {
        signature = next;
        track.innerHTML = barsHtml(bars);
        cells = [...track.querySelectorAll<HTMLElement>(".strip-cell")];
        current = -1;
        shownX = NaN;
        shownChord = "\0";
      }
      tick(last);
    },
    tick,
    remove: () => strip.remove(),
  };
}
