// Microphone pitch readings, using the same worklet as the Pitch page.
import pitchWorkletUrl from './pitch-worklet?worker&url';

export async function startPitchMic(onPitch: (midi: number) => void): Promise<() => void> {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') throw new Error('unsupported');
  const context = new AudioContext();
  let stream: MediaStream | null = null;
  const stop = (): void => {
    stream?.getTracks().forEach((track) => track.stop());
    void context.close().catch(() => {});
  };
  try {
    void context.resume().catch(() => {});
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    await context.audioWorklet.addModule(pitchWorkletUrl);
    const node = new AudioWorkletNode(context, 'pitch-processor');
    node.port.onmessage = (event: MessageEvent<{ midi: number }>) => onPitch(event.data.midi);
    const silent = context.createGain();
    silent.gain.value = 0;
    context.createMediaStreamSource(stream).connect(node);
    node.connect(silent);
    silent.connect(context.destination);
  } catch (caught) {
    stop();
    throw caught;
  }
  return () => {
    stop();
  };
}
