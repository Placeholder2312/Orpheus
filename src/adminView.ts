import { canGenerate } from "./guitar";
import { buildBackup, openBackupTarget, restoreBackup } from "./backup";
import { insertSong, linkBlocks, lostRecordings, moveBlock, removeSong, separateSong, setBreak, toBlocks, type Block } from "./setBlocks";
import {
  audioUrl,
  decodeDuration,
  fetchAudioBytes,
  fetchReferences,
  getStoredPassword,
  loadSet,
  readSavedSet,
  saveSavedSet,
  putSet,
  putReferences,
  removeCommunitySong,
  storePassword,
  uploadMp3,
  MAX_MP3_BYTES,
  loadReferences,
  readCachedReferences,
} from "./data";
import { withReferences } from "./referenceModel";
import { lazyImport } from "./lazy";
import { beatItems, processBeats, processSummary } from "./processBeats";
import { chordItems, chordSummary, processChords } from "./processChords";
import { createAudioCache } from "./processAudio";
import { ago, health, type Pulse } from "./processHealth";
import type { KeyAnalysisResult } from "./keyAudio";
import type { KeyGuess, KeyMode } from "./key";
import { formatTime } from "./layout";
import { findFirstPc } from "./practiceGuide";
import { RootTone } from "./tone";
import { parseCutSeconds, trimMp3 } from "./mp3Trim";
import {
  baseShift,
  describeKeyComparison,
  keyLabel,
  songKeyLabel,
} from "./music";
import {
  PART_LABEL,
  PART_ORDER,
  REQUIRED_PART,
  partsOf,
  type PartKind,
} from "./parts";
import type { Accidentals, OrpheusSet, ReferenceSong, Song } from "./types";
import { errorCode } from "./errors";
import { bindRetry, errorMessage, esc, icon, icons, retryButton, topBar } from "./ui";
import { createMedleyPanel } from "./medleyAdmin";
import { createFinalPanel } from "./finalAdmin";
import { createBinPanel } from "./binView";

const SHARP_NAMES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
];
const FLAT_NAMES = [
  "C",
  "Db",
  "D",
  "Eb",
  "E",
  "F",
  "Gb",
  "G",
  "Ab",
  "A",
  "Bb",
  "B",
];

interface UploadState {
  active: boolean;
  progress: number;
  message: string;
  error: string;
}

type AnalysisSource = PartKind;

interface AnalysisState {
  active: boolean;
  source: AnalysisSource;
  result: KeyAnalysisResult | null;
  error: string;
}

interface RowDetection {
  active: boolean;
  result: KeyAnalysisResult | null;
  error: string;
}

/** The stored audio key a saved song holds for one part. */
function songPartKey(song: Song, kind: PartKind): string {
  return (
    (kind === "track"
      ? song.instrumental
      : kind === "vocals"
        ? song.vocals
        : song.guitar) ?? ""
  );
}

export interface KeyPair {
  tonic: number | null;
  audioTonic: number | null;
}

/** The MP3 key a song stores: null when it is the same as the performance key. */
export function storedAudioTonic(tonic: number | null, audioTonic: number | null): number | null {
  return tonic === null || audioTonic === tonic ? null : audioTonic;
}

/** The key fields a draft starts with when a saved song reopens. */
export function draftKeysFromSong(song: Pick<Song, "tonic" | "audioTonic">): KeyPair {
  return { tonic: song.tonic, audioTonic: song.audioTonic ?? null };
}

/** Performance key select: empty means "Same as MP3 key". */
export function choosePerformanceKey(current: KeyPair, value: string): KeyPair {
  const mp3 = current.audioTonic ?? current.tonic;
  if (value === "") return { tonic: mp3, audioTonic: null };
  const tonic = Number(value);
  return { tonic, audioTonic: mp3 === null || mp3 === tonic ? null : mp3 };
}

/** MP3 key select: empty means "Not set"; also says when the performance select goes back to "Same as MP3 key". */
export function chooseMp3Key(
  current: KeyPair,
  value: string,
): KeyPair & { clearPerformanceSelect: boolean } {
  const mp3 = value === "" ? null : Number(value);
  const same = current.audioTonic === null || current.audioTonic === current.tonic;
  if (same || mp3 === null) {
    return { tonic: mp3, audioTonic: null, clearPerformanceSelect: true };
  }
  return {
    tonic: current.tonic,
    audioTonic: mp3 === current.tonic ? null : mp3,
    clearPerformanceSelect: false,
  };
}

interface DraftTrack {
  /** Stable DOM slot for this row while the editor is open. */
  slot: string;
  name: string;
  key: string;
  upload: UploadState;
}

interface Draft {
  kind: "song" | "reference";
  isNew: boolean;
  id: string;
  title: string;
  singersText: string;
  tonic: number | null;
  /** Key the MP3s are recorded in when it differs from the performance key; null = same. */
  audioTonic: number | null;
  startPc?: number;
  breakAfter?: boolean;
  mode: KeyMode;
  instrumental: string;
  vocals: string;
  guitar: string;
  duration: number;
  lyrics: string;
  transition: boolean;
  /** Optional cut length typed by the user (m:ss or minutes); applied to every MP3 picked. Not saved. */
  cutText?: string;
  uploads: Record<PartKind, UploadState>;
  /** Named tracks of a reference song; unused for normal songs. */
  tracks: DraftTrack[];
}

function idleUpload(): UploadState {
  return { active: false, progress: 0, message: "", error: "" };
}

function idleUploads(): Record<PartKind, UploadState> {
  return { vocals: idleUpload(), guitar: idleUpload(), track: idleUpload() };
}

function anyUploadActive(draft: Draft): boolean {
  if (draft.kind === "reference") return draft.tracks.some((track) => track.upload.active);
  return PART_ORDER.some((kind) => draft.uploads[kind].active);
}

/** The stored audio key a draft holds for one part. */
function draftKey(draft: Draft, kind: PartKind): string {
  return kind === "track"
    ? draft.instrumental
    : kind === "vocals"
      ? draft.vocals
      : draft.guitar;
}

function setDraftKey(draft: Draft, kind: PartKind, key: string): void {
  if (kind === "track") draft.instrumental = key;
  else if (kind === "vocals") draft.vocals = key;
  else draft.guitar = key;
}

interface UploadTarget {
  key: string;
  state: UploadState;
  required: boolean;
  label: string;
  setKey: (key: string) => void;
  setState: (state: UploadState) => void;
}

/** One upload slot: a normal song part, or a named track of a reference song. */
function uploadTarget(draft: Draft, slot: string): UploadTarget | null {
  if (draft.kind === "reference") {
    const index = draft.tracks.findIndex((track) => track.slot === slot);
    const track = draft.tracks[index];
    if (!track) return null;
    return {
      get key() {
        return track.key;
      },
      get state() {
        return track.upload;
      },
      required: index === 0,
      label: track.name.trim() || `Track ${index + 1}`,
      setKey: (key) => {
        track.key = key;
      },
      setState: (state) => {
        track.upload = state;
      },
    };
  }
  const kind = slot as PartKind;
  if (!PART_ORDER.includes(kind)) return null;
  return {
    get key() {
      return draftKey(draft, kind);
    },
    get state() {
      return draft.uploads[kind];
    },
    required: kind === REQUIRED_PART,
    label: PART_LABEL[kind],
    setKey: (key) => setDraftKey(draft, kind, key),
    setState: (state) => {
      draft.uploads[kind] = state;
    },
  };
}

function draftToReference(draft: Draft): ReferenceSong {
  const tracks = draft.tracks
    .filter((track) => track.key)
    .map((track, index) => ({
      name: track.name.trim().slice(0, 80) || `Track ${index + 1}`,
      key: track.key,
    }));
  return {
    id: draft.id,
    title: draft.title.trim().slice(0, 200),
    tracks,
    duration: draft.duration,
    tonic: draft.tonic,
    audioTonic: storedAudioTonic(draft.tonic, draft.audioTonic),
    mode: draft.tonic === null ? null : draft.mode,
    lyrics: draft.lyrics,
  };
}

function referenceWarningsHtml(draft: Draft): string {
  const missing: string[] = [];
  if (!draft.tracks[0]?.key) missing.push("track");
  if (draft.tonic === null || draft.mode === null) missing.push("key");
  return missing
    .map((field) => `<span class="warning">${icon(icons.alert, 14)} Missing ${field}</span>`)
    .join("");
}

function draftWarningsHtml(draft: Draft): string {
  return draft.kind === "reference" ? referenceWarningsHtml(draft) : warningsHtml(draftToSong(draft));
}

function parseSingers(text: string): string[] {
  return text
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}

function draftToSong(draft: Draft): Song {
  return {
    id: draft.id,
    title: draft.title.trim(),
    singers: parseSingers(draft.singersText),
    tonic: draft.tonic,
    audioTonic: storedAudioTonic(draft.tonic, draft.audioTonic),
    mode: draft.tonic === null ? null : draft.mode,
    instrumental: draft.instrumental,
    vocals: draft.vocals,
    guitar: draft.guitar,
    duration: draft.duration,
    lyrics: draft.lyrics,
    transition: draft.transition,
    ...(draft.startPc !== undefined ? { startPc: draft.startPc } : {}),
    ...(draft.breakAfter && !draft.transition ? { breakAfter: true } : {}),
  };
}

function missingFields(song: Song): string[] {
  const missing: string[] = [];
  if (!song.vocals) missing.push("vocals");
  if (song.tonic === null || song.mode === null) missing.push("key");
  if (song.singers.length === 0) missing.push("singers");
  return missing;
}

function warningsHtml(song: Song): string {
  return missingFields(song)
    .map(
      (field) =>
        `<span class="warning">${icon(icons.alert, 14)} Missing ${field}</span>`,
    )
    .join("");
}

function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `song-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

let trackSerial = 0;
function nextTrackSlot(): string {
  trackSerial++;
  return `ref-${trackSerial}`;
}

function referenceId(): string {
  if (typeof crypto.randomUUID === "function") return `ref-${crypto.randomUUID()}`;
  return `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function noteNames(accidentals: Accidentals): string[] {
  return accidentals === "flat" ? FLAT_NAMES : SHARP_NAMES;
}

export function mountAdmin(root: HTMLElement): () => void {
  let alive = true;
  let startTone: RootTone | null = null;
  const medleyPanel = createMedleyPanel(() => password);
  const finalPanel = createFinalPanel(() => password);
  const binPanel = createBinPanel({
    password: () => password,
    set: () => set,
    save: (next, message) => commitSet(next, message),
  });
  let password = getStoredPassword();
  let set: OrpheusSet | null = null;
  let loading = false;
  let loadError = "";
  let offlineCopy = false;
  /** True once the set on screen has come from the server: the saved copy is for reading only. */
  let verified = false;
  let error = "";
  let notice = "";
  let busy = false;
  const openFolds = new Set<string>();
  type Tab = "songs" | "singers" | "bin" | "settings";
  let tab: Tab = "songs";
  /** Where the next new song goes, when it was added from Insert here or Add member. */
  let pending: { after: string | null; join: boolean; beforeBreak?: boolean } | undefined;
  let editing: Draft | null = null;
  let references: ReferenceSong[] | null = null;
  let refsLoading = false;
  let refsError = "";
  let renamingReference: string | null = null;
  let renamingText = "";
  const uploadTokens = new Map<string, number>();
  /** Stops the request itself, so a cancelled upload does not carry on and leave an unused file behind. */
  const uploadStops = new Map<string, AbortController>();
  let uploadSerial = 0;
  const beginUpload = (slot: string): number => {
    const token = ++uploadSerial;
    uploadTokens.set(slot, token);
    uploadStops.get(slot)?.abort();
    uploadStops.set(slot, new AbortController());
    return token;
  };
  const isCurrentUpload = (slot: string, token: number): boolean =>
    uploadTokens.get(slot) === token;
  const cancelUploads = (slot?: string): void => {
    for (const [name, stop] of uploadStops) {
      if (slot && name !== slot) continue;
      stop.abort();
      uploadStops.delete(name);
    }
    if (slot) uploadTokens.delete(slot);
    else uploadTokens.clear();
  };
  let loadToken = 0;
  let analysis: AnalysisState | null = null;
  let analysisController: AbortController | null = null;
  let analysisToken = 0;
  /** The "Process songs" run: its stop handle while it works, and what to show. */
  let processing: AbortController | null = null;
  let processText = "";
  let beatText = "";
  let chordText = "";
  let beatPulse: Pulse = { done: 0, slowAfter: 15_000, stuckAfter: 45_000 };
  let chordPulse: Pulse = { done: 0, slowAfter: 15_000, stuckAfter: 45_000 };
  let beatPulsedAt = 0;
  let chordPulsedAt = 0;
  let beatDone = true;
  let chordDone = true;
  let restartWanted = false;

  /** Song ids whose detail panel is open on the dashboard list. */
  const expanded = new Set<string>();
  /** Key detections run from the list, kept while the dashboard is open. Keyed by song, part and stored file. */
  const detections = new Map<string, RowDetection>();
  const detectControllers = new Map<string, AbortController>();

  /** A card of its own: the button, and while it runs, both worklists side by side with their own progress. */
  function processCardHtml(current: OrpheusSet): string {
    const listed = withReferences(current, references ?? readCachedReferences());
    const beats = beatItems(listed).length;
    const chords = chordItems(listed).length;
    const missing = beats + chords;
    const phone = !canGenerate();
    const log = `<p class="process-log" id="beats-text" role="status">${esc(processText)}</p>`;
    if (processing)
      return `<section class="card process-card running">
        <div class="process-shapes" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
        <p class="process-state" id="process-state" role="status"></p>
        <div class="process-rows">
          <div class="process-row">
            <span class="process-label">Beats</span>
            <div class="progress process-bar"><span id="beat-bar"></span></div>
            <p class="process-log" id="beat-status" role="status">${esc(beatText)}</p>
          </div>
          <div class="process-row">
            <span class="process-label">Chords</span>
            <div class="progress process-bar"><span id="chord-bar"></span></div>
            <p class="process-log" id="chord-status" role="status">${esc(chordText)}</p>
          </div>
        </div>
        <p class="process-hint" id="process-hint"></p>
        <div class="process-buttons">
          <button type="button" class="btn small-btn" data-action="restart-process" hidden>${icon(icons.retry, 16)} <span>Restart</span></button>
          <button type="button" class="btn small-btn" data-action="stop-process">${icon(icons.close, 16)} <span>Stop</span></button>
        </div>
      </section>`;
    // the button's own words say why it cannot be pressed
    const count = [beats ? `${beats} beat${beats === 1 ? "" : "s"}` : "", chords ? `${chords} chord${chords === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
    const label = !missing ? "All songs processed" : phone ? "Process songs on a laptop" : `Process songs (${count})`;
    return `<section class="card process-card">
        <button type="button" class="${missing && !phone ? "primary" : "btn"}" data-action="process" ${busy || offlineCopy || phone || !missing ? "disabled" : ""}>${icon(icons.metronome, 20)} <span>${label}</span></button>
        ${processText ? log : ""}
      </section>`;
  }

  const HEALTH_WORDS = {
    working: ["Working normally", "Keep this tab open."],
    slow: ["Slower than usual", "Still waiting. Give it a little longer."],
    stuck: ["Stuck", "Restart carries on from the last saved song."],
  } as const;

  /** Brings the running card up to date; called every second, so a silent run shows itself. */
  function paintProcess(): void {
    const card = root.querySelector<HTMLElement>(".process-card.running");
    if (!card) return;
    const now = Date.now();
    const beatQuiet = now - beatPulsedAt;
    const chordQuiet = now - chordPulsedAt;
    const beatState = beatDone ? "done" : health(beatQuiet, beatPulse);
    const chordState = chordDone ? "done" : health(chordQuiet, chordPulse);
    const active = [beatState, chordState].filter((value): value is "working" | "slow" | "stuck" => value !== "done");
    const state: "working" | "slow" | "stuck" | "done" = active.includes("stuck") ? "stuck" : active.includes("slow") ? "slow" : active.length ? "working" : "done";
    const put = (selector: string, text: string): void => {
      const el = card.querySelector(selector);
      if (el && el.textContent !== text) el.textContent = text; // unchanged text is not read out again
    };
    if (state === "done") {
      card.dataset.health = "working";
      put("#process-state", "Finishing");
      put("#process-hint", "");
    } else {
      const [word, hint] = HEALTH_WORDS[state];
      const quiet = Math.max(beatDone ? 0 : beatQuiet, chordDone ? 0 : chordQuiet);
      card.dataset.health = state;
      put("#process-state", word);
      put("#process-hint", state === "working" ? hint : `No progress for ${ago(quiet)}. ${hint}`);
    }
    const setBar = (selector: string, pulse: Pulse): void => {
      const el = card.querySelector<HTMLElement>(selector);
      if (el) el.style.width = `${Math.round(Math.max(0, Math.min(1, pulse.done)) * 100)}%`;
    };
    setBar("#beat-bar", beatPulse);
    setBar("#chord-bar", chordPulse);
    card.querySelector<HTMLElement>('[data-action="restart-process"]')!.hidden = state !== "stuck";
  }

  async function runProcess(): Promise<void> {
    if (!set || processing) return;
    const controller = new AbortController();
    processing = controller;
    processText = "";
    beatText = "";
    chordText = "";
    beatPulse = { done: 0, slowAfter: 15_000, stuckAfter: 45_000 };
    chordPulse = { done: 0, slowAfter: 15_000, stuckAfter: 45_000 };
    beatPulsedAt = Date.now();
    chordPulsedAt = Date.now();
    beatDone = false;
    chordDone = false;
    render();
    const ticking = window.setInterval(paintProcess, 1000);
    const setStatus = (which: "beat" | "chord", text: string): void => {
      if (which === "beat") beatText = text;
      else chordText = text;
      const el = document.getElementById(which === "beat" ? "beat-status" : "chord-status");
      if (el && alive) el.textContent = text;
    };
    try {
      // the list is read again, so songs done elsewhere since the page opened are skipped
      const fresh = await loadSet();
      if (!alive) return;
      if (fresh.offline) {
        processText = "No connection to the server.";
        return;
      }
      set = fresh.set;
      const listed = withReferences(fresh.set, (await loadReferences()).references);
      if (!alive) return;
      const beats = beatItems(listed);
      const chords = chordItems(listed);
      const audio = createAudioCache();
      if (!beats.length) {
        beatDone = true;
        beatPulse = { ...beatPulse, done: 1 };
        setStatus("beat", "Nothing to do.");
      }
      if (!chords.length) {
        chordDone = true;
        chordPulse = { ...chordPulse, done: 1 };
        setStatus("chord", "Nothing to do.");
      }
      const beatTask = beats.length
        ? (async () => {
            try {
              const result = await processBeats(
                beats,
                controller.signal,
                (text) => setStatus("beat", text),
                (pulse) => {
                  beatPulse = pulse;
                  beatPulsedAt = Date.now();
                  paintProcess();
                },
                { audio },
              );
              if (set && alive)
                set = {
                  ...set,
                  analysis: {
                    ...set.analysis,
                    ...Object.fromEntries(
                      Object.entries(result.saved).map(([id, grid]) => [id, { ...set?.analysis?.[id], grid }]),
                    ),
                  },
                };
              return processSummary(result);
            } catch {
              return "Beat processing failed. Try again.";
            } finally {
              beatDone = true;
              beatPulse = { ...beatPulse, done: 1 };
              paintProcess();
            }
          })()
        : Promise.resolve("");
      const chordTask = chords.length
        ? (async () => {
            try {
              const result = await processChords(
                chords,
                controller.signal,
                (text) => setStatus("chord", text),
                (pulse) => {
                  chordPulse = pulse;
                  chordPulsedAt = Date.now();
                  paintProcess();
                },
                { audio },
              );
              if (set && alive)
                set = {
                  ...set,
                  analysis: {
                    ...set.analysis,
                    ...Object.fromEntries(
                      Object.entries(result.saved).map(([id, heard]) => [id, { ...set?.analysis?.[id], heard }]),
                    ),
                  },
                };
              return chordSummary(result);
            } catch {
              return "Chord processing failed. Try again.";
            } finally {
              chordDone = true;
              chordPulse = { ...chordPulse, done: 1 };
              paintProcess();
            }
          })()
        : Promise.resolve("");
      // The worklists are independent: a failure in one never discards the other's saved results.
      const [beatResult, chordResult] = await Promise.all([beatTask, chordTask]);
      processText = [beatResult, chordResult].filter(Boolean).join(" ");
    } catch {
      processText = "Something went wrong. Try again.";
    } finally {
      window.clearInterval(ticking);
      processing = null;
      if (alive) render();
      if (restartWanted) {
        restartWanted = false;
        if (alive) void runProcess();
      }
    }
  }

  function detectionId(song: Song, kind: PartKind): string {
    return `${song.id}|${kind}|${songPartKey(song, kind)}`;
  }

  function detectionHtml(
    song: Song,
    kind: PartKind,
    current: OrpheusSet,
  ): string {
    const state = detections.get(detectionId(song, kind));
    const name = PART_LABEL[kind];
    const id = esc(song.id);
    const run = (label: string): string =>
      `<button type="button" class="btn small-btn" data-action="detect-part" data-id="${id}" data-kind="${kind}" ${busy ? "disabled" : ""}>${label}</button>`;
    let result = "";
    let action = run("Detect key");
    if (state?.active) {
      result = `<span class="detect-working"><span class="analysis-spinner" aria-hidden="true">${icon(icons.loader, 16)}</span> Analyzing…</span>`;
      action = `<button type="button" class="btn small-btn" data-action="cancel-detect" data-id="${id}" data-kind="${kind}">Cancel</button>`;
    } else if (state?.error) {
      result = `<span class="detect-bad">${esc(state.error)}</span>`;
      action = run("Try again");
    } else if (state?.result) {
      const found = state.result;
      if (found.status === "inconclusive") {
        const why =
          found.reason === "too-short"
            ? "clip too short"
            : found.reason === "too-quiet"
              ? "too quiet"
              : "no clear tonal content";
        result = `<span class="muted">Couldn't tell: ${why}</span>`;
      } else {
        const heard = song.audioTonic ?? song.tonic;
        const compare = describeKeyComparison(
          found.best,
          heard === null || song.mode === null
            ? null
            : { tonic: heard, mode: song.mode },
          current.accidentals,
        );
        result = `<strong class="key-chip">${esc(keyLabel(found.best, current.accidentals))}</strong> <span class="muted small">· also fits ${esc(keyLabel(found.runnerUp, current.accidentals))} · ${found.confidence} confidence</span>${
          compare.note
            ? `<div class="detect-note${compare.mismatch ? " mismatch" : ""}">${esc(compare.note)}</div>`
            : ""
        }`;
      }
      action = run("Detect again");
    } else {
      result = '<span class="muted">Not checked</span>';
    }
    const file = `<a class="icon-btn" href="${esc(audioUrl(songPartKey(song, kind)))}" download="${esc(`${song.title || "Untitled"} - ${name}.mp3`)}" aria-label="Download ${name} MP3" title="Download MP3">${icon(icons.download, 18)}</a>`;
    return `<div class="track-row" data-detect="${id}|${kind}">
      <span class="track-icon" aria-hidden="true">${icon(TRACK_ICON[kind], 18)}</span>
      <div class="track-main"><span class="track-name">${name}</span><div class="detect-result">${result}</div></div>
      ${action}${file}
    </div>`;
  }

  const TRACK_ICON: Record<PartKind, (typeof icons)["mic"]> = {
    vocals: icons.mic,
    guitar: icons.guitar,
    track: icons.music,
  };

  function songDetailHtml(song: Song, current: OrpheusSet): string {
    const parts = PART_ORDER.filter((kind) => songPartKey(song, kind));
    const detect = parts.length
      ? `<div class="track-list">${parts.map((kind) => detectionHtml(song, kind, current)).join("")}</div>`
      : "";
    const sid = esc(song.id);
    const title = esc(song.title || "Untitled");
    const toolbar = `<div class="song-toolbar">
      <button type="button" class="btn small-btn primary" data-action="edit" data-id="${sid}" aria-label="Edit ${title}" ${busy ? "disabled" : ""}>${icon(icons.edit, 16)} <span>Edit</span></button>
      ${memberOf(current, song.id) ? `<button type="button" class="btn small-btn" data-action="separate" data-id="${sid}" aria-label="Take ${title} out of its Mashup" ${busy ? "disabled" : ""}>${icon(icons.link, 16)} <span>Separate</span></button>` : ""}
      <button type="button" class="btn small-btn" data-action="hide" data-id="${sid}" aria-label="Save ${title} for later" ${busy ? "disabled" : ""}>${icon(icons.pause, 16)} <span>Later</span></button>
      <button type="button" class="btn small-btn danger" data-action="delete" data-id="${sid}" aria-label="Delete ${title}" ${busy ? "disabled" : ""}>${icon(icons.trash, 16)} <span>Delete</span></button>
    </div>`;
    return `<div class="song-detail" id="detail-${sid}">${toolbar}${detect}</div>`;
  }

  function refreshDetections(songId: string): void {
    if (!alive || !set) return;
    const song = set.songs.find((item) => item.id === songId);
    const panel = Array.from(
      root.querySelectorAll<HTMLElement>(".song-detail"),
    ).find((el) => el.id === `detail-${songId}`);
    if (!song || !panel) return;
    panel.outerHTML = songDetailHtml(song, set);
    const fresh = Array.from(
      root.querySelectorAll<HTMLElement>(".song-detail"),
    ).find((el) => el.id === `detail-${songId}`);
    if (fresh) {
      attachSetActions(fresh);
      bindDetectActions(fresh);
      lockUnverified();
    }
  }

  function bindDetectActions(scope: ParentNode): void {
    scope
      .querySelectorAll<HTMLButtonElement>(
        '[data-action="detect-part"], [data-action="cancel-detect"]',
      )
      .forEach((button) => {
        button.addEventListener("click", () => {
          const id = button.dataset.id;
          const kind = button.dataset.kind as PartKind | undefined;
          const song = set?.songs.find((item) => item.id === id);
          if (!song || !kind) return;
          if (button.dataset.action === "cancel-detect") {
            detectControllers.get(detectionId(song, kind))?.abort();
            return;
          }
          startDetection(song, kind);
        });
      });
  }

  function startDetection(song: Song, kind: PartKind): void {
    const storageKey = songPartKey(song, kind);
    if (!alive || busy || !storageKey) return;
    const id = detectionId(song, kind);
    if (detections.get(id)?.active) return;
    const controller = new AbortController();
    detectControllers.set(id, controller);
    detections.set(id, { active: true, result: null, error: "" });
    refreshDetections(song.id);
    void (async () => {
      try {
        const [bytes, client] = await Promise.all([
          fetchAudioBytes(storageKey),
          lazyImport(() => import("./keyAudioClient")),
        ]);
        const result = await client.analyzeAudioBytes(bytes, {
          a4: set?.a4 ?? 440,
          signal: controller.signal,
        });
        detections.set(id, { active: false, result, error: "" });
      } catch (caught) {
        if (caught instanceof DOMException && caught.name === "AbortError")
          detections.delete(id);
        else
          detections.set(id, {
            active: false,
            result: null,
            error: `Couldn't analyze this audio. [${errorCode(caught)}] ${caught instanceof Error ? caught.message.slice(0, 120) : ""}`,
          });
      } finally {
        detectControllers.delete(id);
        refreshDetections(song.id);
      }
    })();
  }

  function clearAnalysis(): void {
    analysisToken++;
    analysisController?.abort();
    analysisController = null;
    analysis = null;
  }

  function draftAudioParts(draft: Draft): { key: string; weight: number }[] {
    if (draft.kind === "reference") {
      return draft.tracks.filter((track) => track.key).map((track, index) => ({
        key: track.key,
        weight: index === 0 ? 1 : 0.5,
      }));
    }
    return (["instrumental", "guitar", "vocals"] as const)
      .map((field) => ({
        key: draft[field],
        weight: field === "vocals" ? 0.5 : 1,
      }))
      .filter((part): part is { key: string; weight: number } => !!part.key);
  }

  function analysisStatusHtml(draft: Draft, current: OrpheusSet): string {
    if (!analysis) return "";
    if (analysis.active) {
      return `<div class="analysis-line analyzing"><span class="analysis-spinner" aria-hidden="true">${icon(icons.loader, 16)}</span><span>Analyzing…</span></div>`;
    }
    if (analysis.error)
      return `<div class="analysis-line">${esc(analysis.error)}</div>`;
    const result = analysis.result;
    if (!result) return "";
    if (result.status === "inconclusive") {
      const detail =
        result.reason === "too-short"
          ? "the clip is too short"
          : result.reason === "too-quiet"
            ? "it is too quiet"
            : "not enough clear tonal content";
      return `<div class="analysis-line">Couldn't tell — ${detail}.</div>`;
    }
    const detected = keyLabel(result.best, current.accidentals);
    // The analysis hears the MP3, so compare it with the key the MP3 is in, not the performance key.
    const heardTonic = draft.audioTonic ?? draft.tonic;
    const draftKey: KeyGuess | null =
      heardTonic === null ? null : { tonic: heardTonic, mode: draft.mode };
    const comparison = describeKeyComparison(
      result.best,
      draftKey,
      current.accidentals,
    );
    const sourcePrefix =
      analysis.source === "track" ? "" : `${PART_LABEL[analysis.source]} · `;
    return `<div class="analysis-result">
      <div class="analysis-line">${sourcePrefix}<strong>${esc(detected)}</strong> <span class="muted">· ${result.confidence}</span></div>
      ${comparison.note ? `<div class="analysis-note${comparison.mismatch ? " mismatch" : ""}">${esc(comparison.note)}</div>` : ""}
    </div>`;
  }

  function analysisActionsHtml(draft: Draft): string {
    if (analysis?.active) {
      return `<button type="button" class="btn small-btn analysis-btn" data-action="cancel-analysis">Cancel</button>`;
    }
    const disabled = busy || anyUploadActive(draft) ? "disabled" : "";
    if (!draftAudioParts(draft).length) return "";
    return `<button type="button" class="btn small-btn analysis-btn" data-action="check-key" ${disabled}>Check key</button>`;
  }

  function analysisHtml(draft: Draft, current: OrpheusSet): string {
    const status = analysisStatusHtml(draft, current);
    const actions = analysisActionsHtml(draft);
    return `<div class="key-analysis" id="key-analysis"${status || actions ? "" : " hidden"}>
      <div class="analysis-status" id="analysis-status" role="status" aria-live="polite" aria-atomic="true">${status}</div>
      <div class="analysis-actions" id="analysis-actions">${actions}</div>
    </div>`;
  }

  function refreshAnalysis(): void {
    if (!alive) return;
    const holder = document.getElementById("key-analysis");
    const statusEl = document.getElementById("analysis-status");
    const actionsEl = document.getElementById("analysis-actions");
    if (!holder || !statusEl || !actionsEl || !editing || !set) return;
    const status = analysisStatusHtml(editing, set);
    const actions = analysisActionsHtml(editing);
    statusEl.innerHTML = status;
    actionsEl.innerHTML = actions;
    holder.hidden = !status && !actions;
    bindAnalysisActions(root);
  }

  function handleAnalysisAction(action: string): boolean {
    if (action === "cancel-analysis") {
      if (!analysis?.active) return true;
      clearAnalysis();
      refreshAnalysis();
      return true;
    }
    if (action !== "check-key") return false;
    if (!editing || !set || busy) return true;
    const draft = editing;
    const parts = draftAudioParts(draft);
    if (parts.length === 0) return true;
    startAnalysis(draft, "track", async () => {
      // A recording that cannot be loaded is skipped; the others still give an answer.
      const loaded = await Promise.allSettled(
        parts.map(async (part) => ({
          bytes: await fetchAudioBytes(part.key),
          weight: part.weight,
        })),
      );
      const ok = loaded.flatMap((item) =>
        item.status === "fulfilled" ? [item.value] : [],
      );
      if (ok.length === 0) {
        const first = loaded.find(
          (item): item is PromiseRejectedResult => item.status === "rejected",
        );
        throw first?.reason ?? new Error("No audio could be loaded.");
      }
      return ok;
    });
    return true;
  }

  function bindAnalysisActions(scope: ParentNode): void {
    scope
      .querySelectorAll<HTMLButtonElement>(
        '[data-action="check-key"], [data-action="check-vocals"], [data-action="check-guitar"], [data-action="cancel-analysis"]',
      )
      .forEach((button) => {
        button.addEventListener("click", () => {
          const action = button.dataset.action;
          if (action) handleAnalysisAction(action);
        });
      });
  }

  function startAnalysis(
    draft: Draft,
    source: AnalysisSource,
    loadParts: () => Promise<{ bytes: ArrayBuffer; weight: number }[]>,
  ): void {
    if (!alive || editing !== draft) return;
    clearAnalysis();
    const token = ++analysisToken;
    const controller = new AbortController();
    analysisController = controller;
    analysis = { active: true, source, result: null, error: "" };
    refreshAnalysis();
    void (async () => {
      const isCurrent = () =>
        alive && editing === draft && token === analysisToken;
      try {
        const [parts, client] = await Promise.all([
          loadParts(),
          lazyImport(() => import("./keyAudioClient")),
        ]);
        if (!isCurrent()) return;
        const result = await client.analyzeParts(parts, {
          a4: set?.a4 ?? 440,
          signal: controller.signal,
        });
        if (!isCurrent()) return;
        analysis = { active: false, source, result, error: "" };
        analysisController = null;
        refreshAnalysis();
      } catch (caught) {
        if (!isCurrent()) return;
        analysisController = null;
        if (caught instanceof DOMException && caught.name === "AbortError") {
          analysis = null;
        } else {
          analysis = {
            active: false,
            source,
            result: null,
            error: `Couldn't analyze this audio. [${errorCode(caught)}] ${caught instanceof Error ? caught.message.slice(0, 120) : ""}`,
          };
        }
        refreshAnalysis();
      }
    })();
  }

  function rubatoCardHtml(): string {
    const phone = !canGenerate();
    return `<section class="card" id="rubato-card">
      <h2>Chord model</h2>
      <p class="muted small" id="rubato-status" role="status">Checking…</p>
      ${
        phone
          ? '<p class="muted small">Set this up on a laptop.</p>'
          : `<p class="muted small">Rubato bundle ZIP. Stays on this device.</p>
        <input type="file" id="rubato-file" data-rubato-file accept=".zip,application/zip" hidden />
        <div class="lyrics-actions">
          <button type="button" class="btn small-btn" data-action="rubato-import">${icon(icons.upload, 16)} <span>Import chord model</span></button>
          <button type="button" class="btn small-btn danger" data-action="rubato-remove" hidden>${icon(icons.trash, 16)} <span>Remove</span></button>
        </div>`
      }
    </section>`;
  }

  function paintRubato(state: "ready" | "missing" | "damaged" | "busy" | "message", text = ""): void {
    const status = root.querySelector<HTMLElement>("#rubato-status");
    if (!status) return;
    const remove = root.querySelector<HTMLButtonElement>('[data-action="rubato-remove"]');
    const importing = root.querySelector<HTMLButtonElement>('[data-action="rubato-import"]');
    if (importing) importing.disabled = state === "busy";
    if (state === "busy") {
      status.textContent = text || "Working.";
      if (remove) remove.hidden = true;
    } else if (state === "ready") {
      status.textContent = "Ready. Stored on this device only.";
      if (remove) remove.hidden = false;
    } else if (state === "damaged") {
      status.textContent = "Damaged. Import the bundle again.";
      if (remove) remove.hidden = false;
    } else if (state === "missing") {
      status.textContent = "Not set up.";
      if (remove) remove.hidden = true;
    } else {
      status.textContent = text || "Not set up.";
      if (remove) remove.hidden = true;
    }
  }

  async function refreshRubatoCard(): Promise<void> {
    if (!root.querySelector("#rubato-card")) return;
    try {
      const { rubatoStatus } = await lazyImport(() => import("./rubatoBundle"));
      const info = await rubatoStatus();
      if (!alive || !root.querySelector("#rubato-card")) return;
      paintRubato(info.state);
    } catch {
      if (alive && root.querySelector("#rubato-card")) paintRubato("message", "Could not read the chord model.");
    }
  }

  async function importRubatoFile(file: File): Promise<void> {
    if (!alive) return;
    paintRubato("busy", "Importing the chord model.");
    try {
      const { importRubatoBundle } = await lazyImport(() => import("./rubatoBundle"));
      const result = await importRubatoBundle(file);
      if (!alive) return;
      if (result.ok) paintRubato("ready");
      else paintRubato("message", result.message);
    } catch {
      if (alive) paintRubato("message", "Could not use the chord model. Import the Rubato bundle again.");
    }
  }

  async function removeRubatoModel(): Promise<void> {
    if (!alive) return;
    paintRubato("busy", "Removing the chord model.");
    try {
      const { removeRubatoBundle } = await lazyImport(() => import("./rubatoBundle"));
      await removeRubatoBundle();
      if (alive) paintRubato("missing");
    } catch {
      if (alive) paintRubato("message", "Could not remove the chord model.");
    }
  }

  function render(): void {
    if (!alive) return;
    const status = `${offlineCopy ? `<div class="offline-banner" role="status"><span class="offline-dot" aria-hidden="true"></span><span>Offline · showing your saved set. Connect to save changes.</span>${retryButton()}</div>` : ""}
      ${!verified && !offlineCopy && set && !loading ? `<div class="checking muted small" role="status">Checking for changes…</div>` : ""}
      ${loadError ? `<div class="error">${icon(icons.alert, 16)} ${esc(loadError)}</div>` : ""}`;
    let body = "";
    if (loading)
      body = `<section class="card row muted">${icon(icons.loader)} Loading set…</section>`;
    else if (!set)
      body = `<section class="card"><h2>Trainer sign in</h2>${passwordForm("Sign in")}</section>`;
    else body = renderSet(set);

    root.innerHTML =
      topBar("admin") + `<main class="page admin-page">${status}${body}</main>`;
    attachPasswordForm();
    paintProcess();
    // Not reload(): that blanks the page, which a failed retry shouldn't do.
    bindRetry(root, async () => {
      const latest = await loadSet();
      if (!alive || latest.offline) return;
      set = latest.set;
      offlineCopy = false;
      verified = true;
      render();
    });

    if (!set) return;
    attachSetActions();
    bindDrag();
    root.querySelector<HTMLInputElement>("#restore-file")?.addEventListener("change", (event) => {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      input.value = "";
      if (file) void restoreFromFile(file);
    });
    const slot = root.querySelector("#medley-slot");
    if (slot && set) {
      slot.replaceWith(medleyPanel.element); // the same node each time, so uploads in progress survive
      medleyPanel.update(set.songs, set.later);
    }
    const finalSlot = root.querySelector("#final-slot");
    if (finalSlot && set) {
      finalSlot.replaceWith(finalPanel.element);
      finalPanel.update(set.songs, set.later);
    }
    const bin = root.querySelector("#bin-slot");
    if (bin) {
      binPanel.element.open = true; // the tab is the fold
      bin.replaceWith(binPanel.element);
      binPanel.refresh();
    }
    bindDetectActions(root);
    if (tab === "settings") void refreshRubatoCard();
    lockUnverified();
  }

  const lastBackup = (): string => {
    try {
      return localStorage.getItem("orpheus.lastBackup") ?? "";
    } catch {
      return "";
    }
  };

  const backupProgress = (text: string): void => {
    const line = root.querySelector("#backup-progress");
    if (line) line.textContent = text;
  };

  /** Everything, audio included, as one zip. Written straight to a file where the browser allows it. */
  async function downloadFullBackup(): Promise<void> {
    try {
      const stamp = new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", "-");
      const target = await openBackupTarget(`Orpheus backup ${stamp}.zip`); // asks where to save, so it runs first
      const result = await buildBackup(password, target, backupProgress);
      try {
        localStorage.setItem("orpheus.lastBackup", new Date().toLocaleString());
      } catch {
        /* the date is only a reminder */
      }
      notice = result.missing.length
        ? `Backup saved, but ${result.missing.length} audio file${result.missing.length === 1 ? "" : "s"} could not be read.`
        : `Backup saved: ${result.audio} audio file${result.audio === 1 ? "" : "s"} and all your data.`;
      error = "";
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return; // the save dialog was closed
      error = `Backup failed. ${cause instanceof Error ? cause.message : ""}`.trim();
      notice = "";
    }
    render();
  }

  /** Puts a backup file back. Nothing visible changes until the whole file has been read and checked. */
  async function restoreFromFile(file: File): Promise<void> {
    const ok = window.confirm(`Restore "${file.name}"? This replaces the songs, chords, markers, beats and lyrics that are saved now with the ones in the backup, and removes edits made after it. What is there now is kept once as a safety copy on the server.`);
    if (!ok) return;
    busy = true;
    render();
    try {
      const result = await restoreBackup(file, password, backupProgress);
      busy = false;
      const lost = result.missing.length;
      const { set: fresh } = await loadSet();
      set = fresh;
      saveSavedSet(fresh);
      notice = lost
        ? `Restored, but ${lost} audio file${lost === 1 ? " was" : "s were"} not in the backup or on the server.`
        : `Restored ${fresh.songs.length} songs and ${result.audio} audio file${result.audio === 1 ? "" : "s"}.`;
      error = "";
    } catch (cause) {
      error = `Restore failed. ${cause instanceof Error ? cause.message : ""}`.trim();
      notice = "";
    }
    busy = false;
    render();
  }

  const memberOf = (current: OrpheusSet, id: string): boolean =>
    toBlocks(current.songs).some((block) => block.songs.length > 1 && block.songs.some((song) => song.id === id));

  const handleHtml = (song: Song): string =>
    `<button type="button" class="drag-handle" data-drag data-id="${esc(song.id)}" aria-label="Move ${esc(song.title || "Untitled")}. Drag, or press the up and down arrow keys." ${busy ? "disabled" : ""}><svg viewBox="0 0 12 18" width="12" height="18" aria-hidden="true" fill="currentColor"><circle cx="3" cy="3" r="1.5"/><circle cx="9" cy="3" r="1.5"/><circle cx="3" cy="9" r="1.5"/><circle cx="9" cy="9" r="1.5"/><circle cx="3" cy="15" r="1.5"/><circle cx="9" cy="15" r="1.5"/></svg></button>`;

  /** The setlist as blocks: a song, or a Mashup with its members, with a gap row between blocks. */
  function blocksHtml(current: OrpheusSet, blocks: Block[]): string {
    const insertButton = (gap: number): string =>
      `<button type="button" class="mashup-link insert-btn" data-action="insert" data-gap="${gap}" aria-label="Add a song here" ${busy ? "disabled" : ""}>${icon(icons.plus, 16)}<span>Song</span></button>`;
    let number = 0;
    let out = blocks.length ? `<li class="link-row gap-row">${insertButton(0)}</li>` : "";
    const breakButton = (block: Block, index: number): string =>
      `<button type="button" class="mashup-link break-btn${block.break ? " on" : ""}" data-action="break-block" data-index="${index}" aria-pressed="${block.break}" aria-label="${block.break ? "Break here. Tap to remove" : "Add a break here"}" ${busy ? "disabled" : ""}>${icon(icons.pause, 16)}<span>Break</span></button>`;
    const breakName = (block: Block): string =>
      block.break
        ? `<input class="break-label" data-break-label="${esc(block.songs[block.songs.length - 1].id)}" maxlength="20" placeholder="Break" value="${esc(block.breakLabel ?? "")}" aria-label="Break name, for example Interval" ${busy ? "disabled" : ""} />`
        : "";
    blocks.forEach((block, b) => {
      const start = number + 1;
      const rows = block.songs.map((song) => renderSongItem(song, number++, current, handleHtml(song))).join("");
      const end = number;
      out += block.songs.length > 1
        ? `<li class="block mashup-block" data-block="${b}"><div class="mashup-head">${icon(icons.link, 16)}<span>Mashup · ${start}–${end}</span></div><ul class="member-list">${rows}</ul><div class="mashup-foot"><button type="button" class="btn small-btn" data-action="add-member" data-id="${esc(block.songs[block.songs.length - 1].id)}" ${busy ? "disabled" : ""}>${icon(icons.plus, 16)} <span>Add song</span></button><button type="button" class="btn small-btn" data-action="recording">${icon(icons.volume, 16)} <span>Recording</span></button></div></li>`
        : `<li class="block" data-block="${b}"><ul class="member-list">${rows}</ul></li>`;
      if (b < blocks.length - 1) {
        const next = blocks[b + 1].songs[0].title || "Untitled";
        out += `<li class="link-row gap-row${block.break ? " has-break" : ""}"><button type="button" class="mashup-link gap-toggle" data-action="gap-toggle" aria-expanded="false" aria-label="Song, Join or Break here" ${busy ? "disabled" : ""}>${icon(icons.plus, 18)}</button><span class="gap-actions">${insertButton(b + 1)}<button type="button" class="mashup-link" data-action="link-blocks" data-index="${b}" aria-label="Make a Mashup with ${esc(next)}" ${busy ? "disabled" : ""}>${icon(icons.link, 16)}<span>Join</span></button>${breakButton(block, b)}</span>${breakName(block)}</li>`;
      } else {
        // after the last block there is only the Break: "Add song" is what adds to the end
        out += `<li class="link-row gap-row end-row${block.break ? " has-break" : ""}">${breakButton(block, b)}${breakName(block)}</li>`;
      }
    });
    return out;
  }

  function renderSet(current: OrpheusSet): string {
    const accidentalButton = (value: Accidentals, label: string) =>
      `<button type="button" class="${current.accidentals === value ? "primary" : ""}" data-action="accidentals" data-value="${value}" ${busy ? "disabled" : ""}>${label}</button>`;
    const blocks = toBlocks(current.songs);
    const items = blocksHtml(current, blocks);

    const messages = `${notice ? `<div class="notice" role="status">${icon(icons.check, 16)} ${esc(notice)}</div>` : ""}
      ${error ? `<div class="error" role="alert">${icon(icons.alert, 16)} ${esc(error)}</div>` : ""}`;

    // Adding or editing takes the whole screen, so there is one thing to do.
    if (editing)
      return `${messages}<section class="card">${renderEditor(current)}</section>`;

    const community = current.community?.length ?? 0;
    const tabButton = (
      value: Tab,
      label: string,
      image: (typeof icons)[keyof typeof icons],
    ) =>
      `<button type="button" class="admin-tab" data-action="tab" data-value="${value}" aria-current="${tab === value}">${icon(image, 20)}<span>${label}</span></button>`;
    const tabs = `<nav class="admin-tabs" aria-label="Dashboard sections">
      ${tabButton("songs", "Songs", icons.set)}
      ${tabButton("singers", community ? `Singers (${community})` : "Singers", icons.singers)}
      ${tabButton("bin", "Bin", icons.trash)}
      ${tabButton("settings", "Settings", icons.admin)}
    </nav>`;

    let content = "";
    if (tab === "songs") {
      content = `${processCardHtml(current)}<section class="card">
        <div class="section-head">
          <div>
            <h2>Songs</h2>
          </div>
          <button type="button" class="primary" data-action="add" ${busy ? "disabled" : ""}>${icon(icons.plus)} Add song</button>
        </div>
        ${current.songs.length ? `<ul class="song-list">${items}</ul>` : '<div class="empty muted">No songs yet. Add the first one.</div>'}
      </section>
      ${renderReferences(current)}
      ${laterHtml(current)}
      <div id="medley-slot"></div>
      <div id="final-slot"></div>`;
    } else if (tab === "singers") content = communityCard(current);
    else if (tab === "bin") content = '<div id="bin-slot"></div>';
    else {
      content = `${rubatoCardHtml()}
      <section class="card">
        <h2>Notes and tuning</h2>
        <div class="field">
          <span class="label">Note names</span>
          <div class="pair">
            ${accidentalButton("sharp", "Sharp ♯")}
            ${accidentalButton("flat", "Flat ♭")}
          </div>
        </div>
        <div class="field">
          <label class="label" for="a4-input">Tuning (A4, Hz)</label>
          <div class="a4-row">
            <input id="a4-input" type="number" min="400" max="470" step="0.1" inputmode="decimal" value="${esc(String(current.a4))}" ${busy ? "disabled" : ""} />
            <button type="button" data-action="save-a4" ${busy ? "disabled" : ""}>Save</button>
          </div>
        </div>
      </section>
      <section class="card">
        <h2>Backup and restore</h2>
        <p class="muted small">One file with everything: songs, chords, markers, beats, lyrics, singers' songs and every audio file. It can be large; keep this page open.</p>
        <div class="pair">
          <button type="button" class="primary" data-action="backup-full" ${busy || !password ? "disabled" : ""}>${icon(icons.download, 18)} <span>Download backup</span></button>
          <button type="button" data-action="restore-pick" ${busy || !password ? "disabled" : ""}>${icon(icons.upload, 18)} <span>Restore backup</span></button>
        </div>
        <input id="restore-file" type="file" accept=".zip,application/zip" hidden />
        <p class="muted small" id="backup-progress" role="status">${lastBackup() ? `Last backup: ${esc(lastBackup())}` : "No backup yet."}</p>
      </section>
      <section class="card">
        <h2>Password</h2>
        ${passwordForm("Use this password")}
      </section>`;
    }
    return `${tabs}${messages}${content}`;
  }

  function passwordForm(action: string): string {
    return `<form id="password-form" class="inline-form">
      <label class="field grow">
        <span class="label sr-only">Admin password</span>
        <input id="password-input" type="password" autocomplete="current-password" value="${esc(password)}" placeholder="Password" />
      </label>
      <button type="submit" class="primary">${icon(icons.lock)} ${action}</button>
    </form>`;
  }

  function communityCard(current: OrpheusSet): string {
    const songs = current.community ?? [];
    const items = songs
      .map(
        (song) =>
          `<li class="song-item singer-item"><div class="song-info"><div class="song-title">${esc(song.title || "Untitled")}</div><div class="muted small">${esc([song.addedBy ? `added by ${song.addedBy}` : "", song.duration > 0 ? formatTime(song.duration) : ""].filter(Boolean).join(" · "))}</div></div><button type="button" class="btn small-btn danger" data-action="remove-community" data-id="${esc(song.id)}" ${busy ? "disabled" : ""}>${icon(icons.trash, 16)} Remove</button></li>`,
      )
      .join("");
    return `<section class="card"><h2>Singers' songs</h2>${items ? `<ul class="song-list">${items}</ul>` : '<div class="empty muted">None yet.</div>'}</section>`;
  }

  function laterHtml(current: OrpheusSet): string {
    const songs = current.later ?? [];
    if (!songs.length) return "";
    const rows = songs
      .map(
        (song) =>
          `<li class="song-item singer-item"><div class="song-info"><div class="song-title">${esc(song.title || "Untitled")}</div></div><button type="button" class="btn small-btn" data-action="unhide" data-id="${esc(song.id)}" aria-label="Put ${esc(song.title || "Untitled")} back in the set" ${busy ? "disabled" : ""}>${icon(icons.plus, 16)} <span>Put back</span></button></li>`,
      )
      .join("");
    return `<section class="card"><details class="fold" data-fold="later"${openFolds.has("later") ? " open" : ""}><summary>Saved for later (${songs.length})</summary><ul class="song-list">${rows}</ul></details></section>`;
  }

  async function loadReferencesAdmin(): Promise<void> {
    refsLoading = true;
    refsError = "";
    render();
    try {
      const loaded = await fetchReferences();
      if (!alive) return;
      references = loaded;
    } catch (caught) {
      if (!alive) return;
      refsError = errorMessage(caught, "Could not load reference songs.");
    } finally {
      if (alive) {
        refsLoading = false;
        render();
      }
    }
  }

  async function saveReferenceList(
    next: ReferenceSong[],
    message: string,
    after?: () => void,
  ): Promise<void> {
    if (busy) return;
    if (!password) {
      error = "Enter the admin password first.";
      render();
      return;
    }
    busy = true;
    error = "";
    notice = "";
    render();
    try {
      const saved = await putReferences(password, next);
      if (!alive) return;
      references = saved;
      after?.();
      notice = message;
    } catch (caught) {
      if (alive) error = errorMessage(caught, "Could not save reference songs.");
    } finally {
      if (alive) {
        busy = false;
        render();
      }
    }
  }

  function renderReferences(current: OrpheusSet): string {
    const title = (reference: ReferenceSong): string => reference.title || "Untitled";
    const rows = (references ?? [])
      .map((reference) => {
        const id = esc(reference.id);
        const name = esc(title(reference));
        if (renamingReference === reference.id) {
          return `<li class="song-item singer-item ref-item ref-renaming">
            <label class="field grow"><span class="label">Reference song name</span>
              <input id="f-rename-reference" type="text" autocomplete="off" maxlength="200" value="${esc(renamingText)}" ${busy ? "disabled" : ""} />
            </label>
            <div class="ref-actions">
              <button type="button" class="primary" data-action="save-rename-reference" ${busy ? "disabled" : ""}>Save</button>
              <button type="button" data-action="cancel-rename-reference" ${busy ? "disabled" : ""}>Cancel</button>
            </div>
          </li>`;
        }
        const tracks = reference.tracks.length;
        const meta = [
          songKeyLabel(reference, current.accidentals),
          `${tracks} track${tracks === 1 ? "" : "s"}`,
          reference.duration > 0 ? formatTime(reference.duration) : "",
        ].filter(Boolean).join(" · ");
        return `<li class="song-item singer-item ref-item">
          <div class="song-info">
            <div class="song-title">${name}</div>
            <div class="muted small">${esc(meta)}</div>
          </div>
          <div class="ref-actions">
            <button type="button" class="btn small-btn" data-action="edit-reference" data-id="${id}" aria-label="Edit ${name}" ${busy ? "disabled" : ""}>${icon(icons.edit, 16)} <span>Edit</span></button>
            <button type="button" class="btn small-btn" data-action="rename-reference" data-id="${id}" aria-label="Rename ${name}" ${busy ? "disabled" : ""}>Rename</button>
            <button type="button" class="btn small-btn danger" data-action="delete-reference" data-id="${id}" aria-label="Delete ${name}" ${busy ? "disabled" : ""}>${icon(icons.trash, 16)} <span>Delete</span></button>
          </div>
        </li>`;
      })
      .join("");
    let body = "";
    if (refsLoading && references === null) body = `<div class="row muted">${icon(icons.loader, 18)} Loading reference songs.</div>`;
    else if (references === null) body = refsError ? "" : '<div class="empty muted">No reference songs yet.</div>';
    else if (!references.length) body = '<div class="empty muted">No reference songs yet. Add the first one.</div>';
    else body = `<ul class="song-list">${rows}</ul>`;
    const count = references ? ` (${references.length})` : "";
    return `<section class="card"><details class="fold" data-fold="refs"${openFolds.has("refs") ? " open" : ""}>
      <summary>Reference songs${count}</summary>
      ${refsError ? `<div class="error" role="alert">${icon(icons.alert, 16)} ${esc(refsError)}</div>` : ""}
      ${body}
      <button type="button" class="btn ref-add" data-action="add-reference" ${busy ? "disabled" : ""}>${icon(icons.plus, 16)} <span>Add reference song</span></button>
    </details></section>`;
  }

  function renderSongItem(
    song: Song,
    index: number,
    current: OrpheusSet,
    handle = "",
  ): string {
    const warnings = warningsHtml(song);
    const title = song.title || "Untitled";
    const open = expanded.has(song.id);
    const length =
      song.duration > 0
        ? formatTime(song.duration)
        : partsOf(song).length
          ? "length missing"
          : "no audio";
    const meta = [songKeyLabel(song, current.accidentals), length].join(" · ");
    return `<li class="song-item${open ? " open" : ""}">
      ${handle}<button type="button" class="song-toggle" data-action="toggle-song" data-id="${esc(song.id)}" aria-expanded="${open}" aria-controls="detail-${esc(song.id)}">
        <span class="song-number" aria-hidden="true">${index + 1}</span>
        <span class="song-info">
          <span class="song-title">${esc(title)}</span>
          <span class="muted small song-meta">${esc(meta)}</span>
          ${warnings ? `<span class="warnings">${warnings}</span>` : ""}
        </span>
        <span class="song-chevron" aria-hidden="true">${icon(icons.down, 20)}</span>
      </button>
      ${open ? songDetailHtml(song, current) : ""}
    </li>`;
  }

  /** The first note singers practise, shown as it sounds in the performance key. */
  function startNoteHtml(
    draft: Draft,
    names: readonly string[],
    disabled: string,
  ): string {
    const shift = baseShift(draftToSong(draft));
    const shown =
      draft.startPc === undefined
        ? -1
        : (((draft.startPc + shift) % 12) + 12) % 12;
    const options = ['<option value="">Automatic</option>']
      .concat(
        names.map(
          (name, i) =>
            `<option value="${i}"${shown === i ? " selected" : ""}>${name}</option>`,
        ),
      )
      .join("");
    return `<label class="field">
        <span class="label">First note sung (for Practice)</span>
        <select id="f-start" ${disabled}>${options}</select>
      </label>
      <div class="pair">
        <button type="button" class="btn" id="start-find" ${draft.vocals ? disabled : "disabled"}>Find from vocals</button>
        <button type="button" class="btn" id="start-play" ${shown < 0 ? "disabled" : ""}>${icon(icons.volume, 16)} Play it</button>
      </div>`;
  }

  /** Shows the stored first note as it sounds in the current performance key. */
  function showStartNote(draft: Draft): void {
    const select = root.querySelector<HTMLSelectElement>("#f-start");
    const play = root.querySelector<HTMLButtonElement>("#start-play");
    if (!select) return;
    const shift = baseShift(draftToSong(draft));
    select.value =
      draft.startPc === undefined
        ? ""
        : String((((draft.startPc + shift) % 12) + 12) % 12);
    if (play) play.disabled = select.value === "";
  }

  function attachStartNote(draft: Draft): void {
    const select = root.querySelector<HTMLSelectElement>("#f-start");
    const play = root.querySelector<HTMLButtonElement>("#start-play");
    const find = root.querySelector<HTMLButtonElement>("#start-find");
    const shown = (): number =>
      select && select.value !== "" ? Number(select.value) : -1;
    select?.addEventListener("change", () => {
      const shift = baseShift(draftToSong(draft));
      draft.startPc =
        shown() < 0 ? undefined : (((shown() - shift) % 12) + 12) % 12;
      if (play) play.disabled = shown() < 0;
    });
    play?.addEventListener("click", () => {
      if (shown() < 0) return;
      startTone ??= new RootTone();
      const tone = startTone;
      void tone
        .start((set?.a4 ?? 440) * 2 ** ((60 + shown() - 69) / 12))
        .catch(() => {});
      window.setTimeout(() => tone.stop(), 1500);
    });
    find?.addEventListener("click", () => {
      find.disabled = true;
      find.textContent = "Listening…";
      const key = draft.vocals;
      void (async () => {
        let found: number | null = null;
        try {
          found = await findFirstPc(
            await new OfflineAudioContext(1, 1, 44100).decodeAudioData(
              await fetchAudioBytes(key),
            ),
          );
        } catch {
          // reported below
        }
        if (!alive || editing !== draft || draft.vocals !== key) return;
        if (found === null) {
          find.disabled = false;
          find.textContent = "Couldn't find it. Pick it above.";
          return;
        }
        draft.startPc = found;
        find.disabled = false;
        find.textContent = "Find from vocals";
        showStartNote(draft);
      })();
    });
  }

  function renderEditor(current: OrpheusSet): string {
    const draft = editing;
    if (!draft) return "";
    const disabled = busy ? "disabled" : "";
    const isReference = draft.kind === "reference";
    const names = noteNames(current.accidentals);
    const mp3Key = draft.audioTonic ?? draft.tonic;
    const sameKey = draft.audioTonic === null || draft.audioTonic === draft.tonic;
    const options = [`<option value="">Same as MP3 key</option>`]
      .concat(
        names.map(
          (name, index) =>
            `<option value="${index}"${!sameKey && draft.tonic === index ? " selected" : ""}>${name}</option>`,
        ),
      )
      .join("");
    const audioOptions = [`<option value="">Not set</option>`]
      .concat(
        names.map(
          (name, index) =>
            `<option value="${index}"${mp3Key === index ? " selected" : ""}>${name}</option>`,
        ),
      )
      .join("");
    const uploadActive = anyUploadActive(draft);
    const uploadField = (slot: string): string => {
      const target = uploadTarget(draft, slot);
      if (!target) return "";
      const { key, state, required, label: name } = target;
      const safe = esc(slot);
      const labelText = isReference
        ? `${name} MP3${required ? "" : " - optional"}`
        : required
          ? `${name} MP3`
          : `${name} MP3 - optional`;
      const buttonText = key
        ? isReference
          ? "Replace MP3"
          : `Replace ${name.toLowerCase()}`
        : isReference
          ? "Choose MP3"
          : `Choose ${name.toLowerCase()}`;
      const removeAction = isReference ? "remove-ref-audio" : `remove-${slot}`;
      return `<div class="field">
        <span class="label">${esc(labelText)}</span>
        <label class="btn file-btn" for="f-file-${safe}">${icon(icons.upload)}<span>${buttonText}</span></label>
        <input id="f-file-${safe}" class="sr-only" type="file" accept="audio/mpeg,.mp3" ${disabled}${isReference ? ` data-ref-file="${safe}"` : ""} />
        ${key ? `<div class="upload-current muted small"><span>${required ? formatTime(draft.duration) : "Added"}</span><button type="button" class="btn small-btn" data-action="${removeAction}"${isReference ? ` data-slot="${safe}"` : ""} ${disabled}>Remove</button></div>` : ""}
        <div id="upload-${safe}-status" class="upload-status"${state.active ? "" : " hidden"}>
          <div class="muted small" id="upload-${safe}-label">${esc(state.message)}</div>
          <div class="progress"><span id="upload-${safe}-bar" style="width:${Math.round(state.progress * 100)}%"></span></div>
        </div>
        ${state.error ? `<div class="error" id="upload-${safe}-error">${icon(icons.alert, 16)} ${esc(state.error)}</div>` : ""}
        ${!state.active && state.message ? `<div class="notice small" id="upload-${safe}-message">${icon(icons.check, 14)} ${esc(state.message)}</div>` : ""}
      </div>`;
    };
    const tracksHtml = draft.tracks
      .map((track, index) => {
        const safe = esc(track.slot);
        return `<div class="ref-track" data-track-slot="${safe}">
          <label class="field">
            <span class="label">Track ${index + 1} name${index === 0 ? " (required)" : ""}</span>
            <input type="text" autocomplete="off" maxlength="80" data-ref-name="${safe}" value="${esc(track.name)}" placeholder="Track ${index + 1}" ${disabled} />
          </label>
          ${uploadField(track.slot)}
          ${index > 0 ? `<button type="button" class="btn small-btn danger" data-action="remove-ref-track" data-slot="${safe}" ${disabled}>${icon(icons.trash, 16)} <span>Remove track</span></button>` : ""}
        </div>`;
      })
      .join("\n");
    const editorTitle = isReference
      ? draft.isNew
        ? "Add reference song"
        : "Edit reference song"
      : draft.isNew
        ? "Add song"
        : "Edit song";
    const saveLabel = isReference
      ? draft.isNew
        ? "Add reference song"
        : "Save reference song"
      : draft.isNew
        ? "Add song"
        : "Save song";
    const step = (title: string, content: string) =>
      `<fieldset class="editor-step"><legend>${title}</legend>${content}</fieldset>`;
    const songFields = `<label class="field">
        <span class="label">Title</span>
        <input id="f-title" type="text" autocomplete="off" value="${esc(draft.title)}" placeholder="Song title" ${disabled} />
      </label>
      ${
        isReference
          ? ""
          : `<label class="field">
        <span class="label">Singers</span>
        <input id="f-singers" type="text" autocomplete="off" value="${esc(draft.singersText)}" placeholder="Alex, Sam" ${disabled} />
      </label>
      <label class="check-field">
        <input id="f-transition" type="checkbox"${draft.transition ? " checked" : ""} ${disabled} />
        <span>Mashup: play straight into the next song</span>
      </label>`
      }`;
    const audioSection = isReference
      ? `${tracksHtml}
      <button type="button" class="btn" data-action="add-ref-track" ${disabled}>${icon(icons.plus, 16)} <span>Add track</span></button>`
      : PART_ORDER.map(uploadField).join("\n      ");
    return `<form id="editor-form" class="editor">
      <div class="section-head">
        <h2>${editorTitle}</h2>
        <button type="button" class="icon-btn" data-action="cancel-edit" aria-label="Cancel editing" ${disabled}>${icon(icons.close)}</button>
      </div>
      ${step("1. Song", songFields)}
      ${step(isReference ? "2. Tracks" : "2. MP3 files", audioSection)}
      ${step(
        "3. Key",
        `<div class="pair">
        <label class="field">
          <span class="label">MP3 key</span>
          <select id="f-audio-tonic" ${disabled}>${audioOptions}</select>
        </label>
        <label class="field">
          <span class="label">Mode</span>
          <select id="f-mode" ${disabled}>
            <option value="major"${draft.mode === "major" ? " selected" : ""}>major</option>
            <option value="minor"${draft.mode === "minor" ? " selected" : ""}>minor</option>
          </select>
        </label>
      </div>
      <label class="field">
        <span class="label">Performance key</span>
        <select id="f-tonic" ${disabled}>${options}</select>
      </label>
      ${isReference ? "" : startNoteHtml(draft, names, disabled)}
      ${analysisHtml(draft, current)}`,
      )}
      ${step("4. Lyrics", `<textarea id="f-lyrics" rows="10" aria-label="Lyrics" placeholder="${isReference ? "Lyrics, notes or cues" : "Lyrics, notes or cues. Line breaks are kept."}" ${disabled}>${esc(draft.lyrics)}</textarea>`)}
      <details class="fold" data-fold="editor"${openFolds.has("editor") ? " open" : ""}>
      <summary>More options</summary>
      <label class="field">
        <span class="label">Cut to (optional)</span>
        <input id="f-cut" type="text" inputmode="decimal" autocomplete="off" value="${esc(draft.cutText ?? "")}" placeholder="e.g. 2:30" ${disabled} />
      </label>
      </details>
      <div class="warnings" id="editor-warnings">${draftWarningsHtml(draft)}</div>
      <div class="editor-bar">
        <button type="button" data-action="cancel-edit" ${disabled}>Cancel</button>
        <button type="submit" class="primary" ${busy || uploadActive ? "disabled" : ""}>${icon(icons.save)} ${saveLabel}</button>
      </div>
    </form>`;
  }

  function attachPasswordForm(): void {
    const form = root.querySelector<HTMLFormElement>("#password-form");
    const input = root.querySelector<HTMLInputElement>("#password-input");
    if (!form || !input) return;
    input.addEventListener("input", () => {
      password = input.value;
      storePassword(password);
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      password = input.value;
      storePassword(password);
      if (!password) {
        loadError = "Enter the admin password.";
        render();
        return;
      }
      void reload();
    });
  }

  async function reload(): Promise<void> {
    const token = ++loadToken;
    const saved = readSavedSet();
    set = saved ?? set;
    verified = false;
    loading = !set;
    loadError = "";
    offlineCopy = false;
    error = "";
    notice = "";
    render();
    const result = await loadSet();
    if (!alive || token !== loadToken) return;
    set = result.set;
    loading = false;
    offlineCopy = result.offline;
    verified = !result.offline;
    // so the Process button counts reference songs on a phone that has not listed them yet
    if (!result.offline && !references) {
      void loadReferences().then(() => {
        if (alive && !editing && !busy && tab === "songs") render();
      });
    }
    render();
  }

  /** Until the set is confirmed, looking around works and nothing can be changed. */
  function lockUnverified(): void {
    medleyPanel.element.inert = !verified;
    finalPanel.element.inert = !verified;
    binPanel.element.inert = !verified;
    if (verified) return;
    const reading = new Set(["tab", "toggle-song"]);
    root
      .querySelectorAll<HTMLElement>(".admin-page [data-action], .admin-page [data-drag], .admin-page [data-break-label], .admin-page #a4-input")
      .forEach((el) => {
        if (!reading.has(el.dataset.action ?? "")) (el as HTMLButtonElement | HTMLInputElement).disabled = true;
      });
  }

  /** Drag a block by its handle (mouse, touch or pen), or move it with the arrow keys. A Mashup moves as one. */
  function bindDrag(): void {
    const list = root.querySelector<HTMLElement>(".song-list");
    if (!list || !set) return;
    const apply = (from: number, gap: number): void => {
      if (!set || busy) return;
      const songs = moveBlock(set.songs, from, gap);
      if (songs.every((song, i) => song === set!.songs[i] || song.id === set!.songs[i].id)) return;
      void commitSet({ ...set, songs }, "Order saved.");
    };
    list.querySelectorAll<HTMLButtonElement>(".drag-handle").forEach((handle) => {
      const block = handle.closest<HTMLElement>(".block");
      if (!block) return;
      const from = Number(block.dataset.block);
      handle.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        apply(from, event.key === "ArrowUp" ? from - 1 : from + 2);
      });
      handle.addEventListener("pointerdown", (event) => {
        if (busy || (event.pointerType === "mouse" && event.button !== 0)) return;
        event.preventDefault();
        handle.setPointerCapture(event.pointerId);
        const blocks = [...list.querySelectorAll<HTMLElement>(":scope > .block")];
        let gap = from;
        block.classList.add("dragging");
        const mark = (): void => {
          blocks.forEach((item, i) => {
            item.classList.toggle("drop-before", i === gap && gap !== from && gap !== from + 1);
            item.classList.toggle("drop-after", i === blocks.length - 1 && gap === blocks.length && gap !== from + 1);
          });
        };
        const move = (e: PointerEvent): void => {
          const mids = blocks.map((item) => {
            const box = item.getBoundingClientRect();
            return box.top + box.height / 2;
          });
          gap = mids.filter((mid) => mid < e.clientY).length;
          if (e.clientY < 70) window.scrollBy(0, -14);
          else if (e.clientY > window.innerHeight - 70) window.scrollBy(0, 14);
          mark();
        };
        const end = (e: PointerEvent): void => {
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", end);
          handle.removeEventListener("pointercancel", end);
          block.classList.remove("dragging");
          blocks.forEach((item) => item.classList.remove("drop-before", "drop-after"));
          if (e.type === "pointerup") apply(from, gap);
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", end);
        handle.addEventListener("pointercancel", end);
      });
    });
  }

  function attachSetActions(scope: ParentNode = root): void {
    scope
      .querySelectorAll<HTMLDetailsElement>("details[data-fold]")
      .forEach((fold) => {
        fold.addEventListener("toggle", () => {
          if (fold.open) openFolds.add(fold.dataset.fold!);
          else openFolds.delete(fold.dataset.fold!);
          if (fold.open && fold.dataset.fold === "refs" && references === null && !refsLoading) void loadReferencesAdmin();
        });
      });
    scope
      .querySelectorAll<HTMLInputElement>("[data-break-label]")
      .forEach((field) => {
        field.addEventListener("change", () => {
          const id = field.dataset.breakLabel;
          if (!set || !id || busy) return;
          const label = field.value.trim().slice(0, 20);
          void commitSet(
            {
              ...set,
              songs: set.songs.map((item) =>
                item.id === id
                  ? { ...item, breakLabel: label || undefined }
                  : item,
              ),
            },
            "Break name saved.",
          );
        });
      });
    scope
      .querySelectorAll<HTMLInputElement>("input[data-rubato-file]")
      .forEach((input) => {
        input.addEventListener("change", () => {
          const file = input.files?.[0];
          input.value = "";
          if (file && alive) void importRubatoFile(file);
        });
      });
    scope
      .querySelectorAll<HTMLButtonElement>("[data-action]")
      .forEach((button) => {
        button.addEventListener("click", () => {
          const action = button.dataset.action;
          if (action && handleAnalysisAction(action)) return;
          if (action === "toggle-song") {
            const id = button.dataset.id;
            if (!id) return;
            const item = button.closest("li");
            if (expanded.has(id)) expanded.delete(id);
            else {
              expanded.clear();
              expanded.add(id);
              root.querySelectorAll<HTMLElement>(".song-item.open").forEach((other) => {
                if (other === item) return;
                other.classList.remove("open");
                other.querySelector<HTMLButtonElement>(".song-toggle")?.setAttribute("aria-expanded", "false");
                other.querySelector(".song-detail")?.remove();
              });
            }
            const song = set?.songs.find((entry) => entry.id === id);
            if (!item || !song || !set) return;
            const open = expanded.has(id);
            item.classList.toggle("open", open);
            button.setAttribute("aria-expanded", String(open));
            item.querySelector(".song-detail")?.remove();
            if (open) {
              item.insertAdjacentHTML("beforeend", songDetailHtml(song, set));
              const panel = item.querySelector<HTMLElement>(".song-detail");
              if (panel) {
                attachSetActions(panel);
                bindDetectActions(panel);
              }
            }
          } else if (action === "backup-full") {
            void downloadFullBackup();
          } else if (action === "restore-pick") {
            root.querySelector<HTMLInputElement>("#restore-file")?.click();
          } else if (action === "accidentals") {
            const value = button.dataset.value as Accidentals;
            if (set && set.accidentals !== value) {
              void commitSet(
                { ...set, accidentals: value },
                `Accidentals set to ${value}s.`,
              );
            }
          } else if (action === "save-a4") {
            if (!set || busy) return;
            const input = root.querySelector<HTMLInputElement>("#a4-input");
            const value = Number(input?.value);
            if (
              !input ||
              input.value.trim() === "" ||
              !Number.isFinite(value) ||
              value < 400 ||
              value > 470
            ) {
              error = "Reference pitch A4 must be between 400 and 470 Hz.";
              render();
              return;
            }
            if (value === set.a4) {
              error = "";
              notice = `Reference pitch A4 is already ${value} Hz.`;
              render();
              return;
            }
            error = "";
            void commitSet(
              { ...set, a4: value },
              `Reference pitch A4 set to ${value} Hz.`,
            );
          } else if (action === "tab") {
            tab = button.dataset.value as Tab;
            expanded.clear();
            openFolds.clear();
            medleyPanel.element.open = false;
            notice = "";
            error = "";
            render();
          } else if (action === "process") {
            void runProcess();
          } else if (action === "restart-process") {
            restartWanted = true;
            processing?.abort();
          } else if (action === "stop-process") {
            processing?.abort();
          } else if (action === "rubato-import") {
            root.querySelector<HTMLInputElement>("#rubato-file")?.click();
          } else if (action === "rubato-remove") {
            void removeRubatoModel();
          } else if (action === "add-reference") {
            openReferenceEditor();
          } else if (action === "edit-reference") {
            const reference = references?.find((item) => item.id === button.dataset.id);
            if (reference) {
              openReferenceEditor(reference);
              if (editing && editing.duration <= 0) void healDuration(editing);
            }
          } else if (action === "rename-reference") {
            const reference = references?.find((item) => item.id === button.dataset.id);
            if (!reference) return;
            renamingReference = reference.id;
            renamingText = reference.title;
            render();
            root.querySelector<HTMLInputElement>("#f-rename-reference")?.focus();
          } else if (action === "cancel-rename-reference") {
            renamingReference = null;
            renamingText = "";
            render();
          } else if (action === "save-rename-reference") {
            if (!references || !renamingReference || busy) return;
            const id = renamingReference;
            const title = renamingText.trim().slice(0, 200);
            if (!title) {
              error = "Enter a name for the reference song.";
              render();
              return;
            }
            const next = references.map((item) => (item.id === id ? { ...item, title } : item));
            void saveReferenceList(next, "Reference song renamed.", () => {
              renamingReference = null;
              renamingText = "";
            });
          } else if (action === "delete-reference") {
            if (!references || busy) return;
            const id = button.dataset.id ?? "";
            const reference = references.find((item) => item.id === id);
            if (!reference) return;
            if (!window.confirm(`Delete "${reference.title || "Untitled"}"?`)) return;
            const next = references.filter((item) => item.id !== id);
            void saveReferenceList(next, "Reference song deleted.");
          } else if (action === "add-ref-track") {
            if (!editing || editing.kind !== "reference" || busy) return;
            editing.tracks.push({ slot: nextTrackSlot(), name: "", key: "", upload: idleUpload() });
            render();
          } else if (action === "remove-ref-track") {
            if (!editing || editing.kind !== "reference" || busy) return;
            const slot = button.dataset.slot;
            const index = editing.tracks.findIndex((track) => track.slot === slot);
            if (index <= 0) return;
            cancelUploads(slot);
            editing.tracks.splice(index, 1);
            if (analysis?.source === "track") clearAnalysis();
            render();
          } else if (action === "remove-ref-audio") {
            if (!editing || editing.kind !== "reference" || busy) return;
            const slot = button.dataset.slot;
            const index = editing.tracks.findIndex((track) => track.slot === slot);
            if (index < 0) return;
            cancelUploads(slot);
            editing.tracks[index].key = "";
            editing.tracks[index].upload = idleUpload();
            if (index === 0) editing.duration = 0;
            if (analysis?.source === "track") clearAnalysis();
            render();
          } else if (action === "add") {
            pending = undefined;
            openEditor();
          } else if (action === "cancel-edit") {
            cancelUploads();
            clearAnalysis();
            editing = null;
            pending = undefined;
            error = "";
            render();
          } else if (
            action === "remove-track" ||
            action === "remove-vocals" ||
            action === "remove-guitar"
          ) {
            if (!editing || busy) return;
            const kind = action.slice("remove-".length) as PartKind;
            cancelUploads(kind);
            setDraftKey(editing, kind, "");
            if (kind === "vocals") editing.startPc = undefined;
            if (kind === REQUIRED_PART) editing.duration = 0;
            editing.uploads[kind] = idleUpload();
            if (analysis?.source === kind) clearAnalysis();
            render();
          } else if (action === "edit") {
            const id = button.dataset.id;
            const song = set?.songs.find((item) => item.id === id);
            if (song) {
              pending = undefined;
              openEditor(song);
              if (editing && editing.duration <= 0) void healDuration(editing);
            }
          } else if (action === "insert") {
            if (!set || busy) return;
            const gap = Number(button.dataset.gap);
            const blocks = toBlocks(set.songs);
            const above = blocks[gap - 1]?.songs;
            pending = { after: gap > 0 && above ? above[above.length - 1].id : null, join: false, beforeBreak: button.dataset.before === "1" };
            openEditor();
          } else if (action === "gap-toggle") {
            const row = button.closest<HTMLElement>(".gap-row");
            for (const other of root.querySelectorAll<HTMLElement>(".gap-row.open")) if (other !== row) other.classList.remove("open");
            row?.classList.toggle("open");
            button.setAttribute("aria-expanded", String(row?.classList.contains("open") ?? false));
          } else if (action === "add-member") {
            if (!set || busy) return;
            pending = { after: button.dataset.id ?? null, join: true };
            openEditor();
          } else if (action === "recording") {
            medleyPanel.element.open = true;
            medleyPanel.element.scrollIntoView({ behavior: "smooth", block: "start" });
          } else if (action === "link-blocks") {
            if (!set || busy) return;
            void structural(linkBlocks(set.songs, Number(button.dataset.index)), "Mashup on. These songs now play as one.");
          } else if (action === "break-block") {
            if (!set || busy) return;
            const index = Number(button.dataset.index);
            const on = !toBlocks(set.songs)[index]?.break;
            void commitSet({ ...set, songs: setBreak(set.songs, index, on) }, on ? "Break added." : "Break removed.");
          } else if (action === "separate") {
            if (!set || busy || !button.dataset.id) return;
            void structural(separateSong(set.songs, button.dataset.id), "Song taken out of the Mashup.");
          } else if (action === "hide") {
            const id = button.dataset.id;
            if (!set || !id || busy) return;
            const song = set.songs.find((item) => item.id === id);
            if (!song) return;
            const songs = removeSong(set.songs, id);
            const stored = {
              ...song,
              transition: false,
              breakAfter: false,
              breakLabel: undefined,
            };
            void structural(songs, "Saved for later.", { later: [...(set.later ?? []), stored] });
          } else if (action === "unhide") {
            const id = button.dataset.id;
            const song = set?.later?.find((item) => item.id === id);
            if (!set || !song || busy) return;
            void commitSet(
              {
                ...set,
                songs: [...set.songs, song],
                later: set.later?.filter((item) => item.id !== id),
              },
              "Back in the set, at the end.",
            );
          } else if (action === "delete") {
            const id = button.dataset.id;
            if (!set || !id || busy) return;
            const song = set.songs.find((item) => item.id === id);
            if (!song) return;
            if (!window.confirm(`Delete "${song.title || "Untitled"}"?`))
              return;
            void structural(removeSong(set.songs, id), "Song deleted.");
          } else if (action === "remove-community") {
            const id = button.dataset.id;
            if (!set || !id || busy || !password) return;
            const song = set.community?.find((item) => item.id === id);
            if (!song) return;
            if (!window.confirm(`Remove "${song.title || "Untitled"}" from the singers' songs?`)) return;
            busy = true;
            error = "";
            notice = "";
            render();
            void removeCommunitySong(password, id)
              .then(() => {
                if (!alive || !set) return;
                set = { ...set, community: (set.community ?? []).filter((item) => item.id !== id) };
                saveSavedSet(set);
                notice = "Song removed.";
              })
              .catch((caught) => {
                if (!alive) return;
                error = caught instanceof Error ? caught.message : "Could not remove that song.";
              })
              .finally(() => {
                if (!alive) return;
                busy = false;
                render();
              });
          }
        });
      });

    const a4Input = root.querySelector<HTMLInputElement>("#a4-input");
    a4Input?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        root
          .querySelector<HTMLButtonElement>('[data-action="save-a4"]')
          ?.click();
      }
    });

    root.querySelector<HTMLInputElement>("#f-rename-reference")?.addEventListener("input", (event) => {
      renamingText = (event.target as HTMLInputElement).value;
    });

    const form = root.querySelector<HTMLFormElement>("#editor-form");
    if (!form || !editing) return;
    const draft = editing;
    const title = root.querySelector<HTMLInputElement>("#f-title");
    const singers = root.querySelector<HTMLInputElement>("#f-singers");
    const lyrics = root.querySelector<HTMLTextAreaElement>("#f-lyrics");
    const transition = root.querySelector<HTMLInputElement>("#f-transition");
    const tonic = root.querySelector<HTMLSelectElement>("#f-tonic");
    const mode = root.querySelector<HTMLSelectElement>("#f-mode");

    const refreshWarnings = () => {
      const el = document.getElementById("editor-warnings");
      if (el && editing === draft)
        el.innerHTML = draftWarningsHtml(draft);
    };

    if (draft.kind === "song") attachStartNote(draft);

    title?.addEventListener("input", () => {
      draft.title = title.value;
    });
    singers?.addEventListener("input", () => {
      draft.singersText = singers.value;
      refreshWarnings();
    });
    transition?.addEventListener("change", () => {
      draft.transition = transition.checked;
    });
    lyrics?.addEventListener("input", () => {
      draft.lyrics = lyrics.value;
    });
    tonic?.addEventListener("change", () => {
      const next = choosePerformanceKey(draft, tonic.value);
      draft.tonic = next.tonic;
      draft.audioTonic = next.audioTonic;
      refreshWarnings();
      refreshAnalysis();
      showStartNote(draft);
    });
    root
      .querySelector<HTMLSelectElement>("#f-audio-tonic")
      ?.addEventListener("change", (event) => {
        const next = chooseMp3Key(draft, (event.target as HTMLSelectElement).value);
        draft.tonic = next.tonic;
        draft.audioTonic = next.audioTonic;
        if (next.clearPerformanceSelect && tonic) tonic.value = "";
        refreshWarnings();
        refreshAnalysis();
        showStartNote(draft);
      });
    mode?.addEventListener("change", () => {
      draft.mode = mode.value === "minor" ? "minor" : "major";
      refreshWarnings();
      refreshAnalysis();
    });
    root
      .querySelector<HTMLInputElement>("#f-cut")
      ?.addEventListener("input", (event) => {
        draft.cutText = (event.target as HTMLInputElement).value;
      });
    if (draft.kind === "song") {
      for (const kind of PART_ORDER) {
        const input = root.querySelector<HTMLInputElement>(`#f-file-${kind}`);
        input?.addEventListener("change", () => {
          const chosen = input.files?.[0];
          if (!chosen) return;
          if (kind === "vocals") draft.startPc = undefined;
          void handleUpload(chosen, draft, kind);
          if (kind === "track")
            startAnalysis(draft, "track", async () => [
              { bytes: await chosen.arrayBuffer(), weight: 1 },
            ]);
        });
      }
    } else {
      root.querySelectorAll<HTMLInputElement>("[data-ref-name]").forEach((input) => {
        input.addEventListener("input", () => {
          const slot = input.dataset.refName;
          const track = draft.tracks.find((item) => item.slot === slot);
          if (track) track.name = input.value;
          refreshWarnings();
        });
      });
      root.querySelectorAll<HTMLInputElement>("[data-ref-file]").forEach((input) => {
        input.addEventListener("change", () => {
          const chosen = input.files?.[0];
          if (!chosen) return;
          const slot = input.dataset.refFile;
          if (!slot) return;
          const isFirst = draft.tracks[0]?.slot === slot;
          void handleUpload(chosen, draft, slot);
          if (isFirst)
            startAnalysis(draft, "track", async () => [
              { bytes: await chosen.arrayBuffer(), weight: 1 },
            ]);
        });
      });
    }
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void saveEditor(draft);
    });
  }

  function openEditor(song?: Song): void {
    cancelUploads();
    clearAnalysis();
    error = "";
    notice = "";
    openFolds.delete("editor");
    editing = song
      ? {
          kind: "song",
          isNew: false,
          id: song.id,
          title: song.title,
          singersText: song.singers.join(", "),
          ...draftKeysFromSong(song),
          mode: song.mode ?? "major",
          instrumental: song.instrumental,
          vocals: song.vocals ?? "",
          guitar: song.guitar ?? "",
          duration: song.duration,
          lyrics: song.lyrics,
          transition: song.transition,
          startPc: song.startPc,
          breakAfter: song.breakAfter,
          uploads: idleUploads(),
          tracks: [],
        }
      : {
          kind: "song",
          isNew: true,
          id: newId(),
          title: "",
          singersText: "",
          tonic: null,
          audioTonic: null,
          mode: "major",
          instrumental: "",
          vocals: "",
          guitar: "",
          duration: 0,
          lyrics: "",
          transition: false,
          uploads: idleUploads(),
          tracks: [],
        };
    render();
    window.scrollTo(0, 0);
  }

  function openReferenceEditor(reference?: ReferenceSong): void {
    cancelUploads();
    clearAnalysis();
    error = "";
    notice = "";
    openFolds.delete("editor");
    const tracks: DraftTrack[] = reference
      ? reference.tracks.map((track, index) => ({
          slot: nextTrackSlot(),
          name: track.name || `Track ${index + 1}`,
          key: track.key,
          upload: idleUpload(),
        }))
      : [{ slot: nextTrackSlot(), name: "", key: "", upload: idleUpload() }];
    if (!tracks.length) tracks.push({ slot: nextTrackSlot(), name: "", key: "", upload: idleUpload() });
    editing = reference
      ? {
          kind: "reference",
          isNew: false,
          id: reference.id,
          title: reference.title,
          singersText: "",
          ...draftKeysFromSong(reference),
          mode: reference.mode ?? "major",
          instrumental: "",
          vocals: "",
          guitar: "",
          duration: reference.duration,
          lyrics: reference.lyrics,
          transition: false,
          uploads: idleUploads(),
          tracks,
        }
      : {
          kind: "reference",
          isNew: true,
          id: referenceId(),
          title: "",
          singersText: "",
          tonic: null,
          audioTonic: null,
          mode: "major",
          instrumental: "",
          vocals: "",
          guitar: "",
          duration: 0,
          lyrics: "",
          transition: false,
          uploads: idleUploads(),
          tracks,
        };
    render();
  }

  /** A song or reference saved without a length (older uploads) gets it read from its saved audio when opened. */
  async function healDuration(draft: Draft): Promise<void> {
    const key =
      draft.kind === "reference"
        ? draft.tracks[0]?.key ?? ""
        : draft.vocals || draft.guitar || draft.instrumental;
    if (!key) return;
    try {
      const bytes = await fetchAudioBytes(key);
      const duration = await decodeDuration(
        new File([bytes], "audio.mp3", { type: "audio/mpeg" }),
      );
      if (!alive || editing !== draft || draft.duration > 0) return;
      draft.duration = Math.round(duration * 1000) / 1000;
      render();
    } catch {
      // the length can still be set by re-uploading the file
    }
  }

  async function handleUpload(
    chosen: File,
    draft: Draft,
    slot: string,
  ): Promise<void> {
    const target = uploadTarget(draft, slot);
    if (!target) return;
    // The required track sets the length; any track does when there is no length yet.
    const readsDuration = target.required || draft.duration <= 0;
    let file = chosen;
    const cut = parseCutSeconds(draft.cutText ?? "");
    if (Number.isNaN(cut)) {
      target.setState({
        ...idleUpload(),
        error: "Cut length must look like 2:30 or 2.5 (minutes).",
      });
      render();
      return;
    }
    if (cut > 0) {
      const trimmed = trimMp3(new Uint8Array(await chosen.arrayBuffer()), cut);
      if (trimmed)
        file = new File([trimmed.data], chosen.name || "track.mp3", {
          type: "audio/mpeg",
        });
    }
    if (!password) {
      target.setState({
        ...idleUpload(),
        error: "Enter the admin password before uploading.",
      });
      render();
      return;
    }
    if (file.size > MAX_MP3_BYTES) {
      target.setState({
        ...idleUpload(),
        error: "MP3 files must be 20 MB or smaller.",
      });
      render();
      return;
    }
    const token = beginUpload(slot);
    const currentToken = () => isCurrentUpload(slot, token);
    target.setState({
      active: true,
      progress: 0,
      message: "Uploading.",
      error: "",
    });
    render();
    try {
      const { key } = await uploadMp3(file, password, (fraction) => {
        if (!alive || !currentToken() || editing !== draft) return;
        const state = target.state;
        state.progress = fraction;
        state.message = `Uploading. ${Math.round(fraction * 100)}%`;
        const safe = esc(slot);
        const bar = document.getElementById(`upload-${safe}-bar`);
        const label = document.getElementById(`upload-${safe}-label`);
        if (bar) bar.style.width = `${Math.round(fraction * 100)}%`;
        if (label) label.textContent = state.message;
      }, uploadStops.get(slot)?.signal);
      if (!alive || !currentToken() || editing !== draft) return;
      if (readsDuration) {
        const state = target.state;
        state.progress = 1;
        state.message = "Reading duration from audio.";
        const label = document.getElementById(`upload-${esc(slot)}-label`);
        if (label) label.textContent = state.message;
        const duration = await decodeDuration(file);
        if (!alive || !currentToken() || editing !== draft) return;
        target.setKey(key);
        draft.duration = Math.round(duration * 1000) / 1000;
        target.setState({
          active: false,
          progress: 1,
          message: "",
          error: "",
        });
      } else {
        target.setKey(key);
        target.setState({
          active: false,
          progress: 1,
          message: "",
          error: "",
        });
      }
      render();
    } catch (caught) {
      if (!alive || !currentToken() || editing !== draft) return;
      target.setState({
        ...idleUpload(),
        error: errorMessage(caught, "Upload failed."),
      });
      render();
    }
  }

  async function saveEditor(draft: Draft): Promise<void> {
    if (!set || busy || editing !== draft) return;
    if (anyUploadActive(draft)) return;
    if (draft.kind === "reference") {
      if (!draft.tracks[0]?.key) {
        error = "Add an MP3 for track 1.";
        notice = "";
        render();
        return;
      }
      const saved = draftToReference(draft);
      const list = references ?? [];
      const next = draft.isNew
        ? [...list, saved]
        : list.map((item) => (item.id === saved.id ? saved : item));
      await saveReferenceList(
        next,
        draft.isNew ? "Reference song added." : "Reference song saved.",
        () => {
          clearAnalysis();
          editing = null;
        },
      );
      return;
    }
    const song = draftToSong(draft);
    // the editor has no field for the Break's name, so it is carried over
    const label = set.songs.find((item) => item.id === song.id)?.breakLabel;
    if (song.breakAfter && label) song.breakLabel = label;
    const where = pending;
    const end = set.songs[set.songs.length - 1];
    const songs = draft.isNew
      ? where
        ? insertSong(set.songs, song, where.after, where.join, where.beforeBreak)
        : insertSong(set.songs, song, end ? end.id : null)
      : set.songs.map((item) => (item.id === song.id ? song : item));
    await structural(songs, draft.isNew ? "Song added." : "Song saved.", {}, () => {
      clearAnalysis();
      editing = null;
      pending = undefined;
    });
  }

  /** A change to which songs sit together. A joined recording that would stop matching is kept, but the trainer is told first. */
  async function structural(songs: Song[], message: string, extra: Partial<OrpheusSet> = {}, after?: () => void): Promise<void> {
    if (!set) return;
    // the panel holds recordings saved since the set was loaded
    const lost = lostRecordings(set.songs, songs, { ...set.medleys, ...medleyPanel.recordings() });
    if (lost.length) {
      const names = lost.map((names) => names.join(" + ")).join("; ");
      const ok = window.confirm(`The joined recording for ${names} will no longer match this Mashup. It is kept under Mashups, where you can download it. Continue?`);
      if (!ok) return;
    }
    await commitSet({ ...set, ...extra, songs }, message, after);
  }

  async function commitSet(
    next: OrpheusSet,
    successMessage: string,
    after?: () => void,
  ): Promise<void> {
    if (busy || !verified) return;
    if (!password) {
      error = "Enter the admin password first.";
      render();
      return;
    }
    busy = true;
    error = "";
    notice = "";
    render();
    try {
      const saved = await putSet(password, next);
      if (!alive) return;
      // the save answers with the song lists only: everything kept alongside them stays as it was
      set = {
        ...saved,
        community: next.community ?? set?.community ?? [],
        medleys: next.medleys,
        chords: next.chords,
        markers: next.markers,
        analysis: next.analysis,
        crops: next.crops,
      };
      saveSavedSet(set);
      after?.();
      notice = `${successMessage} Live now (version ${saved.version}).`;
    } catch (caught) {
      if (alive) error = errorMessage(caught, "Save failed.");
    } finally {
      if (alive) {
        busy = false;
        render();
      }
    }
  }

  render();
  if (password) void reload();

  return () => {
    alive = false;
    startTone?.destroy();
    detectControllers.forEach((controller) => controller.abort());
    processing?.abort();
    clearAnalysis();
    cancelUploads();
    loadToken++;
  };
}
