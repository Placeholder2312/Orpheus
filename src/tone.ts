import type { Accidentals } from './types';

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

export const FADE_SECONDS = 0.04;
/** Release is a smooth exponential tail so letting go never clicks. */
export const RELEASE_TIME_CONSTANT = 0.04;
/** After letting go, the silent oscillator keeps running this long so the speaker stays awake (no power-down pop). */
export const PARK_SECONDS = 20;
const TONE_LEVEL = 1;
/** Pure sine, like the F-Droid Pitch Pipe: only the fundamental. */
export const HARMONIC_COUNT = 1;

/**
 * Sine terms for the tone. The fundamental is the pitch; the odd harmonics make it far
 * louder on phone speakers, which barely reproduce a bare C4 to B4 sine.
 */
export function toneHarmonics(): number[] {
  const terms = new Array<number>(HARMONIC_COUNT + 1).fill(0);
  for (let n = 1; n <= HARMONIC_COUNT; n += 2) terms[n] = 1 / n;
  return terms;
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
    oscillator.connect(gain);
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
