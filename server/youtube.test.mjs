import { EventEmitter } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { buildYtDlpArgs, downloadYouTubeAudio, friendlyYtDlpError, isYouTubeUrl, MAX_YOUTUBE_BYTES, YouTubeError } from './youtube.mjs';

describe('YouTube link validation', () => {
  it.each([
    'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    'http://youtube.com/watch?v=jNQXAC9IVRw&list=PL123',
    'https://youtu.be/jNQXAC9IVRw?si=abc',
    'https://music.youtube.com/watch?v=jNQXAC9IVRw',
    'https://m.youtube.com/shorts/jNQXAC9IVRw',
    'https://www.youtube.com/live/jNQXAC9IVRw',
    'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw',
  ])('accepts %s', (url) => {
    expect(isYouTubeUrl(url)).toBe(true);
  });

  it.each([
    '',
    'not a url',
    'ftp://youtube.com/watch?v=jNQXAC9IVRw',
    'https://vimeo.com/123456',
    'https://evil.test/youtube.com/watch?v=jNQXAC9IVRw',
    'https://youtube.com.evil.test/watch?v=jNQXAC9IVRw',
    'https://youtube.com@evil.test/watch?v=jNQXAC9IVRw',
    'https://youtube.com:8443/watch?v=jNQXAC9IVRw',
    'https://www.youtube.com/playlist?list=PL12345',
    'https://www.youtube.com/@channel',
    'https://www.youtube.com/watch?v=x',
    'https://youtu.be/',
    'file:///etc/passwd',
  ])('rejects %s', (url) => {
    expect(isYouTubeUrl(url)).toBe(false);
  });
});

describe('yt-dlp arguments', () => {
  it('uses audio extraction, one video, and safe output options', () => {
    const args = buildYtDlpArgs('https://youtu.be/jNQXAC9IVRw', '/tmp/audio.%(ext)s');
    expect(args).toContain('--ignore-config');
    expect(args).toContain('--no-update');
    expect(args).toContain('--no-playlist');
    expect(args).toContain('--extract-audio');
    expect(args).toContain('--audio-format');
    expect(args[args.indexOf('--audio-format') + 1]).toBe('mp3');
    expect(args[args.indexOf('--format') + 1]).toBe('bestaudio/best');
    expect(args).toContain('--no-simulate');
    expect(args[args.indexOf('--match-filter') + 1]).toBe('duration <= 720');
    expect(args[args.indexOf('--audio-quality') + 1]).toBe('4');
    expect(args[args.indexOf('--output') + 1]).toBe('/tmp/audio.%(ext)s');
    expect(args.slice(-2)).toEqual(['--', 'https://youtu.be/jNQXAC9IVRw']);
    expect(args).not.toContain('--cookies');
  });

  it('lets the caller adjust the length, quality and cookies', () => {
    const args = buildYtDlpArgs('https://youtu.be/jNQXAC9IVRw', '/tmp/audio.%(ext)s', {
      maxSeconds: 60,
      audioQuality: '5',
      cookies: ' /etc/yt-cookies.txt ',
    });
    expect(args[args.indexOf('--match-filter') + 1]).toBe('duration <= 60');
    expect(args[args.indexOf('--audio-quality') + 1]).toBe('5');
    expect(args[args.indexOf('--cookies') + 1]).toBe('/etc/yt-cookies.txt');
  });
});

describe('yt-dlp error messages', () => {
  it('turns common failures into short messages', () => {
    expect(friendlyYtDlpError('ERROR: [youtube] x: Video unavailable')).toMatchObject({ code: 'W-GONE', status: 404 });
    expect(friendlyYtDlpError('ERROR: Private video. Sign in if you have access')).toMatchObject({ code: 'W-PRIVATE', status: 422 });
    expect(friendlyYtDlpError('ERROR: Sign in to confirm your age')).toMatchObject({ code: 'W-AGE', status: 422 });
    expect(friendlyYtDlpError('ERROR: [youtube] x: This live event will begin in 2 hours')).toMatchObject({ code: 'W-LIVE', status: 422 });
    expect(friendlyYtDlpError('ERROR: [youtube] x: does not pass filter duration <= 720, skipping')).toMatchObject({ code: 'W-LONG', status: 422 });
    expect(friendlyYtDlpError("ERROR: [youtube] x: Sign in to confirm you're not a bot")).toMatchObject({ code: 'W-BOT', status: 502 });
    expect(friendlyYtDlpError('ERROR: ffmpeg not found. Please install')).toMatchObject({ code: 'W-FFMPEG', status: 503 });
  });

  it('keeps a short detail for unknown errors', () => {
    const mapped = friendlyYtDlpError('\u001b[0;31mERROR:\u001b[0m something odd happened');
    expect(mapped.code).toBe('W-YTDLP');
    expect(mapped.message).toContain('something odd happened');
  });
});

describe('limits', () => {
  it('matches the app 20 MB cap', () => {
    expect(MAX_YOUTUBE_BYTES).toBe(20 * 1024 * 1024);
  });

  it('exposes a typed error with an HTTP status', () => {
    const error = new YouTubeError('W-URL', 'Paste a valid YouTube link.', 400);
    expect(error.code).toBe('W-URL');
    expect(error.status).toBe(400);
  });
});

function fakeYtDlp({ title = 'Song title', mp3 = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0]), code = 0, stderr = '' } = {}) {
  return vi.fn((_bin, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 1234;
    const output = args[args.indexOf('--output') + 1];
    setImmediate(async () => {
      if (code === 0) await writeFile(join(dirname(output), 'audio.mp3'), mp3);
      if (title) child.stdout.write(`${title}\n`);
      if (stderr) child.stderr.write(stderr);
      child.emit('close', code);
    });
    return child;
  });
}

describe('downloadYouTubeAudio', () => {
  it('runs yt-dlp, returns the MP3 and title, and removes its temp folder', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orpheus-test-'));
    try {
      const spawnMock = fakeYtDlp({ title: 'Me at the zoo' });
      const result = await downloadYouTubeAudio(' https://www.youtube.com/watch?v=jNQXAC9IVRw ', {
        spawn: spawnMock,
        tmpDir: root,
        cookies: '/etc/cookies.txt',
      });
      expect(result.title).toBe('Me at the zoo');
      expect(result.bytes).toEqual(Buffer.from([0x49, 0x44, 0x33, 4, 0, 0]));
      const [bin, args] = spawnMock.mock.calls[0];
      expect(bin).toBe('yt-dlp');
      expect(args).toContain('https://www.youtube.com/watch?v=jNQXAC9IVRw');
      expect(args[args.indexOf('--cookies') + 1]).toBe('/etc/cookies.txt');
      expect(await readdir(root)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses a non-YouTube link without running yt-dlp', async () => {
    const spawnMock = vi.fn();
    await expect(downloadYouTubeAudio('https://example.com/song', { spawn: spawnMock })).rejects.toMatchObject({
      code: 'W-URL',
      status: 400,
    });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('turns a yt-dlp failure into a friendly error', async () => {
    const spawnMock = fakeYtDlp({ code: 1, stderr: 'ERROR: [youtube] x: Private video. Sign in if you have access' });
    await expect(downloadYouTubeAudio('https://youtu.be/jNQXAC9IVRw', { spawn: spawnMock })).rejects.toMatchObject({
      code: 'W-PRIVATE',
      status: 422,
    });
  });

  it('rejects a missing or oversized file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orpheus-test-'));
    try {
      const noFile = vi.fn((_bin, args) => {
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.pid = 1234;
        void args;
        setImmediate(() => child.emit('close', 0));
        return child;
      });
      await expect(downloadYouTubeAudio('https://youtu.be/jNQXAC9IVRw', { spawn: noFile, tmpDir: root })).rejects.toMatchObject({
        code: 'W-YTDLP',
        status: 502,
      });
      const huge = Buffer.alloc(20 * 1024 * 1024 + 1, 0xff);
      const spawnMock = fakeYtDlp({ mp3: huge });
      await expect(downloadYouTubeAudio('https://youtu.be/jNQXAC9IVRw', { spawn: spawnMock, tmpDir: root })).rejects.toMatchObject({
        code: 'W-BIG',
        status: 413,
      });
      expect(await readdir(root)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
