/** The name of the current release. Change it when you want a new one. */
export const VERSION_NAME = 'Lyre';

declare const __APP_COMMIT__: string;
declare const __APP_BUILT__: string;

const commit = typeof __APP_COMMIT__ === 'string' ? __APP_COMMIT__ : 'dev';
const built = typeof __APP_BUILT__ === 'string' ? __APP_BUILT__ : '';

function builtLabel(): string {
  const date = new Date(built);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

let liveCommit: Promise<string | null> | null = null;

/** Asks the server which build is live (once per page load). */
function fetchLiveCommit(): Promise<string | null> {
  liveCommit ??= (async () => {
    if (commit === 'dev' || !navigator.onLine) return null;
    try {
      const response = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
      if (!response.ok) return null;
      const live = (await response.json()) as { commit?: string };
      return live.commit ?? null;
    } catch {
      return null; // offline or slow: just show the version
    }
  })();
  return liveCommit;
}

/** Adds the small version line at the bottom of the page and shows whether a newer build is live. */
export function mountVersionFooter(): () => void {
  const footer = document.createElement('footer');
  footer.className = 'version-footer';
  const base = [VERSION_NAME, commit, builtLabel()].filter(Boolean).join(' · ');
  footer.textContent = base;
  document.body.append(footer);
  let active = true;
  void fetchLiveCommit().then((live) => {
    if (!active || !live) return;
    if (live === commit) {
      footer.textContent = `${base} · up to date`;
      return;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'version-update';
    button.textContent = `${base} · newer version ${live} · tap to refresh`;
    button.addEventListener('click', () => location.reload());
    footer.replaceChildren(button);
  });
  return () => {
    active = false;
    footer.remove();
  };
}
