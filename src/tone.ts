import type { Accidentals } from './types';

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

/** Soft attack, so the note comes in gently instead of with a click. */
export const FADE_SECONDS = 0.07;
/** Release is a smooth exponential tail so letting go never clicks. */
export const RELEASE_TIME_CONSTANT = 0.04;
/** After letting go, the silent oscillator keeps running this long so the speaker stays awake (no power-down pop). */
export const PARK_SECONDS = 20;
const TONE_LEVEL = 0.32;
/** A warm, harmonium-like note: a strong fundamental (easy to match) with a little of the next few overtones. */
const NOTE_PARTIALS = [0, 1, 0.3, 0.12, 0.05];
/** Overtones above this are rolled off, which is what made the bare sine sound sharp on small speakers. */
const NOTE_BRIGHTNESS_HZ = 1800;
export const HARMONIC_COUNT = NOTE_PARTIALS.length - 1;

/** Sine terms for the note: index n is the strength of the nth harmonic. */
export function toneHarmonics(): number[] {
  return [...NOTE_PARTIALS];
}

function pitchClassIndex(pitchClass: number): number {
  return ((Math.round(pitchClass) % 12) + 12) % 12;
}

/** A4-based frequency for a pitch class, with C = 0. Always within C4-B4. */
export function rootFrequency(pitchClass: number, a4 = 440): number {
  return a4 * 2 ** ((pitchClassIndex(pitchClass) - 9) / 12);
}

export function rootNoteName(pitchClass: number, accidentals: Accidentals = 'sharp'): string {
  const names = accidentals === 'flat' ? FLAT_NAMES : SHARP_NAMES;
  return names[pitchClassIndex(pitchClass)];
}

/**
 * One oscillator with click-free gain changes. Letting go fades out smoothly and then parks the
 * oscillator at zero volume instead of stopping it, so phones do not pop when the stream ends.
 */
export class RootTone {
  private context: AudioContext | null = null;
  private oscillator: OscillatorNode | null = null;
  private gain: GainNode | null = null;
  private startToken = 0;
  private parkTimer = 0;

  /** Wakes the audio engine during a tap, so a later note is not blocked by the browser. */
  async prime(): Promise<void> {
    const context = this.context ?? (this.context = new AudioContext());
    if (context.state === 'suspended') await context.resume();
  }

  async start(frequency: number): Promise<void> {
    const token = ++this.startToken;
    window.clearTimeout(this.parkTimer);

    const context = this.context ?? (this.context = new AudioContext());
    if (context.state === 'suspended') await context.resume();
    if (token !== this.startToken) return;

    if (!this.oscillator || !this.gain) this.createVoice(context);
    const oscillator = this.oscillator;
    const gain = this.gain;
    if (!oscillator || !gain) return;

    const now = context.currentTime;
    oscillator.frequency.cancelScheduledValues(now);
    oscillator.frequency.setValueAtTime(frequency, now);
    this.holdGain(gain, now);
    gain.gain.linearRampToValueAtTime(TONE_LEVEL, now + FADE_SECONDS);
  }

  stop(): void {
    this.startToken++;
    const context = this.context;
    const gain = this.gain;
    if (!context || !gain) return;
    const now = context.currentTime;
    this.holdGain(gain, now);
    gain.gain.setTargetAtTime(0, now, RELEASE_TIME_CONSTANT);
    window.clearTimeout(this.parkTimer);
    this.parkTimer = window.setTimeout(() => this.teardownVoice(), PARK_SECONDS * 1000);
  }

  destroy(): void {
    this.startToken++;
    window.clearTimeout(this.parkTimer);
    this.teardownVoice();
    const context = this.context;
    this.context = null;
    if (context) void context.close().catch(() => {});
  }

  private createVoice(context: AudioContext): void {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const terms = toneHarmonics();
    oscillator.setPeriodicWave(context.createPeriodicWave(new Float32Array(terms.length), Float32Array.from(terms)));
    gain.gain.setValueAtTime(0, context.currentTime);
    const soften = context.createBiquadFilter();
    soften.type = 'lowpass';
    soften.frequency.value = NOTE_BRIGHTNESS_HZ;
    oscillator.connect(soften);
    soften.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    this.oscillator = oscillator;
    this.gain = gain;
  }

  /** Freezes the gain at its current value so the next ramp starts from where it really is. */
  private holdGain(gain: GainNode, now: number): void {
    const param = gain.gain as AudioParam & { cancelAndHoldAtTime?: (time: number) => void };
    if (typeof param.cancelAndHoldAtTime === 'function') {
      param.cancelAndHoldAtTime(now);
    } else {
      const value = gain.gain.value;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(value, now);
    }
  }

  private teardownVoice(): void {
    const oscillator = this.oscillator;
    const gain = this.gain;
    this.oscillator = null;
    this.gain = null;
    try {
      oscillator?.stop();
    } catch {
      // already stopped
    }
    try {
      oscillator?.disconnect();
      gain?.disconnect();
    } catch {
      // already disconnected
    }
  }
}

/** Pa, Sa, Sa, low Sa: the four strings of a tanpura, as multiples of Sa. */
const STRINGS = [0.75, 1, 1, 0.5];
const PLUCK_GAP = 0.9;
const PLUCK_RING = 4;
/** Strong middle harmonics give the pluck its buzzing shimmer (the jivari). */
const PLUCK_PARTIALS = [0, 1, 0.7, 0.5, 0.45, 0.5, 0.4, 0.25, 0.15, 0.1, 0.06];

/**
 * A recording of a real tanpura (one loop of Pa, Sa, Sa, low Sa), from the MIT-licensed Naad program.
 * Its Sa sounds at about 131.3 Hz; the loop is sped up or slowed to match the song's key, never more than half an octave.
 * If the file can't be fetched (offline on the first try), the drone below is built from synthesized plucks instead.
 */
const SAMPLE_URL = '/sounds/tanpura.flac';
const SAMPLE_SA = 131.3;
const SAMPLE_LEVEL = 0.9;
let sampleBytes: Promise<ArrayBuffer | null> | null = null;

function loadSampleBytes(): Promise<ArrayBuffer | null> {
  if (!sampleBytes) {
    sampleBytes = (async () => {
      const abort = new AbortController();
      const timer = window.setTimeout(() => abort.abort(), 8000);
      try {
        const response = await fetch(SAMPLE_URL, { signal: abort.signal });
        return response.ok ? await response.arrayBuffer() : null;
      } catch {
        return null;
      } finally {
        window.clearTimeout(timer);
      }
    })().then((bytes) => {
      if (!bytes) sampleBytes = null;
      return bytes;
    });
  }
  return sampleBytes;
}

/** How fast to play the recording so its Sa lands on `sa`, folded to the nearest octave. */
export function sampleRate(sa: number): number {
  let target = sa;
  while (target > SAMPLE_SA * Math.SQRT2) target /= 2;
  while (target < SAMPLE_SA / Math.SQRT2) target *= 2;
  return target / SAMPLE_SA;
}

/** A looping tanpura drone, tuned to Sa: the recording, or synthesized plucks as a fallback. */
export class Tanpura {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private wave: PeriodicWave | null = null;
  private bus: AudioNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  private timer = 0;
  private nextAt = 0;
  private index = 0;
  private sa = 261.63;
  private token = 0;
  private on = false;

  get playing(): boolean {
    return this.on;
  }

  async start(sa: number): Promise<void> {
    this.sa = sa;
    if (this.on) return;
    this.on = true;
    const token = ++this.token;
    const context = new AudioContext();
    if (context.state === 'suspended') await context.resume();
    if (token !== this.token) {
      void context.close().catch(() => {});
      return;
    }
    const master = context.createGain();
    master.gain.setValueAtTime(0, context.currentTime);
    master.gain.linearRampToValueAtTime(1, context.currentTime + 0.4);
    master.connect(context.destination);
    this.context = context;
    this.master = master;
    const bytes = await loadSampleBytes();
    let buffer: AudioBuffer | null = null;
    if (bytes) buffer = await context.decodeAudioData(bytes.slice(0)).catch(() => null);
    if (token !== this.token) return;
    if (buffer) {
      const source = context.createBufferSource();
      const level = context.createGain();
      level.gain.value = SAMPLE_LEVEL;
      source.buffer = buffer;
      source.loop = true;
      source.playbackRate.value = sampleRate(this.sa);
      source.connect(level);
      level.connect(master);
      source.start();
      this.source = source;
      return;
    }
    this.wave = context.createPeriodicWave(new Float32Array(PLUCK_PARTIALS.length), Float32Array.from(PLUCK_PARTIALS));
    const soften = context.createBiquadFilter();
    soften.type = 'lowpass';
    soften.frequency.value = 3200;
    soften.connect(master);
    this.bus = soften;
    this.index = 0;
    this.nextAt = context.currentTime + 0.05;
    this.tick();
  }

  /** Moves the drone to a new Sa while it plays: the next plucks use it. */
  retune(sa: number): void {
    this.sa = sa;
    if (this.source && this.context) this.source.playbackRate.setTargetAtTime(sampleRate(sa), this.context.currentTime, 0.05);
  }

  stop(): void {
    if (!this.on) return;
    this.on = false;
    this.token++;
    window.clearTimeout(this.timer);
    const context = this.context;
    const master = this.master;
    this.context = null;
    this.master = null;
    this.source = null;
    this.bus = null;
    if (!context || !master) return;
    master.gain.setTargetAtTime(0, context.currentTime, 0.15);
    window.setTimeout(() => void context.close().catch(() => {}), 1500);
  }

  private tick = (): void => {
    const context = this.context;
    if (!this.on || !context) return;
    while (this.nextAt < context.currentTime + 0.5) {
      this.pluck(context, this.nextAt, this.sa * STRINGS[this.index % STRINGS.length]);
      this.nextAt += PLUCK_GAP + (this.index % STRINGS.length === STRINGS.length - 1 ? 0.35 : 0);
      this.index++;
    }
    this.timer = window.setTimeout(this.tick, 150);
  };

  private pluck(context: AudioContext, at: number, frequency: number): void {
    if (!this.wave || !this.bus) return;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.setPeriodicWave(this.wave);
    oscillator.frequency.value = frequency;
    oscillator.detune.value = (Math.random() - 0.5) * 4;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.16, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0008, at + PLUCK_RING);
    oscillator.connect(gain);
    gain.connect(this.bus);
    oscillator.start(at);
    oscillator.stop(at + PLUCK_RING + 0.1);
  }
}
