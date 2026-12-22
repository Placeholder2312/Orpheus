import { BIN_KEY, readBin, usedAudio } from '../../_lib/bin';
import { json, requireAdmin, storageWriteError, type Env } from '../../_lib/shared';

/** A fresh upload belongs to no song until the dashboard saves, so it is not "rubbish" yet. */
const FRESH_MS = 60 * 60 * 1000;

interface Meta {
  name?: string;
  size?: number;
  uploaded?: number;
}

/** Recycle bin: stored MP3s that nothing plays any more. */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireAdmin(request, env);
  if (denied) return denied;
  try {
    const used = await usedAudio(env);
    const records = await readBin(env);
    const files: unknown[] = [];
    let cursor: string | undefined;
    do {
      const page = await env.STORE.list<Meta>({ prefix: 'audio/', cursor });
      for (const { name: key, metadata } of page.keys) {
        const record = records[key];
        if (used.has(key)) continue;
        if (!record && Date.now() - (metadata?.uploaded ?? 0) < FRESH_MS) continue;
        files.push({ key, name: metadata?.name, size: metadata?.size, record });
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return json({ files });
  } catch {
    return json({ error: 'Could not read the storage. Try again.' }, 503);
  }
};

/** Deletes for good. Anything a song has started using again is left alone. */
export const onRequestDelete: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireAdmin(request, env);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as { keys?: unknown } | null;
  const keys = Array.isArray(body?.keys)
    ? body.keys.filter((key): key is string => typeof key === 'string' && /^audio\/[A-Za-z0-9_-]+\.mp3$/.test(key)).slice(0, 200)
    : [];
  if (!keys.length) return json({ error: 'Nothing to delete.' }, 400);
  try {
    const used = await usedAudio(env);
    const records = await readBin(env);
    const deleted = keys.filter((key) => !used.has(key));
    for (const key of deleted) {
      await env.STORE.delete(key);
      delete records[key];
    }
    await env.STORE.put(BIN_KEY, JSON.stringify(records));
    return json({ deleted });
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
};
