/**
 * Every failure the user can see carries a short code in square brackets, like "[D-404]",
 * so a screenshot is enough to tell what went wrong.
 *
 * Prefixes: S set load, A admin save, U upload, D offline download, P playback/audio load,
 * M microphone, K key analysis, W add-song audio (W-MODEL AI model download or start,
 * W-MEM out of memory, W-AI AI separation failed, W-WORKER audio worker stopped). Browser errors keep their own name, e.g. "[EncodingError]".
 */
export class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The code for an error: ours, the browser's error name, or E-GEN. */
export function errorCode(error: unknown): string {
  if (error instanceof AppError) return error.code;
  if (error instanceof Error && error.name && error.name !== 'Error') return error.name;
  return 'E-GEN';
}

/** Message text with its code appended. Plain strings are assumed to be coded already. */
export function errorMessage(error: unknown, fallback = 'Something went wrong.'): string {
  if (typeof error === 'string' && error) return error;
  const text = error instanceof Error && error.message ? error.message : fallback;
  return `${text} [${errorCode(error)}]`;
}
