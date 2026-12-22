import './style.css';
import { installChunkReload, lazyImport } from './lazy';
import { mountAdd } from './addView';
import { mountAdmin } from './adminView';
import { mountPitch } from './pitchView';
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

function render(): void {
  cleanup?.();
  cleanup = null;
  removeFooter?.();
  removeFooter = null;
  window.scrollTo(0, 0);
  const path = location.pathname;
  if (path === '/admin' || path === '/admin/') {
    cleanup = mountAdmin(root);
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
    cleanup = mountAdd(root);
  } else if (path === '/perform' || path === '/perform/') {
    let stop = (): void => {};
    let gone = false;
    void lazyImport(() => import('./performView')).then((module) => {
      if (!gone) stop = module.mountPerform(root);
    });
    cleanup = () => {
      gone = true;
      stop();
    };
  } else if (path === '/pitch' || path === '/pitch/') {
    cleanup = mountPitch(root);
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
