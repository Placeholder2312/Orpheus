# Guitar mode: plan and handoff (27 Dec 2026)

## Where things stand
Merged into `main` (live at https://orpheus-live.pages.dev).

## What was asked
- A discreet switch on the home screen. It must not be in the singers' way.
- Guitar mode shows all songs' chords somewhere easy to refer to.
- Chords are added on the singers' pages, not the dashboard.
- Later: automatic chord detection, showing the current chord while a song plays, also in Perform mode.

## What is built
- Switch: guitar icon beside view/Admin on Home. Off by default, per phone (`localStorage` `orpheus.guitar`).
- `/chords` chord sheet (`src/chordsView.ts`): set order, breaks, extra songs, jump chips, screen kept awake.
- One view (`src/chordBlock.ts`), owner's choice of "best of both": main strumming, finger diagrams
  (from the placed chords), then a Moises-style grid: a box per bar split into beats, named parts, chord on
  beat 1 and on each beat where it changes. No Words view, view switch or length picker.
- Editing: tap a beat, pick type then root; 3, 4 or 6 beats per bar; "Name part"; "4 bars".
- Capo (`src/capo.ts`): the sheet stores the capo its shapes are written for (`^2`). The Capo control
  moves the shapes so the sound stays the same; the choice is per phone, per song.
- Owner wants the guitarist's view simple: capo and grid only by default; Diagrams and Strumming are
  per-phone switches; one set of chord buttons at a time; editor extras sit under "More options".
- Owner wants neutral colours in the chord views (no per-chord colours).
- Model (`src/chordModel.ts`): `^capo`, `{strum}`, `#Part`, `|D . . .|Bm . G .`. Chords saved by the
  earlier words editor are converted on read (`src/chordLegacy.ts`); only the first strumming pattern
  is kept.
- Finger shapes (`src/chordShapes.ts`): hand-written tables, tested so every note belongs to the chord.
  A slash chord shows the shape without the bass note.
- Storage: `PUT /api/chords` (`functions/api/chords.ts`), KV key `chords.json`, returned by `/api/set` as
  `chords: { songId: { text, tonic } }`. Kept in the offline copy. The dashboard save does not touch it.
- Transposing: chords follow Lower / Higher and a later change of the set key.

## Checks done
Type check, build, all tests; headless Chromium at 320 and 360 px with a mocked server.
Not tried on a real phone or against the live Cloudflare storage.

## Following the song (added 28 Dec 2026)
- Beat and bars: `src/beats.ts`, `src/beatModel.ts` (Beat This small, `public/models/beat-small.onnx`).
- Chords: BTC model (`public/models/btc-majmin.onnx`, MIT), `src/chordListen.ts`, run in `src/chordWorker.ts`.
  Major and minor only. Runs only when asked (Auto fill, or Timing > Detect again), once per song; kept in `localStorage` (`orpheus.heard`, `orpheus.grids`).
- Where the beat model finds no bars (seen on a lone guitar), `src/chordBeats.ts` finds beats from note
  onsets and puts bar lines where the chords change.
- Heard chords show until chords are saved; they are never saved by themselves. "Auto fill"
  beside Edit chords opens the editor filled with them; nothing changes until Save.
- Strip (`src/chordStrip.ts`): one box per beat, just above Play/Pause on the song page and in Perform (there only what is
  already worked out, so nothing heavy runs mid-show). Songs played as a medley have no strip yet.
- Tested in headless Chromium with a 20 s clip of the owner's (guitar and vocals stems: Em C D C B Em C,
  matched) and five synthetic songs for the chord model. Not tried on a real phone.

- Chord shapes: tapping a diagram offers other positions (`voicings` in `src/chordShapes.ts`, worked out from the
  chord's notes); the pick is kept per song on the phone (`orpheus.shapes`, `src/shapePicks.ts`).

## Owner's preferences
Compact, uncramped, intuitive UI; human-made icons (Lucide); free hosting only; on long tasks commit and
push in small batches; several agents work on this repo, so pull before editing.

## Full chord grid
On the song page the bar grid starts closed under "Full chords". While open, the page scrolls to keep the bar being played mid-screen (paused for 4 s after the reader scrolls). The chord sheet page shows the grid always.

## Chord card buttons
"Bar 1 starts here", "Detect again" and the BPM are in the "Timing" menu (chordFollow.ts). The line above the chords shows only work in progress (with Stop) or a failure (with Try again). Heard but unsaved chords show "Check and save" and no Auto fill.

## Metronome
Song page, the "Tempo" row under the volume rows (src/metronome.ts). While the song plays and its beat is known, clicks land on the song's beats; otherwise they run at the BPM shown (typed or −/+, kept per song on the phone, default the song's tempo, else 80).

## Performance mode (src/performView.ts)
Volume rows on the live screen: Vocals is one level for the whole show (`vocals` in orpheus.perform.v1, default 0); Guitar/Track are each song's own mix. From 1000px wide (laptop): set list on the left (click to jump), seek bar under the key, and in guitar mode the chords panel on the right (playing bar marked and kept in view) and the metronome. No chord detection or editing here; that stays on the song page.

## Count-in
Off by default. Song page: "Count in" button above the volumes. Performance: "Count in before each song" in Settings. One bar of clicks (the song's detected tempo, else the metronome's, else 80), then the song starts. Every start and resume is counted; a resume carries on from where it was, and at the beginning or end it starts from the in point (the trim start). Songs joined by a transition run straight on. One setting for both (orpheus.countin, per device). Code: src/countIn.ts.

With the metronome on and the song's beat known, Play holds the song (up to one bar) so its bar 1 lands on the high click. During a count-in the metronome is silent.

## Song page player (both modes)
Top to bottom: Play; waveform (short even bars until the song loads), marker pins, seek bar, times; Start here / Add marker / End here; one row of Count in, Metronome and the BPM stepper (`.practice`, mounted with `mountMetronome(..., { name: 'Metronome' })`); the volume rows. The status line is only visible on errors.

## Performance breaks
A break (a song marked "break after" in Admin) waits for Start by default. The start screen gives each one a length (− / +, per device, `Settings.breaks`); a timed break counts down with Hold, plays the starting note in its last seconds and starts the next song. Space still starts the next song at once.
Performance mode: the "Vocals" label beside the fader is a button (`.voice-mute`) that mutes the vocals and, clicked again, restores the level (100 if none was set).

## Admin "Process songs"
Admin, Songs tab. Finds beats for every song (set, later, community) with no shared beat, using only the big Beat This! model (`src/processBeats.ts`), and saves them with `PUT /api/analysis {items}`, which merges so heard chords survive. Devices pick them up if they have no beat of their own (`seedAnalysis`), on the song page and in performance mode. Chords are not processed.

