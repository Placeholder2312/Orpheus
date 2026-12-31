import { deleteSharedRecord, json, readMedleys, requireAdmin, storageWriteError, writeSharedRecord, type ApiSet, type Env, type StoredMedley } from '../_lib/shared';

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

/** Sets or removes the joined recording of linked songs. Lyrics stay with each song (/api/lyrics). */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);

  const denied = requireAdmin(request, env);
  if (denied) return denied;

  let body: { id?: unknown; audio?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  if (typeof body.id !== 'string') return json({ error: 'Needs a medley id.' }, 400);
  const ids = body.id.split('+');
  try {
    let songIds: string[] = [];
    try {
      const set = JSON.parse((await env.STORE.get('set.json')) ?? 'null') as ApiSet | null;
      songIds = (set?.songs ?? []).map((song) => (song as { id: string }).id);
    } catch {
      songIds = [];
    }
    const medleys = await readMedleys(env, true, [body.id]);
    // a kept recording can be removed after one of its songs has gone
    const removingKept = body.audio === null && Object.hasOwn(medleys, body.id);
    if (!removingKept && (ids.length < 2 || !ids.every((id) => songIds.includes(id)))) return json({ error: 'Those songs do not exist.' }, 404);

    const medley: StoredMedley = {};
    if (body.audio !== null) {
      const audio = cleanAudio(body.audio);
      if (!audio) return json({ error: 'The joined recording or its marks are not valid.' }, 400);
      medley.audio = audio;
      await writeSharedRecord(env, 'medleys', body.id, medley);
    } else {
      await deleteSharedRecord(env, 'medleys', body.id);
    }
    return json({ medley });
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
};
