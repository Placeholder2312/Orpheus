import SignalsmithStretch, { type StretchNode } from 'signalsmith-stretch';
import { computePeaks } from './waveform';
import { AppError, errorCode, errorMessage } from './errors';
import { MAX_SHIFT, MIN_SHIFT } from './music';
import { PART_LABEL, PART_ORDER, type PartKind } from './parts';
import { WakeLockHolder } from './wakeLock';

export type PlayerState = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';

export interface PlayerEvents {
  onState: (state: PlayerState) => void;
  onTime: (time: number, duration: number) => void;
  onError: (message: string) => void;
  onNotice?: (message: string) => void;
  onWaveform?: (peaks: Float32Array) => void;
  /** Once every part has loaded: the best recording for finding the beat, and those to hear chords in. */
  onAudio?: (beat: AudioBuffer, harmony: AudioBuffer[]) => void;
}

/** The files a song can play. The first one present (vocals, then guitar, then track) must load; the rest are optional. */
export type PlayerLoad = Partial<Record<PartKind, (() => Promise<ArrayBuffer | AudioBuffer>) | null>>;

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
 * Plays a track plus optional vocals and guitar from one shared AudioContext clock.
 *
 * Every file is decoded into an AudioBuffer and started at the same `when` time,
 * each through its own GainNode. That is what keeps them sample-aligned across
 * play/pause/seek and lets the volume sliders change independently without
 * touching the transport. For key shift we run one Signalsmith Stretch node per
 * file (the node is itself a source, so a single bus is not possible) and give
 * all nodes the same output time and semitone count. Extra worklet nodes cost
 * more CPU than one, but only while a shift is active, and this keeps memory
 * flat compared with pre-mixing buffers on every volume change.
 */
export class TrackPlayer {
  private context: AudioContext | null = null;
  private buffers: Partial<Record<PartKind, AudioBuffer>> = {};
  private gains: Partial<Record<PartKind, GainNode>> = {};
  private levels: Record<PartKind, number> = { vocals: 1, guitar: 1, track: 1 };
  private noticeShown = new Set<PartKind>();
  private plainSources: AudioBufferSourceNode[] = [];
  private stretchNodes: StretchNode[] = [];
  private offset = 0;
  /** Set just before playing to hold the start back: asked once, at the moment of scheduling, for the seconds to wait. */
  startIn: (() => number) | null = null;
  private startedAt = 0;
  private frame = 0;
  private state: PlayerState = 'idle';
  private shift = 0;
  private runId = 0;
  private destroyed = false;
  private shiftTimer = 0;

  private hiddenAtTime = 0;
  private readonly onVisible = (): void => {
    if (document.visibilityState === 'hidden') this.hiddenAtTime = this.state === 'playing' ? this.currentTime() : -1;
    // If the screen was off across a key change, play again from here so the key is surely right.
    else if (this.state === 'playing' && this.hiddenAtTime >= 0) {
      const now = this.currentTime();
      if (this.plan.some((step) => step.at > this.hiddenAtTime && step.at <= now)) this.restartSoon();
    }
    if (document.visibilityState === 'visible' && this.state === 'playing' && this.context && this.context.state !== 'running') {
      void this.context.resume().catch(() => {});
    }
  };

  /** Automatic key change per section: from `at` seconds, add `shift` semitones. */
  private plan: { at: number; shift: number }[] = [];

  constructor(
    private readonly events: PlayerEvents,
    private readonly sampleRate?: number,
  ) {
    document.addEventListener('visibilitychange', this.onVisible);
  }

  setPlan(plan: { at: number; shift: number }[]): void {
    this.plan = plan;
    if (this.state === 'playing') this.restartSoon();
  }

  /** Each restart copies every file into new stretch nodes, so rapid taps are merged into one. */
  private restartSoon(): void {
    window.clearTimeout(this.shiftTimer);
    this.shiftTimer = window.setTimeout(() => {
      if (this.destroyed || !this.loaded().length) return;
      if (this.state === 'playing' || this.state === 'loading') void this.begin(this.currentTime());
    }, 300);
  }

  private planAt(time: number): number {
    let value = 0;
    for (const step of this.plan) if (step.at <= time) value = step.shift;
    return value;
  }

  private needsStretch(): boolean {
    return this.shift !== 0 || this.plan.some((step) => step.shift !== 0);
  }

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

  hasPart(kind: PartKind): boolean {
    return this.buffers[kind] !== undefined;
  }

  /** The loaded buffers in display order. */
  private loaded(): { kind: PartKind; buffer: AudioBuffer }[] {
    const list: { kind: PartKind; buffer: AudioBuffer }[] = [];
    for (const kind of PART_ORDER) {
      const buffer = this.buffers[kind];
      if (buffer) list.push({ kind, buffer });
    }
    return list;
  }

  /** All files play until the shortest one ends, so none drifts past the others. */
  private bufferDuration(): number {
    const list = this.loaded();
    if (!list.length) return 0;
    return Math.min(...list.map(({ buffer }) => buffer.duration));
  }

  private setState(state: PlayerState): void {
    this.state = state;
    this.wake.set(state === 'playing' || state === 'loading');
    this.events.onState(state);
  }

  private ensureContext(): AudioContext {
    if (!this.context) {
      let context: AudioContext;
      try {
        context = new AudioContext({ latencyHint: 'playback', ...(this.sampleRate ? { sampleRate: this.sampleRate } : {}) });
      } catch {
        context = new AudioContext();
      }
      for (const kind of PART_ORDER) {
        const gain = context.createGain();
        gain.gain.value = this.levels[kind];
        gain.connect(context.destination);
        this.gains[kind] = gain;
      }
      // A phone call, another app or a locked screen can suspend audio; resume it when we should be playing.
      context.onstatechange = () => {
        if (this.state === 'playing' && context.state !== 'running') void context.resume().catch(() => {});
      };
      // A phone can switch its audio output when the volume changes; rebuild playback from here so it stays clean and at speed.
      navigator.mediaDevices?.addEventListener?.('devicechange', this.onDeviceChange);
      this.context = context;
    }
    return this.context;
  }

  private readonly onDeviceChange = (): void => {
    if (this.state === 'playing') this.restartSoon();
  };

  /** Closes the audio output so the next play opens a new one. Decoded buffers stay usable. */
  private dropContext(): void {
    if (!this.context) return;
    this.context.onstatechange = null;
    navigator.mediaDevices?.removeEventListener?.('devicechange', this.onDeviceChange);
    void this.context.close().catch(() => {});
    this.context = null;
    this.gains = {};
  }

  /** True once the context is running and its clock moves; a stuck output plays silence. */
  private async isLive(context: AudioContext): Promise<boolean> {
    const wait = (ms: number): Promise<void> => new Promise((done) => window.setTimeout(done, ms));
    // resume() can stay pending forever on a stuck output, so never wait on it alone.
    await Promise.race([context.resume().catch(() => {}), wait(800)]);
    const start = context.currentTime;
    for (let tries = 0; tries < 10 && context.state === 'running'; tries++) {
      if (context.currentTime > start) return true;
      await wait(50);
    }
    return false;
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

  /** Sets one part's volume (0 to 1) without touching playback. */
  setVolume(kind: PartKind, level: number): void {
    this.levels[kind] = clamp01(level);
    this.applyLevel(this.gains[kind] ?? null, this.levels[kind]);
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
    if (!this.loaded().length) return false;
    const context = this.ensureContext();
    const nodes: { node: StretchNode; buffer: AudioBuffer }[] = [];
    try {
      for (const { kind, buffer } of this.loaded()) {
        const gain = this.gains[kind];
        if (!gain) continue;
        const node = await this.createStretch(buffer, gain, run);
        nodes.push({ node, buffer });
      }
      if (run !== this.runId || this.destroyed) {
        nodes.forEach(({ node }) => disposeStretch(node));
        return false;
      }
      const when = context.currentTime + Math.max(0.12, this.takeWait());
      await Promise.all(
        nodes.map(({ node, buffer }) =>
          node.schedule({
            active: true,
            output: when,
            outputTime: when,
            input: Math.min(this.offset, buffer.duration),
            rate: 1,
            semitones: this.shift + this.planAt(this.offset),
          } as Parameters<StretchNode['schedule']>[0]),
        ),
      );
      // The stretcher only honours a later key change if it is scheduled after playback has begun,
      // so each change is sent shortly before it is due instead of all at once.
      for (const step of this.plan) {
        if (step.at <= this.offset) continue;
        const delay = Math.max(400, (step.at - this.offset - 2) * 1000);
        this.planTimers.push(
          window.setTimeout(() => {
            if (run !== this.runId || this.destroyed) return;
            const at = Math.max(when + (step.at - this.offset), context.currentTime + 0.05);
            for (const { node } of nodes) void node.schedule({ output: at, semitones: this.shift + step.shift } as Parameters<StretchNode['schedule']>[0]).catch(() => undefined);
          }, delay),
        );
      }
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
  private takeWait(): number {
    const wait = this.startIn?.() ?? 0;
    this.startIn = null;
    return wait;
  }

  /** True while a held-back start has not sounded yet. */
  get isWaiting(): boolean {
    return this.state === 'playing' && !!this.context && this.context.currentTime < this.startedAt + this.offset;
  }

  private startPlain(): void {
    const context = this.ensureContext();
    const duration = this.bufferDuration();
    const remaining = duration - this.offset;
    if (!(remaining > 0)) return;
    const when = context.currentTime + Math.max(0.05, this.takeWait());
    const sources: AudioBufferSourceNode[] = [];
    const add = (buffer: AudioBuffer, gain: GainNode | null): void => {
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
    for (const { kind, buffer } of this.loaded()) add(buffer, this.gains[kind] ?? null);
    this.plainSources = sources;
    this.startedAt = when - this.offset;
  }

  private async begin(offset: number): Promise<void> {
    if (this.destroyed) return;
    const run = ++this.runId;
    this.stopNodes();
    const duration = this.bufferDuration();
    this.offset = Math.max(0, Math.min(offset, duration));
    if (!this.loaded().length) return;
    // Report the new position while the nodes are still starting, not the one just left.
    if (this.context) this.startedAt = this.context.currentTime - this.offset;

    if (this.needsStretch()) {
      const stretched = await this.startStretch(run);
      if (run !== this.runId || this.destroyed) return;
      if (stretched) {
        this.setState('playing');
        this.tick();
        this.armEnd(run);
        return;
      }
      this.stopNodes();
      this.events.onNotice?.('Key change is unavailable right now — playing the recording as it is.');
    }
    if (run !== this.runId || this.destroyed) return;
    this.startPlain();
    this.setState('playing');
    this.tick();
    this.armEnd(run);
  }

  private endTimer = 0;
  private planTimers: number[] = [];

  /** Backup for the end of a song: animation frames stop when the screen is off, and a show must not stall there. */
  private armEnd(run: number): void {
    window.clearTimeout(this.endTimer);
    if (this.destroyed || !this.context) return;
    const left = this.bufferDuration() - this.currentTime();
    this.endTimer = window.setTimeout(() => {
      if (this.destroyed || run !== this.runId || this.state !== 'playing') return;
      if (this.bufferDuration() - this.currentTime() <= 0.1) this.finish();
      else this.armEnd(run);
    }, Math.max(200, left * 1000 + 250));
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
    window.clearTimeout(this.endTimer);
    this.planTimers.forEach((id) => window.clearTimeout(id));
    this.planTimers = [];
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
    const run = this.runId;
    this.events.onTime(time, duration);
    // A seek made from inside onTime starts its own loop; do not run a second one.
    if (run !== this.runId) return;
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
    if (this.loaded().length && (this.state === 'playing' || this.state === 'loading')) this.restartSoon();
  }

  /** Must be called from a tap so the AudioContext can start. */
  private preparing: Promise<void> | null = null;

  /** Loads and decodes every part without playing, so a start is instant. */
  private async prepare(load: PlayerLoad): Promise<void> {
    const context = this.ensureContext();
    void context.resume().catch(() => {});
    const run = (async () => {
      const kinds = PART_ORDER.filter((kind) => load[kind]);
      const [required, ...optional] = kinds;
      if (!required) throw new AppError('P-NOKEY', 'This song has no audio yet.');
      if (!this.buffers[required]) {
        const data = await load[required]!();
        if (this.destroyed) return;
        this.buffers[required] = data instanceof ArrayBuffer ? await context.decodeAudioData(data) : data;
        if (this.destroyed) return;
      }
      try {
        this.events.onWaveform?.(computePeaks(this.buffers[required]!));
      } catch {
        // the picture is optional
      }
      // Optional parts load together; one that fails is skipped with a notice and never blocks playback.
      const failed: PartKind[] = [];
      const failCodes: string[] = [];
      await Promise.all(
        optional.map(async (kind) => {
          const loader = load[kind];
          if (this.buffers[kind] || !loader) return;
          try {
            const data = await loader();
            if (this.destroyed) return;
            const buffer = data instanceof ArrayBuffer ? await context.decodeAudioData(data) : data;
            if (this.destroyed) return;
            this.buffers[kind] = buffer;
          } catch (caught) {
            failed.push(kind);
            failCodes.push(errorCode(caught));
          }
        }),
      );
      if (this.destroyed) return;
      const beat = this.buffers.track ?? this.buffers.guitar ?? this.buffers.vocals;
      const played = [this.buffers.track, this.buffers.guitar].filter((b) => b !== undefined);
      if (beat) this.events.onAudio?.(beat, played.length ? played : [beat]);
      const fresh = PART_ORDER.filter((kind) => failed.includes(kind) && !this.noticeShown.has(kind));
      if (fresh.length) {
        fresh.forEach((kind) => this.noticeShown.add(kind));
        const names = fresh.map((kind) => PART_LABEL[kind]).join(' and ');
        this.events.onNotice?.(`${names} could not be loaded — playing without ${fresh.length > 1 ? 'them' : 'it'}. [${failCodes[0] ?? 'E-GEN'}]`);
      }
    })();
    this.preparing = run;
    try {
      await run;
    } finally {
      this.preparing = null;
    }
  }

  /** Gets a song ready in the background. Never plays and never throws. */
  async preload(load: PlayerLoad): Promise<void> {
    if (this.destroyed || this.state === 'loading' || this.state === 'playing') return;
    try {
      await (this.preparing ?? this.prepare(load));
    } catch {
      // playing it later will try again and report the problem
    }
  }

  async toggle(load: PlayerLoad): Promise<void> {
    if (this.destroyed || this.state === 'loading') return;
    if (this.state === 'playing') {
      this.pause();
      return;
    }
    // An old output can go silent (after a call, headphones or sleep), so resume from pause on a new one.
    if (this.state === 'paused' && !this.preparing) this.dropContext();
    void this.ensureContext().resume().catch(() => {});
    this.setState('loading');
    try {
      await (this.preparing ?? this.prepare(load));
      if (this.destroyed) return;
      if (!(await this.isLive(this.ensureContext()))) {
        // Retry once on another new output, which is what a page refresh would do.
        this.dropContext();
        if (this.destroyed) return;
        if (!(await this.isLive(this.ensureContext()))) {
          this.dropContext();
          throw new AppError('P-DEVICE', 'The phone did not start its audio. Tap play again.');
        }
      }
      if (this.destroyed) return;
      const duration = this.bufferDuration();
      const startAt = this.offset >= duration - 0.02 ? 0 : this.offset;
      await this.begin(startAt);
    } catch (error) {
      if (this.destroyed) return;
      const message = errorMessage(error, 'Could not play this audio.');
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
    if (this.state === 'playing' || (this.state === 'loading' && this.loaded().length > 0)) {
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
      // while a start is held back the position stays where it will begin
      return Math.min(this.bufferDuration(), Math.max(this.isWaiting ? this.offset : 0, this.context.currentTime - this.startedAt));
    }
    return this.offset;
  }

  destroy(): void {
    this.destroyed = true;
    window.clearTimeout(this.shiftTimer);
    document.removeEventListener('visibilitychange', this.onVisible);
    this.wake.dispose();
    this.runId++;
    this.stopNodes();
    this.context?.close().catch(() => {});
    this.context = null;
    this.gains = {};
    this.buffers = {};
  }
}
