// Backup and restore of everything in one zip: every stored data key exactly as saved, and every audio file.
// The zip is written as it is built (straight to a file where the browser allows it), and read back the same way,
// so a big set does not have to fit in memory.

export const BACKUP_FORMAT = 'orpheus-backup';

export interface Manifest {
  format: typeof BACKUP_FORMAT;
  version: 1;
  createdAt: string;
  kv: { name: string; bytes: number; sha256?: string }[];
  audio: { key: string; bytes: number; name?: string; uploaded?: number }[];
}

const encoder = new TextEncoder();

export async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text) as BufferSource));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface BackupResult {
  data: number;
  audio: number;
  missing: string[];
}

interface Sink {
  write(chunk: Uint8Array): void;
  finish(): Promise<void>;
}

const authHeaders = (password: string): HeadersInit => ({ Authorization: `Bearer ${password}` });

/** Reads everything from the server and writes it into the zip. Audio files that cannot be read are listed, not hidden. */
export async function buildBackup(password: string, target: Sink, onProgress: (text: string) => void, signal?: AbortSignal): Promise<BackupResult> {
  onProgress('Reading everything…');
  const response = await fetch('/api/admin/backup', { headers: authHeaders(password), cache: 'no-store', signal });
  if (!response.ok) throw new Error(response.status === 401 ? 'The admin password was not accepted.' : 'The server did not answer.');
  const listing = (await response.json()) as { kv: Record<string, string>; audio: { key: string; size?: number; name?: string; uploaded?: number }[] };

  const { Zip, ZipDeflate, ZipPassThrough } = await import('fflate');
  let failure: Error | null = null;
  let finished: () => void = () => {};
  const closed = new Promise<void>((resolve) => (finished = resolve));
  const zip = new Zip((error, chunk, final) => {
    if (error) failure = error;
    else target.write(chunk);
    if (final || error) finished();
  });
  const addText = (name: string, text: string): void => {
    const entry = new ZipDeflate(name, { level: 6 });
    zip.add(entry);
    entry.push(encoder.encode(text), true);
  };

  // Audio is fetched first so the manifest only lists what really went in.
  const kvNames = Object.keys(listing.kv);
  const manifest: Manifest = {
    format: BACKUP_FORMAT,
    version: 1,
    createdAt: new Date().toISOString(),
    kv: await Promise.all(kvNames.map(async (name) => ({ name, bytes: encoder.encode(listing.kv[name]).length, sha256: await sha256(listing.kv[name]) }))),
    audio: [],
  };
  // The manifest is the first file in the zip, so it has to be known before the audio: sizes come from the listing, and a
  // file that cannot be read is dropped from the restore check by its name in `missing`.
  manifest.audio = listing.audio.map((file) => ({ key: file.key, bytes: file.size ?? 0, name: file.name, uploaded: file.uploaded }));
  addText('manifest.json', JSON.stringify(manifest));
  kvNames.forEach((name) => addText(`data/${name}`, listing.kv[name]));

  const missing: string[] = [];
  let saved = 0;
  for (let i = 0; i < listing.audio.length; i++) {
    if (signal?.aborted) throw new Error('Backup cancelled.');
    onProgress(`Saving audio ${i + 1} of ${listing.audio.length}…`);
    const key = listing.audio[i].key;
    try {
      const file = await fetch(`/api/${key}`, { signal });
      if (!file.ok || !file.body) throw new Error(String(file.status));
      const entry = new ZipPassThrough(key); // MP3s are already compressed
      const reader = file.body.getReader();
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
      // only add the entry once the whole file arrived, so a dropped connection never leaves half a file in the zip
      zip.add(entry);
      chunks.forEach((chunk) => entry.push(chunk, false));
      entry.push(new Uint8Array(0), true);
      saved++;
    } catch {
      if (signal?.aborted) throw new Error('Backup cancelled.');
      missing.push(key);
    }
  }
  if (missing.length) addText('missing.txt', `These audio files could not be read when the backup was made:\n${missing.join('\n')}\n`);
  zip.end();
  await closed;
  if (failure) throw failure;
  await target.finish();
  return { data: kvNames.length, audio: saved, missing };
}

const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/**
 * Puts a backup file back. Audio goes first (it only ever adds files), then every data key is checked and switched in at
 * once, so a damaged or partial file changes nothing that people see.
 */
export async function restoreBackup(file: File, password: string, onProgress: (text: string) => void): Promise<BackupResult> {
  const { Unzip, UnzipInflate, UnzipPassThrough } = await import('fflate');
  let manifest: Manifest | null = null;
  const data: Record<string, string> = {};
  const seen = new Set<string>();
  const missing: string[] = [];
  let audio = 0;
  let pending: Promise<void>[] = [];
  let failure: Error | null = null;
  const decoder = new TextDecoder();

  const upload = async (key: string, bytes: Uint8Array): Promise<void> => {
    const meta = manifest?.audio.find((item) => item.key === key);
    if (!meta) throw new Error(`The backup has an audio file it does not list (${key}).`);
    if (meta.bytes && meta.bytes !== bytes.length) throw new Error(`The audio file ${key} is incomplete.`);
    const query = new URLSearchParams({ key, name: meta.name ?? '', size: String(bytes.length), uploaded: String(meta.uploaded ?? '') });
    let lastError = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await fetch(`/api/admin/restore?${query}`, { method: 'PUT', headers: authHeaders(password), body: bytes as BodyInit });
      if (response.ok) {
        audio++;
        seen.add(key);
        return;
      }
      lastError = (await response.json().catch(() => ({ error: '' }))) .error ?? '';
      if (response.status === 401) throw new Error('The admin password was not accepted.');
      if (response.status >= 400 && response.status < 500) break;
    }
    throw new Error(`Could not restore ${key}. ${lastError}`.trim());
  };

  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  unzip.onfile = (entry) => {
    const parts: Uint8Array[] = [];
    entry.ondata = (error, chunk, final) => {
      if (error) {
        failure = error;
        return;
      }
      parts.push(chunk);
      if (!final) return;
      const bytes = concat(parts);
      const name = entry.name;
      if (name === 'manifest.json') {
        try {
          const parsed = JSON.parse(decoder.decode(bytes)) as Manifest;
          if (parsed.format !== BACKUP_FORMAT || parsed.version !== 1) throw new Error('x');
          manifest = parsed;
        } catch {
          failure = new Error('This is not an Orpheus backup file.');
        }
      } else if (name.startsWith('data/')) data[name.slice(5)] = decoder.decode(bytes);
      else if (name.startsWith('audio/')) {
        if (!manifest) failure = new Error('This is not an Orpheus backup file.');
        else pending.push(upload(name, bytes).catch((cause: Error) => void (failure = cause)));
      }
    };
    entry.start();
  };

  const reader = file.stream().getReader();
  let bytesRead = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      unzip.push(new Uint8Array(0), true);
      break;
    }
    unzip.push(value, false);
    bytesRead += value.length;
    if (failure) throw failure;
    // keep only a few audio files waiting in memory at a time
    if (pending.length >= 3) {
      await Promise.all(pending);
      pending = [];
      if (failure) throw failure;
    }
    onProgress(`Restoring… ${Math.min(99, Math.round((bytesRead / file.size) * 100))}%`);
  }
  await Promise.all(pending);
  if (failure) throw failure;

  // checks before anything visible changes
  const found = manifest as Manifest | null;
  if (!found) throw new Error('This is not an Orpheus backup file.');
  for (const item of found.kv) {
    const text = data[item.name];
    const changed = text === undefined || encoder.encode(text).length !== item.bytes || (item.sha256 !== undefined && (await sha256(text)) !== item.sha256);
    if (changed) throw new Error(`The backup is damaged ("${item.name}"). Nothing was changed.`);
  }
  const lost = found.audio.filter((item) => !seen.has(item.key));
  const listed = (await fetch('/api/admin/backup', { headers: authHeaders(password), cache: 'no-store' }).then((r) => r.json()).catch(() => ({ audio: [] }))) as { audio: { key: string }[] };
  const there = new Set(listed.audio.map((item) => item.key));
  lost.forEach((item) => (there.has(item.key) ? undefined : missing.push(item.key)));

  onProgress('Switching to the restored data…');
  const response = await fetch('/api/admin/restore', { method: 'POST', headers: { ...authHeaders(password), 'Content-Type': 'application/json' }, body: JSON.stringify({ kv: data }) });
  if (!response.ok) throw new Error(((await response.json().catch(() => ({ error: '' }))) as { error?: string }).error || 'The server did not accept the backup. Nothing was changed.');
  return { data: found.kv.length, audio, missing };
}

type Picker = (options: unknown) => Promise<{ createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void> }> }>;

/** Opens the place the zip goes. Must run straight from the click, before any waiting. */
export async function openBackupTarget(name: string): Promise<Sink> {
  const pick = (window as unknown as { showSaveFilePicker?: Picker }).showSaveFilePicker;
  if (pick) {
    const handle = await pick({ suggestedName: name, types: [{ description: 'Zip file', accept: { 'application/zip': ['.zip'] } }] });
    const writable = await handle.createWritable();
    let queue: Promise<void> = Promise.resolve();
    return {
      write: (chunk) => {
        const copy = chunk.slice();
        queue = queue.then(() => writable.write(copy));
      },
      finish: async () => {
        await queue;
        await writable.close();
      },
    };
  }
  const parts: Uint8Array[] = [];
  return {
    write: (chunk) => void parts.push(chunk.slice()),
    finish: async () => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob(parts as BlobPart[], { type: 'application/zip' }));
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    },
  };
}
