import './style.css';
import { installChunkReload, lazyImport } from './lazy';
import { mountSet } from './setView';
import { mountSong } from './songView';
import { mountVersionFooter } from './version';

const found = document.getElementById('app');
if (!found) throw new Error('Missing #app root');
const root: HTMLElement = found;

let cleanup: (() => void) | null = null;
let removeFooter: (() => void) | null = null;

function navigate(path: string): void {
  if (location.pathname + location.search === path) {
    render();
    return;
  }
  history.pushState({}, '', path);
  render();
}

/** Pages a singer rarely opens are fetched when first shown, so the set and song pages start faster. */
function lazyMount(load: () => Promise<() => () => void>): () => void {
  let stop = (): void => {};
  let gone = false;
  void lazyImport(load).then((mount) => {
    if (!gone) stop = mount();
  });
  return () => {
    gone = true;
    stop();
  };
}

function render(): void {
  cleanup?.();
  cleanup = null;
  removeFooter?.();
  removeFooter = null;
  window.scrollTo(0, 0);
  const path = location.pathname;
  if (path === '/admin' || path === '/admin/') {
    cleanup = lazyMount(() => import('./adminView').then((m) => () => m.mountAdmin(root)));
  } else if (path.startsWith('/song/')) {
    const raw = path.slice('/song/'.length).split('/')[0] ?? '';
    let id = raw;
    try {
      id = decodeURIComponent(raw);
    } catch {
      // keep raw id
    }
    cleanup = mountSong(root, id);
  } else if (path === '/add' || path === '/add/') {
    cleanup = lazyMount(() => import('./addView').then((m) => () => m.mountAdd(root)));
  } else if (path === '/perform' || path === '/perform/') {
    cleanup = lazyMount(() => import('./performView').then((m) => () => m.mountPerform(root)));
  } else if (path === '/practice' || path.startsWith('/practice/')) {
    let id = path.slice('/practice/'.length);
    try {
      id = decodeURIComponent(id);
    } catch {
      // keep raw id
    }
    cleanup = lazyMount(() => import('./practiceView').then((m) => () => m.mountPractice(root, id)));
  } else if (path === '/chords' || path === '/chords/') {
    cleanup = lazyMount(() => import('./chordsView').then((m) => () => m.mountChords(root)));
  } else if (path === '/pitch' || path === '/pitch/') {
    cleanup = lazyMount(() => import('./pitchView').then((m) => () => m.mountPitch(root)));
  } else {
    cleanup = mountSet(root);
    removeFooter = mountVersionFooter(); // only on the home page
  }
}

document.addEventListener('click', (event) => {
  const target = event.target as Element | null;
  const anchor = target?.closest('a[data-nav]');
  if (!anchor) return;
  const href = anchor.getAttribute('href');
  if (!href || href.startsWith('http') || anchor.getAttribute('target') === '_blank') return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  navigate(href);
});

window.addEventListener('popstate', () => render());

if ('serviceWorker' in navigator) {
  const register = () => {
    navigator.serviceWorker.register('/sw.js').catch((error) => {
      console.warn('Service worker registration failed', error);
    });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register);
}

render();

installChunkReload();
