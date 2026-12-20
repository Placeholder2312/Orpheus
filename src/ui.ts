import {
  createElement,
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  ListMusic,
  LoaderCircle,
  Lock,
  LogIn,
  Mic,
  MicOff,
  Minus,
  Music,
  Pause,
  Pencil,
  Play,
  Plus,
  Rows3,
  Columns3,
  Save,
  Settings,
  Trash2,
  Upload,
  X,
  type IconNode,
} from 'lucide';

export function icon(node: IconNode, size = 20): string {
  const svg = createElement(node);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  return svg.outerHTML;
}

export const icons = {
  alert: AlertTriangle,
  back: ArrowLeft,
  check: Check,
  up: ChevronUp,
  down: ChevronDown,
  download: Download,
  set: ListMusic,
  loader: LoaderCircle,
  lock: Lock,
  login: LogIn,
  mic: Mic,
  micOff: MicOff,
  minus: Minus,
  music: Music,
  pause: Pause,
  edit: Pencil,
  play: Play,
  plus: Plus,
  rows: Rows3,
  columns: Columns3,
  save: Save,
  admin: Settings,
  trash: Trash2,
  upload: Upload,
  close: X,
};

export type NavSection = 'set' | 'pitch' | 'admin';

export function topBar(active: NavSection, pitchHref = '/pitch'): string {
  const link = (href: string, section: NavSection, label: string, node: IconNode) =>
    `<a class="nav-link${active === section ? ' active' : ''}" href="${href}" data-nav>${
      icon(node, 18)
    }<span>${label}</span></a>`;
  return `<header class="topbar">
    <a class="brand" href="/" data-nav>${icon(Music, 22)}<span>Orpheus</span></a>
    <nav class="nav" aria-label="Main">
      ${link('/', 'set', 'Set', icons.set)}
      ${link(pitchHref, 'pitch', 'Pitch', icons.mic)}
    </nav>
  </header>`;
}

export function esc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function errorMessage(error: unknown, fallback = 'Something went wrong.'): string {
  if (typeof error === 'string' && error) return error;
  return error instanceof Error && error.message ? error.message : fallback;
}
