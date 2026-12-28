// The workers that analyse a song, so a button can stop them.
const running = new Map<Worker, () => void>();

export function track(worker: Worker, finish: () => void): void {
  running.set(worker, finish);
}
export function untrack(worker: Worker): void {
  running.delete(worker);
}
export function stopAnalysis(): void {
  for (const [worker, finish] of [...running]) {
    worker.terminate();
    finish();
  }
  running.clear();
}
