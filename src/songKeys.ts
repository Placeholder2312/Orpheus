/**
 * The editor asks for the key the MP3 is in first, then the key to perform in. Songs store the performance key as `tonic`
 * and the MP3's key as `audioTonic` only when it differs.
 */
export interface EditorKeys {
  mp3: number | null;
  /** null: perform in the MP3's key. */
  performance: number | null;
}

export function editorKeys(song: { tonic: number | null; audioTonic?: number | null }): EditorKeys {
  const differs = song.audioTonic !== null && song.audioTonic !== undefined;
  return { mp3: differs ? song.audioTonic! : song.tonic, performance: differs ? song.tonic : null };
}

export function songKeys({ mp3, performance }: EditorKeys): { tonic: number | null; audioTonic: number | null } {
  const tonic = performance ?? mp3;
  return { tonic, audioTonic: mp3 === null || mp3 === tonic ? null : mp3 };
}
