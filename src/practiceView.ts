// "Practice (much needed)": learn to start each song right, then sing it through against its notes.
import type { NoteBlock, PitchFrame } from './blocks';
import { fetchAudioBytes, loadSet } from './data';
import { chainFor, joinedAudio, medleyId } from './medley';
import { baseShift } from './music';
import { partKey } from './parts';
import { TrackPlayer, type PlayerLoad } from './player';
import { drawRoll, rollRange } from './practiceGraph';
import { analyzeVocals, FirstTry, firstNote, foldToward, HoldMatcher, isLearnt, markLearnt, middleOctave, type Verdict } from './practiceGuide';
import { startPitchMic } from './practiceMic';
import { RootTone } from './tone';
import { WakeLockHolder } from './wakeLock';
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

type Step = 'listen' | 'copy' | 'memory' | 'done';

const STEP_NAMES: Record<Exclude<Step, 'done'>, string> = { listen: 'Listen', copy: 'Copy', memory: 'Remember' };

type Mode = 'choose' | 'note' | 'song';

export function mountPractice(root: HTMLElement, rawId: string): () => void {
  // /practice/<id> asks what to practise; /practice/<id>/note and /practice/<id>/song go straight in
  const suffix = /\/(note|song)\/?$/.exec(rawId);
  const mode: Mode = suffix ? (suffix[1] as Mode) : 'choose';
  const id = suffix ? rawId.slice(0, suffix.index) : rawId.replace(/\/$/, '');
  let alive = true;
  let cleanup = (): void => {};

  root.innerHTML = `${topBar('set')}<main class="page"><div class="card row muted">${icon(icons.loader)} Loading…</div></main>`;

  void loadSet().then(({ set }) => {
    if (!alive) return;
    const items = practiceItems(set);
    const item = items.find((entry) => entry.id === id);
    if (!item) return list(items);
    if (item.vocals && mode === 'choose') return choose(item);
    cleanup = song(item, items, set.a4);
  });

  function list(items: Item[]): void {
    const usable = items.filter((item) => item.vocals);
    const learnt = usable.filter((item) => isLearnt(item.id, item.version)).length;
    const rows = items
      .map((item) => {
        if (!item.vocals) return `<li><div class="practice-item off"><span>${esc(item.title)}</span><span class="muted small">Vocals not available</span></div></li>`;
        const done = isLearnt(item.id, item.version);
        return `<li><a class="practice-item" href="/practice/${encodeURIComponent(item.id)}" data-nav><span>${esc(item.title)}</span>${
          done ? `<span class="practice-done">${icon(icons.check, 20)} Done</span>` : icon(icons.next, 18)
        }</a></li>`;
      })
      .join('');
    root.innerHTML = `${topBar('set')}<main class="page"><h1>Practice</h1><p class="muted">Tap a song. ${learnt} of ${usable.length} done.</p><ul class="practice-list">${rows}</ul></main>`;
  }

  function choose(item: Item): void {
    const base = `/practice/${encodeURIComponent(item.id)}`;
    root.innerHTML = `${topBar('set')}<main class="page"><a class="practice-back muted small" href="/practice" data-nav>All songs</a>
      <h1>${esc(item.title)}</h1>
      <p class="muted">What do you want to practise?</p>
      <div class="practice-choices">
        <a class="practice-choice" href="${base}/note" data-nav>${icon(icons.mic, 28)}<span class="practice-choice-name">The first note</span><span class="muted small">Learn to start the song on the right note.</span></a>
        <a class="practice-choice" href="${base}/song" data-nav>${icon(icons.play, 28)}<span class="practice-choice-name">The whole song</span><span class="muted small">Sing along and see your voice on a graph.</span></a>
      </div></main>`;
  }

  function song(item: Item, items: Item[], a4: number): () => void {
    if (!item.vocals) {
      root.innerHTML = `${topBar('set')}<main class="page"><a class="practice-back muted small" href="/practice" data-nav>All songs</a><h1>${esc(item.title)}</h1><div class="card">Vocals not available for this song.</div></main>`;
      return () => {};
    }

    let closed = false;
    let step: Step = 'listen';
    let notes: NoteBlock[] = [];
    let analysing = false;
    let mic: PitchFrame[] = [];
    let stopMic: (() => void) | null = null;
    // goes up whenever listening or a tone is cancelled, so late answers are ignored
    let turn = 0;
    let busy: 'none' | 'tone' | 'mic' | 'song' = 'none';
    let timer = 0;
    let frame = 0;
    let voice = true;
    let vocals: Promise<AudioBuffer> | null = null;
    const tone = new RootTone();
    const wake = new WakeLockHolder();
    let testing = false;
    let finished: (() => void) | null = null;

    // the learnt song after this one, wrapping round
    const at = items.indexOf(item);
    const nextItem = [...items.slice(at + 1), ...items.slice(0, at)].find((other) => other.vocals && !isLearnt(other.id, other.version));

    root.innerHTML = `${topBar('set')}<main class="page">
      <a class="practice-back muted small" href="/practice/${encodeURIComponent(item.id)}" data-nav>Back</a>
      <h1>${esc(item.title)}</h1>
      <ol class="practice-steps" id="steps">${Object.values(STEP_NAMES).map((name) => `<li>${name}</li>`).join('')}</ol>
      <section class="card practice-stage">
        <div class="practice-say" id="say" role="status">Getting ready…</div>
        <div class="practice-hint muted" id="hint"></div>
        <div class="practice-arrow" id="arrow" hidden></div>
        <div class="practice-bar" id="bar" hidden><span></span></div>
        <button type="button" class="primary play-btn" id="main" disabled>Please wait</button>
        <button type="button" class="btn" id="again" hidden>${icon(icons.volume)} <span>Hear it again</span></button>
        <a class="btn" id="next" data-nav hidden></a>
      </section>
      <details class="card practice-full" id="full">
        <summary>Sing the whole song</summary>
        <div class="graph-card"><canvas id="roll" class="pitch-graph" aria-label="Orange is the song, blue is your voice"></canvas></div>
        <p class="muted small">Orange is the song. Blue is you. Wear earphones.</p>
        <button type="button" class="btn" id="play">${icon(icons.play)} <span>Play and sing along</span></button>
        <button type="button" class="btn" id="voice" aria-pressed="true">Singer's voice: on</button>
        <div class="error" id="play-error" role="alert" hidden></div>
      </details>
      <button type="button" class="btn practice-test" id="test" disabled>${icon(icons.mic, 28)} <span>Test me: no help</span></button>
    </main>`;

    const el = <T extends HTMLElement>(name: string): T => document.getElementById(name) as T;
    const canvas = el<HTMLCanvasElement>('roll');
    const full = el<HTMLDetailsElement>('full');
    const main = el<HTMLButtonElement>('main');
    const again = el<HTMLButtonElement>('again');

    const target = (): number | null => {
      const note = firstNote(notes);
      const heardAt = note ? note.midi + item.shift : null;
      if (item.pc === undefined) return heardAt;
      return foldToward(60 + item.pc, heardAt ?? 60);
    };

    function screen(text: string, hint: string, button: string, node = icons.mic, kind = ''): void {
      el('say').textContent = text;
      el('say').className = `practice-say ${kind}`;
      el('hint').textContent = hint;
      main.innerHTML = `${icon(node, 24)} <span>${button}</span>`;
      main.disabled = false;
      main.hidden = false;
      el('arrow').hidden = true;
      el('bar').hidden = true;
      again.hidden = true;
      el('next').hidden = true;
      el('test').hidden = false;
      const current = step === 'done' ? 3 : Object.keys(STEP_NAMES).indexOf(step);
      el('steps')
        .querySelectorAll('li')
        .forEach((li, i) => {
          li.className = i < current ? 'past' : i === current ? 'now' : '';
        });
    }

    /** The resting screen of the current step, optionally saying how the last try went. */
    function show(message?: string, kind = ''): void {
      el<HTMLButtonElement>('test').disabled = false;
      if (step === 'listen') screen(message ?? 'Listen to your first note', 'Turn your volume up.', 'Play note', icons.volume, kind);
      else if (step === 'copy') {
        screen(message ?? 'Now sing it back', "Sing 'aaa' and keep holding it.", 'Sing', icons.mic, kind);
        again.hidden = false;
      } else if (step === 'memory') screen(message ?? 'Again, without listening', 'Your first try counts.', 'Sing', icons.mic, kind);
      else {
        screen("You've got this one", 'You started it right from memory.', 'Practise it again', icons.play, 'got');
        if (nextItem) {
          const next = el<HTMLAnchorElement>('next');
          next.textContent = `Next song: ${nextItem.title}`;
          next.href = `/practice/${encodeURIComponent(nextItem.id)}/note`;
          next.hidden = false;
        } else el('hint').textContent = 'That was the last one. All songs are done.';
      }
    }

    /** Stops the note, the mic and the song. */
    function quiet(): void {
      turn++;
      testing = false;
      wake.set(false);
      el('steps').hidden = mode === 'song';
      full.hidden = mode === 'note';
      busy = 'none';
      window.clearTimeout(timer);
      tone.stop();
      stopMic?.();
      stopMic = null;
      player.pause();
    }

    function playNote(): void {
      const wanted = target();
      if (wanted === null) return;
      quiet();
      busy = 'tone';
      const mine = turn;
      screen('Listen…', 'Hum along quietly if you like.', 'Playing', icons.volume);
      main.disabled = true;
      void tone
        .start(a4 * 2 ** ((middleOctave(wanted) - 69) / 12))
        .then(() => {
          if (mine !== turn) return;
          timer = window.setTimeout(() => {
            tone.stop();
            // let the tone die away before the mic can open
            timer = window.setTimeout(() => {
              busy = 'none';
              step = 'copy';
              show();
            }, 300);
          }, 2500);
        })
        .catch(() => {
          if (mine !== turn) return;
          busy = 'none';
          step = 'listen';
          show("Couldn't play the note. Tap again.", 'low');
        });
    }

    function direction(verdict: Verdict): void {
      const arrow = el('arrow');
      if (arrow.dataset.verdict === verdict) return;
      arrow.dataset.verdict = verdict;
      arrow.className = `practice-arrow ${verdict}`;
      const node = verdict === 'got' ? icons.check : verdict === 'low' ? icons.up : icons.down;
      arrow.innerHTML = `${icon(node, 72)}<span>${verdict === 'got' ? 'Hold it there' : verdict === 'low' ? 'Go higher' : 'Go lower'}</span>`;
    }

    function sing(): void {
      const wanted = target();
      if (wanted === null) return;
      quiet();
      busy = 'mic';
      const mine = turn;
      const copying = step === 'copy';
      const match = new HoldMatcher(wanted);
      const attempt = new FirstTry(wanted);
      let heard = false;
      screen('Starting the mic…', 'Allow the microphone if your phone asks.', 'Stop', icons.micOff);

      const onPitch = (midi: number): void => {
        if (mine !== turn) return;
        heard = true;
        const time = performance.now() / 1000;
        el('bar').hidden = false;
        const fill = el('bar').firstElementChild as HTMLElement;
        if (copying) {
          const { verdict, progress } = match.push(time, midi);
          el('arrow').hidden = false;
          direction(verdict);
          fill.style.width = `${progress * 100}%`;
          if (progress < 1) return;
          quiet();
          step = 'memory';
          show('That was it!', 'got');
          el('hint').textContent = 'Now once more, without listening. Your first try counts.';
        } else {
          const { verdict, progress } = attempt.push(time, midi);
          fill.style.width = `${progress * 100}%`;
          if (!verdict) return;
          quiet();
          if (verdict === 'got') {
            markLearnt(item.id, item.version);
            step = 'done';
            show();
          } else {
            step = 'listen';
            show(verdict === 'low' ? 'That was too low' : 'That was too high', 'low');
            el('hint').textContent = 'No problem. Listen once more.';
          }
        }
      };

      void startPitchMic(onPitch)
        .then((stop) => {
          if (mine !== turn) return stop();
          stopMic = stop;
          screen('Sing now', copying ? "Sing 'aaa'. Follow the arrow." : "Sing the first note and hold it.", 'Stop', icons.micOff);
          delete el('arrow').dataset.verdict;
          (el('bar').firstElementChild as HTMLElement).style.width = '0';
          el('bar').hidden = false;
          // give up on silence sooner than on a voice still finding the note
          timer = window.setTimeout(() => {
            if (!heard) {
              quiet();
              show("I didn't hear you", 'low');
              el('hint').textContent = 'Sing louder, with the phone close to you.';
              return;
            }
            timer = window.setTimeout(() => {
              quiet();
              step = 'listen';
              show("Let's listen again", 'low');
            }, 12000);
          }, 8000);
        })
        .catch(() => {
          if (mine !== turn) return;
          quiet();
          show('The microphone is blocked', 'low');
          el('hint').textContent = 'Tap the lock next to the web address, allow Microphone, then tap Sing.';
        });
    }

    /** The whole song with nothing to lean on. How they started is told only at the end. */
    function test(): void {
      const wanted = target();
      if (wanted === null) return;
      quiet();
      busy = 'mic';
      testing = true;
      finished = null;
      const mine = turn;
      const attempt = new FirstTry(wanted);
      let verdict: Verdict | null = null;
      let heard = false;
      const starting = (): void => {
        screen('Starting the mic…', 'Allow the microphone if your phone asks.', 'Cancel', icons.micOff);
        el('steps').hidden = true;
        el('test').hidden = true;
        full.open = false;
        full.hidden = true;
      };
      starting();
      finished = () => {
        const result = verdict;
        const sang = heard;
        quiet();
        finished = null;
        if (result === 'got') {
          markLearnt(item.id, item.version);
          step = 'done';
          show();
          el('say').textContent = 'You started right';
        } else {
          step = 'listen';
          if (result) show(result === 'low' ? 'You started too low' : 'You started too high', 'low');
          else show(sang ? 'That was too short to check' : "I didn't hear you", 'low');
          el('hint').textContent = 'Listen once, then test yourself again.';
        }
      };
      void startPitchMic((midi) => {
        if (mine !== turn) return;
        heard = true;
        if (!verdict) verdict = attempt.push(performance.now() / 1000, midi).verdict;
      })
        .then((stop) => {
          if (mine !== turn) return stop();
          stopMic = stop;
          wake.set(true);
          screen('Sing the song', 'From the beginning. No help this time.', "I'm done", icons.check);
          el('steps').hidden = true;
          el('test').hidden = true;
          full.hidden = true;
        })
        .catch(() => {
          if (mine !== turn) return;
          quiet();
          finished = null;
          show('The microphone is blocked', 'low');
          el('hint').textContent = 'Tap the lock next to the web address, allow Microphone, then try again.';
        });
    }

    el('test').addEventListener('click', test);
    main.addEventListener('click', () => {
      void tone.prime().catch(() => {});
      if (testing) {
        if (stopMic) finished?.();
        else {
          quiet();
          show();
        }
        return;
      }
      if (busy === 'mic') {
        quiet();
        show();
        return;
      }
      if (step === 'done') step = 'listen';
      if (step === 'listen') playNote();
      else sing();
    });
    again.addEventListener('click', () => {
      void tone.prime().catch(() => {});
      playNote();
    });

    // ---- the whole song ----

    const label = (text: string, node = icons.play): void => {
      el('play').innerHTML = `${icon(node)} <span>${text}</span>`;
    };
    const playError = (message: string): void => {
      el('play-error').hidden = false;
      el('play-error').textContent = message;
    };
    const player: TrackPlayer = new TrackPlayer({
      onState: (state) => {
        if (closed) return;
        if (state === 'loading') label('Loading…', icons.loader);
        if (state === 'playing') label('Pause', icons.pause);
        if (state === 'paused' || state === 'ended' || state === 'error') {
          label('Play and sing along');
          if (busy === 'song' && state !== 'paused') quiet();
        }
      },
      onTime: () => {},
      onError: playError,
      onNotice: playError,
    });
    player.setShift(item.shift);

    // Decoded once, then shared by the notes and the player.
    const vocalBuffer = (): Promise<AudioBuffer> =>
      (vocals ??= fetchAudioBytes(item.vocals)
        .then((bytes) => new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes))
        .catch((caught: unknown) => {
          vocals = null; // try again next time
          throw caught;
        }));
    const loaders: PlayerLoad = {
      vocals: vocalBuffer,
      guitar: item.guitar ? () => fetchAudioBytes(item.guitar) : null,
      track: item.track ? () => fetchAudioBytes(item.track) : null,
    };

    function draw(): void {
      if (!full.open) return;
      const time = player.currentTime() || (firstNote(notes)?.start ?? 0);
      drawRoll(canvas, { notes, mic, time, shift: item.shift, ...rollRange(notes, item.shift) });
    }

    function loop(): void {
      draw();
      frame = busy === 'song' ? requestAnimationFrame(loop) : 0;
    }

    function readNotes(): void {
      if (analysing) return;
      analysing = true;
      void vocalBuffer()
        .then((buffer) =>
          analyzeVocals(
            buffer,
            (found, done) => {
              notes = found;
              const first = firstNote(found);
              // wait until the first note has surely ended before using it
              if (main.disabled && busy === 'none' && first && (done || found[found.length - 1].end > first.end + 1)) show();
              if (done && !first && item.pc === undefined) screen("Couldn't find any singing", 'Ask your coach to set the first note.', 'Unavailable');
              if (done && !first && item.pc === undefined) {
                main.disabled = true;
                el<HTMLButtonElement>('test').disabled = true;
              }
              draw();
            },
            () => closed,
          ),
        )
        .catch(() => {
          if (closed) return;
          analysing = false;
          if (item.pc !== undefined) return playError("Couldn't load the vocals. Check the connection and try again.");
          screen("Couldn't load this song", 'Check the internet, then tap Try again.', 'Try again', icons.loader);
          main.addEventListener('click', () => location.reload(), { capture: true, once: true });
        });
    }

    el('play').addEventListener('click', () => {
      if (player.isPlaying) {
        player.pause();
        busy = 'none';
        stopMic?.();
        stopMic = null;
        return;
      }
      quiet();
      if (main.disabled === false) show();
      el('play-error').hidden = true;
      busy = 'song';
      const mine = turn;
      mic = [];
      // play first: the mic must not hold up the sound
      void player.toggle(loaders);
      loop();
      void startPitchMic((midi) => {
        if (mine !== turn) return;
        const now = player.currentTime();
        const near = notes.find((note) => note.end >= now - 0.3);
        mic.push({ time: now, midi: foldToward(midi, near ? near.midi + item.shift : (target() ?? 60)) });
        if (mic.length > 600) mic.splice(0, 200);
      })
        .then((stop) => {
          if (mine !== turn) stop();
          else stopMic = stop;
        })
        .catch(() => playError('The microphone is blocked, so your line will not show.'));
    });
    el('voice').addEventListener('click', () => {
      voice = !voice;
      player.setVolume('vocals', voice ? 1 : 0);
      el('voice').textContent = `Singer's voice: ${voice ? 'on' : 'off'}`;
      el('voice').setAttribute('aria-pressed', String(voice));
    });
    full.addEventListener('toggle', () => {
      if (full.open) {
        readNotes();
        draw();
      } else if (player.isPlaying || player.isBusy) {
        quiet();
      }
    });

    // leaving the app must not leave the mic on
    const onHidden = (): void => {
      if (document.visibilityState === 'hidden' && (busy === 'mic' || busy === 'tone')) {
        quiet();
        show();
      }
    };
    document.addEventListener('visibilitychange', onHidden);

    if (mode === 'song') {
      el('steps').hidden = true;
      document.querySelector<HTMLElement>('.practice-stage')!.hidden = true;
      full.open = true;
      full.classList.add('always');
      readNotes();
    } else {
      full.hidden = true;
      // a first note set by the admin needs no waiting for the vocals to be read
      if (item.pc !== undefined) show();
      else readNotes();
    }

    const resize = new ResizeObserver(() => draw());
    resize.observe(canvas);

    return () => {
      closed = true;
      quiet();
      cancelAnimationFrame(frame);
      resize.disconnect();
      document.removeEventListener('visibilitychange', onHidden);
      player.destroy();
      tone.destroy();
    };
  }

  return () => {
    alive = false;
    cleanup();
  };
}
