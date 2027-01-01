// Shared by the browser and the Pages Functions. Pure code: no DOM or Node APIs here.
// Automatic analysis is versioned by audio signature and source, never by manual edits.

export const CHORD_SOURCES = ['btc', 'rubato', 'lv-chordia'] as const;
export type ChordSource = (typeof CHORD_SOURCES)[number];

/** Higher wins when two automatic results claim the same audio. Manual grids are handled separately. */
export const CHORD_SOURCE_RANK: Record<ChordSource, number> = {
  btc: 1,
  rubato: 2,
  'lv-chordia': 3,
};

/** Bump when the selected parts or how they are mixed changes, so old automatic results are ignored. */
export const ANALYSIS_MIX_POLICY = 'v1:beat=track>guitar>vocals;harmony=track+guitar|beat';

export const MAX_CHORD_NAME = 32;
export const MAX_HEARD_ENTRIES = 6000;
export const MAX_GRID_BARS = 1500;
export const MAX_SIGNATURE = 1024;

export interface AnalysisGrid {
  bpm: number;
  start: number;
  bars?: number[];
  meter?: number;
  model?: number;
  by?: 'hand';
  audioSignature?: string;
}

export interface AnalysisHeard {
  seconds: number;
  heard: [number, string][];
  source?: ChordSource;
  model?: string;
  /** Identifies the model/post-processing version that made this result; used to decide what to redo. */
  processingVersion?: string;
  audioSignature?: string;
  /** False while a pass is still running; only a complete pass counts as cached. */
  complete?: boolean;
}

export interface AnalysisEntry {
  grid?: AnalysisGrid;
  heard?: AnalysisHeard;
}

export type AnalysisMap = Record<string, AnalysisEntry>;

const num = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Stable signature of the audio the automatic result was made from. */
export function audioSignatureFor(parts: { track?: string; guitar?: string; vocals?: string; duration?: number }): string {
  return [
    ANALYSIS_MIX_POLICY,
    `t=${parts.track ?? ''}`,
    `g=${parts.guitar ?? ''}`,
    `v=${parts.vocals ?? ''}`,
    `d=${typeof parts.duration === 'number' && Number.isFinite(parts.duration) ? parts.duration : ''}`,
  ].join('|');
}

/** Legacy results without a signature stay valid; a recorded signature must match the current audio. */
export function signatureMatches(expected: string | undefined, current: string | undefined): boolean {
  return !expected || !current || expected === current;
}

export function cleanGrid(raw: unknown): AnalysisGrid | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const g = raw as Record<string, unknown>;
  if (!num(g.bpm) || !num(g.start)) return undefined;
  if (g.bars !== undefined && (!Array.isArray(g.bars) || g.bars.length > MAX_GRID_BARS || !g.bars.every(num))) return undefined;
  const out: AnalysisGrid = { bpm: g.bpm, start: g.start };
  if (Array.isArray(g.bars)) out.bars = g.bars as number[];
  if (num(g.meter)) out.meter = g.meter;
  if (num(g.model)) out.model = g.model;
  if (g.by === 'hand') out.by = 'hand';
  if (typeof g.audioSignature === 'string' && g.audioSignature && g.audioSignature.length <= MAX_SIGNATURE) out.audioSignature = g.audioSignature;
  return out;
}

export function cleanHeard(raw: unknown): AnalysisHeard | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const h = raw as Record<string, unknown>;
  if (!num(h.seconds) || !Array.isArray(h.heard) || h.heard.length > MAX_HEARD_ENTRIES) return undefined;
  const heard: [number, string][] = [];
  for (const pair of h.heard) {
    if (!Array.isArray(pair) || !num(pair[0]) || typeof pair[1] !== 'string' || pair[1].length > MAX_CHORD_NAME) return undefined;
    heard.push([pair[0], pair[1]]);
  }
  const out: AnalysisHeard = { seconds: h.seconds, heard };
  if (typeof h.source === 'string' && (CHORD_SOURCES as readonly string[]).includes(h.source)) out.source = h.source as ChordSource;
  if (typeof h.model === 'string' && h.model.length <= 64) out.model = h.model;
  if (typeof h.processingVersion === 'string' && h.processingVersion && h.processingVersion.length <= 64) out.processingVersion = h.processingVersion;
  if (typeof h.audioSignature === 'string' && h.audioSignature && h.audioSignature.length <= MAX_SIGNATURE) out.audioSignature = h.audioSignature;
  if (typeof h.complete === 'boolean') out.complete = h.complete;
  return out;
}

export function cleanAnalysisEntry(raw: unknown): AnalysisEntry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const value = raw as Record<string, unknown>;
  const grid = cleanGrid(value.grid);
  const heard = cleanHeard(value.heard);
  const out: AnalysisEntry = {};
  if (grid) out.grid = grid;
  if (heard) out.heard = heard;
  return out;
}

export function gridPriority(grid: AnalysisGrid | undefined): number {
  if (!grid) return 0;
  if (grid.by === 'hand') return 1000;
  return typeof grid.model === 'number' && Number.isFinite(grid.model) ? grid.model : 0;
}

export function heardPriority(heard: AnalysisHeard | undefined): number {
  if (!heard) return 0;
  return heard.source ? CHORD_SOURCE_RANK[heard.source] : CHORD_SOURCE_RANK.btc;
}

const differentAudio = (a: string | undefined, b: string | undefined): boolean => !!a && !!b && a !== b;

export function mergeGrid(current: AnalysisGrid | undefined, incoming: AnalysisGrid | undefined): AnalysisGrid | undefined {
  if (!incoming) return current;
  const currentHand = current?.by === 'hand';
  const incomingHand = incoming.by === 'hand';
  if (currentHand && !incomingHand) return current;
  if (incomingHand) return incoming;
  if (!current) return incoming;
  // A result made for replaced audio is stale, so the new audio's result takes its place.
  if (differentAudio(current.audioSignature, incoming.audioSignature)) return incoming;
  // An unversioned legacy result must not replace a result tied to the current audio.
  if (current.audioSignature && !incoming.audioSignature && gridPriority(incoming) <= gridPriority(current)) return current;
  return gridPriority(incoming) >= gridPriority(current) ? incoming : current;
}

export function mergeHeard(current: AnalysisHeard | undefined, incoming: AnalysisHeard | undefined): AnalysisHeard | undefined {
  if (!incoming) return current;
  if (!current) return incoming;
  if (differentAudio(current.audioSignature, incoming.audioSignature)) return incoming;
  if (current.audioSignature && !incoming.audioSignature && heardPriority(incoming) <= heardPriority(current)) return current;
  // A finished result from at least as good a source is not replaced by a still-running pass for the same audio.
  if (current.complete !== false && incoming.complete === false && heardPriority(incoming) <= heardPriority(current)) return current;
  return heardPriority(incoming) >= heardPriority(current) ? incoming : current;
}

export function mergeAnalysisEntry(current: AnalysisEntry | undefined, incoming: AnalysisEntry | undefined): AnalysisEntry {
  const out: AnalysisEntry = {};
  const grid = mergeGrid(current?.grid, incoming?.grid);
  const heard = mergeHeard(current?.heard, incoming?.heard);
  if (grid) out.grid = grid;
  if (heard) out.heard = heard;
  return out;
}

export function gridMatchesAudio(grid: AnalysisGrid | undefined, signature: string | undefined): boolean {
  if (!grid || grid.by === 'hand') return true;
  return signatureMatches(grid.audioSignature, signature);
}

export function heardMatchesAudio(heard: AnalysisHeard | undefined, signature: string | undefined): boolean {
  if (!heard) return true;
  return signatureMatches(heard.audioSignature, signature);
}

// ---------- storage keys (shared by the Functions endpoint and tests) ----------

export const ANALYSIS_PREFIX = 'analysis/';

export function analysisKey(id: string, field: 'grid' | 'heard'): string {
  // restore only accepts letters, digits and . _ % / - in a key name
  const encoded = encodeURIComponent(id).replace(/[.!'()*~]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  return `${ANALYSIS_PREFIX}${encoded}/${field}.json`;
}

export function parseAnalysisKey(key: string): { id: string; field: 'grid' | 'heard' } | null {
  if (!key.startsWith(ANALYSIS_PREFIX)) return null;
  const rest = key.slice(ANALYSIS_PREFIX.length);
  const match = /^(.*)\/(grid|heard)\.json$/.exec(rest);
  if (!match) return null;
  try {
    return { id: decodeURIComponent(match[1]), field: match[2] as 'grid' | 'heard' };
  } catch {
    return null;
  }
}
