export type PlayerState = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';

export interface PlayerEvents {
  onState: (state: PlayerState) => void;
  onTime: (time: number, duration: number) => void;
  onError: (message: string) => void;
}

/** Plays one decoded backing track through Web Audio. */
export class TrackPlayer {
  private context: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private offset = 0;
  private startedAt = 0;
  private frame = 0;
  private loadPromise: Promise<AudioBuffer> | null = null;
  private state: PlayerState = 'idle';
  private loadKey: string | null = null;

  constructor(
    private readonly audioKey: string,
    private readonly events: PlayerEvents,
  ) {}

  get duration(): number {
    return this.buffer?.duration ?? 0;
  }

  get isPlaying(): boolean {
    return this.state === 'playing';
  }

  get isBusy(): boolean {
    return this.state === 'loading';
  }

  private setState(state: PlayerState): void {
    this.state = state;
    this.events.onState(state);
  }

  private ensureContext(): AudioContext {
    if (!this.context) this.context = new AudioContext();
    return this.context;
  }

  private async loadBuffer(fetchBytes: () => Promise<ArrayBuffer>): Promise<AudioBuffer> {
    const context = this.ensureContext();
    if (this.buffer) return this.buffer;
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        const bytes = await fetchBytes();
        const buffer = await context.decodeAudioData(bytes);
        this.buffer = buffer;
        return buffer;
      })().catch((error) => {
        this.loadPromise = null;
        throw error;
      });
    }
    return this.loadPromise;
  }

  /** Must be called from a tap so the AudioContext can start. */
  async toggle(fetchBytes: () => Promise<ArrayBuffer>): Promise<void> {
    if (this.state === 'loading') return;
    if (this.state === 'playing') {
      this.pause();
      return;
    }
    const context = this.ensureContext();
    const resumePromise = context.resume().catch(() => {});
    this.setState('loading');
    try {
      const buffer = await this.loadBuffer(fetchBytes);
      await resumePromise;
      this.loadKey = this.audioKey;
      if (this.offset >= buffer.duration - 0.02) this.offset = 0;
      this.startSource(buffer, this.offset);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not play this audio.';
      this.setState('error');
      this.events.onError(message);
    }
  }

  private startSource(buffer: AudioBuffer, offset: number): void {
    const context = this.ensureContext();
    this.stopSource();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    this.source = source;
    source.onended = () => {
      if (this.source !== source) return;
      this.source = null;
      this.offset = 0;
      cancelAnimationFrame(this.frame);
      this.setState('ended');
      this.events.onTime(0, buffer.duration);
    };
    source.start(0, offset);
    this.offset = offset;
    this.startedAt = context.currentTime - offset;
    this.setState('playing');
    this.tick();
  }

  private tick = (): void => {
    if (this.state !== 'playing' || !this.context || !this.buffer) return;
    const time = Math.min(this.buffer.duration, Math.max(0, this.context.currentTime - this.startedAt));
    this.events.onTime(time, this.buffer.duration);
    if (time < this.buffer.duration) this.frame = requestAnimationFrame(this.tick);
  };

  private stopSource(): void {
    if (this.source) {
      this.source.onended = null;
      try {
        this.source.stop();
      } catch {
        // already stopped
      }
      this.source.disconnect();
      this.source = null;
    }
    cancelAnimationFrame(this.frame);
  }

  pause(): void {
    if (this.state !== 'playing') return;
    this.offset = this.currentTime();
    this.stopSource();
    this.setState('paused');
  }

  seek(seconds: number): void {
    const duration = this.duration;
    const target = Math.max(0, Math.min(duration || seconds, seconds));
    if (this.state === 'playing' && this.buffer) {
      this.startSource(this.buffer, Math.min(target, this.buffer.duration));
      return;
    }
    this.offset = target;
    if (this.state !== 'loading') this.setState(this.buffer ? 'paused' : 'idle');
    this.events.onTime(target, this.duration);
  }

  currentTime(): number {
    if (this.state === 'playing' && this.context && this.buffer) {
      return Math.min(this.buffer.duration, Math.max(0, this.context.currentTime - this.startedAt));
    }
    return this.offset;
  }

  destroy(): void {
    this.stopSource();
    this.source = null;
    this.loadPromise = null;
    this.buffer = null;
    this.context?.close().catch(() => {});
    this.context = null;
    this.loadKey = null;
  }
}
