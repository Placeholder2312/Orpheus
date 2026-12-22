import { json, requireAdmin, storageWriteError, type Env } from '../../_lib/shared';

const MAX_BYTES = 20 * 1024 * 1024;

function looksLikeMp3(bytes: Uint8Array): boolean {
  if (bytes.length < 3) return false;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true; // "ID3"
  if (bytes.length < 2 || bytes[0] !== 0xff) return false;
  const b1 = bytes[1];
  if ((b1 & 0xe0) !== 0xe0) return false; // frame sync
  if ((b1 & 0x18) === 0x08) return false; // reserved MPEG version
  if ((b1 & 0x06) === 0) return false; // reserved layer
  return true;
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireAdmin(request, env);
  if (denied) return denied;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ error: 'Expected multipart form data.' }, 400);
  }
  const entry = form.get('file');
  if (!entry || typeof entry === 'string') {
    return json({ error: 'Missing MP3 file field "file".' }, 400);
  }
  const file = entry as File;
  if (file.size === 0) return json({ error: 'The file is empty.' }, 400);
  if (file.size > MAX_BYTES) return json({ error: 'MP3 files must be 20 MB or smaller.' }, 413);

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (!looksLikeMp3(bytes)) {
    return json({ error: 'That file is not audio. Please upload an MP3.' }, 415);
  }

  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash8 = toHex(new Uint8Array(digest)).slice(0, 8);
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
  const key = `audio/${id}-${hash8}.mp3`;
  try {
    await env.STORE.put(key, buffer, { metadata: { name: file.name.slice(0, 150), size: file.size, uploaded: Date.now() } });
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }

  return json({ key }, 201);
};
