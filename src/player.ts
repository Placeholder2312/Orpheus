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

/** The two files a song can play: the backing track and an optional guide vocal. */
export interface PlayerLoad {
  track: () => Promise<ArrayBuffer>;
  vocals?: (() => Promise<ArrayBuffer>) | null;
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

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
}

/**
 * Plays a track plus an optional vocal from one shared AudioContext clock.
 *
 * Both files are decoded into AudioBuffers and started at the same `when` time,
 * each through its own GainNode. That is what keeps them sample-aligned across
 * play/pause/seek and lets the two volume sliders change independently without
 * touching the transport. For key shift we run one Signalsmith Stretch node per
 * file (the node is itself a source, so a single bus is not possible) and give
 * both nodes the same output time and semitone count. Two worklet nodes cost
 * more CPU than one, but only while a shift is active, and this keeps memory
 * flat compared with pre-mixing buffers on every volume change.
 */
export class TrackPlayer {
  private context: AudioContext | null = null;
  private trackBuffer: AudioBuffer | null = null;
  private vocalsBuffer: AudioBuffer | null = null;
  private trackGain: GainNode | null = null;
  private vocalsGain: GainNode | null = null;
  private plainSources: AudioBufferSourceNode[] = [];
  private stretchNodes: StretchNode[] = [];
  private offset = 0;
  private startedAt = 0;
  private frame = 0;
  private state: PlayerState = 'idle';
  private shift = 0;
  private runId = 0;
  private destroyed = false;
  private trackLevel = 1;
  private vocalsLevel = 1;
  private vocalsNoticeShown = false;

  constructor(private readonly events: PlayerEvents) {}

  get duration(): number {
    return this.bufferDuration();
  }

  get isPlaying(): boolean {
    return this.state === 'playing';
  }

  get isBusy(): boolean {
    return this.state === 'loading';
  }

  private wake = new WakeLockHolder();

  get hasVocals(): boolean {
    return this.vocalsBuffer !== null;
  }

  /** Both files play until the shorter one ends, so neither drifts past the other. */
  private bufferDuration(): number {
    const buffers: AudioBuffer[] = [];
    if (this.trackBuffer) buffers.push(this.trackBuffer);
    if (this.vocalsBuffer) buffers.push(this.vocalsBuffer);
    if (!buffers.length) return 0;
    return Math.min(...buffers.map((buffer) => buffer.duration));
  }

  private setState(state: PlayerState): void {
    this.state = state;
    this.wake.set(state === 'playing' || state === 'loading');
    this.events.onState(state);
  }

  private ensureContext(): AudioContext {
    if (!this.context) {
      const context = new AudioContext();
      const trackGain = context.createGain();
      trackGain.gain.value = this.trackLevel;
      trackGain.connect(context.destination);
      const vocalsGain = context.createGain();
      vocalsGain.gain.value = this.vocalsLevel;
      vocalsGain.connect(context.destination);
      this.trackGain = trackGain;
      this.vocalsGain = vocalsGain;
      this.context = context;
    }
    return this.context;
  }

  private applyLevel(gain: GainNode | null, level: number): void {
    if (!gain || !this.context) return;
    const param = gain.gain as AudioParam & { cancelAndHoldAtTime?: (time: number) => void };
    const now = this.context.currentTime;
    try {
      if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(now);
      else param.setValueAtTime(param.value, now);
      param.setTargetAtTime(level, now, 0.02);
    } catch {
      param.value = level;
    }
  }

  setTrackVolume(level: number): void {
    this.trackLevel = clamp01(level);
    this.applyLevel(this.trackGain, this.trackLevel);
  }

  setVocalsVolume(level: number): void {
    this.vocalsLevel = clamp01(level);
    this.applyLevel(this.vocalsGain, this.vocalsLevel);
  }

  private async createStretch(
    buffer: AudioBuffer,
    gain: GainNode,
    run: number,
  ): Promise<StretchNode> {
    const context = this.ensureContext();
    let node: StretchNode | null = null;
    try {
      node = await SignalsmithStretch(context);
      const channels: Float32Array[] = [];
      for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        channels.push(buffer.getChannelData(channel));
      }
      await node.addBuffers(channels);
      if (run !== this.runId || this.destroyed) throw new Error('cancelled');
      node.connect(gain);
      return node;
    } catch (error) {
      disposeStretch(node);
      throw error;
    }
  }

  /** Starts both files through stretch nodes at one shared output time. */
  private async startStretch(run: number): Promise<boolean> {
    const track = this.trackBuffer;
    if (!track || !this.trackGain) return false;
    const context = this.ensureContext();
    const nodes: { node: StretchNode; buffer: AudioBuffer }[] = [];
    try {
      const trackNode = await this.createStretch(track, this.trackGain, run);
      nodes.push({ node: trackNode, buffer: track });
      if (this.vocalsBuffer && this.vocalsGain) {
        const vocalsNode = await this.createStretch(this.vocalsBuffer, this.vocalsGain, run);
        nodes.push({ node: vocalsNode, buffer: this.vocalsBuffer });
      }
      if (run !== this.runId || this.destroyed) {
        nodes.forEach(({ node }) => disposeStretch(node));
        return false;
      }
      const when = context.currentTime + 0.12;
      await Promise.all(
        nodes.map(({ node, buffer }) =>
          node.schedule({
            active: true,
            output: when,
            input: Math.min(this.offset, buffer.duration),
            rate: 1,
            semitones: this.shift,
          }),
        ),
      );
      if (run !== this.runId || this.destroyed) {
        nodes.forEach(({ node }) => disposeStretch(node));
        return false;
      }
      this.stretchNodes = nodes.map(({ node }) => node);
      this.startedAt = when - this.offset;
      return true;
    } catch {
      nodes.forEach(({ node }) => disposeStretch(node));
      return false;
    }
  }

  /** Starts both files as plain buffers at one shared output time. */
  private startPlain(): void {
    const context = this.ensureContext();
    const duration = this.bufferDuration();
    const remaining = duration - this.offset;
    if (!(remaining > 0)) return;
    const when = context.currentTime + 0.05;
    const sources: AudioBufferSourceNode[] = [];
    const add = (buffer: AudioBuffer | null, gain: GainNode | null): void => {
      if (!buffer || !gain) return;
      if (this.offset >= buffer.duration - 0.005) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.start(when, this.offset, remaining);
      if (Math.abs(buffer.duration - duration) < 1e-3) {
        source.onended = () => {
          if (this.state === 'playing') this.finish();
        };
      }
      sources.push(source);
    };
    add(this.trackBuffer, this.trackGain);
    add(this.vocalsBuffer, this.vocalsGain);
    this.plainSources = sources;
    this.startedAt = when - this.offset;
  }

  private async begin(offset: number): Promise<void> {
    if (this.destroyed) return;
    const run = ++this.runId;
    this.stopNodes();
    const duration = this.bufferDuration();
    this.offset = Math.max(0, Math.min(offset, duration));
    if (!this.trackBuffer) return;

    if (this.shift !== 0) {
      const stretched = await this.startStretch(run);
      if (run !== this.runId || this.destroyed) return;
      if (stretched) {
        this.setState('playing');
        this.tick();
        return;
      }
      this.stopNodes();
      this.events.onNotice?.('Key shift is unavailable right now — playing the original.');
    }
    if (run !== this.runId || this.destroyed) return;
    this.startPlain();
    this.setState('playing');
    this.tick();
  }

  private stopNodes(): void {
    for (const source of this.plainSources) {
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
    this.plainSources = [];
    for (const node of this.stretchNodes) disposeStretch(node);
    this.stretchNodes = [];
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
    if (this.state !== 'playing' || !this.context) return;
    const time = this.currentTime();
    const duration = this.bufferDuration();
    this.events.onTime(time, duration);
    if (time >= duration) {
      this.finish();
      return;
    }
    this.frame = requestAnimationFrame(this.tick);
  };

  setShift(semitones: number): void {
    const next = Math.max(MIN_SHIFT, Math.min(MAX_SHIFT, Math.round(semitones)));
    if (!Number.isFinite(next) || next === this.shift) return;
    this.shift = next;
    if (this.trackBuffer && (this.state === 'playing' || this.state === 'loading')) {
      const at = this.currentTime();
      void this.begin(at);
    }
  }

  /** Must be called from a tap so the AudioContext can start. */
  async toggle(load: PlayerLoad): Promise<void> {
    if (this.destroyed || this.state === 'loading') return;
    if (this.state === 'playing') {
      this.pause();
      return;
    }
    const context = this.ensureContext();
    const resumePromise = context.resume().catch(() => {});
    this.setState('loading');
    try {
      if (!this.trackBuffer) {
        const bytes = await load.track();
        await resumePromise;
        if (this.destroyed) return;
        this.trackBuffer = await context.decodeAudioData(bytes);
        if (this.destroyed) return;
      }
      if (!this.vocalsBuffer && load.vocals) {
        try {
          const bytes = await load.vocals();
          if (this.destroyed) return;
          this.vocalsBuffer = await context.decodeAudioData(bytes);
          if (this.destroyed) return;
        } catch {
          this.vocalsBuffer = null;
          if (!this.vocalsNoticeShown) {
            this.vocalsNoticeShown = true;
            this.events.onNotice?.('Vocals could not be loaded — playing the track only.');
          }
        }
      }
      const duration = this.bufferDuration();
      const startAt = this.offset >= duration - 0.02 ? 0 : this.offset;
      await this.begin(startAt);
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
    const duration = this.bufferDuration();
    if (!duration) {
      this.offset = Math.max(0, seconds);
      this.events.onTime(this.offset, 0);
      return;
    }
    const target = Math.max(0, Math.min(duration, seconds));
    this.offset = target;
    if (this.state === 'playing' || (this.state === 'loading' && this.trackBuffer)) {
      if (target >= duration - 0.01) {
        this.finish();
        return;
      }
      void this.begin(target);
      return;
    }
    if (this.state !== 'loading') {
      this.setState('paused');
      this.events.onTime(target, duration);
    }
  }

  currentTime(): number {
    if (this.state === 'playing' && this.context) {
      return Math.min(this.bufferDuration(), Math.max(0, this.context.currentTime - this.startedAt));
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
    this.trackGain = null;
    this.vocalsGain = null;
    this.trackBuffer = null;
    this.vocalsBuffer = null;
  }
}
