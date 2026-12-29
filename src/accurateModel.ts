// The big beat model (83 MB): fetched once on a laptop and kept in the browser, never bundled with the app.
const SOURCE = 'https://huggingface.co/ashudesai/songbird-models/resolve/main/final0.onnx';
const CACHE = 'orpheus-models';
const KEY = '/__models/beat-accurate';

function source(): string {
  try {
    return localStorage.getItem('orpheus.accurateUrl') || SOURCE; // lets a test point at another copy
  } catch {
    return SOURCE;
  }
}

export async function accurateModel(onStatus: (text: string) => void): Promise<ArrayBuffer | null> {
  try {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(KEY);
    if (saved) return await saved.arrayBuffer();
    onStatus('Getting the accurate model, once (83 MB)…');
    const response = await fetch(source());
    if (!response.ok) return null;
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength < 1_000_000) return null;
    await cache.put(KEY, new Response(bytes.slice(0)));
    return bytes;
  } catch {
    return null;
  }
}
