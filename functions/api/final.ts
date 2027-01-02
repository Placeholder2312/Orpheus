import { json, requireAdmin, storageWriteError, type Env } from '../_lib/shared';
import type { FinalSection, FinalTrack } from '../../src/types';

export const FINAL_KEY = 'final.json';
const AUDIO_KEY = /^audio\/[A-Za-z0-9_-]+\.mp3$/;

/** Returns an error message, or null when the record is valid. */
export function validateFinal(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'The final track is not valid.';
  const record = value as Record<string, unknown>;
  for (const field of ['audio', 'vocals', 'instruments'] as const) {
    if (record[field] !== undefined && (typeof record[field] !== 'string' || !AUDIO_KEY.test(record[field] as string))) {
      return field === 'audio' ? 'Choose an MP3 file for the final track.' : 'Choose MP3 files for Vocals and Instruments.';
    }
  }
  const legacy = typeof record.audio === 'string';
  const dual = typeof record.vocals === 'string' && typeof record.instruments === 'string';
  if (record.vocals !== undefined || record.instruments !== undefined) {
    if (!dual) return 'Upload both the Vocals and Instruments MP3 files.';
  } else if (!legacy) {
    return 'Upload both the Vocals and Instruments MP3 files.';
  }
  const duration = Number(record.duration);
  if (!Number.isFinite(duration) || !(duration > 0)) return 'The final track needs a length above zero.';
  if (!Array.isArray(record.sections) || record.sections.length < 1 || record.sections.length > 40) {
    return 'Add between 1 and 40 sections.';
  }
  const ids = new Set<string>();
  let previous = -1;
  for (const raw of record.sections as unknown[]) {
    if (!raw || typeof raw !== 'object') return 'Each section must be a song or a break.';
    const section = raw as Record<string, unknown>;
    if (typeof section.id !== 'string' || !section.id.trim()) return 'Each section needs an id.';
    if (ids.has(section.id)) return 'Each section needs its own id.';
    ids.add(section.id);
    if (section.kind !== 'song' && section.kind !== 'break') return 'Each section must be a song or a break.';
    if (section.kind === 'song' && (typeof section.songId !== 'string' || !section.songId)) return 'A song section needs a song.';
    if (section.label !== undefined && (typeof section.label !== 'string' || section.label.length > 30)) {
      return 'Labels can be up to 30 characters.';
    }
    const start = section.start;
    if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) return 'Each section needs a start time.';
    if (previous < 0 && start !== 0) return 'The first section must start at 0:00.';
    if (previous >= 0 && !(start > previous)) return 'Marks must go up in order.';
    if (!(start < duration)) return 'Every mark must be inside the track.';
    previous = start;
  }
  return null;
}

function readFinal(raw: string | null): FinalTrack | null | 'invalid' {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return validateFinal(parsed) ? 'invalid' : (parsed as FinalTrack);
  } catch {
    return 'invalid';
  }
}

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  try {
    const final = readFinal(await env.STORE.get(FINAL_KEY));
    if (final === 'invalid') return json({ error: 'The saved final track is unavailable or invalid.' }, 503);
    return json({ final });
  } catch {
    return json({ error: 'The saved final track is unavailable or invalid.' }, 503);
  }
};

export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);

  const denied = requireAdmin(request, env);
  if (denied) return denied;

  let body: { final?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  const problem = validateFinal(body?.final);
  if (problem) return json({ error: problem }, 400);
  const record = body.final as FinalTrack;
  const dual = typeof record.vocals === 'string' && typeof record.instruments === 'string';
  const clean: FinalTrack = {
    ...(dual ? { vocals: record.vocals, instruments: record.instruments } : { audio: record.audio }),
    duration: record.duration,
    sections: record.sections.map((section): FinalSection => ({
      id: section.id,
      kind: section.kind,
      ...(section.kind === 'song' ? { songId: section.songId } : {}),
      ...(section.label !== undefined ? { label: section.label } : {}),
      start: section.start,
    })),
  };
  try {
    await env.STORE.put(FINAL_KEY, JSON.stringify(clean));
    return json({ final: clean });
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
};

export const onRequestDelete: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);

  const denied = requireAdmin(request, env);
  if (denied) return denied;

  try {
    await env.STORE.delete(FINAL_KEY);
    return json({ final: null });
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
};
