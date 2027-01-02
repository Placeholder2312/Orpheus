export type { KeyMode } from './key';

import type { AnalysisEntry } from './analysisSchema';
import type { KeyMode } from './key';

export type Accidentals = 'sharp' | 'flat';

export interface Song {
  id: string;
  title: string;
  singers: string[];
  tonic: number | null;
  mode: KeyMode | null;
  /** Key the MP3s are recorded in, when different from the performance key (tonic). Null or missing means the same. */
  audioTonic?: number | null;
  /** Name of the singer who added this song (songs in the singers' set only). */
  addedBy?: string;
  /** Backing track (instrumental). */
  instrumental: string;
  /** Optional guide vocal; empty or missing means none. */
  vocals?: string;
  /** Optional guitar part; empty or missing means none. */
  guitar?: string;
  duration: number;
  /** First sung note (0-11, C = 0) as recorded in the MP3s, set by the admin. Missing means read from the vocals. */
  startPc?: number;
  /** Plain text shown under the player; line breaks are kept. */
  lyrics: string;
  /** True when a transition leads from this song into the next one. */
  transition: boolean;
  /** True when the show pauses for a break (talking, changing singers) after this song. */
  breakAfter?: boolean;
  /** Optional name for that break, shown instead of "Break". */
  breakLabel?: string;
}

/** Extra data for songs that are played as one, stored apart from the set. */
export interface Medley {
  /** One entry per song and one per change between them, edited by singers. */
  /** Optional single joined recording of the whole medley. */
  audio?: {
    vocals?: string;
    guitar?: string;
    track?: string;
    duration: number;
    marks: { start: number; next: number }[];
  };
}

/** One part of the final track: a song or a break, starting at `start` seconds. */
export interface FinalSection {
  id: string;
  kind: 'song' | 'break';
  songId?: string;
  label?: string;
  start: number;
}

/** The end of the set record, with where each song and break starts in it. */
export interface FinalTrack {
  /** Older single mixed MP3, still accepted so saved records keep working. */
  audio?: string;
  vocals?: string;
  instruments?: string;
  duration: number;
  sections: FinalSection[];
}

/** Guitar chords for one song, and the key (0-11) they were typed in. */
export interface ChordSheet {
  text: string;
  tonic: number | null;
}

export interface OrpheusSet {
  version: number;
  accidentals: Accidentals;
  /** Reference tuning for A4 in Hz. */
  a4: number;
  songs: Song[];
  /** Songs saved for later: hidden from singers, with their files and words kept. */
  later?: Song[];
  /** Songs singers added themselves: the second set. */
  community?: Song[];
  /** Keyed by the linked song ids joined with "+". */
  medleys?: Record<string, Medley>;
  /** Guitar chords by song id. */
  chords?: Record<string, ChordSheet>;
  /** Marked points on songs (seconds), shared by everyone. */
  markers?: Record<string, { t: number }[]>;
  /** The beat and heard chords worked out from each song's audio, shared so each song is only analysed once. */
  /** Where each song starts and stops (seconds), seen on every device. */
  crops?: Record<string, { start: number; end: number }>;
  analysis?: Record<string, AnalysisEntry>;
}
export interface ReferenceTrack {
  name: string;
  /** Stored audio key for this take. */
  key: string;
}

/** Admin-only songs for practice and finding chords. Kept out of the set and singers' pages. */
export interface ReferenceSong {
  id: string;
  title: string;
  /** Named versions of the same song; the first is required and is the default for detection. */
  tracks: ReferenceTrack[];
  duration: number;
  tonic: number | null;
  /** Key the MP3s are recorded in when different from the performance key (tonic). */
  audioTonic?: number | null;
  mode: KeyMode | null;
  lyrics: string;
}
