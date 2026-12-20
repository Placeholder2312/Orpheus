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

/** Mounts the small version line at the bottom of every page and checks whether a newer build is live. */
export function mountVersionFooter(): void {
  const footer = document.createElement('footer');
  footer.className = 'version-footer';
  const base = [VERSION_NAME, commit, builtLabel()].filter(Boolean).join(' · ');
  footer.textContent = base;
  document.body.append(footer);
  if (commit === 'dev' || !navigator.onLine) return;

  void (async () => {
    try {
      const response = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
      if (!response.ok) return;
      const live = (await response.json()) as { commit?: string };
      if (!live.commit || live.commit === commit) {
        footer.textContent = `${base} · up to date`;
        return;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'version-update';
      button.textContent = `${base} · newer version ${live.commit} · tap to refresh`;
      button.addEventListener('click', () => location.reload());
      footer.replaceChildren(button);
    } catch {
      // offline or slow: just show the version
    }
  })();
}
