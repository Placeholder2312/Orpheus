import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIO_CACHE_NAME,
  isSongAudioCached,
  loadSet,
  loadSetFast,
  MAX_MP3_BYTES,
  normalizeSong,
  parseSet,
  saveSavedSet,
  SET_REFRESH_COOLDOWN_MS,
  SET_KEY,
  SET_REFRESH_KEY,
  songAudioKeys,
} from './data';

describe('storage configuration', () => {
  it('caps MP3 uploads at 20 MB, below the 25 MiB Workers KV value limit', () => {
    expect(MAX_MP3_BYTES).toBe(20 * 1024 * 1024);
    expect(MAX_MP3_BYTES).toBeLessThan(25 * 1024 * 1024);
  });

  it('parses a stored set safely and defaults the A4 reference', () => {
    expect(parseSet(null)).toEqual({ version: 0, accidentals: 'sharp', a4: 440, songs: [] });
    const set = parseSet({
      version: 3,
      accidentals: 'flat',
      a4: 432,
      songs: [
        {
          id: 'song-1',
          title: 'Test',
          singers: ['Alex'],
          tonic: 9,
          mode: 'minor',
          instrumental: 'audio/test-12345678.mp3',
          duration: 12.5,
        },
      ],
    });
    expect(set.version).toBe(3);
    expect(set.accidentals).toBe('flat');
    expect(set.a4).toBe(432);
    expect(set.songs).toHaveLength(1);
    expect(parseSet({ version: 1, accidentals: 'sharp', songs: [] }).a4).toBe(440);
    expect(parseSet({ version: 1, accidentals: 'sharp', a4: 500, songs: [] }).a4).toBe(440);
    expect(set.songs[0].instrumental).toBe('audio/test-12345678.mp3');
  });

  it('normalizes vocals and keeps legacy single-file songs working', () => {
    const set = parseSet({
      version: 2,
      accidentals: 'sharp',
      songs: [
        {
          id: 'legacy',
          title: 'Legacy',
          singers: [],
          tonic: null,
          mode: null,
          instrumental: 'audio/track-aaaaaaaa.mp3',
          duration: 10,
        },
        {
          id: 'duet',
          title: 'Duet',
          singers: [],
          tonic: null,
          mode: null,
          instrumental: 'audio/track-bbbbbbbb.mp3',
          vocals: 'audio/vocals-cccccccc.mp3',
          duration: 20,
        },
        {
          id: 'bad',
          title: 'Bad',
          singers: [],
          tonic: null,
          mode: null,
          instrumental: 'audio/track-dddddddd.mp3',
          vocals: 42,
          duration: 5,
        },
      ],
    });
    expect(set.songs[0].vocals).toBe('');
    expect(set.songs[1].vocals).toBe('audio/vocals-cccccccc.mp3');
    expect(set.songs[2].vocals).toBe('');
    expect(normalizeSong(null)).toBeNull();
    expect(normalizeSong({ id: 'x' })).toMatchObject({
      id: 'x',
      instrumental: '',
      vocals: '',
    });
  });

  it('normalizes guitar and defaults it to empty', () => {
    const set = parseSet({
      version: 1,
      accidentals: 'sharp',
      songs: [
        { id: 'a', instrumental: 'audio/t.mp3', guitar: 'audio/g.mp3' },
        { id: 'b', instrumental: 'audio/t.mp3', guitar: 7 },
        { id: 'c', instrumental: 'audio/t.mp3' },
      ],
    });
    expect(set.songs.map((song) => song.guitar)).toEqual(['audio/g.mp3', '', '']);
  });

  it('lists track, vocals and guitar keys for offline checks', () => {
    expect(
      songAudioKeys({ instrumental: 'audio/t.mp3', vocals: 'audio/v.mp3', guitar: 'audio/g.mp3' }),
    ).toEqual(['audio/t.mp3', 'audio/v.mp3', 'audio/g.mp3']);
    expect(songAudioKeys({ instrumental: 'audio/t.mp3', guitar: 'audio/g.mp3' })).toEqual([
      'audio/t.mp3',
      'audio/g.mp3',
    ]);
  });

  it('lists both audio keys for offline checks, without duplicates', () => {
    expect(
      songAudioKeys({ instrumental: 'audio/track.mp3', vocals: 'audio/vocals.mp3' }),
    ).toEqual(['audio/track.mp3', 'audio/vocals.mp3']);
    expect(songAudioKeys({ instrumental: 'audio/track.mp3', vocals: '' })).toEqual([
      'audio/track.mp3',
    ]);
    expect(songAudioKeys({ instrumental: '', vocals: 'audio/vocals.mp3' })).toEqual([
      'audio/vocals.mp3',
    ]);
    expect(songAudioKeys({ instrumental: '', vocals: '' })).toEqual([]);
    expect(
      songAudioKeys({ instrumental: 'audio/same.mp3', vocals: 'audio/same.mp3' }),
    ).toEqual(['audio/same.mp3']);
  });
});

describe('set loading', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns the saved set and limits background refreshes to one per cooldown window', async () => {
    const storage = new Map<string, string>();
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    vi.stubGlobal('navigator', { onLine: true });
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(input).toBe('/api/set?background=1');
      expect(init?.cache).toBe('no-store');
      return new Response(JSON.stringify({ version: 6, songs: [{ id: 'server-song', title: 'Server song' }] }));
    });
    vi.stubGlobal('fetch', fetcher);

    saveSavedSet(parseSet({ version: 5, songs: [{ id: 'saved-song', title: 'Saved song' }] }));
    const result = await loadSetFast();
    expect(result.set.songs.map((song) => song.id)).toEqual(['saved-song']);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(storage.get(SET_REFRESH_KEY)).toBe('1000000');

    await loadSetFast();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    now.mockReturnValue(1_000_000 + SET_REFRESH_COOLDOWN_MS + 1);
    await loadSetFast();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(SET_REFRESH_COOLDOWN_MS).toBe(5 * 60 * 1000);
  });

  it('skips the background refresh while offline', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    vi.stubGlobal('navigator', { onLine: false });
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    saveSavedSet(parseSet({ version: 5, songs: [{ id: 'saved-song', title: 'Saved song' }] }));

    const result = await loadSetFast();
    expect(result.set.songs.map((song) => song.id)).toEqual(['saved-song']);
    expect(fetcher).not.toHaveBeenCalled();
    expect(storage.has(SET_REFRESH_KEY)).toBe(false);
  });

  it('keeps the last saved set offline when the server reports a storage error', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"Stored set data is unavailable or invalid."}', { status: 503 })));

    saveSavedSet(parseSet({ version: 5, songs: [{ id: 'saved-song', title: 'Saved song' }] }));
    const saved = storage.get(SET_KEY);
    const result = await loadSet();

    expect(result).toMatchObject({ offline: true, error: 'S-503' });
    expect(result.set.songs.map((song) => song.id)).toEqual(['saved-song']);
    expect(storage.get(SET_KEY)).toBe(saved);
    expect(storage.has(SET_REFRESH_KEY)).toBe(true);
  });
});

describe('offline audio readiness', () => {
  const origin = 'http://localhost';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubCache(keys: string[]): Set<string> {
    const stored = new Set(keys.map((key) => `${origin}/api/audio/${key}`));
    const cache = {
      match: vi.fn(async (request: Request) =>
        stored.has(request.url) ? new Response('cached') : undefined,
      ),
    };
    vi.stubGlobal('caches', {
      open: vi.fn(async (name: string) => {
        expect(name).toBe(AUDIO_CACHE_NAME);
        return cache;
      }),
    });
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('location', { origin });
    return stored;
  }

  it('needs both track and vocals cached before a song is ready offline', async () => {
    const stored = stubCache(['audio/track.mp3']);
    const song = { instrumental: 'audio/track.mp3', vocals: 'audio/vocals.mp3' };
    expect(await isSongAudioCached(song)).toBe(false);
    stored.add(`${origin}/api/audio/audio/vocals.mp3`);
    expect(await isSongAudioCached(song)).toBe(true);
  });

  it('needs the guitar cached too before a song with guitar is ready offline', async () => {
    const stored = stubCache(['audio/track.mp3', 'audio/vocals.mp3']);
    const song = { instrumental: 'audio/track.mp3', vocals: 'audio/vocals.mp3', guitar: 'audio/guitar.mp3' };
    expect(await isSongAudioCached(song)).toBe(false);
    stored.add(`${origin}/api/audio/audio/guitar.mp3`);
    expect(await isSongAudioCached(song)).toBe(true);
  });

  it('still marks a legacy track-only song ready once its track is cached', async () => {
    stubCache(['audio/track.mp3']);
    expect(
      await isSongAudioCached({ instrumental: 'audio/track.mp3', vocals: '' }),
    ).toBe(true);
    expect(await isSongAudioCached({ instrumental: '', vocals: '' })).toBe(false);
  });
});
