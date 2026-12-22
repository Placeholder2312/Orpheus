/**
 * After a new version is deployed, a phone that still runs the old page asks for a lazy chunk
 * whose file no longer exists. Reloading once fetches the new page, which asks for the right one.
 */
const RELOAD_KEY = 'orpheus-chunk-reload';

export function isChunkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /dynamically imported module|importing a module script failed|Unable to preload/i.test(message);
}

/** Reloads the page once (at most every 30 s). Returns true if a reload was started. */
export function reloadForNewVersion(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < 30_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  location.reload();
  return true;
}

export function installChunkReload(): void {
  window.addEventListener('vite:preloadError', (event) => {
    if (reloadForNewVersion()) event.preventDefault();
  });
}

/** Wraps a dynamic import: on a stale-chunk failure the page reloads onto the new version. */
export async function lazyImport<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (isChunkError(error) && reloadForNewVersion()) return new Promise<T>(() => {});
    throw error;
  }
}
