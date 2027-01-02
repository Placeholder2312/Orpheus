import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadMp3 } from './data';

describe('cancelling an upload', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('aborts the request and rejects', async () => {
    let aborted = false;
    vi.stubGlobal(
      'XMLHttpRequest',
      class {
        upload = {};
        onabort?: () => void;
        open() {}
        setRequestHeader() {}
        send() {}
        abort() {
          aborted = true;
          this.onabort?.();
        }
      },
    );
    const stop = new AbortController();
    const upload = uploadMp3(new File(['x'], 'a.mp3'), 'p', () => {}, stop.signal);
    stop.abort();
    await expect(upload).rejects.toThrow('Upload cancelled.');
    expect(aborted).toBe(true);
    await expect(uploadMp3(new File(['x'], 'a.mp3'), 'p', () => {}, stop.signal)).rejects.toThrow('Upload cancelled.');
  });
});
