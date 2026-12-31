// Decoded audio shared by the beat and chord worklists of Admin's "Process songs".
import { fetchAudioBytes } from './data';

export async function decodeAudioKey(key: string): Promise<AudioBuffer> {
  return new OfflineAudioContext(1, 1, 44100).decodeAudioData(await fetchAudioBytes(key));
}

export interface AudioLease {
  buffers: AudioBuffer[];
  release(): void;
}

export interface AudioCache {
  acquire(keys: readonly string[], signal?: AbortSignal): Promise<AudioLease>;
}

interface Held {
  promise: Promise<AudioBuffer>;
  refs: number;
}

/**
 * Decodes each part key at most once while one or both worklists need it.
 * A lease releases its hold when the song is finished, so memory does not grow with the set.
 */
export function createAudioCache(loader: (key: string) => Promise<AudioBuffer> = decodeAudioKey): AudioCache {
  const held = new Map<string, Held>();
  const stopped = (): Error => new Error('stopped');

  async function acquire(keys: readonly string[], signal?: AbortSignal): Promise<AudioLease> {
    if (signal?.aborted) throw stopped();
    const unique = [...new Set(keys)];
    const entries: { key: string; entry: Held }[] = [];
    for (const key of unique) {
      let entry = held.get(key);
      if (!entry) {
        const promise = loader(key);
        entry = { promise, refs: 0 };
        held.set(key, entry);
        // A failed read is not kept, so a retry can fetch the file again.
        promise.catch(() => {
          if (held.get(key) === entry) held.delete(key);
        });
      }
      entry.refs++;
      entries.push({ key, entry });
    }
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      for (const { key, entry } of entries) {
        entry.refs--;
        if (entry.refs <= 0 && held.get(key) === entry) held.delete(key);
      }
    };
    const work = Promise.all(entries.map(({ entry }) => entry.promise)).then((buffers) => ({ buffers, release }));
    if (!signal) {
      try {
        return await work;
      } catch (error) {
        release();
        throw error;
      }
    }
    try {
      return await new Promise<AudioLease>((resolve, reject) => {
        const stop = (): void => reject(stopped());
        if (signal.aborted) return stop();
        signal.addEventListener('abort', stop, { once: true });
        work.then(
          (lease) => {
            signal.removeEventListener('abort', stop);
            if (signal.aborted) {
              lease.release();
              reject(stopped());
            } else resolve(lease);
          },
          (error) => {
            signal.removeEventListener('abort', stop);
            release();
            reject(error);
          },
        );
      });
    } catch (error) {
      release();
      throw error;
    }
  }

  return { acquire };
}
