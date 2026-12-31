import { describe, expect, it, vi, afterEach } from 'vitest';
import { cutPiece } from './medleyAudio';
import { buildMedley, medleyLoaders } from './medleyView';
import type { OrpheusSet, Song } from './types';

vi.mock('./data', () => ({ fetchAudioBytes: async () => Promise.reject(new Error('Could not load audio (404).')) }));

const RATE = 1000;
/** Ten seconds in which each sample says which second it belongs to. */
const recording = Float32Array.from({ length: 10 * RATE }, (_, i) => Math.floor(i / RATE) + 1);

describe('cutPiece', () => {
  it('keeps the whole recording without a trim', () => {
    expect(cutPiece(recording, null, RATE).piece).toBe(recording);
  });
  it('keeps only the trimmed part, from zero or from later on', () => {
    const early = cutPiece(recording, { start: 0, end: 4 }, RATE).piece;
    expect([early.length, early[0], early[2000]]).toEqual([4000, 1, 3]);
    const middle = cutPiece(recording, { start: 3, end: 7 }, RATE).piece;
    expect([middle.length, middle[100], middle[3900]]).toEqual([4000, 4, 7]);
    expect(middle[0]).toBe(0); // eased in, so the cut does not click
    expect(middle[3999]).toBe(0);
  });
  it('keeps a shorter file in step by filling up with silence', () => {
    const piece = cutPiece(recording, { start: 8, end: 12 }, RATE).piece;
    expect([piece.length, piece[1500], piece[3000]]).toEqual([4000, 10, 0]);
  });
  it('plays the whole recording, and says so, when the trim cannot be right', () => {
    for (const range of [{ start: 20, end: 30 }, { start: 5, end: 4 }]) {
      const cut = cutPiece(recording, range, RATE);
      expect([cut.bad, cut.piece.length]).toEqual([true, recording.length]);
    }
  });
});

describe('a Mashup without a joined recording', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is as long as its trimmed songs, and changes song where each trim ends', () => {
    const crops = { a: { start: 10, end: 70 }, b: { start: 0, end: 50 } };
    vi.stubGlobal('localStorage', { getItem: (key: string) => (key === 'orpheus.crops' ? JSON.stringify(crops) : null), setItem: () => undefined, removeItem: () => undefined });
    const song = (id: string, more: Partial<Song> = {}) => ({ id, title: id, singers: [], vocals: `${id}-v`, guitar: '', instrumental: '', duration: 100, tonic: null, audioTonic: null, ...more }) as Song;
    const set = { songs: [song('a', { transition: true }), song('b', { transition: true }), song('c')] } as unknown as OrpheusSet;
    const medley = buildMedley(set, 'b')!;
    expect(medley.duration).toBe(60 + 50 + 100);
    expect(medley.marks.map((mark) => mark.next)).toEqual([60, 110]);
  });

  it('names the song whose audio is missing instead of waiting for it', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    const song = (id: string, more: Partial<Song> = {}) => ({ id, title: id, singers: [], vocals: `${id}-v`, guitar: '', instrumental: '', duration: 100, tonic: null, audioTonic: null, ...more }) as Song;
    const set = { songs: [song('a', { transition: true }), song('b')] } as unknown as OrpheusSet;
    const load = medleyLoaders(buildMedley(set, 'a')!, () => undefined);
    await expect(load.vocals!()).rejects.toThrow('a: Could not load audio (404).');
  });
});
