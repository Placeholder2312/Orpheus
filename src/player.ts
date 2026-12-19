import SignalsmithStretch, { type StretchNode } from 'signalsmith-stretch';
import { MAX_SHIFT, MIN_SHIFT } from './music';
import { WakeLockHolder } from './wakeLock';

export type PlayerState = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';

export interface PlayerEvents {
  onState: (state: PlayerState) => void;
  onTime: (time: number, duration: number) => void;
  onError: (message: string) => void;
  onNotice?: (message: string) => void;
}


function disposeStretch(node: StretchNode | null): void {
  if (!node) return;
  try {
    node.disconnect();
  } catch {
    // already disconnected
  }
  try {
    void node.stop().catch(() => {});
  } catch {
    // already stopped
  }
  try {
    void node.dropBuffers().catch(() => {});
  } catch {
    // already dropped
  }
}

/** Plays one decoded backing track through Web Audio, optionally pitch-shifted with Signalsmith Stretch. */
export class TrackPlayer {
  private context: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private plainSource: AudioBufferSourceNode | null = null;
  private stretchNode: StretchNode | null = null;
  private offset = 0;
  private startedAt = 0;
  private frame = 0;
  private state: PlayerState = 'idle';
  private shift = 0;
  private runId = 0;
  private destroyed = false;

  constructor(private readonly events: PlayerEvents) {}

  get duration(): number {
    return this.buffer?.duration ?? 0;
  }

  get isPlaying(): boolean {
    return this.state === 'playing';
  }

  get isBusy(): boolean {
    return this.state === 'loading';
  }

  private wake = new WakeLockHolder();

  private setState(state: PlayerState): void {
    this.state = state;
    this.wake.set(state === 'playing' || state === 'loading');
    this.events.onState(state);
  }

  private ensureContext(): AudioContext {
    if (!this.context) this.context = new AudioContext();
    return this.context;
  }

  private async startStretch(buffer: AudioBuffer, offset: number, run: number): Promise<void> {
    const context = this.ensureContext();
    let node: StretchNode | null = null;
    try {
      node = await SignalsmithStretch(context);
      const channels: Float32Array[] = [];
      for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        channels.push(buffer.getChannelData(channel));
      }
      await node.addBuffers(channels);
      if (run !== this.runId || this.destroyed) {
        disposeStretch(node);
        return;
      }
      node.connect(context.destination);
      const when = context.currentTime + 0.05;
      await node.schedule({
        active: true,
        output: when,
        input: offset,
        rate: 1,
        semitones: this.shift,
      });
      if (run !== this.runId || this.destroyed) {
        disposeStretch(node);
        return;
      }
      this.stretchNode = node;
      this.startedAt = when - offset;
    } catch (error) {
      disposeStretch(node);
      throw error;
    }
  }

  private startPlain(buffer: AudioBuffer, offset: number): void {
    const context = this.ensureContext();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    this.plainSource = source;
    source.onended = () => {
      if (this.plainSource !== source) return;
      this.plainSource = null;
      this.finish();
    };
    source.start(0, offset);
    this.offset = offset;
    this.startedAt = context.currentTime - offset;
    this.setState('playing');
    this.tick();
  }

  private async begin(buffer: AudioBuffer, offset: number): Promise<void> {
    if (this.destroyed) return;
    const run = ++this.runId;
    this.stopNodes();
    this.offset = Math.max(0, Math.min(offset, buffer.duration));

    if (this.shift !== 0) {
      try {
        await this.startStretch(buffer, this.offset, run);
        if (run !== this.runId || this.destroyed) return;
        this.setState('playing');
        this.tick();
        return;
      } catch {
        if (run !== this.runId || this.destroyed) return;
        disposeStretch(this.stretchNode);
        this.stretchNode = null;
        this.events.onNotice?.('Key shift is unavailable right now — playing the original.');
      }
    }
    if (run !== this.runId || this.destroyed) return;
    this.startPlain(buffer, this.offset);
  }

  private stopNodes(): void {
    if (this.plainSource) {
      const source = this.plainSource;
      this.plainSource = null;
      source.onended = null;
      try {
        source.stop();
      } catch {
        // already stopped
      }
      try {
        source.disconnect();
      } catch {
        // already disconnected
      }
    }
    if (this.stretchNode) {
      const node = this.stretchNode;
      this.stretchNode = null;
      disposeStretch(node);
    }
    cancelAnimationFrame(this.frame);
  }

  private finish(): void {
    this.runId++;
    this.stopNodes();
    this.offset = 0;
    if (this.destroyed) return;
    this.setState('ended');
    this.events.onTime(0, this.duration);
  }

  private tick = (): void => {
    if (this.state !== 'playing' || !this.context || !this.buffer) return;
    const time = this.currentTime();
    this.events.onTime(time, this.buffer.duration);
    if (this.stretchNode && time >= this.buffer.duration) {
      this.finish();
      return;
    }
    this.frame = requestAnimationFrame(this.tick);
  };

  setShift(semitones: number): void {
    const next = Math.max(MIN_SHIFT, Math.min(MAX_SHIFT, Math.round(semitones)));
    if (!Number.isFinite(next) || next === this.shift) return;
    this.shift = next;
    if (this.buffer && (this.state === 'playing' || this.state === 'loading')) {
      const at = this.currentTime();
      void this.begin(this.buffer, at);
    }
  }

  /** Must be called from a tap so the AudioContext can start. */
  async toggle(fetchBytes: () => Promise<ArrayBuffer>): Promise<void> {
    if (this.destroyed || this.state === 'loading') return;
    if (this.state === 'playing') {
      this.pause();
      return;
    }
    const context = this.ensureContext();
    const resumePromise = context.resume().catch(() => {});
    this.setState('loading');
    try {
      let buffer = this.buffer;
      if (!buffer) {
        const bytes = await fetchBytes();
        await resumePromise;
        if (this.destroyed) return;
        buffer = await context.decodeAudioData(bytes);
        if (this.destroyed) return;
        this.buffer = buffer;
      } else {
        await resumePromise;
        if (this.destroyed) return;
      }
      const startAt = this.offset >= buffer.duration - 0.02 ? 0 : this.offset;
      await this.begin(buffer, startAt);
    } catch (error) {
      if (this.destroyed) return;
      const message = error instanceof Error ? error.message : 'Could not play this audio.';
      this.setState('error');
      this.events.onError(message);
    }
  }

  pause(): void {
    if (this.state !== 'playing') return;
    const at = this.currentTime();
    this.runId++;
    this.stopNodes();
    this.offset = at;
    this.setState('paused');
  }

  seek(seconds: number): void {
    if (!this.buffer) {
      this.offset = Math.max(0, seconds);
      this.events.onTime(this.offset, 0);
      return;
    }
    const target = Math.max(0, Math.min(this.buffer.duration, seconds));
    this.offset = target;
    if (this.state === 'playing' || (this.state === 'loading' && this.buffer)) {
      if (target >= this.buffer.duration - 0.01) {
        this.finish();
        return;
      }
      void this.begin(this.buffer, target);
      return;
    }
    if (this.state !== 'loading') {
      this.setState('paused');
      this.events.onTime(target, this.buffer.duration);
    }
  }

  currentTime(): number {
    if (this.state === 'playing' && this.context && this.buffer) {
      return Math.min(this.buffer.duration, Math.max(0, this.context.currentTime - this.startedAt));
    }
    return this.offset;
  }

  destroy(): void {
    this.destroyed = true;
    this.wake.dispose();
    this.runId++;
    this.stopNodes();
    this.context?.close().catch(() => {});
    this.context = null;
    this.buffer = null;
  }
}
