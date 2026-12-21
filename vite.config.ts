import { execSync } from 'node:child_process';
import { defineConfig, type Plugin } from 'vite';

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
  plugins: [versionFile()],
});
