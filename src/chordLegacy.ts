// Reads chords saved by the earlier words editor ("[D]First [A:0.5]word", ":n" = bars, or chords
// typed on the line above the words) and lays them into 4-beat bars.
import { isChordLine, isChordName } from './guitar';
import { withListed, type Sheet } from './chordModel';

const MARK = /\[([^\]\s:]+)(?::(\d+(?:\.\d+)?))?\]|\{([DU.]{8})\}/g;

export function fromWords(text: string): Sheet {
  const sheet: Sheet = { capo: 0, strum: '', bars: [] };
  let listed: string[] = [];
  let label = '';
  let used = 4; // beats filled in the last bar
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) used = 4;
    else if (line.startsWith('@')) listed = line.slice(1).split(/\s+/).filter(isChordName);
    else if (line.startsWith('#')) {
      label = line.slice(1).trim();
      used = 4;
    } else {
      // A line of only chords, as typed above the words, counts one bar per chord.
      const chords: [string, number][] = isChordLine(line)
        ? line.split(/[\s|,\-–]+/).filter(isChordName).map((name) => [name, 1])
        : [...line.matchAll(MARK)].flatMap((m): [string, number][] => {
            if (m[3]) sheet.strum ||= m[3];
            return m[1] && isChordName(m[1]) ? [[m[1], Number(m[2]) || 1]] : [];
          });
      for (const [name, length] of chords) {
        let left = Math.round(length * 4);
        let first = true;
        while (left > 0) {
          if (used === 4) {
            sheet.bars.push({ label, beats: ['', '', '', ''] });
            label = '';
            used = 0;
          }
          if (first) sheet.bars[sheet.bars.length - 1].beats[used] = name;
          first = false;
          const size = Math.min(4 - used, left);
          used += size;
          left -= size;
        }
      }
    }
  }
  return withListed(sheet, listed);
}
