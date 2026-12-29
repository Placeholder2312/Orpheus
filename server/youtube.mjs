/**
 * Server-side YouTube audio fetch built on yt-dlp.
 *
 * yt-dlp is a command line program, not a library, so this runs it with an
 * argument list (never a shell), downloads the best audio stream, converts it
 * to MP3 with ffmpeg, and returns the bytes plus the video title. The app then
 * puts those bytes into the normal Add a song flow, so trimming, key analysis,
 * vocal/backing separation and saving all use the existing phone-side path.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const MAX_YOUTUBE_SECONDS = 12 * 60;
export const MAX_YOUTUBE_BYTES = 20 * 1024 * 1024;
export const YOUTUBE_TIMEOUT_MS = 5 * 60 * 1000;

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
]);
const VIDEO_ID = /^[A-Za-z0-9_-]{6,20}$/;

export class YouTubeError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = 'YouTubeError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Accepts the YouTube link shapes yt-dlp handles for one video (watch,
 * youtu.be, Shorts, live, embed and music) and refuses everything else so the
 * endpoint cannot be used as a general-purpose URL fetcher.
 */
export function isYouTubeUrl(value) {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!text || text.length > 2048) return false;
  let url;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0] ?? '';
    return VIDEO_ID.test(id);
  }
  if (!YOUTUBE_HOSTS.has(host)) return false;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length === 0) return false;
  if (parts[0] === 'watch') {
    const id = url.searchParams.get('v') ?? '';
    return VIDEO_ID.test(id);
  }
  if (['shorts', 'live', 'embed', 'v'].includes(parts[0])) {
    return Boolean(parts[1] && VIDEO_ID.test(parts[1]));
  }
  return false;
}

/** The yt-dlp arguments. Kept pure so the command shape can be tested. */
export function buildYtDlpArgs(url, outputTemplate, options = {}) {
  const maxSeconds = options.maxSeconds ?? MAX_YOUTUBE_SECONDS;
  // VBR quality 4 is about 165 kbps, so even a 12-minute song stays under the 20 MB cap.
  const quality = options.audioQuality ?? '4';
  const cookies = typeof options.cookies === 'string' ? options.cookies.trim() : '';
  return [
    '--ignore-config',
    '--no-update',
    ...(cookies ? ['--cookies', cookies] : []),
    '--js-runtimes',
    'node',
    '--no-playlist',
    '--no-progress',
    '--no-part',
    '--no-mtime',
    '--restrict-filenames',
    '--socket-timeout',
    '20',
    '--retries',
    '3',
    '--fragment-retries',
    '3',
    '--extract-audio',
    '--audio-format',
    'mp3',
    '--audio-quality',
    quality,
    '--format',
    'bestaudio/best',
    '--match-filter',
    `duration <= ${maxSeconds}`,
    '--no-simulate',
    '--print',
    'after_move:title',
    '--output',
    outputTemplate,
    '--',
    url,
  ];
}

function stripAnsi(text) {
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

/** Turns yt-dlp's stderr into a short message a singer can act on. */
export function friendlyYtDlpError(stderr, stdout = '') {
  const text = `${stripAnsi(stderr ?? '')}\n${stripAnsi(stdout ?? '')}`;
  if (/does not pass filter|duration.*(?:greater|longer|max)|video is too long/i.test(text)) {
    return {
      code: 'W-LONG',
      status: 422,
      message: 'That video is longer than 12 minutes. Try a shorter video.',
    };
  }
  if (/age[- ]restricted|sign in to confirm your age|confirm your age/i.test(text)) {
    return {
      code: 'W-AGE',
      status: 422,
      message: 'That video is age-restricted, so it cannot be downloaded here.',
    };
  }
  if (/private video|this video is private/i.test(text)) {
    return { code: 'W-PRIVATE', status: 422, message: 'That video is private, so it cannot be downloaded.' };
  }
  if (/members[- ]only|join this channel/i.test(text)) {
    return { code: 'W-MEMBER', status: 422, message: 'That video is members-only, so it cannot be downloaded.' };
  }
  if (/confirm you.?re not a bot|sign in to confirm|not a bot/i.test(text)) {
    return {
      code: 'W-BOT',
      status: 502,
      message: 'YouTube blocked the download from this server. Try again later or use another link.',
    };
  }
  if (/not available in your country|geo[- ]?restrict|blocked it in your country/i.test(text)) {
    return { code: 'W-GEO', status: 422, message: 'That video is not available in this region.' };
  }
  if (/live event|is live|premieres in|this video is a live/i.test(text)) {
    return { code: 'W-LIVE', status: 422, message: 'Live or upcoming videos cannot be added.' };
  }
  if (/video unavailable|this video is unavailable|removed by the uploader|has been removed|does not exist/i.test(text)) {
    return { code: 'W-GONE', status: 404, message: 'That YouTube video is unavailable.' };
  }
  if (/unsupported url|is not a valid url/i.test(text)) {
    return { code: 'W-URL', status: 400, message: 'That does not look like a YouTube video link.' };
  }
  if (/ffmpeg|ffprobe/i.test(text) && /not found|not installed|no such file/i.test(text)) {
    return {
      code: 'W-FFMPEG',
      status: 503,
      message: 'The server needs ffmpeg to make the MP3.',
    };
  }
  const line = stripAnsi(stderr ?? '')
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter((part) => /^ERROR:/i.test(part))
    .pop();
  const detail = line ? line.replace(/^ERROR:\s*/i, '').slice(0, 160) : '';
  return {
    code: 'W-YTDLP',
    status: 502,
    message: detail ? `Could not download that YouTube video: ${detail}` : 'Could not download that YouTube video. Try again.',
  };
}

/** Kills yt-dlp and, on Windows, the ffmpeg child it may have started. */
function terminate(child, signal) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {
        try {
          child.kill();
        } catch {
          // already gone
        }
      });
      return;
    } catch {
      // fall through to child.kill
    }
  }
  try {
    child.kill(signal ?? 'SIGTERM');
  } catch {
    // already gone
  }
}

function runProcess(bin, args, options = {}) {
  const spawnImpl = options.spawn ?? spawn;
  const timeoutMs = options.timeoutMs ?? YOUTUBE_TIMEOUT_MS;
  const signal = options.signal;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new YouTubeError('W-CANCEL', 'Cancelled.', 499));
      return;
    }
    let child;
    try {
      child = spawnImpl(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => {
      aborted = true;
      terminate(child);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      terminate(child);
    }, timeoutMs);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 64 * 1024) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 128 * 1024) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => finish(reject, error));
    child.on('close', (code) => finish(resolve, { code: code ?? 1, stdout, stderr, timedOut, aborted }));
  });
}

function cleanTitle(stdout) {
  const lines = stripAnsi(stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const title = lines[lines.length - 1] ?? '';
  return title.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
}

/**
 * Downloads one YouTube video as an MP3. Resolves with the MP3 bytes and title,
 * or rejects with a YouTubeError carrying a user-facing message and HTTP status.
 */
export async function downloadYouTubeAudio(input, options = {}) {
  if (!isYouTubeUrl(input)) {
    throw new YouTubeError('W-URL', 'Paste a valid YouTube link.', 400);
  }
  const url = input.trim();
  const bin = options.ytDlp ?? process.env.YTDLP_BIN ?? 'yt-dlp';
  const root = options.tmpDir ?? tmpdir();
  const dir = await mkdtemp(join(root, 'orpheus-ytdlp-'));
  const outputTemplate = join(dir, 'audio.%(ext)s');
  const args = buildYtDlpArgs(url, outputTemplate, {
    ...options,
    cookies: options.cookies ?? process.env.YTDLP_COOKIES,
  });
  try {
    let result;
    try {
      result = await runProcess(bin, args, {
        spawn: options.spawn,
        timeoutMs: options.timeoutMs ?? YOUTUBE_TIMEOUT_MS,
        signal: options.signal,
      });
    } catch (error) {
      if (error?.code === 'ENOENT') {
        throw new YouTubeError('W-YTDLP', 'The server does not have yt-dlp installed.', 503);
      }
      throw error;
    }
    if (result.aborted || options.signal?.aborted) {
      throw new YouTubeError('W-CANCEL', 'Cancelled.', 499);
    }
    if (result.timedOut) {
      throw new YouTubeError('W-TIMEOUT', 'The YouTube download took too long. Try again.', 504);
    }
    if (result.code !== 0) {
      const mapped = friendlyYtDlpError(result.stderr, result.stdout);
      throw new YouTubeError(mapped.code, mapped.message, mapped.status);
    }
    const mp3 = join(dir, 'audio.mp3');
    let info;
    try {
      info = await stat(mp3);
    } catch {
      const mapped = friendlyYtDlpError(result.stderr, result.stdout);
      if (mapped.code !== 'W-YTDLP') throw new YouTubeError(mapped.code, mapped.message, mapped.status);
      throw new YouTubeError('W-YTDLP', 'yt-dlp did not produce an MP3 for that link.', 502);
    }
    if (!info.isFile() || info.size === 0) {
      throw new YouTubeError('W-YTDLP', 'yt-dlp produced an empty file for that link.', 502);
    }
    if (info.size > MAX_YOUTUBE_BYTES) {
      throw new YouTubeError('W-BIG', 'The downloaded audio is over 20 MB. Try a shorter video.', 413);
    }
    const bytes = await readFile(mp3);
    if (!looksLikeMp3(bytes)) {
      throw new YouTubeError('W-MP3', 'The downloaded file was not a valid MP3.', 502);
    }
    return {
      bytes,
      title: cleanTitle(result.stdout) || 'YouTube audio',
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function looksLikeMp3(bytes) {
  if (bytes.length < 4) return false;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  return bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
}
