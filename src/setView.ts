import {
  downloadAudioToCache,
  downloadSongAudio,
  medleyKeys,
  isSongAudioCached,
  isAudioCached,
  loadSet,
  loadFinalTrack,
  loadReferences,
  finalAudioKeys,
  readCachedFinalTrack,
  readCachedReferences,
  readSavedSet,
  pruneAudioCache,
  allSongs,
  songAudioKeys,
} from './data';
import { playLength } from './crop';
import { referenceToSong } from './referenceModel';
import { joinedLengths } from './medley';
import { BOX_GAP, formatTime, layoutSet, type SetView } from './layout';
import { keyLabel, songKey, songKeyLabel } from './music';
import { isGuitarMode, setGuitarMode } from './guitar';
import { isLearnt } from './practiceGuide';
import { practiceItems } from './practiceItems';
import { bindRetry, errorMessage, esc, icon, icons, retryButton, topBar } from './ui';
import type { OrpheusSet } from './types';

/** "about 52 min", rounded to the nearest minute. */
function approxLength(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes >= 60 ? `about ${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min` : `about ${minutes} min`;
}

function exactLength(seconds: number): string {
  const whole = Math.round(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const sec = whole % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

export function mountSet(root: HTMLElement): () => void {
  let alive = true;
  let currentSet: OrpheusSet | null = null;
  let downloading = false;
  let resizeObserver: ResizeObserver | null = null;

  const VIEW_KEY = 'orpheus:set-view';
  let view: SetView = 'horizontal';
  let animateTimer = 0;
  try {
    if (localStorage.getItem(VIEW_KEY) === 'vertical') view = 'vertical';
  } catch {
    // storage unavailable; default view
  }

  /** Places every box for the current view. With `animate`, boxes glide from where they were. */
  function fitStrip(animate = false): void {
    const strip = document.getElementById('set-strip');
    const track = document.getElementById('set-track');
    if (!strip || !track) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (animate && !reduced) {
      strip.classList.add('animating');
      window.clearTimeout(animateTimer);
      animateTimer = window.setTimeout(() => strip.classList.remove('animating'), 520);
    }
    strip.classList.toggle('vertical', view === 'vertical');
    if (view === 'vertical') strip.scrollLeft = 0;
    const boxes = Array.from(track.querySelectorAll<HTMLElement>('.song-box'));
    // Songs joined by a transition sit closer together than the rest, with the chip on the join.
    const extraGaps: number[] = boxes.map(() => 0);
    track.querySelectorAll<HTMLElement>('.transition-tape').forEach((tape) => {
      const i = Number(tape.dataset.after);
      if (i >= 0 && i < extraGaps.length) extraGaps[i] = -(BOX_GAP - 2);
    });
    const breaks = boxes.map(() => false);
    track.querySelectorAll<HTMLElement>('.break-mark').forEach((mark) => {
      const i = Number(mark.dataset.after);
      if (i >= 0 && i < breaks.length - 1) breaks[i] = true;
    });
    const layout = layoutSet(
      view,
      boxes.map((box) => Number(box.dataset.duration) || 0),
      strip.clientWidth,
      extraGaps,
      breaks,
    );
    track.querySelectorAll<HTMLElement>('.break-mark').forEach((mark) => {
      const i = Number(mark.dataset.after);
      const a = layout.boxes[i];
      const b = layout.boxes[i + 1];
      if (!a || !b) {
        mark.hidden = true;
        return;
      }
      mark.hidden = false;
      if (view === 'horizontal') {
        mark.style.left = `${(a.left + a.width + b.left) / 2 - mark.offsetWidth / 2}px`;
        mark.style.top = `${a.top}px`;
        mark.style.width = '';
        mark.style.height = `${a.height}px`;
      } else {
        mark.style.left = '0px';
        mark.style.top = `${(a.top + a.height + b.top) / 2 - mark.offsetHeight / 2}px`;
        mark.style.width = `${a.width}px`;
        mark.style.height = '';
      }
    });
    track.style.width = `${layout.width}px`;
    track.style.height = `${layout.height}px`;
    track.querySelectorAll<HTMLElement>('.transition-tape').forEach((tape) => {
      const i = Number(tape.dataset.after);
      const a = layout.boxes[i];
      const b = layout.boxes[i + 1];
      if (!a || !b) {
        tape.hidden = true;
        return;
      }
      tape.hidden = false;
      const w = tape.offsetWidth;
      const h = tape.offsetHeight;
      if (view === 'horizontal') {
        tape.style.left = `${(a.left + a.width + b.left) / 2 - w / 2}px`;
        tape.style.top = `${a.top + a.height / 2 - h / 2}px`;
      } else {
        tape.style.left = `${a.left + a.width / 2 - w / 2}px`;
        tape.style.top = `${(a.top + a.height + b.top) / 2 - h / 2}px`;
      }
    });
    boxes.forEach((box, i) => {
      const rect = layout.boxes[i];
      box.style.left = `${rect.left}px`;
      box.style.top = `${rect.top}px`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;
    });
    updateViewButton();
  }

  function updateViewButton(): void {
    const button = document.getElementById('view-toggle');
    if (!button) return;
    const next = view === 'horizontal' ? 'vertical' : 'horizontal';
    button.innerHTML = icon(next === 'vertical' ? icons.rows : icons.columns, 18);
    button.setAttribute('aria-label', `Switch to ${next} view`);
    button.title = `Switch to ${next} view`;
  }

  function toggleView(): void {
    view = view === 'horizontal' ? 'vertical' : 'horizontal';
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      // storage unavailable; view still switches
    }
    fitStrip(true);
  }

  if (navigator.storage && typeof navigator.storage.persist === 'function') {
    void navigator.storage.persist().catch(() => {});
  }

  async function refreshChecks(): Promise<void> {
    if (!alive || !currentSet) return;
    const elements = Array.from(root.querySelectorAll<HTMLElement>('.box-saved'));
    for (const el of elements) {
      const song = currentSet.songs.find((item) => item.id === el.dataset.song);
      if (!song) continue;
      const cached = await isSongAudioCached(song);
      if (!alive) return;
      el.hidden = !cached;
    }
  }

  function songsWithAudio(): OrpheusSet['songs'] {
    return (currentSet ? allSongs(currentSet) : []).filter((song) => songAudioKeys(song).length > 0);
  }

  /** "Set only" is remembered, so extras are neither saved nor kept until Sync is tapped again. */
  function setOnlyMode(): boolean {
    try {
      return localStorage.getItem('orpheus.setOnly') === '1';
    } catch {
      return false;
    }
  }

  function wantedSongs(): OrpheusSet['songs'] {
    if (!setOnlyMode() || !currentSet) return songsWithAudio();
    const inSet = new Set(currentSet.songs.map((song) => song.id));
    return songsWithAudio().filter((song) => inSet.has(song.id));
  }

  function allAudioKeys(): string[] {
    const joined = currentSet ? medleyKeys(currentSet) : [];
    return Array.from(new Set([...wantedSongs().flatMap((song) => songAudioKeys(song)), ...joined, ...finalAudioKeys(readCachedFinalTrack())]));
  }

  async function missingSongs(): Promise<OrpheusSet['songs']> {
    const missing: OrpheusSet['songs'] = [];
    for (const song of wantedSongs()) {
      if (!(await isSongAudioCached(song))) missing.push(song);
    }
    return missing;
  }

  /** The sync button's name follows what there is to do: Save when something is missing, else Sync. */
  function setIdleLabel(label: string): void {
    const button = document.getElementById('download-offline') as HTMLButtonElement | null;
    if (!button) return;
    button.dataset.idle = label;
    if (!button.disabled) setButton(false);
  }

  /** One-line "is the whole set safe to play with no signal" readout. */
  async function updateStatus(syncing = false): Promise<void> {
    const el = document.getElementById('offline-status');
    if (!el || !alive) return;
    const total = wantedSongs().length;
    if (total === 0) {
      el.hidden = true;
      setIdleLabel('Sync');
      return;
    }
    const missing = (await missingSongs()).length;
    if (!alive) return;
    el.hidden = false;
    const done = total - missing;
    // A joined transition recording has to be saved too, or "ready" would not be true.
    let joinedMissing = false;
    for (const key of currentSet ? medleyKeys(currentSet) : []) joinedMissing ||= !(await isAudioCached(key));
    if (!alive) return;
    if (missing === 0 && !joinedMissing) {
      el.className = 'offline-status ready';
      el.innerHTML = `${icon(icons.check, 16)} <span>Saved offline</span>`;
      setIdleLabel('Sync');
    } else if (syncing) {
      el.className = 'offline-status busy';
      el.innerHTML = `<span>Saving · ${done} of ${total} done</span>`;
    } else {
      const online = navigator.onLine;
      const what = missing ? `${missing} of ${total} song${total === 1 ? '' : 's'}` : 'Transition recording';
      // Without a connection there is nothing to do yet, so stay calm.
      el.className = online ? 'offline-status missing' : 'offline-status busy';
      el.innerHTML = `${online ? icon(icons.alert, 18) : ''} <span>${what} not saved offline${online ? '' : ' · connect to save'}</span>`;
      setIdleLabel('Save');
    }
  }

  /** Saves joined medley recordings and the final track too; a failure never blocks the songs themselves. */
  async function saveMedleyAudio(): Promise<string> {
    let failure = '';
    for (const key of currentSet ? medleyKeys(currentSet) : []) {
      try {
        await downloadAudioToCache(key);
      } catch (caught) {
        failure = errorMessage(caught, 'Download failed.');
      }
    }
    for (const key of finalAudioKeys(readCachedFinalTrack())) {
      try {
        await downloadAudioToCache(key);
      } catch (caught) {
        failure = errorMessage(caught, 'Download failed.');
      }
    }
    return failure;
  }

  function setButton(busy: boolean, label?: string): void {
    const button = document.getElementById('download-offline') as HTMLButtonElement | null;
    if (!button) return;
    button.disabled = busy;
    const only = document.getElementById('download-set-only') as HTMLButtonElement | null;
    if (only) only.disabled = busy;
    const text = button.querySelector('span');
    if (text) text.textContent = label ?? button.dataset.idle ?? 'Sync';
  }

  /** Quietly saves any song that is not stored yet, once online and not on mobile data. */
  async function autoSync(): Promise<void> {
    if (downloading || !alive || !currentSet || !navigator.onLine) {
      await updateStatus();
      return;
    }
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; type?: string } }).connection;
    if (connection?.saveData || connection?.type === 'cellular') {
      await updateStatus();
      return;
    }
    void saveMedleyAudio().then(() => updateStatus(downloading));
    const missing = await missingSongs();
    if (!missing.length) {
      await updateStatus();
      return;
    }
    downloading = true;
    setButton(true, 'Saving…');
    await updateStatus(true);
    for (const song of missing) {
      if (!alive) return;
      try {
        await downloadSongAudio(song);
      } catch {
        // stays marked as missing; retried next time the app is online
      }
      await refreshChecks();
      await updateStatus(true);
    }
    downloading = false;
    setButton(false);
    await refreshChecks();
    await updateStatus();
  }

  const onOnline = (): void => {
    // The set on screen is still the saved copy, so say how to get the latest one.
    const label = root.querySelector('.offline-banner span:not(.offline-dot)');
    if (label) label.textContent = 'Back online · retry for the latest set';
    void autoSync();
  };
  const onOffline = (): void => {
    if (!downloading) void updateStatus();
  };
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);

  function setProgress(done: number, total: number, label: string): void {
    const wrap = document.getElementById('offline-progress');
    const bar = document.getElementById('offline-bar');
    const text = document.getElementById('offline-label');
    if (wrap) wrap.hidden = false;
    if (text) text.textContent = label;
    if (bar) bar.style.width = `${total > 0 ? Math.round((done / total) * 100) : 0}%`;
  }

  function showOnlineError(message: string): void {
    const el = document.getElementById('offline-error');
    if (!el) return;
    el.hidden = false;
    el.textContent = message;
  }

  /** Fetches the latest set, deletes audio it no longer uses, then saves whatever is missing. */
  async function handleSync(setOnly = false): Promise<void> {
    if (downloading) return;
    try {
      if (setOnly) localStorage.setItem('orpheus.setOnly', '1');
      else localStorage.removeItem('orpheus.setOnly');
    } catch {
      // Without storage it only applies to this tap.
    }
    downloading = true;
    setButton(true, 'Checking…');
    for (const id of ['offline-error', 'offline-done']) document.getElementById(id)?.setAttribute('hidden', '');
    const result = await loadSet();
    if (!alive) return;
    if (result.offline) {
      // Without the latest set nothing can be called outdated, so nothing is deleted.
      downloading = false;
      setButton(false);
      showOnlineError(`Could not reach the server, so nothing was changed. Connect and tap again.${result.error ? ` [${result.error}]` : ''}`);
      return;
    }
    show(result);
    setButton(true, 'Syncing…');
    await loadFinalTrack();
    if (!alive) return;
    // Old files go first, which also makes room for the new ones.
    const removed = await pruneAudioCache(allAudioKeys());
    const songs = await missingSongs();
    let failed = 0;
    let firstError = '';
    for (const [index, song] of songs.entries()) {
      if (!alive) return;
      setProgress(index, songs.length, `Downloading ${index + 1} of ${songs.length}: ${song.title || 'Untitled'}`);
      try {
        await downloadSongAudio(song);
      } catch (caught) {
        failed++;
        if (!firstError) firstError = errorMessage(caught, 'Download failed.');
      }
      await refreshChecks();
    }
    const medleyFailure = await saveMedleyAudio();
    if (!alive) return;
    downloading = false;
    setButton(false);
    const progress = document.getElementById('offline-progress');
    if (progress) progress.hidden = true;
    const cleaned = removed ? ` Removed ${removed} old file${removed === 1 ? '' : 's'}.` : '';
    if (failed) {
      showOnlineError(`Saved ${songs.length - failed} of ${songs.length}; ${failed} failed. ${firstError}${cleaned}`);
    } else if (medleyFailure) {
      showOnlineError(`The joined recording or final track was not saved. ${medleyFailure}${cleaned}`);
    } else {
      const done = document.getElementById('offline-done');
      if (done) {
        done.hidden = false;
        done.textContent = `${songs.length ? `Up to date. Saved ${songs.length} song${songs.length === 1 ? '' : 's'}.` : 'Already up to date.'}${cleaned}`;
      }
    }
    await refreshChecks();
    await updateStatus();
  }

  async function load(): Promise<void> {
    // The saved copy is drawn at once; the server's is fetched behind it and redrawn only if it differs.
    const saved = readSavedSet();
    if (saved) show({ set: saved, offline: false });
    // The shared copy (up to 30 s old) saves the server many reads; "Check for updates" always asks for the newest.
    const result = await loadSet(true);
    if (!alive) return;
    const before = JSON.stringify(readCachedReferences());
    if (!result.offline) {
      await loadReferences();
      await loadFinalTrack();
    }
    if (!alive) return;
    if (!saved || result.offline || JSON.stringify(saved) !== JSON.stringify(result.set) || before !== JSON.stringify(readCachedReferences())) show(result);
    if (!result.offline) {
      // Saving songs for offline waits a few seconds, so a song opened right away has the phone to itself.
      window.setTimeout(() => {
        if (!alive) return;
        void pruneAudioCache(allAudioKeys());
        void autoSync();
      }, 4000);
    }
  }

  function show(result: Awaited<ReturnType<typeof loadSet>>): void {
    currentSet = result.set;
    const { set, offline } = result;
    const tapes = set.songs
      .map((song, index) =>
        song.transition && index < set.songs.length - 1
          ? `<span class="transition-tape" data-after="${index}" aria-label="Transition into ${esc(set.songs[index + 1].title || 'the next song')}">${icon(icons.next, 12)}</span>`
          : '',
      )
      .join('');
    const breakMarks = set.songs
      .map((song, index) => (song.breakAfter && index < set.songs.length - 1 ? `<span class="break-mark" data-after="${index}" role="separator" aria-label="${esc(song.breakLabel || 'Break')}"><span>${esc(song.breakLabel || 'Break')}</span></span>` : ''))
      .join('');
    // a Mashup with a joined recording is as long as that recording, split at where each part starts
    const joined = joinedLengths(set.songs, set.medleys);
    const lengthOf = (song: (typeof set.songs)[number]): number => joined.get(song.id) ?? playLength(song);
    // About how long the set runs. Exact on tap, because some files may not be the final ones.
    const setSeconds = set.songs.reduce((sum, song) => sum + lengthOf(song), 0);
    const setTime = setSeconds > 0 ? ` · <button type="button" class="set-time" id="set-time" data-approx="${approxLength(setSeconds)}" data-exact="exactly ${exactLength(setSeconds)}" aria-label="Tap for the exact set length">${approxLength(setSeconds)}</button>` : '';
    const boxes = set.songs
      .map((song) => {
        const key = songKey(song);
        const keyText = key ? keyLabel(key, set.accidentals) : '';
        const savedCheck = songAudioKeys(song).length
          ? `<span class="box-saved" data-song="${esc(song.id)}" title="Saved offline" aria-label="Saved offline" hidden>${icon(icons.check, 16)}</span>`
          : '';
        return `<a class="song-box" href="/song/${encodeURIComponent(song.id)}" data-nav data-duration="${lengthOf(song) > 0 ? lengthOf(song) : 0}">
          <span class="box-top">
            <span class="box-start" title="Song length">${lengthOf(song) > 0 ? formatTime(lengthOf(song)) : '–:––'}</span>
            ${savedCheck}
          </span>
          <span class="box-title">${esc(song.title || 'Untitled')}</span>
          <span class="box-key">${esc(keyText)}</span>
          <span class="box-singers">${song.singers.length ? esc(song.singers.join(', ')) : ''}</span>
        </a>`;
      })
      .join('');
    const community = set.community ?? [];
    const songRow = (song: (typeof community)[number]) => {
        const keyText = songKeyLabel(song, set.accidentals);
        const meta = [playLength(song) > 0 ? formatTime(playLength(song)) : '', keyText !== 'No key' ? keyText : '', song.addedBy ? `added by ${song.addedBy}` : ''].filter(Boolean).join(' · ');
        return `<li><a class="home-song" href="/song/${encodeURIComponent(song.id)}" data-nav><span class="home-note" aria-hidden="true">${icon(icons.music, 16)}</span><span class="home-song-text"><span class="community-title">${esc(song.title || 'Untitled')}</span><span class="muted small">${esc(meta)}</span></span>${icon(icons.forward, 18)}</a></li>`;
    };
    const communityList = community.map(songRow).join('');
    const extras = set.later ?? [];
    const extrasList = extras.map(songRow).join('');
    const refs = readCachedReferences().map((reference) => referenceToSong(reference));
    const refList = refs.map(songRow).join('');
    const startable = practiceItems(set).filter((item) => item.vocals);
    const learnt = startable.filter((item) => isLearnt(item.id, item.version)).length;
    const dots = startable.map((item) => `<i class="${isLearnt(item.id, item.version) ? 'on' : ''}"></i>`).join('');
    const practiceHero = `<a class="home-practice" href="/practice" data-nav>
        <span class="home-mic" aria-hidden="true">${icon(icons.mic, 30)}</span>
        <span class="home-text">
          <span class="home-title">Practice <em class="home-sticker">much needed</em></span>
          <span class="home-sub">Learn how each song starts</span>
          ${startable.length ? `<span class="home-progress"><span class="home-dots" aria-hidden="true">${dots}</span></span>` : ''}
        </span>
      </a>`;
    const performTile = `<a class="home-perform" href="/perform" data-nav>
        <span class="home-play" aria-hidden="true">${icon(icons.play, 20)}</span>
        <span class="home-title">Perform the set</span>
        ${icon(icons.forward, 20)}
      </a>`;
    root.innerHTML = `${topBar('set')}
      <main class="page home">
        <div class="screen-head">
          <div>
            <h1>Goon 2027</h1>
            <p class="muted small">${set.songs.length} song${set.songs.length === 1 ? '' : 's'}${setTime}${offline ? ' · offline copy' : ''}</p>
          </div>
          <div class="home-tools">
            ${set.songs.length ? `<button type="button" class="home-tool" id="guitar-toggle" aria-pressed="${isGuitarMode()}" aria-label="Guitar mode" title="Guitar mode">${icon(icons.guitar, 18)}</button>` : ''}
            ${set.songs.length ? '<button type="button" class="home-tool" id="view-toggle"></button>' : ''}
            <a class="home-tool" href="/admin" data-nav aria-label="Admin" title="Admin">${icon(icons.admin, 18)}</a>
          </div>
        </div>
        ${offline ? `<div class="offline-banner" role="status"><span class="offline-dot" aria-hidden="true"></span><span>${set.songs.length ? `${result.error ? "Can't reach the server" : 'Offline'} · using your saved set` : "Can't load the set. Check your internet, then retry."}</span>${result.error ? `<span class="offline-code">${esc(result.error)}</span>` : ''}${retryButton()}</div>` : ''}
        <div class="strip-wrap">
          ${set.songs.length ? `<div class="set-strip" id="set-strip" aria-label="Set order"><div class="set-track" id="set-track">${boxes}${tapes}${breakMarks}</div></div>` : `<div class="empty muted">No songs yet. <a href="/admin" data-nav>Open Admin</a> to build the set.</div>`}
        </div>
        ${set.songs.length ? `<a class="home-chords" id="chord-sheet-link" href="/chords" data-nav ${isGuitarMode() ? '' : 'hidden'}>${icon(icons.guitar, 18)} <span>Chord sheet</span>${icon(icons.forward, 18)}</a>` : ''}
        ${set.songs.length ? practiceHero + performTile : ''}
        <div class="home-sync">
          <div class="offline-status" id="offline-status" role="status" hidden></div>
          <button type="button" class="home-save quiet" id="download-set-only" title="Save only the set songs and remove the extras from this phone">Set only</button>
          <button type="button" class="home-save" id="download-offline">${icon(icons.download, 16)} <span>Sync</span></button>
        </div>
        <div class="card" id="offline-progress" hidden>
          <div class="muted small" id="offline-label"></div>
          <div class="progress"><span id="offline-bar"></span></div>
        </div>
        <div class="error" id="offline-error" role="alert" hidden></div>
        <div class="notice" id="offline-done" role="status" hidden></div>
        <details class="home-community fold">
          <summary>Extra songs${community.length + extras.length + refs.length ? ` (${community.length + extras.length + refs.length})` : ''}</summary>
          ${community.length + extras.length ? `<ul class="community-list">${extrasList}${communityList}</ul>` : ''}
          ${refs.length ? `${community.length + extras.length ? '<h3 class="extras-sub">Reference</h3>' : ''}<ul class="community-list">${refList}</ul>` : ''}
          <a class="home-add" href="/add" data-nav>${icon(icons.plus, 16)} <span>Add a song</span></a>
        </details>
      </main>`;
    const timeButton = root.querySelector<HTMLButtonElement>('#set-time');
    timeButton?.addEventListener('click', () => {
      const exact = timeButton.dataset.shown === 'exact';
      timeButton.dataset.shown = exact ? 'approx' : 'exact';
      timeButton.textContent = exact ? timeButton.dataset.approx ?? '' : timeButton.dataset.exact ?? '';
    });
    bindRetry(root, async () => {
      const latest = await loadSet();
      if (!alive || latest.offline) return;
      show(latest);
      void autoSync();
    });
    document.getElementById('download-offline')?.addEventListener('click', () => {
      void handleSync();
    });
    document.getElementById('download-set-only')?.addEventListener('click', () => {
      void handleSync(true);
    });
    document.getElementById('view-toggle')?.addEventListener('click', toggleView);
    document.getElementById('guitar-toggle')?.addEventListener('click', (event) => {
      const on = !isGuitarMode();
      setGuitarMode(on);
      (event.currentTarget as HTMLElement).setAttribute('aria-pressed', String(on));
      const link = document.getElementById('chord-sheet-link');
      if (link) link.hidden = !on;
    });
    fitStrip();
    resizeObserver?.disconnect();
    const stripEl = document.getElementById('set-strip');
    if (stripEl && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => fitStrip(false));
      resizeObserver.observe(stripEl);
    }
    void refreshChecks();
    void updateStatus(downloading);
  }

  void load();
  return () => {
    alive = false;
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    resizeObserver?.disconnect();
    window.clearTimeout(animateTimer);
  };
}
