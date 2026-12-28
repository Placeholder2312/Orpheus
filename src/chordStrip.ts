// Guitar mode: the song as a row of beat boxes grouped in bars. The box being played is white and
// stays on the left and names the chord sounding; other boxes name a chord only where it starts.
import { barStart, type Grid } from "./beats";
import type { Sheet } from "./chordModel";
import { esc } from "./ui";

export interface Strip {
  show(sheet: Sheet | null, grid: Grid | null): void;
  tick(time: number): void;
  remove(): void;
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
    const chord = beat < 0 ? "" : (cells[beat]?.dataset.chord ?? "");
    if (chord !== shownChord) {
      shownChord = chord;
      head.textContent = chord;
      head.classList.toggle("long", chord.length > 3);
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
      const bars = [...sheet.bars.map((bar) => bar.beats)];
      while (bars.length < Math.min(400, grid.bars?.length ?? 0))
        bars.push(Array.from({ length: meter }, () => ""));
      const next = bars.map((beats) => beats.join(",")).join("|");
      times = [];
      bars.forEach((_, i) => {
        const from = barStart(grid, meter, i);
        const beat = (barStart(grid, meter, i + 1) - from) / meter;
        for (let j = 0; j < meter; j++) times.push(from + j * beat);
      });
      if (next !== signature) {
        signature = next;
        let playing = "";
        let n = 0;
        track.innerHTML = bars
          .map((list, i) => {
            const empty = !list.some(Boolean);
            const beats = list.map((chord, j) => {
              if (empty) {
                playing = "";
                return `<button type="button" class="strip-cell" data-beat="${n++}" data-chord="-" aria-label="Bar ${i + 1} beat ${j + 1}, no guitar">${j === 0 ? '-' : ''}</button>`;
              }
              const name = chord && chord !== playing ? chord : "";
              if (chord) playing = chord;
              return `<button type="button" class="strip-cell${name.length > 3 ? " long" : ""}" data-beat="${n++}" data-chord="${esc(playing)}" aria-label="Bar ${i + 1} beat ${j + 1}${name ? `, ${esc(name)}` : ""}">${esc(name)}</button>`;
            });
            return `<div class="strip-bar">${beats.join("")}</div>`;
          })
          .join("");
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
