import {
  createElement,
  AlertTriangle,
  Headphones,
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  Check,
  Flag,
  Triangle,
  ArrowRightToLine,
  ArrowLeftToLine,
  ChevronDown,
  ChevronRight,
  Guitar,
  ChevronUp,
  ChevronsRight,
  Link2,
  Download,
  Ear,
  ListMusic,
  LoaderCircle,
  Lock,
  LogIn,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Metronome,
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
  SkipBack,
  SkipForward,
  Timer,
  Trash2,
  Upload,
  X,
  Users,
  type IconNode,
} from 'lucide';

export function icon(node: IconNode, size = 20): string {
  const svg = createElement(node);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  if (node === icons.loader) svg.classList.add('spinner');
  svg.classList.add('icon');
  return svg.outerHTML;
}

export const icons = {
  alert: AlertTriangle,
  headphones: Headphones,
  back: ArrowLeft,
  strumDown: ArrowDown,
  strumUp: ArrowUp,
  check: Check,
  timing: Timer,
  flag: Flag,
  pin: Triangle,
  cutIn: ArrowRightToLine,
  cutOut: ArrowLeftToLine,
  up: ChevronUp,
  next: ChevronsRight,
  link: Link2,
  down: ChevronDown,
  forward: ChevronRight,
  guitar: Guitar,
  download: Download,
  listen: Ear,
  set: ListMusic,
  singers: Users,
  loader: LoaderCircle,
  lock: Lock,
  login: LogIn,
  mic: Mic,
  micOff: MicOff,
  volume: Volume2,
  volumeOff: VolumeX,
  metronome: Metronome,
  minus: Minus,
  music: Music,
  pause: Pause,
  skipBack: SkipBack,
  skipForward: SkipForward,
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

export type NavSection = 'set' | 'pitch' | 'add' | 'admin';

export function topBar(active: NavSection, pitchHref = '/pitch'): string {
  const link = (href: string, section: NavSection, label: string, node: IconNode) =>
    `<a class="nav-link${active === section ? ' active' : ''}" href="${href}" data-nav>${
      icon(node, 18)
    }<span>${label}</span></a>`;
  return `<header class="topbar">
    <a class="brand" href="/" data-nav>${icon(Music, 22)}<span class="brand-text"><span class="brand-name">Orpheus</span><span class="brand-by">by Harsh</span></span></a>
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

export { errorMessage } from './errors';
