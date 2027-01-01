import {
  AUDIO_KEY,
  MAX_COMMUNITY_SONGS,
  json,
  readCommunity,
  requireSinger,
  storageWriteError,
  writeSharedRecord,
  type CommunitySong,
  type Env,
} from '../../_lib/shared';

async function audioExists(env: Env, key: string): Promise<boolean> {
  const stream = await env.STORE.get(key, 'stream');
  if (!stream) return false;
  await stream.cancel();
  return true;
}

/** Adds a song to the singers' set. The audio was uploaded first, so it is checked here. */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireSinger(request, env);
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 80) : '';
  if (!title) return json({ error: 'Give the song a title.' }, 400);
  const addedBy = typeof body.addedBy === 'string' ? body.addedBy.trim().slice(0, 40) : '';
  const requestId = typeof body.id === 'string' ? body.id : '';
  if (requestId && !/^c[a-f0-9]{32}$/.test(requestId)) return json({ error: 'That request id is not valid.' }, 400);

  const tonic =
    typeof body.tonic === 'number' && Number.isInteger(body.tonic) && body.tonic >= 0 && body.tonic <= 11
      ? body.tonic
      : null;
  const mode = tonic !== null && (body.mode === 'major' || body.mode === 'minor') ? body.mode : null;
  const keyOf = (value: unknown): string => (typeof value === 'string' && AUDIO_KEY.test(value) ? value : '');
  const instrumental = keyOf(body.instrumental);
  const vocals = keyOf(body.vocals);
  if (!instrumental && !vocals) return json({ error: 'The song needs audio.' }, 400);
  const duration =
    typeof body.duration === 'number' && Number.isFinite(body.duration) && body.duration > 0 && body.duration < 6 * 3600
      ? Math.round(body.duration * 1000) / 1000
      : 0;

  for (const key of [instrumental, vocals]) {
    if (key && !(await audioExists(env, key))) {
      return json({ error: 'The uploaded audio was not found. Try adding the song again.' }, 400);
    }
  }

  try {
    const songs = await readCommunity(env);
    const existing = requestId ? songs.find((item) => item.id === requestId) : undefined;
    if (existing) {
      const sameRequest = existing.title === title && existing.addedBy === addedBy && existing.tonic === tonic && existing.mode === mode &&
        existing.instrumental === instrumental && existing.vocals === vocals && existing.duration === duration;
      if (!sameRequest) return json({ error: 'That add request was already used with different details. Start a new submission.' }, 409);
      return json({ song: existing }, 201);
    }
    if (songs.length >= MAX_COMMUNITY_SONGS) {
      return json({ error: 'The singers set is full. Ask the admin to remove some songs.' }, 409);
    }
    const song: CommunitySong = {
      id: requestId || `c${crypto.randomUUID().replace(/-/g, '')}`,
      title,
      singers: addedBy ? [addedBy] : [],
      tonic,
      mode,
      instrumental,
      vocals,
      duration,
      lyrics: '',
      addedBy,
      added: Date.now(),
    };
    await writeSharedRecord(env, 'community', song.id, song);
    return json({ song }, 201);
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
};
