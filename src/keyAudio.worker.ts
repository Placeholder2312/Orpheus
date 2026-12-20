import { analyzeKeySamples, type KeyAnalysisResult } from './keyAudio';

interface AnalyzeWorkerRequest {
  samples: Float32Array;
  sampleRate: number;
  a4?: number;
}

// Keep the message handler typed without pulling the WebWorker lib into the app tsconfig.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<AnalyzeWorkerRequest>) => void) | null;
  postMessage: (message: KeyAnalysisResult) => void;
};

scope.onmessage = (event) => {
  const { samples, sampleRate, a4 } = event.data;
  scope.postMessage(analyzeKeySamples(samples, sampleRate, { a4 }));
};
