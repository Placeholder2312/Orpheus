import { REFERENCES_KEY, json, readReferences, requireAdmin, storageWriteError, type Env } from '../_lib/shared';
import { usedAudio } from '../_lib/bin';
import { parseReferences, referenceAudioKeys } from '../../src/referenceModel';

/** Reference songs are visible to the app, but only the admin can change the list. */
export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  try {
    return json({ references: await readReferences(env) });
  } catch {
    return json({ error: 'Stored reference songs are unavailable or invalid.' }, 503);
  }
};

/** Replaces the whole list. Audio files that no remaining reference or song uses are freed. */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireAdmin(request, env);
  if (denied) return denied;

  let body: { references?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  const references = parseReferences(body?.references);
  if (!references) return json({ error: 'Reference songs need an id and at least one named audio track.' }, 400);

  try {
    const before = await readReferences(env, true);
    const beforeKeys = new Set(before.flatMap(referenceAudioKeys));
    const kept = new Set(references.flatMap(referenceAudioKeys));
    await env.STORE.put(REFERENCES_KEY, JSON.stringify(references));
    const removed = [...beforeKeys].filter((key) => !kept.has(key));
    if (removed.length) {
      const inUse = await usedAudio(env);
      for (const key of removed) {
        if (!inUse.has(key)) await env.STORE.delete(key);
      }
    }
    return json({ references });
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
};
