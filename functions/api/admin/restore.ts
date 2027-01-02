import { json, requireAdmin, storageWriteError, type Env } from '../../_lib/shared';
import { isBackupKey } from './backup';

const MAX_VALUE = 24 * 1024 * 1024;
const MAX_AUDIO = 25 * 1024 * 1024;

/** Edits made in the app. One that the backup does not have was made after it, so a restore removes it. */
const EDIT_DOCUMENTS = ['analysis.json', 'chords.json', 'community.json', 'crops.json', 'final.json', 'lyrics.json', 'markers.json', 'medleys.json', 'singers.json'];

async function newerEdits(env: Env, keep: Set<string>): Promise<string[]> {
  const names = EDIT_DOCUMENTS.filter((name) => !keep.has(name));
  for (const prefix of ['shared/', 'analysis/']) {
    let cursor: string | undefined;
    do {
      const page = await env.STORE.list({ prefix, cursor });
      names.push(...page.keys.map((key) => key.name).filter((name) => !keep.has(name)));
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
  }
  return names;
}

export const validDataKey = (name: string): boolean => /^[A-Za-z0-9._/%-]{1,512}$/.test(name) && !name.includes('..') && isBackupKey(name);
const validAudioKey = (key: string): boolean => /^audio\/[A-Za-z0-9_-]+\.mp3$/.test(key);

/** Uploads name each file `<id>-<first 8 hex of its SHA-256>.mp3`, so a changed byte shows up before it is stored. */
async function matchesName(key: string, bytes: Uint8Array): Promise<boolean> {
  const expected = /-([a-f0-9]{8})\.mp3$/.exec(key)?.[1];
  if (!expected) return true; // a name without a checksum cannot be checked
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  return [...digest.slice(0, 4)].map((byte) => byte.toString(16).padStart(2, '0')).join('') === expected;
}

/**
 * Writes the data keys of a backup. Every value is checked first, so a bad backup changes nothing, and what each key held
 * before is kept once under `prev/`, so a restore made by mistake can be undone by hand.
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireAdmin(request, env);
  if (denied) return denied;
  let body: { kv?: Record<string, unknown> };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'The backup could not be read.' }, 400);
  }
  const entries = Object.entries(body?.kv ?? {});
  if (!entries.length) return json({ error: 'The backup has no data in it.' }, 400);
  for (const [name, value] of entries) {
    if (!validDataKey(name)) return json({ error: `The backup has an unexpected item (${name.slice(0, 40)}).` }, 400);
    if (typeof value !== 'string' || value.length > MAX_VALUE) return json({ error: `"${name}" is not valid.` }, 400);
    if (name.endsWith('.json') || name.startsWith('shared/')) {
      try {
        JSON.parse(value);
      } catch {
        return json({ error: `"${name}" is damaged.` }, 400);
      }
    }
  }
  try {
    for (const [name, value] of entries) {
      const before = await env.STORE.get(name);
      if (before !== null && before !== value) await env.STORE.put(`prev/${name}`, before);
      await env.STORE.put(name, value as string);
    }
    // Removed only after everything in the backup is written, each with the same safety copy.
    for (const name of await newerEdits(env, new Set(entries.map(([key]) => key)))) {
      const before = await env.STORE.get(name);
      if (before === null) continue;
      await env.STORE.put(`prev/${name}`, before);
      await env.STORE.delete(name);
    }
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ restored: entries.length });
};

/** Puts one audio file back under its original name, so every song still finds it. A file that is already there stays. */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireAdmin(request, env);
  if (denied) return denied;
  const url = new URL(request.url);
  const key = url.searchParams.get('key') ?? '';
  if (!validAudioKey(key)) return json({ error: 'Not an audio file name.' }, 400);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_AUDIO) return json({ error: 'The audio file is empty or too large.' }, 413);
  const id3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
  if (!id3 && !(bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return json({ error: 'That is not an MP3.' }, 415);
  if (!(await matchesName(key, bytes))) return json({ error: 'This audio file is damaged in the backup.' }, 422);
  try {
    const existing = await env.STORE.getWithMetadata(key, 'stream');
    if (existing.value) {
      await existing.value.cancel();
      return json({ key, kept: true });
    }
    const number = (name: string): number | undefined => {
      const value = Number(url.searchParams.get(name));
      return Number.isFinite(value) && value > 0 ? value : undefined;
    };
    await env.STORE.put(key, bytes, {
      metadata: { name: (url.searchParams.get('name') ?? '').slice(0, 150), size: number('size') ?? bytes.length, uploaded: number('uploaded') ?? Date.now() },
    });
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ key, kept: false });
};
