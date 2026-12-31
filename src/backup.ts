// A full backup as one zip: the shared set as JSON plus every audio file it uses. The zip is written as it is
// built (straight to a file where the browser allows it), so a big set does not have to fit in memory.
import type { Medley, OrpheusSet, Song } from './types';

const songKeys = (song: Pick<Song, 'instrumental' | 'vocals' | 'guitar'>): string[] =>
  [song.instrumental, song.vocals, song.guitar].filter((key): key is string => typeof key === 'string' && key.length > 0);

/** Every audio file the set points at, once each: songs, saved-for-later, singers' songs and joined recordings. */
export function backupAudioKeys(set: Pick<OrpheusSet, 'songs' | 'later' | 'community' | 'medleys'>): string[] {
  const keys = new Set<string>();
  for (const song of [...set.songs, ...(set.later ?? []), ...(set.community ?? [])]) songKeys(song).forEach((key) => keys.add(key));
  for (const medley of Object.values((set.medleys ?? {}) as Record<string, Medley>)) {
    const audio = medley?.audio;
    if (audio) [audio.vocals, audio.guitar, audio.track].forEach((key) => key && keys.add(key));
  }
  return [...keys];
}

export interface BackupResult {
  files: number;
  missing: string[];
}

type Picker = (options: unknown) => Promise<{ createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void> }> }>;

/** Opens the place the zip goes. Must run straight from the click, before any waiting. */
export async function openBackupTarget(name: string): Promise<{ write(chunk: Uint8Array): void; finish(): Promise<void> }> {
  const pick = (window as unknown as { showSaveFilePicker?: Picker }).showSaveFilePicker;
  if (pick) {
    const handle = await pick({ suggestedName: name, types: [{ description: 'Zip file', accept: { 'application/zip': ['.zip'] } }] });
    const writable = await handle.createWritable();
    let queue: Promise<void> = Promise.resolve();
    return {
      write: (chunk) => {
        const copy = chunk.slice();
        queue = queue.then(() => writable.write(copy));
      },
      finish: async () => {
        await queue;
        await writable.close();
      },
    };
  }
  const parts: Uint8Array[] = [];
  return {
    write: (chunk) => void parts.push(chunk.slice()),
    finish: async () => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob(parts as BlobPart[], { type: 'application/zip' }));
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    },
  };
}

export async function buildBackup(
  setJson: string,
  keys: string[],
  target: { write(chunk: Uint8Array): void; finish(): Promise<void> },
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<BackupResult> {
  const { Zip, ZipDeflate, ZipPassThrough } = await import('fflate');
  let failure: Error | null = null;
  let finished: () => void = () => {};
  const closed = new Promise<void>((resolve) => (finished = resolve));
  const zip = new Zip((error, chunk, final) => {
    if (error) failure = error;
    else target.write(chunk);
    if (final || error) finished();
  });
  const json = new ZipDeflate('set.json', { level: 6 });
  zip.add(json);
  json.push(new TextEncoder().encode(setJson), true);

  const missing: string[] = [];
  let files = 0;
  for (let i = 0; i < keys.length; i++) {
    if (signal?.aborted) throw new Error('Backup cancelled.');
    onProgress(i, keys.length);
    const key = keys[i];
    try {
      const response = await fetch(`/api/audio/${key}`, { signal });
      if (!response.ok || !response.body) throw new Error(String(response.status));
      const entry = new ZipPassThrough(`audio/${key}`); // MP3s are already compressed
      zip.add(entry);
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        entry.push(value, false);
      }
      entry.push(new Uint8Array(0), true);
      files++;
    } catch (cause) {
      if (signal?.aborted) throw new Error('Backup cancelled.');
      missing.push(key);
    }
  }
  onProgress(keys.length, keys.length);
  zip.end();
  await closed;
  if (failure) throw failure;
  await target.finish();
  return { files, missing };
}
