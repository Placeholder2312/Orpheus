import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import { createYouTubeHandler } from './server/ytdlp-http.mjs';

function commitHash(): string {
  const fromHost = process.env.CF_PAGES_COMMIT_SHA;
  if (fromHost) return fromHost.slice(0, 7);
  try {
    return execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'dev';
  }
}

const commit = commitHash();
const built = new Date().toISOString();

/** Writes /version.json so a running page can check whether a newer build is live. */
function versionFile(): Plugin {
  return {
    name: 'orpheus-version-file',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ commit, built }) });
    },
  };
}

/**
 * Lists everything a singer needs in the service worker, so it is saved on the first visit and not
 * only once used. The list also makes sw.js differ on every build, which is what updates phones.
 * The adding and key-detection tools are left out: they are large and are not used offline.
 */
function precache(): Plugin {
  let files: string[] = [];
  let outDir = 'dist';
  return {
    name: 'orpheus-precache',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    generateBundle(_options, bundle) {
      files = Object.keys(bundle)
        .filter((name) => /\.(js|css|woff2)$/.test(name) && !/(\.worker|Worker|\/ort-|keyAudioClient)/.test(name))
        .map((name) => `/${name}`)
        .concat('/sounds/tanpura.flac')
        .sort();
    },
    closeBundle() {
      const path = `${outDir}/sw.js`;
      const source = readFileSync(path, 'utf8');
      const marker = 'const PRECACHE = [];';
      if (!source.includes(marker)) throw new Error('sw.js has no precache marker');
      writeFileSync(path, source.replace(marker, `const PRECACHE = ${JSON.stringify(files)};`));
    },
  };
}

/** Development and preview only: /api/youtube runs yt-dlp locally, like the Pages Function does in production. */
function youtubeDownload(): Plugin {
  // The dev server is local, so it does not need the shared helper token.
  const handle = createYouTubeHandler({ token: '' });
  const mount = (middlewares: { use: (fn: (req: any, res: any, next: () => void) => void) => void }): void => {
    middlewares.use((req, res, next) => {
      const path = (req.url ?? '').split('?')[0];
      if (path !== '/api/youtube') {
        next();
        return;
      }
      void handle(req, res);
    });
  };
  return {
    name: 'orpheus-youtube-download',
    configureServer(server) {
      mount(server.middlewares);
    },
    configurePreviewServer(server) {
      mount(server.middlewares);
    },
  };
}

export default defineConfig({
  build: {
    target: 'es2022',
  },
  // The AI worker loads onnxruntime-web, which needs code splitting that the default worker format lacks.
  worker: { format: 'es' },
  define: {
    __APP_COMMIT__: JSON.stringify(commit),
    __APP_BUILT__: JSON.stringify(built),
  },
  plugins: [versionFile(), precache(), youtubeDownload()],
});
