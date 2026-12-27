# Guitar mode: plan and handoff (27 Dec 2026)

## Where things stand
Branch `guitar-mode`. **Not merged into `main`**: the owner (Harsh) tries it on the preview first and says when to merge.
Preview: https://guitar-mode.orpheus-live.pages.dev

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
- Editing: tap a beat, pick type then root; 3, 4 or 6 beats per bar; "Name a part here"; "4 bars".
- Capo (`src/capo.ts`): the sheet stores the capo its shapes are written for (`^2`). The Capo control
  moves the shapes so the sound stays the same; the choice is per phone, per song.
- Owner wants the guitarist's view simple: capo and grid only by default; Diagrams and Strumming are
  per-phone switches; one set of chord buttons at a time; editor extras sit under "More options".
- Owner wants neutral colours in the chord views (no per-chord colours).
- Model (`src/chordModel.ts`): `^capo`, `{strum}`, `#Part`, `|D . . .|Bm . G .`. Chords saved by the
  earlier words editor are converted on read (`src/chordLegacy.ts`); only the first strumming pattern
  is kept. Not synced to playback: no tempo or first-beat time yet.
- Finger shapes (`src/chordShapes.ts`): hand-written tables, tested so every note belongs to the chord.
  A slash chord shows the shape without the bass note.
- Storage: `PUT /api/chords` (`functions/api/chords.ts`), KV key `chords.json`, returned by `/api/set` as
  `chords: { songId: { text, tonic } }`. Kept in the offline copy. The dashboard save does not touch it.
- Transposing: chords follow Lower / Higher and a later change of the set key.

## Checks done
Type check, build, all tests; headless Chromium at 320 and 360 px with a mocked server.
Not tried on a real phone or against the live Cloudflare storage.

## Not built yet (agreed for later)
Automatic detection and current-chord display (song page and Perform). Ideas discussed, none tested:
- Chords: BTC model in ONNX, e.g. https://huggingface.co/ichinaski/chordwave-models (card says MIT).
- Beats and bar starts: Beat This, https://huggingface.co/musetric/beat-this-onnx (MIT, about 190 MB).
- Run once per song on the organiser's device, save the result online so phones only read it.
- Fill the existing grid from detection, correctable by tapping; do not overwrite hand-entered chords.
- Try the models on real MP3s and show the owner the accuracy before adding any UI.
- Existing in-browser AI to copy from: `src/aiModel.ts`, `src/aiWorker.ts` (onnxruntime-web).

## Owner's preferences
Compact, uncramped, intuitive UI; human-made icons (Lucide); free hosting only; on long tasks commit and
push in small batches; several agents work on this repo, so pull before editing.
