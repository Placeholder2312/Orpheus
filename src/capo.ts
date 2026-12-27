// The capo used on this phone for each song, when it differs from the one the chords were written for.
import { icon, icons } from './ui';

const key = (songId: string): string => `orpheus.capo.${songId}`;
const MAX = 11;

export function phoneCapo(songId: string, written: number): number {
  try {
    const stored = localStorage.getItem(key(songId));
    return stored === null ? written : Math.min(MAX, Math.max(0, Number(stored) || 0));
  } catch {
    return written;
  }
}

/** `null` goes back to the written capo. */
export function setPhoneCapo(songId: string, capo: number | null): void {
  try {
    if (capo === null) localStorage.removeItem(key(songId));
    else localStorage.setItem(key(songId), String(capo));
  } catch {
    // storage unavailable: the choice just will not be remembered
  }
}

export const clampCapo = (capo: number): number => Math.min(MAX, Math.max(0, capo));

export function capoHtml(capo: number): string {
  return `<div class="capo" role="group" aria-label="Capo"><span class="label">Capo</span>
    <button type="button" class="btn" data-capo="-1" aria-label="Capo down"${capo <= 0 ? ' disabled' : ''}>${icon(icons.minus, 18)}</button>
    <output>${capo || 'None'}</output>
    <button type="button" class="btn" data-capo="1" aria-label="Capo up"${capo >= MAX ? ' disabled' : ''}>${icon(icons.plus, 18)}</button></div>`;
}
