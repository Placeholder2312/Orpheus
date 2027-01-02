import { isKnownSongId, json, MAX_LYRICS, sharedRecordKey, storageWriteError, writeSharedRecord, type Env } from '../_lib/shared';

/** A song's guitar tabs: one shared text per song, saved from the song page like lyrics. No password. */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!id || id.length > 200) return json({ error: 'Needs a song id.' }, 400);
  try {
    const raw = await env.STORE.get(sharedRecordKey('tabs', id));
    const parsed = raw ? (JSON.parse(raw) as { value?: { text?: unknown } }) : null;
    const text = typeof parsed?.value?.text === 'string' ? parsed.value.text : '';
    return json({ text });
  } catch {
    return json({ error: 'Could not read the tabs.' }, 503);
  }
};

export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);
  let body: { id?: unknown; text?: unknown };
  try {
    body = (await request.json()) as { id?: unknown; text?: unknown };
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  if (typeof body.id !== 'string' || typeof body.text !== 'string') return json({ error: 'Needs a song id and text.' }, 400);
  const text = body.text.replace(/\r\n?/g, '\n');
  if (text.length > MAX_LYRICS) return json({ error: 'The tabs are too long.' }, 413);
  try {
    if (!(await isKnownSongId(env, body.id))) return json({ error: 'That song does not exist.' }, 404);
    await writeSharedRecord(env, 'tabs', body.id, { text, updated: Date.now() });
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ text });
};
