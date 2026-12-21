/**
 * Where the optional AI separation model lives. Kept tiny and free of any ONNX code so the
 * main bundle can import it without growing.
 *
 * Model: htdemucs (Meta, MIT licence) exported to ONNX by timcsy, a single file with the
 * spectral pre/post-processing left to the app (see aiDsp.ts). The URL is pinned to an exact
 * commit of the Hugging Face repository so it can never change under us.
 */
export const MODEL_URL =
  'https://huggingface.co/timcsy/demucs-web-onnx/resolve/92e33df61cfc9eb820272aaa62d2ef6dcf4d950d/htdemucs_embedded.onnx';
/** Exact size of that file in bytes, used to reject a truncated download. */
export const MODEL_BYTES = 180534758;
export const MODEL_CACHE = 'orpheus-ai-model-v1';
/** AI mode is slow and memory hungry, so it takes shorter songs than the quick method. */
export const AI_MAX_SECONDS = 6 * 60;
/** Above this length the Add page warns that AI mode will take a long time. */
export const AI_WARN_SECONDS = 4 * 60;

export function modelSizeLabel(): string {
  return `${Math.round(MODEL_BYTES / 1e7) * 10} MB`; // 180 MB, rounded so it reads as an estimate
}

/** True when the model is already stored on this device, so no download is needed. */
export async function isModelCached(): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const cache = await caches.open(MODEL_CACHE);
    const hit = await cache.match(MODEL_URL);
    return Boolean(hit && Number(hit.headers.get('Content-Length')) === MODEL_BYTES);
  } catch {
    return false;
  }
}
