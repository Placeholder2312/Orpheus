import { describe, expect, it } from 'vitest';
import { putBack } from './binView';
import type { BinFile } from './data';
import type { OrpheusSet, Song } from './types';

const old = { id: 'a', title: 'A', singers: [], tonic: 2, audioTonic: null, mode: 'major', instrumental: 'audio/t.mp3', vocals: 'audio/v.mp3', guitar: '', duration: 30, lyrics: 'words', transition: true } as unknown as Song;
const file = (key: string, part: 'instrumental' | 'vocals'): BinFile => ({ key, record: { song: old, part, removedAt: 1 } });
const set = (songs: Song[]): OrpheusSet => ({ version: 1, accidentals: 'sharp', a4: 440, songs, community: [] });

describe('putting a file back', () => {
  it('brings a deleted song back with all of its files', () => {
    const files = [file('audio/t.mp3', 'instrumental'), file('audio/v.mp3', 'vocals')];
    const [song] = putBack(set([]), files[1], files).songs;
    expect([song.instrumental, song.vocals, song.lyrics, song.transition]).toEqual(['audio/t.mp3', 'audio/v.mp3', 'words', false]);
  });

  it('only swaps that part on a song that still exists, keeping its recording key', () => {
    const current = { ...old, tonic: 4, vocals: 'audio/new.mp3', duration: 45 };
    const [song] = putBack(set([current]), file('audio/v.mp3', 'vocals'), []).songs;
    expect([song.vocals, song.instrumental, song.audioTonic, song.duration]).toEqual(['audio/v.mp3', 'audio/t.mp3', 2, 30]);
  });
});
