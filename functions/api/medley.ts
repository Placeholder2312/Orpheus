import { json, MAX_LYRICS, readMedleys, requireAdmin, storageWriteError, MEDLEYS_KEY, type ApiSet, type Env, type StoredMedley } from '../_lib/shared';

const AUDIO_KEY = /^audio\/[A-Za-z0-9_-]+\.mp3$/;

function cleanAudio(raw: unknown): StoredMedley['audio'] | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const duration = Number(value.duration);
  if (!(duration > 0) || !Array.isArray(value.marks) || value.marks.length > 8) return null;
  const marks = (value.marks as { start?: unknown; next?: unknown }[]).map((m) => ({ start: Number(m?.start), next: Number(m?.next) }));
  if (marks.some((m) => !(m.start > 0 && m.next >= m.start && m.next < duration))) return null;
  const audio: NonNullable<StoredMedley['audio']> = { duration, marks };
  for (const kind of ['vocals', 'guitar', 'track'] as const) {
    const key = value[kind];
    if (typeof key === 'string' && AUDIO_KEY.test(key)) audio[kind] = key;
  }
  return audio.vocals || audio.guitar || audio.track ? audio : null;
}

/** Lyrics of a medley can be edited by singers; the joined recording needs the admin password. */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);

  let body: { id?: unknown; text?: { songs?: unknown; changes?: unknown }; audio?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  if (typeof body.id !== 'string') return json({ error: 'Needs a medley id.' }, 400);
  const ids = body.id.split('+');
  let songIds: string[] = [];
  try {
    const set = JSON.parse((await env.STORE.get('set.json')) ?? 'null') as ApiSet | null;
    songIds = (set?.songs ?? []).map((song) => (song as { id: string }).id);
  } catch {
    songIds = [];
  }
  if (ids.length < 2 || !ids.every((id) => songIds.includes(id))) return json({ error: 'Those songs do not exist.' }, 404);

  const medleys = await readMedleys(env);
  const medley = medleys[body.id] ?? { text: { songs: [], changes: [] } };
  if (body.audio !== undefined) {
    const denied = requireAdmin(request, env);
    if (denied) return denied;
    if (body.audio === null) delete medley.audio;
    else {
      const audio = cleanAudio(body.audio);
      if (!audio) return json({ error: 'The joined recording or its marks are not valid.' }, 400);
      medley.audio = audio;
    }
  } else if (body.text) {
    const clean = (list: unknown): string[] =>
      Array.isArray(list) ? list.slice(0, ids.length).map((t) => (typeof t === 'string' ? t.replace(/\r\n?/g, '\n') : '')) : [];
    const text = { songs: clean(body.text.songs), changes: clean(body.text.changes) };
    if (JSON.stringify(text).length > MAX_LYRICS * 2) return json({ error: 'The lyrics are too long.' }, 413);
    medley.text = text;
  } else {
    return json({ error: 'Nothing to save.' }, 400);
  }
  medleys[body.id] = medley;
  try {
    await env.STORE.put(MEDLEYS_KEY, JSON.stringify(medleys));
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ medley });
};
