// Imports the singer's own Rubato bundle ZIP into this browser only.
// The weights are never uploaded, fetched from the internet, or bundled with the app.
import { RUBATO_FILES, clearRubatoAssets, getRubatoAsset, getRubatoManifest, putRubatoBundle, rubatoAssetKeys, type RubatoFile, type RubatoManifest } from './rubatoStore';

export interface RubatoMeta {
  frontend: {
    sample_rate: number;
    hop_length: number;
    n_bins: number;
    bins_per_octave?: number;
    fmin?: number;
    filter_scale?: number;
    gamma?: number;
    log_scale?: number;
  };
  rf: number;
  n_bins: number;
  n_classes: number;
  label_delay: number;
  cache_shape: number[];
  hmm_power: number;
  bundle?: string;
}

class BundleError extends Error {
  constructor(
    readonly kind: 'file' | 'zip' | 'missing' | 'corrupt' | 'quota' | 'storage',
    message: string,
  ) {
    super(message);
  }
}

const MAX_ZIP_BYTES = 60 * 1024 * 1024;
const MAX_FILE_BYTES: Record<RubatoFile, number> = {
  'meta.json': 100_000,
  'model.onnx': 100 * 1024 * 1024,
  'state.bin': 100 * 1024 * 1024,
  'hmm.bin': 10 * 1024 * 1024,
};

async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([Uint8Array.from(bytes)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Minimal ZIP reader using the browser's own DecompressionStream, keeping only the four model files. */
export async function readBundleZip(arrayBuffer: ArrayBuffer): Promise<Map<RubatoFile, Uint8Array>> {
  if (arrayBuffer.byteLength > MAX_ZIP_BYTES) throw new BundleError('zip', 'That file is too large for a chord model.');
  const dv = new DataView(arrayBuffer);
  const u8 = new Uint8Array(arrayBuffer);
  if (u8.length < 22) throw new BundleError('zip', 'That is not a ZIP file.');
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new BundleError('zip', 'That is not a ZIP file.');
  const count = dv.getUint16(eocd + 10, true);
  if (count <= 0 || count > 500) throw new BundleError('zip', 'That ZIP file does not look like a Rubato bundle.');
  const cdOffset = dv.getUint32(eocd + 16, true);
  const files = new Map<RubatoFile, Uint8Array>();
  const decoder = new TextDecoder();
  let p = cdOffset;
  let declared = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) throw new BundleError('corrupt', 'The ZIP file is damaged.');
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const uncompSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOffset = dv.getUint32(p + 42, true);
    const name = decoder.decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const base = name.split(/[\\/]/).pop() ?? '';
    if (!(RUBATO_FILES as readonly string[]).includes(base)) continue;
    const key = base as RubatoFile;
    if (files.has(key)) throw new BundleError('corrupt', `The bundle has two ${key} files.`);
    if (uncompSize > MAX_FILE_BYTES[key]) throw new BundleError('corrupt', `${key} is too large.`);
    declared += uncompSize;
    if (declared > 140 * 1024 * 1024) throw new BundleError('corrupt', 'The ZIP file is too large when unpacked.');
    if (localOffset + 30 > u8.length || dv.getUint32(localOffset, true) !== 0x04034b50) throw new BundleError('corrupt', 'The ZIP file is damaged.');
    const lNameLen = dv.getUint16(localOffset + 26, true);
    const lExtraLen = dv.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    if (start + compSize > u8.length) throw new BundleError('corrupt', 'The ZIP file is damaged.');
    const comp = u8.subarray(start, start + compSize);
    let data: Uint8Array;
    if (method === 0) data = comp.slice();
    else if (method === 8) data = await inflateRaw(comp);
    else throw new BundleError('zip', `Unsupported ZIP compression for ${key}.`);
    if (data.length !== uncompSize) throw new BundleError('corrupt', `The ZIP file is damaged (${key}).`);
    files.set(key, data);
  }
  for (const name of RUBATO_FILES) if (!files.has(name) || files.get(name)!.length === 0) throw new BundleError('missing', `The bundle is missing ${name}.`);
  return files;
}

/** Checks the four files actually fit together and returns the parsed meta and manifest hashes. */
export async function validateBundle(files: Map<RubatoFile, Uint8Array>): Promise<{ meta: RubatoMeta; manifest: RubatoManifest }> {
  const metaBytes = files.get('meta.json')!;
  let meta: RubatoMeta;
  try {
    meta = JSON.parse(new TextDecoder().decode(metaBytes)) as RubatoMeta;
  } catch {
    throw new BundleError('corrupt', 'meta.json is not valid JSON.');
  }
  const frontend = meta?.frontend;
  if (
    !frontend ||
    frontend.sample_rate !== 16000 ||
    frontend.hop_length !== 640 ||
    !Number.isInteger(meta.rf) ||
    meta.rf <= 0 ||
    !Number.isInteger(meta.n_bins) ||
    meta.n_bins !== frontend.n_bins ||
    meta.n_bins <= 0 ||
    !Number.isInteger(meta.n_classes) ||
    meta.n_classes <= 0 ||
    !Array.isArray(meta.cache_shape) ||
    !meta.cache_shape.length ||
    !meta.cache_shape.every((n) => Number.isInteger(n) && n > 0)
  ) {
    throw new BundleError('corrupt', 'meta.json is not a Rubato v13 bundle.');
  }
  const stateValues = meta.cache_shape.reduce((a, b) => a * b, 1) * 2;
  const stateBytes = stateValues * 4;
  const hmmBytes = (meta.n_classes * meta.n_classes + meta.n_classes) * 8;
  if (files.get('state.bin')!.length !== stateBytes) throw new BundleError('corrupt', 'state.bin does not match meta.json.');
  if (files.get('hmm.bin')!.length !== hmmBytes) throw new BundleError('corrupt', 'hmm.bin does not match meta.json.');
  if (files.get('model.onnx')!.length < 100_000) throw new BundleError('corrupt', 'model.onnx is incomplete.');
  const manifest: RubatoManifest = {
    version: 1,
    bundle: typeof meta.bundle === 'string' && meta.bundle ? meta.bundle : 'v13',
    files: {},
  };
  for (const name of RUBATO_FILES) {
    const bytes = files.get(name)!;
    const digest = await crypto.subtle.digest('SHA-256', bytes.slice());
    manifest.files[name] = {
      bytes: bytes.length,
      sha256: [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join(''),
    };
  }
  return { meta, manifest };
}

export type RubatoImportResult =
  | { ok: true; bundle: string }
  | { ok: false; message: string };

/** Imports a local bundle ZIP. A failed import leaves any previous bundle untouched. */
export async function importRubatoBundle(file: File): Promise<RubatoImportResult> {
  try {
    if (!file || file.size <= 0) return { ok: false, message: 'Choose the Rubato bundle ZIP file.' };
    if (file.size > MAX_ZIP_BYTES) return { ok: false, message: 'That file is too large for a chord model.' };
    const arrayBuffer = await file.arrayBuffer();
    const files = await readBundleZip(arrayBuffer);
    const { manifest } = await validateBundle(files);
    const buffers: Record<string, ArrayBuffer> = {};
    for (const [name, bytes] of files) buffers[name] = bytes.slice().buffer;
    try {
      await putRubatoBundle(buffers, manifest);
    } catch (caught) {
      const name = caught instanceof Error ? caught.name : '';
      const text = caught instanceof Error ? caught.message : '';
      if (name === 'QuotaExceededError' || /quota/i.test(text)) {
        return { ok: false, message: 'This browser does not have enough storage space for the chord model.' };
      }
      return { ok: false, message: 'Could not save the chord model in this browser.' };
    }
    try {
      void navigator.storage?.persist?.().catch(() => undefined);
    } catch {
      // persistence is optional
    }
    return { ok: true, bundle: manifest.bundle };
  } catch (caught) {
    if (caught instanceof BundleError) return { ok: false, message: caught.message };
    return { ok: false, message: 'That is not a Rubato bundle ZIP file.' };
  }
}

export type RubatoStatus = 'ready' | 'missing' | 'damaged';

async function digestHex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Full hash and size check, run in the Worker before loading weights into ONNX Runtime. */
export async function verifyRubatoBundle(): Promise<{ ok: true; manifest: RubatoManifest } | { ok: false; message: string }> {
  try {
    const manifest = await getRubatoManifest();
    if (!manifest) return { ok: false, message: 'The chord model is missing. Import the Rubato bundle again.' };
    for (const name of RUBATO_FILES) {
      const expected = manifest.files?.[name];
      if (!expected || !(expected.bytes > 0) || typeof expected.sha256 !== 'string') {
        return { ok: false, message: 'The chord model is damaged. Import the Rubato bundle again.' };
      }
      const bytes = await getRubatoAsset(name);
      if (!bytes || bytes.byteLength !== expected.bytes || (await digestHex(bytes)) !== expected.sha256) {
        return { ok: false, message: 'The chord model is damaged. Import the Rubato bundle again.' };
      }
    }
    return { ok: true, manifest };
  } catch {
    return { ok: false, message: 'The chord model could not be read. Import the Rubato bundle again.' };
  }
}

export async function rubatoStatus(): Promise<{ state: RubatoStatus; bundle?: string }> {
  try {
    const manifest = await getRubatoManifest();
    if (!manifest) {
      const keys = await rubatoAssetKeys();
      return { state: keys.some((key) => key !== '__manifest') ? 'damaged' : 'missing' };
    }
    for (const name of RUBATO_FILES) {
      const done = manifest.files?.[name];
      if (!done || !(done.bytes > 0) || typeof done.sha256 !== 'string') return { state: 'damaged' };
      const bytes = await getRubatoAsset(name);
      if (!bytes || bytes.byteLength !== done.bytes) return { state: 'damaged' };
    }
    return { state: 'ready', bundle: manifest.bundle };
  } catch {
    return { state: 'missing' };
  }
}

export async function removeRubatoBundle(): Promise<boolean> {
  try {
    await clearRubatoAssets();
    return true;
  } catch {
    return false;
  }
}

export function rubatoErrorMessage(caught: unknown): string {
  if (caught instanceof BundleError) return caught.message;
  const text = caught instanceof Error ? caught.message : '';
  if (/quota/i.test(text)) return 'This browser does not have enough storage space for the chord model.';
  return 'Could not use the chord model. Import the Rubato bundle again.';
}
