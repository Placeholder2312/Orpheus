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
- Chord grid (`src/chordBlock.ts`), Moises style, the owner's choice over words, chips and diagrams:
  a box per bar split into beats, chord on beat 1 and on each beat where it changes.
  Two bars per row; a bar whose names would not fit (and every 6-beat bar) takes a full row.
- Editing: tap a beat, pick type then root; 3, 4 or 6 beats per bar; "4 bars" adds more.
- Model (`src/chordModel.ts`): `|D . . .|Bm . G .` (`.` = no change). Older formats read as empty.
- Not synced to playback: there is no tempo or first-beat time yet, so no current-beat highlight.
- Storage: `PUT /api/chords` (`functions/api/chords.ts`), KV key `chords.json`, returned by `/api/set` as
  `chords: { songId: { text, tonic } }`. Kept in the offline copy. The dashboard save does not touch it.
- Transposing: chords follow Lower / Higher and a later change of the set key.

## Checks done
Type check, build, 140 tests; headless Chromium at 320 and 360 px with a mocked server.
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
