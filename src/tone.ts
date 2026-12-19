import type { Accidentals } from './types';

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

export const FADE_SECONDS = 0.04;
const TONE_LEVEL = 0.8;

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

/** A single sine oscillator with click-free gain ramps. */
export class RootTone {
  private context: AudioContext | null = null;
  private oscillator: OscillatorNode | null = null;
  private gain: GainNode | null = null;
  private startToken = 0;

  async start(frequency: number): Promise<void> {
    const token = ++this.startToken;
    this.stopNodes();

    const context = this.context ?? (this.context = new AudioContext());
    if (context.state === 'suspended') await context.resume();
    if (token !== this.startToken) return;

    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const now = context.currentTime;
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(frequency, now);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(TONE_LEVEL, now + FADE_SECONDS);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.onended = () => {
      try {
        oscillator.disconnect();
      } catch {
        // already disconnected
      }
      try {
        gain.disconnect();
      } catch {
        // already disconnected
      }
    };
    oscillator.start(now);
    this.oscillator = oscillator;
    this.gain = gain;
  }

  stop(): void {
    this.startToken++;
    this.stopNodes();
  }

  destroy(): void {
    this.startToken++;
    this.stopNodes(true);
    const context = this.context;
    this.context = null;
    if (context) void context.close().catch(() => {});
  }

  private stopNodes(immediate = false): void {
    const context = this.context;
    const oscillator = this.oscillator;
    const gain = this.gain;
    this.oscillator = null;
    this.gain = null;
    if (!context || !oscillator || !gain) return;

    const now = context.currentTime;
    try {
      gain.gain.cancelScheduledValues(now);
      if (immediate) {
        gain.gain.setValueAtTime(0, now);
        oscillator.stop(now);
      } else {
        const param = gain.gain as AudioParam & { cancelAndHoldAtTime?: (time: number) => void };
        if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(now);
        else gain.gain.setValueAtTime(gain.gain.value, now);
        gain.gain.linearRampToValueAtTime(0, now + FADE_SECONDS);
        oscillator.stop(now + FADE_SECONDS);
      }
    } catch {
      try {
        oscillator.stop();
      } catch {
        // already stopped
      }
    }
  }
}
