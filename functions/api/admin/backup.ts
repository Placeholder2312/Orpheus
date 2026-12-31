import { json, requireAdmin, type Env } from '../../_lib/shared';

/** Keys that are not data: audio has its own listing, `prev/` holds the safety copies a restore makes, quota is a counter. */
export const isBackupKey = (name: string): boolean => name !== 'quota.json' && !name.startsWith('audio/') && !name.startsWith('prev/');

interface Meta {
  name?: string;
  size?: number;
  uploaded?: number;
}

/** Everything stored except the audio bytes: every data key as written, and the list of audio files. */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireAdmin(request, env);
  if (denied) return denied;
  try {
    const kv: Record<string, string> = {};
    const audio: { key: string; size?: number; name?: string; uploaded?: number }[] = [];
    let cursor: string | undefined;
    do {
      const page = await env.STORE.list<Meta>({ cursor });
      for (const { name, metadata } of page.keys) {
        if (name.startsWith('audio/')) audio.push({ key: name, size: metadata?.size, name: metadata?.name, uploaded: metadata?.uploaded });
        else if (isBackupKey(name)) {
          const value = await env.STORE.get(name);
          if (value !== null) kv[name] = value;
        }
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return json({ kv, audio });
  } catch {
    return json({ error: 'Could not read the storage. Try again.' }, 503);
  }
};
