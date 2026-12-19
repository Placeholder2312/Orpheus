import { json, requireAdmin, type ApiSet, type Env } from '../../_lib/shared';

interface StoredSong {
  id: string;
  title: string;
  singers: string[];
  tonic: number | null;
  mode: 'major' | 'minor' | null;
  instrumental: string;
  duration: number;
}

function validateSet(body: unknown):
  | { ok: true; accidentals: 'sharp' | 'flat'; songs: StoredSong[] }
  | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Body must be a JSON object.' };
  }
  const input = body as Record<string, unknown>;
  if (input.accidentals !== 'sharp' && input.accidentals !== 'flat') {
    return { ok: false, error: 'accidentals must be "sharp" or "flat".' };
  }
  if (!Array.isArray(input.songs)) {
    return { ok: false, error: 'songs must be an array.' };
  }

  const songs: StoredSong[] = [];
  for (let i = 0; i < input.songs.length; i++) {
    const raw = input.songs[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `Song ${i} must be an object.` };
    }
    const song = raw as Record<string, unknown>;
    if (typeof song.id !== 'string' || !song.id.trim()) {
      return { ok: false, error: `Song ${i} needs a string id.` };
    }
    if (typeof song.title !== 'string') {
      return { ok: false, error: `Song ${i} needs a string title.` };
    }
    const singers = Array.isArray(song.singers)
      ? song.singers
          .filter((name): name is string => typeof name === 'string')
          .map((name) => name.trim())
          .filter(Boolean)
      : [];
    if (!Array.isArray(song.singers)) {
      return { ok: false, error: `Song ${i} singers must be an array.` };
    }

    let tonic: number | null = null;
    if (song.tonic !== null && song.tonic !== undefined) {
      if (
        typeof song.tonic !== 'number' ||
        !Number.isInteger(song.tonic) ||
        song.tonic < 0 ||
        song.tonic > 11
      ) {
        return { ok: false, error: `Song ${i} tonic must be 0-11 or null.` };
      }
      tonic = song.tonic;
    }

    let mode: 'major' | 'minor' | null = null;
    if (song.mode !== null && song.mode !== undefined) {
      if (song.mode !== 'major' && song.mode !== 'minor') {
        return { ok: false, error: `Song ${i} mode must be "major" or "minor" or null.` };
      }
      mode = song.mode;
    }
    if ((tonic === null) !== (mode === null)) {
      return { ok: false, error: `Song ${i} needs both tonic and mode, or neither.` };
    }

    if (typeof song.instrumental !== 'string') {
      return { ok: false, error: `Song ${i} instrumental must be a string.` };
    }
    if (typeof song.duration !== 'number' || !Number.isFinite(song.duration) || song.duration < 0) {
      return { ok: false, error: `Song ${i} duration must be a non-negative number.` };
    }

    songs.push({
      id: song.id.trim(),
      title: song.title,
      singers,
      tonic,
      mode,
      instrumental: song.instrumental.trim(),
      duration: song.duration,
    });
  }

  return { ok: true, accidentals: input.accidentals, songs };
}

export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireAdmin(request, env);
  if (denied) return denied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  const checked = validateSet(body);
  if (!checked.ok) return json({ error: checked.error }, 400);

  let previous: ApiSet | null = null;
  const current = await env.BUCKET.get('set.json');
  if (current) {
    try {
      const parsed = (await current.json()) as ApiSet;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.songs)) {
        previous = parsed;
      }
    } catch {
      previous = null;
    }
  }
  if (!previous) {
    previous = { version: 0, accidentals: 'sharp', songs: [] };
  } else {
    // Keep the exact previous bytes when the stored set was valid JSON.
    const again = await env.BUCKET.get('set.json');
    if (again) await env.BUCKET.put('set.prev.json', await again.arrayBuffer());
  }
  if (!current) {
    await env.BUCKET.put('set.prev.json', JSON.stringify(previous), {
      httpMetadata: { contentType: 'application/json' },
    });
  }

  const next: ApiSet = {
    version: (previous.version || 0) + 1,
    accidentals: checked.accidentals,
    songs: checked.songs,
  };
  await env.BUCKET.put('set.json', JSON.stringify(next), {
    httpMetadata: { contentType: 'application/json' },
  });
  return json(next);
};
