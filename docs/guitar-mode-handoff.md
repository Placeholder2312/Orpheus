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
- Graphical chords (`src/chordBlock.ts`, owner asked for this instead of typed text): finger diagrams, then
  **Words** (coloured chips on words) or **Bars** (4-bar rows), one switch for all songs
  (`orpheus.chordview`).
- Editing is tap a word, pick root / type / length (½, 1, 2, 4 bars). Lengths drive the bar view.
- Model (`src/chordModel.ts`): text per song, `[D]First [A:0.5]word`, `:n` = bars. Older chords-above-lines
  text is read too. The words are a copy taken from the lyrics at first edit; later lyric edits do not
  update them.
- Finger shapes (`src/chordShapes.ts`): hand-written tables, tested so every note belongs to the chord.
  A slash chord shows the shape without the bass note.
- Storage: `PUT /api/chords` (`functions/api/chords.ts`), KV key `chords.json`, returned by `/api/set` as
  `chords: { songId: { text, tonic } }`. Kept in the offline copy. The dashboard save does not touch it.
- Transposing: chords follow Lower / Higher and a later change of the set key.

## Checks done
Type check, build, 142 tests; headless Chromium at 320 and 360 px with a mocked server.
Not tried on a real phone or against the live Cloudflare storage.

## Not built yet (agreed for later)
Automatic detection and current-chord display (song page and Perform). Ideas discussed, none tested:
- Chords: BTC model in ONNX, e.g. https://huggingface.co/ichinaski/chordwave-models (card says MIT).
- Beats and bar starts: Beat This, https://huggingface.co/musetric/beat-this-onnx (MIT, about 190 MB).
- Run once per song on the organiser's device, save the result online so phones only read it.
- Per-bar grid, tap a bar to correct it. Store it apart from the typed chords so nothing is overwritten.
- Try the models on real MP3s and show the owner the accuracy before adding any UI.
- Existing in-browser AI to copy from: `src/aiModel.ts`, `src/aiWorker.ts` (onnxruntime-web).

## Owner's preferences
Compact, uncramped, intuitive UI; human-made icons (Lucide); free hosting only; on long tasks commit and
push in small batches; several agents work on this repo, so pull before editing.
