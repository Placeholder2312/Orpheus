// "Practice (much needed)": learn to start each song right, then sing it through against its notes.
import type { NoteBlock, PitchFrame } from './blocks';
import { fetchAudioBytes, loadSet } from './data';
import { chainFor, joinedAudio, medleyId } from './medley';
import { baseShift } from './music';
import { partKey } from './parts';
import { TrackPlayer, type PlayerLoad } from './player';
import { drawRoll, rollRange } from './practiceGraph';
import { analyzeVocals, firstNote, foldToward, judgeStart, LEARNT, median, middleOctave, readStreak, saveStreak, startAdvice } from './practiceGuide';
import { startPitchMic } from './practiceMic';
import { RootTone } from './tone';
import type { OrpheusSet } from './types';
import { esc, icon, icons, topBar } from './ui';

interface Item {
  id: string;
  title: string;
  vocals: string;
  guitar: string;
  track: string;
  /** Semitones to the dashboard key. A singer's own Lower / Higher is ignored on purpose. */
  shift: number;
  /** The admin's first note as it sounds in the group key (0-11); missing means read it from the vocals. */
  pc?: number;
  /** Changes when the key, recording or first note does, so old ticks do not carry over. */
  version: string;
}

/** The set as singers start it: songs joined into one recording are one item. */
export function practiceItems(set: OrpheusSet): Item[] {
  const items: Item[] = [];
  const done = new Set<string>();
  for (const song of set.songs) {
    if (done.has(song.id)) continue;
    const chain = chainFor(set.songs, song.id);
    const joined = chain ? joinedAudio(set.medleys?.[medleyId(chain)], chain) : null;
    const whole = chain && joined?.vocals ? { chain, audio: joined } : null;
    whole?.chain.forEach((item) => done.add(item.id));
    const vocals = whole ? whole.audio.vocals! : partKey(song, 'vocals');
    // a joined recording is already made in the performance keys
    const shift = whole ? 0 : baseShift(song);
    const pc = song.startPc === undefined ? undefined : (((song.startPc + baseShift(song)) % 12) + 12) % 12;
    items.push({
      id: song.id,
      title: whole ? whole.chain.map((item) => item.title || 'Untitled').join(' → ') : song.title || 'Untitled',
      vocals,
      guitar: whole ? (whole.audio.guitar ?? '') : partKey(song, 'guitar'),
      track: whole ? (whole.audio.track ?? '') : partKey(song, 'track'),
      shift,
      pc,
      version: `${song.tonic}|${vocals}|${pc ?? 'auto'}`,
    });
  }
  return items;
}

export function mountPractice(root: HTMLElement, id: string): () => void {
  let alive = true;
  let cleanup = (): void => {};

  root.innerHTML = `${topBar('set')}<main class="page"><div class="card row muted">${icon(icons.loader)} Loading…</div></main>`;

  void loadSet().then(({ set }) => {
    if (!alive) return;
    const items = practiceItems(set);
    const item = items.find((entry) => entry.id === id);
    if (!item) return list(items);
    cleanup = song(item, set.a4);
  });

  function list(items: Item[]): void {
    const rows = items
      .map((item) =>
        item.vocals
          ? `<li><a class="practice-item" href="/practice/${encodeURIComponent(item.id)}" data-nav><span>${esc(item.title)}</span>${readStreak(item.id, item.version) >= LEARNT ? `<span class="practice-done" title="Start learnt" aria-label="Start learnt">${icon(icons.check, 20)}</span>` : icon(icons.next, 18)}</a></li>`
          : `<li><div class="practice-item off"><span>${esc(item.title)}</span><span class="muted small">Vocals not available</span></div></li>`,
      )
      .join('');
    root.innerHTML = `${topBar('set')}<main class="page"><h1>Practice</h1><p class="muted">Pick a song and learn its first note.</p><ul class="practice-list">${rows}</ul></main>`;
  }

  function song(item: Item, a4: number): () => void {
    let closed = false;
    let notes: NoteBlock[] = [];
    let ready = false;
    let range = rollRange([], 0);
    let mic: PitchFrame[] = [];
    let stopMic: (() => void) | null = null;
    let mode: 'idle' | 'check' | 'play' = 'idle';
    let checkStarted = 0;
    let checkTimer = 0;
    let toneTimer = 0;
    let frame = 0;
    let voice = true;
    // a right note straight after hearing it is copying, so it does not count
    let justHeard = false;
    let streak = readStreak(item.id, item.version);
    let readings: { at: number; midi: number }[] = [];
    let vocals: Promise<AudioBuffer> | null = null;
    const tone = new RootTone();

    root.innerHTML = `${topBar('set')}<main class="page">
      <a class="practice-back muted small" href="/practice" data-nav>All songs</a>
      <h1>${esc(item.title)}</h1>
      ${item.vocals ? `
      <div class="practice-say" id="say" role="status">Getting the notes ready…</div>
      <div class="muted practice-streak" id="streak"></div>
      <section class="card graph-card"><canvas id="roll" class="pitch-graph" aria-label="Orange is the song, blue is your voice"></canvas></section>
      <button type="button" class="primary play-btn" id="check" disabled>${icon(icons.mic, 22)} <span>Check my start</span></button>
      <button type="button" class="btn" id="hear" disabled>${icon(icons.volume)} <span>Hear the first note</span></button>
      <details class="card practice-full">
        <summary>Sing the whole song</summary>
        <button type="button" class="btn" id="play">${icon(icons.play)} <span>Play and sing along</span></button>
        <button type="button" class="btn" id="voice" aria-pressed="true">Singer's voice: on</button>
        <p class="muted small">Wear earphones, so the mic hears only you.</p>
      </details>` : '<div class="card">Vocals not available for this song.</div>'}
    </main>`;
    if (!item.vocals) return () => tone.destroy();

    const el = <T extends HTMLElement>(name: string): T => document.getElementById(name) as T;
    const canvas = el<HTMLCanvasElement>('roll');
    const say = (text: string, kind = ''): void => {
      el('say').textContent = text;
      el('say').className = `practice-say ${kind}`;
    };
    const target = (): number | null => {
      const note = firstNote(notes);
      const heardAt = note ? note.midi + item.shift : null;
      if (item.pc === undefined) return heardAt;
      return foldToward(60 + item.pc, heardAt ?? 60);
    };
    /** The wanted note as a bar on the graph, whether or not the vocals are read yet. */
    const startBar = (): NoteBlock | null => {
      const wanted = target();
      if (wanted === null) return null;
      const start = firstNote(notes)?.start ?? 0;
      return { start, end: start + 30, midi: wanted - item.shift, curve: [] };
    };
    const showStreak = (): void => {
      el('streak').textContent = streak >= LEARNT ? 'You know this start.' : `From memory: ${streak} of ${LEARNT} in a row`;
    };
    showStreak();
    const label = (name: string, text: string, node = icons.play): void => {
      el(name).innerHTML = `${icon(node)} <span>${text}</span>`;
    };

    const player = new TrackPlayer({
      onState: (state) => {
        if (closed) return;
        if (state === 'loading') label('play', 'Loading…', icons.loader);
        if (state === 'playing') label('play', 'Pause', icons.pause);
        if (state === 'paused' || state === 'ended' || state === 'error') {
          label('play', 'Play and sing along');
          if (mode === 'play') rest();
        }
      },
      onTime: () => {},
      onError: (message) => say(message),
      onNotice: (message) => say(message),
    });
    player.setShift(item.shift);

    // Decoded once, then shared by the notes and the player.
    const vocalBuffer = (): Promise<AudioBuffer> =>
      (vocals ??= fetchAudioBytes(item.vocals).then((bytes) => new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes)));
    const loaders: PlayerLoad = {
      vocals: vocalBuffer,
      guitar: item.guitar ? () => fetchAudioBytes(item.guitar) : null,
      track: item.track ? () => fetchAudioBytes(item.track) : null,
    };

    function draw(): void {
      const first = startBar();
      const time =
        mode === 'check'
          ? (first?.start ?? 0) + (checkStarted ? (performance.now() - checkStarted) / 1000 : 0)
          : player.currentTime() || (first?.start ?? 0);
      // while checking, the wanted note stays put under the line
      const shown = mode === 'check' && first ? [first] : notes;
      drawRoll(canvas, { notes: shown, mic, time, shift: item.shift, ...range });
    }

    function loop(): void {
      draw();
      frame = mode === 'idle' ? 0 : requestAnimationFrame(loop);
    }

    function rest(): void {
      mode = 'idle';
      window.clearTimeout(checkTimer);
      stopMic?.();
      stopMic = null;
      label('check', 'Check my start', icons.mic);
      draw();
    }

    function stopTone(): void {
      window.clearTimeout(toneTimer);
      tone.stop();
    }

    function heard(midi: number): void {
      const wanted = target();
      if (wanted === null) return;
      if (mode === 'play') {
        const time = player.currentTime();
        const near = notes.find((note) => note.end >= time - 0.3);
        mic.push({ time, midi: foldToward(midi, near ? near.midi + item.shift : wanted) });
        if (mic.length > 600) mic.splice(0, 200);
        return;
      }
      if (mode !== 'check') return;
      const now = performance.now();
      if (!checkStarted) checkStarted = now;
      const first = startBar()!;
      mic.push({ time: first.start + (now - checkStarted) / 1000, midi: foldToward(midi, wanted) });
      readings.push({ at: now, midi: foldToward(midi, wanted) });
      // judge the steady part, after the first slide into the note
      if (now - checkStarted >= 900 && readings.length >= 8) {
        const sung = median(readings.filter((r) => r.at - checkStarted > 200).map((r) => r.midi));
        rest();
        finishCheck(sung, wanted);
      }
    }

    function finishCheck(sung: number, wanted: number): void {
      const verdict = judgeStart(sung, wanted);
      const copied = justHeard;
      justHeard = false;
      if (verdict !== 'got') streak = 0;
      else if (!copied) streak = Math.min(LEARNT, streak + 1);
      saveStreak(item.id, item.version, streak);
      showStreak();
      say(verdict === 'got' && copied ? 'Got it! Now again, without listening.' : startAdvice(sung, wanted), verdict);
      // a wrong start is followed by the right one, so the last thing they hear is correct
      if (verdict !== 'got') playNote(wanted);
    }

    function playNote(wanted: number): void {
      stopTone();
      justHeard = true;
      void tone.start(a4 * 2 ** ((middleOctave(wanted) - 69) / 12)).catch(() => say("Couldn't play the note. Tap Hear the first note."));
      toneTimer = window.setTimeout(stopTone, 2000);
    }

    async function listen(next: 'check' | 'play'): Promise<boolean> {
      try {
        const stop = await startPitchMic(heard);
        if (closed || mode !== next) {
          stop();
          return false;
        }
        stopMic = stop;
        return true;
      } catch {
        say('The mic is blocked. Allow the microphone, or listen and copy.');
        return false;
      }
    }

    el('check').addEventListener('click', () => {
      if (mode === 'check') {
        rest();
        say('Sing your first note.');
        return;
      }
      player.pause();
      stopTone();
      rest();
      void tone.prime().catch(() => {});
      mode = 'check';
      mic = [];
      readings = [];
      checkStarted = 0;
      label('check', 'Stop', icons.micOff);
      say('Sing your first note and hold it…');
      loop();
      void listen('check').then((ok) => {
        if (!ok) {
          if (mode === 'check') {
            mode = 'idle';
            label('check', 'Check my start', icons.mic);
          }
          return;
        }
        checkTimer = window.setTimeout(() => {
          rest();
          say("I didn't hear you. Try again, a bit louder.");
        }, 8000);
      });
    });

    el('hear').addEventListener('click', () => {
      const wanted = target();
      if (wanted === null) return;
      player.pause();
      rest();
      stopTone();
      say('Listen, then hum the same.');
      playNote(wanted);
    });

    el('play').addEventListener('click', () => {
      stopTone();
      if (player.isPlaying) {
        player.pause();
        return;
      }
      rest();
      justHeard = true;
      mic = [];
      mode = 'play';
      say('Orange is the song. Blue is you.');
      // play first: the mic must not hold up the sound
      void player.toggle(loaders);
      void listen('play');
      loop();
    });

    el('voice').addEventListener('click', () => {
      voice = !voice;
      player.setVolume('vocals', voice ? 1 : 0);
      el('voice').textContent = `Singer's voice: ${voice ? 'on' : 'off'}`;
      el('voice').setAttribute('aria-pressed', String(voice));
    });

    function allowStart(): void {
      if (ready) return;
      ready = true;
      el<HTMLButtonElement>('check').disabled = false;
      el<HTMLButtonElement>('hear').disabled = false;
      say('Sing your first note.');
    }

    // a first note set by the admin needs no waiting for the vocals to be read
    if (item.pc !== undefined) {
      range = rollRange([startBar()!], item.shift);
      allowStart();
      draw();
    }

    void vocalBuffer()
      .then((buffer) =>
        analyzeVocals(
          buffer,
          (found, done) => {
            notes = found;
            range = rollRange(found, item.shift);
            const first = firstNote(found);
            // wait until the first note has surely ended before judging against it
            if (!ready && first && (done || found[found.length - 1].end > first.end + 1)) allowStart();
            if (done && !first && item.pc === undefined) say("Couldn't find any singing in the vocals.");
            if (mode === 'idle') draw();
          },
          () => closed,
        ),
      )
      .catch(() => {
        if (!closed) say("Couldn't load the vocals. Check the connection and reopen this song.");
      });

    const resize = new ResizeObserver(() => draw());
    resize.observe(canvas);

    return () => {
      closed = true;
      mode = 'idle';
      window.clearTimeout(checkTimer);
      stopTone();
      cancelAnimationFrame(frame);
      resize.disconnect();
      stopMic?.();
      player.destroy();
      tone.destroy();
    };
  }

  return () => {
    alive = false;
    cleanup();
  };
}
