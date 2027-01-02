import { describe, expect, it } from 'vitest';
import { onRequestPut as putChords } from './chords';
import { onRequestPut as putCrops } from './crops';
import { onRequestPut as putLyrics } from './lyrics';
import { onRequestPut as putMarkers } from './markers';
import { onRequestPut as putMedley } from './medley';
import { onRequestPut as putSingers } from './singers';
import { onRequestGet } from './set';

type TestCase = {
  name: string;
  document: string;
  handler: unknown;
  path: string;
  body: [unknown, unknown];
  expected: (set: Record<string, unknown>) => void;
  admin?: boolean;
};

const testCases: TestCase[] = [
  {
    name: 'lyrics', document: 'lyrics.json', handler: putLyrics, path: '/api/lyrics',
    body: [{ id: 'a', text: 'First words' }, { id: 'b', text: 'Second words' }],
    expected: (set) => expect((set.songs as { id: string; lyrics: string }[]).map((song) => song.lyrics)).toEqual(['First words', 'Second words', '', '']),
  },
  {
    name: 'singers', document: 'singers.json', handler: putSingers, path: '/api/singers',
    body: [{ id: 'a', singers: ['Alex'] }, { id: 'b', singers: ['Sam'] }],
    expected: (set) => expect((set.songs as { id: string; singers: string[] }[]).map((song) => song.singers)).toEqual([['Alex'], ['Sam'], [], []]),
  },
  {
    name: 'chords', document: 'chords.json', handler: putChords, path: '/api/chords',
    body: [{ id: 'a', text: 'Am' }, { id: 'b', text: 'F' }],
    expected: (set) => expect(set.chords).toEqual({ a: { text: 'Am', tonic: null }, b: { text: 'F', tonic: null } }),
  },
  {
    name: 'markers', document: 'markers.json', handler: putMarkers, path: '/api/markers',
    body: [{ id: 'a', markers: [{ t: 1 }] }, { id: 'b', markers: [{ t: 2 }] }],
    expected: (set) => expect(set.markers).toEqual({ a: [{ t: 1 }], b: [{ t: 2 }] }),
  },
  {
    name: 'crops', document: 'crops.json', handler: putCrops, path: '/api/crops',
    body: [{ id: 'a', crop: { start: 1, end: 20 } }, { id: 'b', crop: { start: 2, end: 30 } }],
    expected: (set) => expect(set.crops).toEqual({ a: { start: 1, end: 20 }, b: { start: 2, end: 30 } }),
  },
  {
    name: 'medleys', document: 'medleys.json', handler: putMedley, path: '/api/medley', admin: true,
    body: [
      { id: 'a+b', audio: { track: 'audio/first.mp3', duration: 20, marks: [{ start: 8, next: 12 }] } },
      { id: 'c+d', audio: { track: 'audio/second.mp3', duration: 24, marks: [{ start: 9, next: 14 }] } },
    ],
    expected: (set) => expect(Object.keys(set.medleys as object).sort()).toEqual(['a+b', 'c+d']),
  },
];

const storedSet = JSON.stringify({
  version: 1,
  accidentals: 'sharp',
  a4: 440,
  songs: ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id, lyrics: '', singers: [] })),
});

function call(handler: unknown, env: never, path: string, body: unknown, admin = false): Promise<Response> {
  const request = new Request(`https://x.test${path}`, {
    method: 'PUT',
    headers: { Origin: 'https://x.test', 'Content-Type': 'application/json', ...(admin ? { Authorization: 'Bearer secret' } : {}) },
    body: JSON.stringify(body),
  });
  return (handler as (context: unknown) => Promise<Response>)({ env, request });
}

describe('per-record shared writes', () => {
  it.each(testCases)('keeps overlapping $name writes to different ids', async ({ document, handler, path, body, expected, admin }) => {
    const data: Record<string, string> = { 'set.json': storedSet, [document]: document === 'community.json' ? '[]' : '{}' };
    let reads = 0;
    let release!: () => void;
    const bothRead = new Promise<void>((resolve) => { release = resolve; });
    const env = {
      ADMIN_PASSWORD: admin ? 'secret' : undefined,
      STORE: {
        get: async (key: string) => {
          const snapshot = data[key] ?? null;
          if (key === document) {
            reads++;
            if (reads === 2) release();
            await bothRead;
          }
          return snapshot;
        },
        put: async (key: string, value: string) => void (data[key] = value),
        list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
      },
    } as never;

    const responses = await Promise.all(body.map((value) => call(handler, env, path, value, admin)));
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const set = await (await (onRequestGet as unknown as (context: unknown) => Promise<Response>)({ env, request: new Request('https://x.test/api/set') })).json() as Record<string, unknown>;
    expected(set);
  });
});
