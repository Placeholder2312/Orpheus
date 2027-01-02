import { barAt, readGrid, type Grid } from './beats';
import { mashupBars } from './mashupBars';
import { bindExtras, bindShapes, chordViewHtml, extrasHtml } from './chordBlock';
import { mountMetronome, type Metronome } from './metronome';
import { phoneCapo } from './capo';
import { currentSheet } from './chordHeard';
import { atCapo, type Sheet } from './chordModel';
import { mountStrip, type Strip } from './chordStrip';
import { clampCrop, playLength, readCrop, writeCrop } from './crop';
import { onKeys } from './keys';
import { mountTrim } from './trimView';
import { countIn, countInOn, setCountIn } from './countIn';
import { fetchAudioBytes, isSongAudioCached, loadFinalTrack, loadSetFast } from './data';
import { seedAnalysis } from './analysisSync';
import { buildPerformPlan, type PerformPlan, cleanBreak, stepBreak } from './performPlan';
import { chordSteps, isGuitarMode } from './guitar';
import { formatTime } from './layout';
import { readMix, volumeToGain, writeMix } from './mix';
import { baseShift, keyLabel, songKey } from './music';
import { PART_LABEL, partsOf, partKey, type PartKind } from './parts';
import { TrackPlayer, type PlayerState } from './player';
import { lyricsBodyHtml } from './songView';
import { RootTone, rootFrequency } from './tone';
import { mountFinalTrack } from './finalTrack';
import type { FinalTrack, OrpheusSet, Song } from './types';
import { esc, icon, icons } from './ui';
import { WakeLockHolder } from './wakeLock';

const SETTINGS_KEY = 'orpheus.perform.v1';
const MAX_GAP = 120;
const NOTE_START_MS = 700;
const NOTE_LENGTH_MS = 2600;

interface Settings {
  /** How loud the singers' recording plays in the show, for every song. 0 is off. */
  vocals: number;
  note: boolean;
  /** Helper text: next-up line, button labels, "starts by itself". */
  hints: boolean;
  lyrics: boolean;
  gap: number;
  /** Pause after a given song (by id), when it differs from the usual one. */
  gaps: Record<string, number>;
  /** How long the break after a given song (by id) runs before the next one starts; none or 0 waits for Start. */
  breaks: Record<string, number>;
}

function cleanGap(value: unknown, fallback: number): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(0, Math.min(MAX_GAP, n)) : fallback;
}

function readSettings(): Settings {
  const fallback: Settings = { vocals: 0, note: true, hints: true, lyrics: true, gap: 5, gaps: {}, breaks: {} };
  try {
    // `guide` was the on/off switch this level replaced
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as (Partial<Settings> & { guide?: boolean }) | null;
    const gaps: Record<string, number> = {};
    for (const [id, value] of Object.entries(raw?.gaps ?? {})) gaps[id] = cleanGap(value, fallback.gap);
    const breaks: Record<string, number> = {};
    for (const [id, value] of Object.entries(raw?.breaks ?? {})) breaks[id] = cleanBreak(value);
    const vocals = Number(raw?.vocals ?? (raw?.guide ? 100 : 0)) || 0;
    return { vocals: Math.max(0, Math.min(100, vocals)), note: raw?.note !== false, hints: raw?.hints !== false, lyrics: raw?.lyrics !== false, gap: cleanGap(raw?.gap, fallback.gap), gaps, breaks };
  } catch {
    return fallback;
  }
}

function writeSettings(settings: Settings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // settings simply are not remembered
  }
}

type Phase = 'loading' | 'choice' | 'ready' | 'live' | 'interlude' | 'done';

/** The final performance: every song in the set, one after another, on one calm screen. */
const FADE = 0.8;

export function mountPerform(root: HTMLElement): () => void {
  let alive = true;
  let phase: Phase = 'loading';
  let set: OrpheusSet | null = null;
  let plan: PerformPlan | null = null;
  let settings = readSettings();
  let index = 0;
  let player: TrackPlayer | null = null;
  let strip: Strip | null = null;
  let metronome: Metronome | null = null;
  let chordGrid: Grid | null = null;
  let chordMeter = 4;
  let chordBar = -1;
  /** Cancels the count-in that is running, if one is. */
  let counting: (() => void) | null = null;
  let playerState: PlayerState = 'idle';
  let countdown = 0;
  let gapTotal = 0;
  let held = false;
  let onBreak = false;
  let tick = 0;
  let noteTimers: number[] = [];
  let skipTimer = 0;
  let showStartedAt = 0;
  let finalTrack: FinalTrack | null = null;
  let finalCleanup: (() => void) | null = null;
  const tone = new RootTone();
  const wake = new WakeLockHolder();

  /** The flattened list of songs to play (individual songs and joined mashups). */
  const songs = (): Song[] => plan?.items.map((item) => item.song) ?? [];
  const total = (): number => songs().reduce((sum, song) => sum + playLength(song), 0);
  const a4 = (): number => set?.a4 ?? 440;

  function performanceKey(song: Song) {
    const key = songKey(song);
    return key;
  }

  function keyText(song: Song): string {
    const key = performanceKey(song);
    return key ? keyLabel(key, set?.accidentals ?? 'sharp') : '';
  }

  /** Seconds to wait after song i; songs joined by a transition never wait. */
  function gapFor(i: number): number {
    const song = songs()[i];
    if (!song || song.transition || song.breakAfter) return 0;
    return settings.gaps[song.id] ?? settings.gap;
  }

  /** Seconds the break after song i runs; 0 when it waits for Start. */
  function breakFor(i: number): number {
    const song = songs()[i];
    return song?.breakAfter ? (settings.breaks[song.id] ?? 0) : 0;
  }

  function ribbonHtml(current: number): string {
    const songList = songs();
    const all = total() || songList.length;
    return `<div class="ribbon" id="ribbon" aria-hidden="true">${songList
      .map((song, i) => {
        const weight = total() ? Math.max(playLength(song), all * 0.02) : 1;
        const linked = i > 0 && songList[i - 1].transition;
        const afterBreak = i > 0 && songList[i - 1].breakAfter === true;
        const state = i < current ? 'done' : i === current ? 'now' : '';
        return `<span class="ribbon-seg ${state}${linked ? ' linked' : ''}${afterBreak ? ' after-break' : ''}" style="flex:${weight} 1 0"><span class="ribbon-fill"></span></span>`;
      })
      .join('')}</div>`;
  }

  function paintRibbon(fraction: number): void {
    const segs = document.querySelectorAll<HTMLElement>('.ribbon-seg');
    segs.forEach((seg, i) => {
      const fill = seg.firstElementChild as HTMLElement | null;
      if (!fill) return;
      const done = i < index || phase === 'done';
      fill.style.width = done ? '100%' : i === index ? `${Math.max(0, Math.min(1, fraction)) * 100}%` : '0%';
    });
  }

  // ---------- volumes ----------

  /** A volume row; vocals is one level for the whole show, the others are each song's own mix. */
  /** The level the vocals go back to when unmuted. */
  let voiceBefore = 100;

  const voiceButtonHtml = (level: number): string => `${icon(level > 0 ? icons.volume : icons.volumeOff, 18)}<span>${PART_LABEL.vocals}</span>`;

  function volumeRow(kind: PartKind, level: number): string {
    if (kind === 'vocals')
      return `<div class="mix-row"><button type="button" class="mix-label voice-mute" aria-label="Mute vocals" aria-pressed="${level === 0}">${voiceButtonHtml(level)}</button><input class="mix-slider" type="range" min="0" max="100" step="1" value="${level}" data-volume="${kind}" aria-label="Vocals volume" style="--level:${level}%" /></div>`;
    return `<label class="mix-row"><span class="mix-label">${PART_LABEL[kind]}</span><input class="mix-slider" type="range" min="0" max="100" step="1" value="${level}" data-volume="${kind}" style="--level:${level}%" /></label>`;
  }

  function onlyVocals(song: Song): boolean {
    const parts = partsOf(song);
    return parts.length === 1 && parts[0] === 'vocals';
  }

  function volumesHtml(song: Song): string {
    const mix = readMix(song.id);
    return `<div class="stage-mix">${partsOf(song)
      .map((kind) => volumeRow(kind, kind === 'vocals' && !onlyVocals(song) ? settings.vocals : mix[kind]))
      .join('')}</div>`;
  }

  function bindVolumes(song: Song | null): void {
    root.querySelectorAll<HTMLInputElement>('[data-volume]').forEach((slider) =>
      slider.addEventListener('input', () => {
        const kind = slider.dataset.volume as PartKind;
        const level = Number(slider.value);
        slider.style.setProperty('--level', `${level}%`);
        const mute = kind === 'vocals' ? slider.parentElement?.querySelector('.voice-mute') : null;
        if (mute) {
          mute.setAttribute('aria-pressed', String(level === 0));
          mute.innerHTML = voiceButtonHtml(level);
        }
        if (kind === 'vocals' && (!song || !onlyVocals(song))) {
          settings = { ...settings, vocals: level };
          writeSettings(settings);
        } else if (song) {
          writeMix(song.id, { ...readMix(song.id), [kind]: level });
        }
        if (song && player) setLevels(player, song, faded);
      }),
    );
    // one click silences the vocals, the next brings them back to where they were
    root.querySelectorAll<HTMLButtonElement>('.voice-mute').forEach((button) =>
      button.addEventListener('click', () => {
        const slider = button.parentElement?.querySelector<HTMLInputElement>('[data-volume="vocals"]');
        if (!slider) return;
        const level = Number(slider.value);
        if (level > 0) voiceBefore = level;
        slider.value = String(level > 0 ? 0 : voiceBefore);
        slider.dispatchEvent(new Event('input'));
        // give the keys back to the show: Space plays and pauses
        button.blur();
      }),
    );
  }

  /** Laptop only: the whole set beside the song, any of them one click away. */
  function setListHtml(current: number): string {
    const songList = songs();
    return `<nav class="stage-set" aria-label="Set list">${songList
      .map(
        (song, i) =>
          `<button type="button" data-song-at="${i}"${i === current ? ' aria-current="true"' : ''}><span class="stage-n">${i + 1}</span><span class="stage-name">${esc(song.title || 'Untitled')}</span><span class="stage-k">${esc(keyText(song))}</span></button>`,
      )
      .join('')}</nav>`;
  }

  function bindSetList(): void {
    root.querySelectorAll<HTMLButtonElement>('[data-song-at]').forEach((button) =>
      button.addEventListener('click', () => {
        const i = Number(button.dataset.songAt);
        if (!(phase === 'live' && i === index)) startSong(i);
      }),
    );
    root.querySelector('[data-song-at][aria-current]')?.scrollIntoView({ block: 'nearest' });
  }

  /** Singing mode has its own laptop styling; guitar mode is left as it is. */
  const singClass = (): string => (isGuitarMode() ? '' : ' stage-sing');

  // ---------- screens ----------

  async function renderReady(): Promise<void> {
    phase = 'ready';
    const songList = songs();
    const first = songList[0];
    const stepper = (label: string, attrs: string, what = 'pause'): string =>
      `<div class="gap-line" ${attrs}><span class="gap-name">${label}</span><button type="button" class="gap-step" data-step="-1" aria-label="Shorter ${what}">${icon(icons.minus, 16)}</button><output class="gap-val"></output><button type="button" class="gap-step" data-step="1" aria-label="Longer ${what}">${icon(icons.plus, 16)}</button></div>`;
    const rows = songList
      .map((song, i) => {
        const row = `<li class="stage-row"><span class="stage-n">${i + 1}</span><span class="stage-name">${esc(song.title || 'Untitled')}</span><span class="stage-k">${esc(keyText(song))}</span></li>`;
        if (i === songList.length - 1) return row;
        const gap = song.breakAfter
          ? stepper(esc(song.breakLabel || 'Break'), `data-break-after="${esc(song.id)}"`, 'break')
          : song.transition
          ? `<div class="gap-line joined"><span class="gap-name">Pause</span><span class="muted small">none, plays straight on</span></div>`
          : stepper('Pause', `data-gap-after="${esc(song.id)}"`);
        return row + `<li class="stage-gaprow">${gap}</li>`;
      })
      .join('');
    root.innerHTML = `<main class="page stage stage-ready${singClass()}">
      <a class="stage-back" href="/" data-nav>${icon(icons.back, 18)}<span>Goon 2027</span></a>
      <h1 class="stage-h1">Performance</h1>
      <p class="muted" id="ready-meta">${songList.length} song${songList.length === 1 ? '' : 's'} · ${formatTime(total())}. The songs play one after another, in this order.</p>
      ${ribbonHtml(-1)}
      ${songList.length > 1 ? stepper('Pause between all songs', 'data-usual="1"') : ''}
      <div class="stage-mix">${volumeRow('vocals', settings.vocals)}</div>
      <ol class="stage-list">${rows}</ol>
      <p class="muted small" id="stage-saved"></p>
      <button type="button" class="primary play-btn" id="begin">${icon(icons.play, 22)} <span>Begin the show</span></button>
      <details class="stage-trim">
        <summary>Advanced: trim songs</summary>
        <p class="muted small">Choose where each song starts and stops in the show. The recording itself is not changed.</p>
        <ol class="trim-list">${songList
          .map(
            (song, i) => `<li><details class="trim-song" data-song="${i}"><summary><span class="stage-name">${esc(song.title || 'Untitled')}</span><span class="trim-badge muted small"></span></summary><div class="trim-host"></div></details></li>`,
          )
          .join('')}</ol>
      </details>
      <details class="stage-settings">
        <summary>Settings</summary>
        <label class="check-field"><input type="checkbox" id="opt-hints" ${settings.hints ? 'checked' : ''}><span>Show hints (next song, button names)</span></label>
        <label class="check-field"><input type="checkbox" id="opt-lyrics" ${settings.lyrics ? 'checked' : ''}><span>Show lyrics on screen</span></label>
        <label class="check-field"><input type="checkbox" id="opt-count" ${countInOn() ? 'checked' : ''}><span>Count in before each song</span></label>
        <label class="check-field"><input type="checkbox" id="opt-note" ${settings.note ? 'checked' : ''}><span>Play the starting note before each song</span></label>
      </details>
    </main>`;
    bindVolumes(null);
    for (const [id, key] of [['opt-hints', 'hints'], ['opt-lyrics', 'lyrics']] as const) {
      document.getElementById(id)?.addEventListener('change', (e) => {
        settings = { ...settings, [key]: (e.target as HTMLInputElement).checked };
        writeSettings(settings);
      });
    }
    document.getElementById('opt-count')?.addEventListener('change', (e) => setCountIn((e.target as HTMLInputElement).checked));
    document.getElementById('opt-note')?.addEventListener('change', (e) => {
      settings = { ...settings, note: (e.target as HTMLInputElement).checked };
      writeSettings(settings);
    });
    document.querySelectorAll<HTMLElement>('.gap-line[data-usual], .gap-line[data-gap-after], .gap-line[data-break-after]').forEach((line) => {
      line.querySelectorAll<HTMLButtonElement>('.gap-step').forEach((button) =>
        button.addEventListener('click', () => {
          const step = Number(button.dataset.step);
          const after = line.dataset.breakAfter;
          if (after) {
            settings = { ...settings, breaks: { ...settings.breaks, [after]: stepBreak(settings.breaks[after] ?? 0, step > 0 ? 1 : -1) } };
          } else if (line.dataset.usual) {
            settings = { ...settings, gap: cleanGap(settings.gap + step, settings.gap), gaps: {} };
          } else {
            const id = line.dataset.gapAfter ?? '';
            const i = songs().findIndex((song) => song.id === id);
            settings = { ...settings, gaps: { ...settings.gaps, [id]: cleanGap(gapFor(i) + step, settings.gap) } };
          }
          writeSettings(settings);
          refreshGapLabels();
        }),
      );
    });
    refreshGapLabels();
    const stops = new Map<Element, () => void>();
    const badge = (item: Element, song: Song): void => {
      const crop = readCrop(song);
      const el = item.querySelector('.trim-badge');
      if (el) el.textContent = crop ? `${formatTime(Math.round(crop.start))} to ${formatTime(Math.round(crop.end))}` : formatTime(Math.round(song.duration || 0));
    };
    document.querySelectorAll<HTMLDetailsElement>('.trim-song').forEach((item) => {
      const song = songs()[Number(item.dataset.song)];
      badge(item, song);
      item.addEventListener('toggle', () => {
        const host = item.querySelector('.trim-host') as HTMLElement;
        if (!item.open) {
          stops.get(item)?.();
          stops.delete(item);
          return;
        }
        const first = partsOf(song)[0];
        const key = first ? partKey(song, first) : '';
        if (!key) {
          host.innerHTML = '<p class="error">This song has no audio to trim.</p>';
          return;
        }
        stops.set(
          item,
          mountTrim(host, song.title || 'this song', readCrop(song), () => fetchAudioBytes(key), (crop) => {
            void writeCrop(song.id, crop);
            badge(item, song);
            const meta = document.getElementById('ready-meta');
            if (meta) meta.textContent = `${songs().length} song${songs().length === 1 ? '' : 's'} · ${formatTime(total())}. The songs play one after another, in this order.`;
          }),
        );
      });
    });
    document.getElementById('begin')?.addEventListener('click', () => {
      void tone.prime().catch(() => {});
      showStartedAt = Date.now();
      wake.set(true);
      startSong(0);
    });
    paintRibbon(0);
    void checkSaved();
  }

  function refreshGapLabels(): void {
    const text = (n: number): string => (n === 0 ? 'none' : `${n} s`);
    document.querySelectorAll<HTMLElement>('.gap-line[data-usual]').forEach((line) => {
      const out = line.querySelector('.gap-val');
      if (out) out.textContent = text(settings.gap);
    });
    document.querySelectorAll<HTMLElement>('.gap-line[data-gap-after]').forEach((line) => {
      const i = songs().findIndex((song) => song.id === line.dataset.gapAfter);
      const out = line.querySelector('.gap-val');
      if (out) out.textContent = text(gapFor(i));
    });
    document.querySelectorAll<HTMLElement>('.gap-line[data-break-after]').forEach((line) => {
      const out = line.querySelector('.gap-val');
      const seconds = settings.breaks[line.dataset.breakAfter ?? ''] ?? 0;
      if (out) out.textContent = seconds ? formatTime(seconds) : 'wait';
    });
  }

  async function checkSaved(): Promise<void> {
    const flags = await Promise.all(songs().map((song) => isSongAudioCached(song).catch(() => false)));
    if (!alive) return;
    const missing = flags.filter((ok) => !ok).length;
    const line = document.getElementById('stage-saved');
    if (line) {
      line.textContent = missing
        ? `${missing} song${missing === 1 ? ' is' : 's are'} not saved on this device yet. Tap Save on the Set screen first.`
        : 'Every song is saved on this device.';
    }
  }

  /** Guitar mode: the chord strip, and on a laptop the song's whole chord view and a metronome, from what is saved or was heard on its page. */
  function showChords(song: Song): void {
    strip = null;
    chordGrid = null;
    chordBar = -1;
    if (!isGuitarMode()) return;
    const flats = set?.accidentals === 'flat';
    const { sheet, tonic } = currentSheet(song, set?.chords?.[song.id], flats);
    const mixer = root.querySelector('.stage-mix');
    if (mixer && window.matchMedia('(min-width: 1000px)').matches) {
      metronome = mountMetronome(mixer, { songId: song.id, playing: () => playerState === 'playing' && !player?.isWaiting, time: () => player?.currentTime() ?? 0 });
    }
    const group = plan?.groups.get(song.id);
    let mash: { sheet: Sheet; grid: Grid } | null = null;
    if (group && group.chain.length > 1) {
      const starts = [0, ...group.marks.map((mark) => mark.next)];
      mash = mashupBars(
        group.chain.map((member, i) => {
          const own = currentSheet(member, set?.chords?.[member.id], flats);
          const crop = readCrop(member);
          return {
            sheet: atCapo(own.sheet, phoneCapo(member.id, own.sheet.capo), chordSteps(own.tonic, member.tonic, 0), flats),
            grid: readGrid(member.id),
            offset: starts[i] ?? 0,
            from: crop?.start ?? 0,
            to: crop?.end ?? (member.duration || Infinity),
          };
        }),
      );
      if (!mash) return;
    } else if (!sheet.bars.length) return;
    const shown = mash ? mash.sheet : atCapo(sheet, phoneCapo(song.id, sheet.capo), chordSteps(tonic, song.tonic, 0), flats);
    const capo = mash ? 0 : phoneCapo(song.id, sheet.capo);
    const panel = document.createElement('aside');
    panel.className = 'stage-chords';
    panel.setAttribute('aria-label', 'Chords');
    panel.innerHTML = `${capo ? `<p class="muted small">Capo ${capo}</p>` : ''}${chordViewHtml(shown, song.id, true, extrasHtml())}`;
    root.querySelector('.stage-live')?.append(panel);
    const bars = panel.querySelector<HTMLDetailsElement>('.full-grid');
    if (bars) bars.open = true;
    bindExtras(panel);
    bindShapes(panel, song.id);
    const grid = mash ? mash.grid : readGrid(song.id);
    if (!grid) return;
    chordGrid = grid;
    chordMeter = grid.meter ?? shown.bars[0]?.beats.length ?? 4;
    strip = mountStrip((el) => root.querySelector('.stage-controls')?.before(el));
    strip.show(shown, grid);
  }

  /** Marks the bar being played in the chord panel and keeps it in view there. */
  function followBar(time: number): void {
    if (!chordGrid) return;
    const at = barAt(chordGrid, chordMeter, time)?.bar ?? -1;
    if (at === chordBar) return;
    chordBar = at;
    const panel = root.querySelector<HTMLElement>('.stage-chords');
    if (!panel) return;
    panel.querySelector('.bar.now')?.classList.remove('now');
    const bar = panel.querySelectorAll<HTMLElement>('.chord-grid .bar')[at];
    if (!bar) return;
    bar.classList.add('now');
    const box = bar.getBoundingClientRect();
    const view = panel.getBoundingClientRect();
    panel.scrollBy({ top: box.top + box.height / 2 - (view.top + view.height / 3), behavior: 'smooth' });
  }

  function renderLive(): void {
    phase = 'live';
    const song = songs()[index];
    const next = songs()[index + 1];
    const lyrics = (song.lyrics ?? '').trim();
    root.innerHTML = `<main class="stage stage-live${settings.hints ? '' : ' no-hints'}${singClass()}">
      <div class="stage-top">
        <button type="button" class="stage-end" id="end-show">End show</button>
        <span class="muted small" id="stage-left"></span>
      </div>
      ${ribbonHtml(index)}
      ${setListHtml(index)}
      <section class="stage-now">
        <p class="stage-count muted">${index + 1} of ${songs().length}</p>
        <h1 class="stage-title">${esc(song.title || 'Untitled')}</h1>
        <div class="stage-keyline"><span class="stage-key">${esc(keyText(song) || 'No key')}</span><span class="stage-time"><span id="st-cur">0:00</span> / ${formatTime(playLength(song))}</span></div>
        <input class="mix-slider stage-seek" id="st-seek" type="range" step="0.1" aria-label="Position in the song" />
        <p class="stage-notice" id="stage-notice" hidden></p>
      </section>
      ${settings.lyrics ? `<section class="stage-lyrics" id="stage-lyrics" tabindex="0">${lyrics ? lyricsBodyHtml(lyrics) : '<p class="muted">No lyrics for this song.</p>'}</section>` : '<div class="stage-lyrics-off"></div>'}
      <footer class="stage-bar">
        ${volumesHtml(song)}
        <p class="stage-next muted">${next ? `Next: ${esc(next.title || 'Untitled')}${keyText(next) ? ` · ${esc(keyText(next))}` : ''}` : 'Last song of the show'}</p>
        <div class="stage-controls">
          <button type="button" class="stage-round" id="st-prev" aria-label="Previous song">${icon(icons.skipBack, 24)}<span class="stage-cap">Previous</span></button>
          <button type="button" class="primary stage-play" id="st-play" aria-label="Pause">${icon(icons.pause, 34)}<span class="stage-cap">Pause</span></button>
          <button type="button" class="stage-round" id="st-next" aria-label="Next song">${icon(icons.skipForward, 24)}<span class="stage-cap">Next</span></button>
        </div>
      </footer>
    </main>`;
    showChords(song);
    bindVolumes(song);
    // on a laptop a singer's volumes stand down the right side, clear of the words
    const mix = root.querySelector('.stage-sing .stage-mix');
    if (mix && window.matchMedia('(min-width: 1000px)').matches) root.querySelector('.stage-live')?.append(mix);
    bindSetList();
    const seek = document.getElementById('st-seek') as HTMLInputElement;
    const crop = readCrop(song);
    seek.min = String(crop?.start ?? 0);
    seek.max = String(crop?.end ?? (song.duration || 0));
    seek.value = seek.min;
    seek.addEventListener('input', () => {
      if (!player) return;
      player.seek(Number(seek.value));
      // moving back out of a trim's fade brings the sound back
      cutDone = false;
      faded = 1;
      setLevels(player, song, 1);
    });
    document.getElementById('end-show')?.addEventListener('click', () => {
      if (confirm('End the show?')) finish();
    });
    document.getElementById('st-play')?.addEventListener('click', () => void togglePlay());
    document.getElementById('st-prev')?.addEventListener('click', goBack);
    document.getElementById('st-next')?.addEventListener('click', goNext);
    paintRibbon(0);
    paintLeft(0);
  }

  const RING = 2 * Math.PI * 52;

  function renderInterlude(): void {
    phase = 'interlude';
    const song = songs()[index];
    const key = keyText(song);
    const untimed = onBreak && gapTotal === 0;
    root.innerHTML = `<main class="stage stage-live stage-between${settings.hints ? '' : ' no-hints'}${singClass()}">
      <div class="stage-top">
        <button type="button" class="stage-end" id="end-show">End show</button>
        <span class="muted small" id="stage-left"></span>
      </div>
      ${ribbonHtml(index)}
      ${setListHtml(index)}
      <section class="stage-wait">
        ${onBreak ? `<h2 class="stage-break">${esc(songs()[index - 1]?.breakLabel || 'Break')}</h2>` : ''}
        <p class="muted">Next song</p>
        <h1 class="stage-title">${esc(song.title || 'Untitled')}</h1>
        <div class="stage-key">${esc(key || 'No key')}</div>
        ${
          untimed
            ? ''
            : `<div class="stage-ring" id="ring">
          <svg viewBox="0 0 120 120" aria-hidden="true"><circle class="ring-track" cx="60" cy="60" r="52"/><circle class="ring-bar" id="ring-bar" cx="60" cy="60" r="52" stroke-dasharray="${RING.toFixed(1)}" stroke-dashoffset="0"/></svg>
          <span class="ring-num" id="ring-num">${onBreak ? formatTime(countdown) : countdown}</span>
        </div>
        <p class="muted small" id="note-line">Starts by itself</p>`
        }
      </section>
      <footer class="stage-bar">
        <div class="stage-controls two${untimed ? ' one' : ''}">
          ${untimed ? '' : `<button type="button" id="hold">${icon(icons.pause, 20)} <span>Hold</span></button>`}
          <button type="button" class="primary" id="go-now">${icon(icons.play, 20)} <span>${onBreak ? 'Start next song' : 'Start now'}</span></button>
        </div>
      </footer>
    </main>`;
    document.getElementById('end-show')?.addEventListener('click', () => {
      if (confirm('End the show?')) finish();
    });
    bindSetList();
    document.getElementById('go-now')?.addEventListener('click', () => startSong(index));
    document.getElementById('hold')?.addEventListener('click', () => {
      held = !held;
      document.getElementById('ring')?.classList.toggle('held', held);
      const hold = document.getElementById('hold');
      if (hold) hold.innerHTML = held ? `${icon(icons.play, 20)} <span>Resume countdown</span>` : `${icon(icons.pause, 20)} <span>Hold</span>`;
    });
    paintRibbon(0);
    paintLeft(0);
  }

  function renderDone(): void {
    phase = 'done';
    wake.set(false);
    const minutes = Math.max(1, Math.round((Date.now() - showStartedAt) / 60000));
    root.innerHTML = `<main class="page stage stage-done">
      <h1 class="stage-h1 stage-wrap">That’s a wrap</h1>
      <p class="muted">${songs().length} song${songs().length === 1 ? '' : 's'} · about ${minutes} minute${minutes === 1 ? '' : 's'} on stage</p>
      ${ribbonHtml(songs().length)}
      <div class="stage-end-actions">
        <button type="button" class="primary big-btn" id="again">${icon(icons.play, 20)} <span>Run it again</span></button>
        <a class="btn big-btn" href="/" data-nav>Back to the set</a>
      </div>
    </main>`;
    paintRibbon(1);
    document.getElementById('again')?.addEventListener('click', () => void renderReady());
  }

  // ---------- playback ----------

  function stopCount(): void {
    counting?.();
    counting = null;
  }

  function clearTimers(): void {
    stopCount();
    metronome?.dispose();
    metronome = null;
    window.clearInterval(tick);
    window.clearTimeout(skipTimer);
    noteTimers.forEach((t) => window.clearTimeout(t));
    noteTimers = [];
    tone.stop();
  }

  function paintLeft(currentSeconds: number): void {
    const el = document.getElementById('stage-left');
    if (!el) return;
    let left = 0;
    songs().forEach((song, i) => {
      if (i > index) left += playLength(song);
      else if (i === index && phase === 'live') left += Math.max(0, playLength(song) - (currentSeconds - (readCrop(song)?.start ?? 0)));
      else if (i === index) left += playLength(song);
    });
    el.textContent = `${formatTime(left)} left in the show`;
  }

  function showNotice(message: string): void {
    const el = document.getElementById('stage-notice');
    if (!el) return;
    el.textContent = message;
    el.hidden = !message;
  }

  /** Starts the song from `from`, after a count of one bar when that is turned on. */
  function begin(song: Song): void {
    const current = player;
    if (!current) return;
    if (!countInOn()) {
      void current.toggle(loaders(song));
      return;
    }
    counting = countIn({
      player: current,
      load: loaders(song),
      songId: song.id,
      show: showCount,
      play: () => {
        counting = null;
        void current.toggle(loaders(song));
      },
    });
  }

  function showCount(count: number): void {
    const button = document.getElementById('st-play');
    if (!button) return;
    button.innerHTML = `<span class="stage-count-num">${count || '…'}</span><span class="stage-cap">Cancel</span>`;
    button.setAttribute('aria-label', 'Cancel the count-in');
  }

  function setPlayIcon(): void {
    const button = document.getElementById('st-play');
    if (!button) return;
    const busy = playerState === 'loading';
    const on = playerState === 'playing' || busy;
    button.innerHTML = `${icon(on ? icons.pause : icons.play, 34)}<span class="stage-cap">${on ? 'Pause' : 'Play'}</span>`;
    button.setAttribute('aria-label', on ? 'Pause' : 'Play');
    button.classList.toggle('busy', busy);
  }

  function loaders(song: Song) {
    const keyOf = (kind: PartKind) => {
      const key = partKey(song, kind);
      return key ? () => fetchAudioBytes(key) : null;
    };
    return { vocals: keyOf('vocals'), guitar: keyOf('guitar'), track: keyOf('track') };
  }

  /** A song's player, set up with its mix and key, ready to start. */
  function makePlayer(song: Song): TrackPlayer {
    const created: TrackPlayer = new TrackPlayer({
      onState: (state) => {
        if (!alive || player !== created) return;
        playerState = state;
        setPlayIcon();
        setMedia(state);
        window.clearTimeout(skipTimer);
        // A song stuck loading (bad signal) must not freeze the show: give up after 45 seconds and move on.
        if (state === 'loading') {
          skipTimer = window.setTimeout(() => {
            showNotice(`${song.title || 'This song'} took too long to load. Moving on.`);
            skipTimer = window.setTimeout(() => songEnded(), 1500);
          }, 45000);
        }
        if (state === 'ended') songEnded();
        // a linked song follows with no pause, so it is made ready while this one plays
        if (state === 'playing') readyLinked();
        if (state === 'error') {
          showNotice(`Couldn't play ${song.title || 'this song'}. Moving on.`);
          skipTimer = window.setTimeout(() => songEnded(), 2500);
        }
      },
      onTime: (time, duration) => {
        if (!alive || player !== created) return;
        const crop = readCrop(song);
        const from = crop?.start ?? 0;
        const length = crop ? crop.end - crop.start : duration || song.duration || 0;
        strip?.tick(time);
        followBar(time);
        const seek = document.getElementById('st-seek') as HTMLInputElement | null;
        if (seek) {
          if (!song.duration && !crop && duration) seek.max = String(duration);
          if (document.activeElement !== seek || !seek.matches(':active')) seek.value = String(time);
        }
        const cur = document.getElementById('st-cur');
        if (cur) cur.textContent = formatTime(Math.max(0, time - from));
        paintRibbon(length > 0 ? Math.max(0, time - from) / length : 0);
        paintLeft(time);
        // a trimmed song fades out over its last moments, then stops where it was cut
        if (crop && crop.end - time < FADE) {
          const scale = Math.max(0, (crop.end - time) / FADE);
          if (scale < faded - 0.02 || scale === 0) {
            faded = scale;
            setLevels(created, song, scale);
          }
        }
        if (crop && time >= crop.end - 0.05 && !cutDone) {
          cutDone = true;
          songEnded();
        }
      },
      onError: (message) => showNotice(message),
      onNotice: (message) => showNotice(message),
    });
    setLevels(created, song, 1);
    created.setShift(baseShift(song));
    return created;
  }

  function readyLinked(): void {
    const next = songs()[index + 1];
    const song = songs()[index];
    if (!next || !song?.transition || song.breakAfter || staged?.index === index + 1) return;
    staged?.player.destroy();
    staged = { index: index + 1, player: makePlayer(next) };
    void staged.player.preload(loaders(next));
  }

  /** The song's mix, scaled down to fade out where a trim cuts it. */
  function setLevels(target: TrackPlayer, song: Song, scale: number): void {
    const mix = readMix(song.id);
    target.setVolume('vocals', volumeToGain(onlyVocals(song) ? mix.vocals : settings.vocals) * scale);
    target.setVolume('guitar', volumeToGain(mix.guitar) * scale);
    target.setVolume('track', volumeToGain(mix.track) * scale);
  }

  let staged: { index: number; player: TrackPlayer } | null = null;
  let cutDone = false;
  let faded = 1;

  function startSong(i: number, straightOn = false): void {
    onBreak = false;
    clearTimers();
    player?.destroy();
    player = null;
    playerState = 'idle';
    index = Math.max(0, Math.min(songs().length - 1, i));
    const song = songs()[index];
    renderLive();
    // During a pause the song was already loaded in the background, so it starts on the dot.
    const ready = staged && staged.index === index ? staged.player : null;
    if (staged && staged !== (ready ? staged : null)) staged.player.destroy();
    staged = null;
    player = ready ?? makePlayer(song);
    cutDone = false;
    faded = 1;
    const crop = readCrop(song);
    if (crop && crop.start > 0) player.seek(crop.start);
    setMediaMetadata(song);
    if (straightOn) void player.toggle(loaders(song));
    else begin(song);
    // Warm the next song so the change is quick, without decoding it yet.
    const next = songs()[index + 1];
    if (next) {
      for (const kind of partsOf(next)) {
        const key = partKey(next, kind);
        if (key) void fetchAudioBytes(key).catch(() => {});
      }
    }
  }

  async function togglePlay(): Promise<void> {
    if (!player) return;
    if (counting) {
      stopCount();
      setPlayIcon();
      return;
    }
    if (playerState === 'playing' || playerState === 'loading') {
      player.pause();
      return;
    }
    const from = readCrop(songs()[index])?.start ?? 0;
    const atStart = player.currentTime() <= from + 0.3;
    if (atStart) player.seek(from);
    // with the count-in on, resuming is counted too
    if (countInOn()) metronome?.quiet(true);
    else player.startIn = metronome?.align(atStart ? from : player.currentTime()) ?? null;
    begin(songs()[index]);
  }

  function songEnded(): void {
    if (!alive || (phase !== 'live')) return;
    if (index >= songs().length - 1) {
      finish();
      return;
    }
    advance();
  }

  /** Moves to the next song: straight on for linked songs and a zero pause, else with a short wait. */
  function advance(): void {
    const target = index + 1;
    onBreak = songs()[index]?.breakAfter === true;
    const wait = onBreak ? breakFor(index) : gapFor(index);
    player?.destroy();
    player = null;
    clearTimers();
    if (wait === 0 && !onBreak) {
      startSong(target, songs()[index]?.transition === true);
      return;
    }
    index = target;
    staged?.player.destroy();
    staged = { index: target, player: makePlayer(songs()[target]) };
    void staged.player.preload(loaders(songs()[target]));
    countdown = wait;
    gapTotal = wait;
    held = false;
    renderInterlude();
    const song = songs()[index];
    const key = performanceKey(song);
    if (settings.note && key && !onBreak) {
      noteTimers.push(
        window.setTimeout(() => {
          void tone.start(rootFrequency(key.tonic, a4())).catch(() => {});
          const line = document.getElementById('note-line');
          if (line) line.textContent = `Starting note ${keyLabel(key, set?.accidentals ?? 'sharp').split(' ')[0]}`;
        }, NOTE_START_MS),
        window.setTimeout(() => {
          tone.stop();
          const line = document.getElementById('note-line');
          if (line) line.textContent = 'Starts by itself';
        }, NOTE_START_MS + NOTE_LENGTH_MS),
      );
    }
    if (onBreak && wait === 0) return; // this break waits for Start
    let noted = false;
    let last = Date.now();
    tick = window.setInterval(() => {
      const now = Date.now();
      // Count real elapsed time, so a throttled timer (phone dimmed) cannot stretch the pause.
      const elapsed = Math.max(1, Math.round((now - last) / 1000));
      last = now;
      if (held) return;
      countdown -= elapsed;
      const num = document.getElementById('ring-num');
      const bar = document.getElementById('ring-bar');
      if (num) num.textContent = onBreak ? formatTime(Math.max(0, countdown)) : String(Math.max(0, countdown));
      // after a break the starting note sounds in the last seconds, not at the start of it
      if (onBreak && !noted && settings.note && key && countdown > 0 && countdown <= NOTE_LENGTH_MS / 1000 + 2) {
        noted = true;
        void tone.start(rootFrequency(key.tonic, a4())).catch(() => {});
        noteTimers.push(window.setTimeout(() => tone.stop(), NOTE_LENGTH_MS));
      }
      if (bar) bar.setAttribute('stroke-dashoffset', String(RING * (1 - Math.max(0, countdown) / Math.max(1, gapTotal))));
      if (countdown <= 0) startSong(index);
    }, 1000);
    const bar = document.getElementById('ring-bar');
    if (bar) bar.setAttribute('stroke-dashoffset', '0');
  }

  function goNext(): void {
    if (phase !== 'live') return;
    if (index >= songs().length - 1) {
      if (confirm('That was the last song. End the show?')) finish();
      return;
    }
    advance();
  }

  function goBack(): void {
    if (phase !== 'live') return;
    const time = player?.currentTime() ?? 0;
    startSong(time > 4 || index === 0 ? index : index - 1);
  }

  function finish(): void {
    clearTimers();
    player?.destroy();
    staged?.player.destroy();
    staged = null;
    player = null;
    clearMedia();
    renderDone();
  }

  // ---------- lock screen / headphone buttons ----------

  function setMediaMetadata(song: Song): void {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: song.title || 'Untitled', artist: 'Orpheus' });
      navigator.mediaSession.setActionHandler('play', () => void togglePlay());
      navigator.mediaSession.setActionHandler('pause', () => void togglePlay());
      navigator.mediaSession.setActionHandler('nexttrack', goNext);
      navigator.mediaSession.setActionHandler('previoustrack', goBack);
    } catch {
      // not supported
    }
  }

  function setMedia(state: PlayerState): void {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = state === 'playing' ? 'playing' : 'paused';
    } catch {
      // ignore
    }
  }

  function clearMedia(): void {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
      for (const action of ['play', 'pause', 'nexttrack', 'previoustrack'] as const) navigator.mediaSession.setActionHandler(action, null);
    } catch {
      // ignore
    }
  }

  // ---------- start ----------

  function renderChoice(notice = ''): void {
    phase = 'choice';
    root.innerHTML = `<main class="page stage stage-sing stage-choice">
      <a class="stage-back" href="/" data-nav>${icon(icons.back, 18)}<span>Back to set</span></a>
      <div class="stage-choice-main">
        <h1 class="stage-h1">Performance</h1>
        <p class="muted">Choose how to play the set.</p>
        ${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ''}
        <button type="button" class="primary play-btn" data-choice="songs">${icon(icons.set, 26)}<span>Individual songs</span></button>
        <button type="button" class="primary play-btn" data-choice="final">${icon(icons.music, 26)}<span>Final track</span></button>
      </div>
    </main>`;
    root.querySelector('[data-choice="songs"]')?.addEventListener('click', () => void startIndividual());
    root.querySelector('[data-choice="final"]')?.addEventListener('click', () => void startFinal());
  }

  async function startIndividual(): Promise<void> {
    root.innerHTML = '<main class="page stage"><p class="muted">Getting the set ready...</p></main>';
    const result = await loadSetFast();
    if (!alive) return;
    set = result.set;
    // beats worked out elsewhere (the admin's "Process songs") are used here too
    for (const id of Object.keys(set.analysis ?? {})) seedAnalysis(set, id);
    plan = buildPerformPlan(set);
    if (!songs().length) {
      root.innerHTML = `<main class="page stage"><a class="stage-back" href="/" data-nav>${icon(icons.back, 18)}<span>Goon 2027</span></a><h1 class="stage-h1">Performance</h1><p class="muted">${result.error || !set.songs.length ? (result.error ? "Can't load the set. Check your internet, then try again." : 'The set has no songs yet.') : 'The set has no songs with audio yet.'}</p></main>`;
      return;
    }
    void renderReady();
  }

  async function startFinal(): Promise<void> {
    root.innerHTML = '<main class="page stage"><p class="muted">Getting the final track ready...</p></main>';
    const [result, finalResult] = await Promise.all([loadSetFast(), loadFinalTrack()]);
    if (!alive) return;
    set = result.set;
    finalTrack = finalResult.final;
    if (!finalTrack) {
      renderChoice('No final track saved yet.');
      return;
    }
    finalCleanup?.();
    finalCleanup = mountFinalTrack(root, finalTrack, set, () => {
      finalCleanup = null;
      if (alive) renderChoice();
    });
  }

  renderChoice();
  const removeKeys = onKeys({
    Space: () => {
      if (phase === 'live') void togglePlay();
      // between songs: a countdown is held or resumed; a break, having none, starts the next song
      else if (phase === 'interlude') document.getElementById(onBreak ? 'go-now' : 'hold')?.click();
    },
  });

  return () => {
    alive = false;
    removeKeys();
    clearTimers();
    finalCleanup?.();
    finalCleanup = null;
    player?.destroy();
    staged?.player.destroy();
    staged = null;
    player = null;
    clearMedia();
    wake.dispose();
  };
}
