import { clampCrop, type Crop } from "./crop";
import { decodeMono, toBuffer } from "./medleyAudio";
import { MEDLEY_RATE } from "./medley";
import { formatTime } from "./layout";
import { esc, icon, icons } from "./ui";

const MIN = 1;
const BINS = 360;

const stamp = (seconds: number): string =>
  `${formatTime(Math.floor(seconds))}.${Math.floor((seconds % 1) * 10)}`;

function peaksOf(samples: Float32Array): Float32Array {
  const peaks = new Float32Array(BINS);
  const size = Math.max(1, Math.floor(samples.length / BINS));
  for (let b = 0; b < BINS; b++) {
    let max = 0;
    for (
      let i = b * size, end = Math.min(samples.length, i + size);
      i < end;
      i += 4
    ) {
      const v = Math.abs(samples[i]);
      if (v > max) max = v;
    }
    peaks[b] = max;
  }
  const top = Math.max(...peaks) || 1;
  return peaks.map((v) => Math.sqrt(v / top));
}

/**
 * A picture of the song with a handle at each end. Drag them (or use the arrows) to choose where
 * the song starts and stops in the show. The sound is only decoded once this is opened, at a low rate.
 */
export function mountTrim(
  host: HTMLElement,
  name: string,
  initial: Crop | null,
  bytes: () => Promise<ArrayBuffer>,
  onChange: (crop: Crop | null) => void,
): () => void {
  let alive = true;
  let samples: Float32Array | null = null;
  let peaks: Float32Array | null = null;
  let duration = 0;
  let start = initial?.start ?? 0;
  let end = initial?.end ?? 0;
  let context: AudioContext | null = null;
  let source: AudioBufferSourceNode | null = null;
  let hearing = "";

  host.innerHTML = `<p class="muted trim-loading"><span class="spinner-wrap">${icon(icons.loader, 16)}</span> Drawing ${esc(name)}…</p>`;

  const stop = (): void => {
    try {
      source?.stop();
    } catch {
      // already stopped
    }
    source = null;
  };

  function hear(from: number, until: number): void {
    if (!samples) return;
    stop();
    context ??= new AudioContext();
    void context.resume().catch(() => {});
    const node = context.createBufferSource();
    node.buffer = toBuffer(samples);
    node.connect(context.destination);
    node.start(0, from, Math.max(0.2, until - from));
    node.onended = () => {
      if (source === node) source = null;
    };
    source = node;
  }

  function build(): void {
    host.innerHTML = `<div class="trim">
      <div class="trim-wave">
        <canvas class="trim-canvas" aria-hidden="true"></canvas>
        <div class="trim-shade" data-side="start"></div>
        <div class="trim-shade" data-side="end"></div>
        <div class="trim-handle" data-edge="start" role="slider" tabindex="0" aria-label="Where the song starts"><span></span></div>
        <div class="trim-handle" data-edge="end" role="slider" tabindex="0" aria-label="Where the song stops"><span></span></div>
      </div>
      <div class="trim-edges">
        ${(["start", "end"] as const)
          .map(
            (edge) => `<div class="trim-edge" data-edge-box="${edge}">
              <span class="trim-edge-name">${edge === "start" ? "Starts" : "Stops"}</span>
              <button type="button" class="gap-step" data-nudge="${edge}:-1" aria-label="${edge === "start" ? "Start" : "Stop"} earlier">${icon(icons.minus, 16)}</button>
              <output class="trim-time" data-time="${edge}"></output>
              <button type="button" class="gap-step" data-nudge="${edge}:1" aria-label="${edge === "start" ? "Start" : "Stop"} later">${icon(icons.plus, 16)}</button>
              <button type="button" class="btn small-btn" data-hear="${edge}">${icon(icons.play, 14)} <span>Hear</span></button>
            </div>`,
          )
          .join("")}
      </div>
      <div class="trim-foot"><span class="muted" data-length></span><button type="button" class="btn small-btn" data-reset>Use the whole song</button></div>
    </div>`;
    const wave = host.querySelector(".trim-wave") as HTMLElement;
    const canvas = host.querySelector(".trim-canvas") as HTMLCanvasElement;
    const ctx = canvas.getContext("2d");

    const paintWave = (): void => {
      if (!ctx || !peaks) return;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, wave.clientWidth);
      const h = wave.clientHeight || 88;
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const style = getComputedStyle(wave);
      const colour = style.getPropertyValue("--accent").trim() || "#c9f35b";
      const bar = w / BINS;
      for (let i = 0; i < BINS; i++) {
        const t = ((i + 0.5) / BINS) * duration;
        const inside = t >= start && t <= end;
        const bh = Math.max(2, peaks[i] * (h - 8));
        ctx.globalAlpha = inside ? 1 : 0.35;
        ctx.fillStyle = inside
          ? colour
          : style.getPropertyValue("--muted").trim() || "#888";
        ctx.fillRect(i * bar + 0.5, (h - bh) / 2, Math.max(1, bar - 1), bh);
      }
    };

    const place = (): void => {
      const a = (start / duration) * 100;
      const b = (end / duration) * 100;
      (wave.querySelector('[data-side="start"]') as HTMLElement).style.width =
        `${a}%`;
      (wave.querySelector('[data-side="end"]') as HTMLElement).style.width =
        `${100 - b}%`;
      (wave.querySelector('[data-edge="start"]') as HTMLElement).style.left =
        `${a}%`;
      (wave.querySelector('[data-edge="end"]') as HTMLElement).style.left =
        `${b}%`;
      (wave.querySelector('[data-edge="start"]') as HTMLElement).setAttribute(
        "aria-valuetext",
        stamp(start),
      );
      (wave.querySelector('[data-edge="end"]') as HTMLElement).setAttribute(
        "aria-valuetext",
        stamp(end),
      );
      host.querySelector('[data-time="start"]')!.textContent = stamp(start);
      host.querySelector('[data-time="end"]')!.textContent = stamp(end);
      host.querySelector("[data-length]")!.textContent =
        `Plays ${formatTime(Math.round(end - start))} of ${formatTime(Math.round(duration))}`;
      paintWave();
    };
    const commit = (): void => onChange(clampCrop(start, end, duration));
    const set = (edge: "start" | "end", value: number): void => {
      if (edge === "start") start = Math.max(0, Math.min(value, end - MIN));
      else end = Math.min(duration, Math.max(value, start + MIN));
      place();
    };

    wave.addEventListener("pointerdown", (event) => {
      const handle = (event.target as Element).closest<HTMLElement>(
        ".trim-handle",
      );
      const rect = wave.getBoundingClientRect();
      const at = (clientX: number): number =>
        ((clientX - rect.left) / rect.width) * duration;
      // a tap on the picture moves whichever end is nearer
      const edge =
        (handle?.dataset.edge as "start" | "end" | undefined) ??
        (Math.abs(at(event.clientX) - start) < Math.abs(at(event.clientX) - end)
          ? "start"
          : "end");
      wave.setPointerCapture(event.pointerId);
      set(edge, at(event.clientX));
      const move = (e: PointerEvent): void => set(edge, at(e.clientX));
      const up = (): void => {
        wave.removeEventListener("pointermove", move);
        wave.removeEventListener("pointerup", up);
        wave.removeEventListener("pointercancel", up);
        commit();
      };
      wave.addEventListener("pointermove", move);
      wave.addEventListener("pointerup", up);
      wave.addEventListener("pointercancel", up);
      event.preventDefault();
    });
    wave.addEventListener("keydown", (event) => {
      const handle = (event.target as Element).closest<HTMLElement>(
        ".trim-handle",
      );
      if (!handle || (event.key !== "ArrowLeft" && event.key !== "ArrowRight"))
        return;
      const edge = handle.dataset.edge as "start" | "end";
      const step =
        (event.shiftKey ? 1 : 0.1) * (event.key === "ArrowLeft" ? -1 : 1);
      set(edge, (edge === "start" ? start : end) + step);
      commit();
      event.preventDefault();
      event.stopPropagation();
    });
    host.addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLElement>("button");
      if (!button) return;
      if (button.dataset.nudge) {
        const [edge, dir] = button.dataset.nudge.split(":");
        set(
          edge as "start" | "end",
          (edge === "start" ? start : end) + Number(dir) * 0.1,
        );
        commit();
      } else if (button.dataset.hear) {
        // a second tap on the same button stops it
        if (source && hearing === button.dataset.hear) {
          stop();
          hearing = "";
        } else {
          hearing = button.dataset.hear;
          if (hearing === "start") hear(start, Math.min(end, start + 5));
          else hear(Math.max(start, end - 5), end);
        }
      } else if (button.dataset.reset !== undefined) {
        start = 0;
        end = duration;
        place();
        commit();
      }
    });
    new ResizeObserver(paintWave).observe(wave);
    place();
  }

  void (async () => {
    try {
      samples = await decodeMono(await bytes());
      if (!alive) return;
      duration = samples.length / MEDLEY_RATE;
      peaks = peaksOf(samples);
      if (!end || end > duration) end = duration;
      start = Math.min(start, end - MIN);
      build();
    } catch {
      if (alive)
        host.innerHTML = `<p class="error">Couldn't load this song to trim it. Check your internet and open it again.</p>`;
    }
  })();

  return () => {
    alive = false;
    stop();
    void context?.close().catch(() => {});
    samples = null;
    peaks = null;
  };
}
