// Browser-local storage for the user's Rubato bundle. It never leaves this device.
export const RUBATO_FILES = ['meta.json', 'model.onnx', 'state.bin', 'hmm.bin'] as const;
export type RubatoFile = (typeof RUBATO_FILES)[number];
export const RUBATO_MANIFEST_KEY = '__manifest';

const DB_NAME = 'orpheus-rubato';
const STORE = 'assets';

export interface RubatoManifest {
  version: 1;
  bundle: string;
  files: Record<string, { bytes: number; sha256: string }>;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Browser storage is unavailable.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open browser storage.'));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Storage request failed.'));
  });
}

export async function getRubatoAsset(name: string): Promise<ArrayBuffer | undefined> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, 'readonly');
    return (await requestResult(tx.objectStore(STORE).get(name))) as ArrayBuffer | undefined;
  } finally {
    db.close();
  }
}

export async function getRubatoManifest(): Promise<RubatoManifest | null> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, 'readonly');
    const raw = (await requestResult(tx.objectStore(STORE).get(RUBATO_MANIFEST_KEY))) as unknown;
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Partial<RubatoManifest>;
    if (value.version !== 1 || typeof value.bundle !== 'string' || !value.files) return null;
    return value as RubatoManifest;
  } finally {
    db.close();
  }
}

export async function rubatoAssetKeys(): Promise<string[]> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, 'readonly');
    return (await requestResult(tx.objectStore(STORE).getAllKeys())) as string[];
  } finally {
    db.close();
  }
}

/** Writes every asset and the manifest in one transaction, so a failure leaves nothing half-written. */
export async function putRubatoBundle(
  files: Record<string, ArrayBuffer>,
  manifest: RubatoManifest,
): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      for (const [name, bytes] of Object.entries(files)) store.put(bytes, name);
      store.put(manifest, RUBATO_MANIFEST_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Could not store the chord model.'));
      tx.onabort = () => reject(tx.error ?? new Error('Could not store the chord model.'));
    });
  } finally {
    db.close();
  }
}

export async function clearRubatoAssets(): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Could not remove the chord model.'));
      tx.onabort = () => reject(tx.error ?? new Error('Could not remove the chord model.'));
    });
  } finally {
    db.close();
  }
}

/** Drops the manifest only, so a bundle whose files fail their checks shows as damaged and needs importing again. */
export async function markRubatoDamaged(): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(RUBATO_MANIFEST_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Could not mark the chord model as damaged.'));
      tx.onabort = () => reject(tx.error ?? new Error('Could not mark the chord model as damaged.'));
    });
  } finally {
    db.close();
  }
}
