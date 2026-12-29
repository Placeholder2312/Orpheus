# Beat and bar model results (Phase 2)

Measured 2026-12-30 in Chromium using the app's own spectrogram, chunking and post-processing code. Local evaluation data and models live under `models-local/` (gitignored) and are not committed. The models are the MIT-licensed Beat This! ONNX exports from `ashudesai/songbird-models`, pinned at revision `813eff2f8a91c564783f6194b062ade2b46a3ed6`.

## Why the old models failed

The app shipped `final0.onnx` and `beat-small.onnx` exported as v1 ONNX graphs. On real music both exports collapsed to a few beats after the opening seconds:

| Model | Mean beat F | Mean downbeat F |
|---|---|---|
| `final0.onnx` (v1, old accurate model) | 0.316 | 0.265 |
| `final1.onnx` (v1) | 0.239 | 0.203 |
| `final2.onnx` (v1) | 0.306 | 0.260 |
| `beat-small.onnx` (v1, old bundled model) | 0.290 | 0.230 |
| `final0-v2.onnx` (v2, current accurate model) | 0.807 | 0.691 |
| `small0-v2.onnx` (v2, current small fallback) | 0.758 | 0.674 |

The v1 numbers are from the same eight tracks using Python onnxruntime with the upstream `mel_spectrogram.onnx` features and naive peak picking. The v2 exports take input `spectrogram` with shape `[1, time, 128]` and output `beat` and `downbeat`; the old exports used input `input_spectrogram`. The browser worker now reads the single input name from the session and throws if the outputs are not `beat` and `downbeat`, so a contract mismatch can no longer pass silently.

The accurate model is now fetched from a pinned URL:

`https://huggingface.co/ashudesai/songbird-models/resolve/813eff2f8a91c564783f6194b062ade2b46a3ed6/final0-v2.onnx`

Exact size: 83,106,058 bytes. SHA-256: `b2ec76f2b1e7499b5db0dee58a22bdca50c9164c0d2c179295d93b7926d5b18f`. The bundled `public/models/beat-small.onnx` was replaced with `small0-v2.onnx` (10,499,000 bytes, SHA-256 `1138c0f1ff13b392accc703819fc85044a2a3cfe5bfc5b68a42ef6287e546354`).

## Evaluation setup

- Eight 30-second GTZAN excerpts with GTZAN-Rhythm v2 JAMS beat and downbeat annotations. Beat This! excludes GTZAN from training, so these are held-out tracks.
- One-to-one matches within 70 ms, matching the standard beat-tracking tolerance.
- Tracks mix 3/4 and 4/4, tempo changes, quiet openings, and classical, country, jazz and hip hop. Track URLs, annotations and checksums are in `scripts/beat-eval-tracks.json` and `scripts/fetch-beat-eval.mjs`.
- Scripts: `node scripts/fetch-beat-eval.mjs`, `node scripts/check-beat-model.mjs`, `node scripts/evaluate-beats.mjs [--legacy]`, `node scripts/benchmark-beats.mjs [--worker]`.

## Accuracy in the app

Production post-processing (threshold 0, no smoothing, silence trim on, no plausibility rejection) returned all 8 maps:

| Model | Beat F | Beat precision | Beat recall | Downbeat F | Downbeat precision | Downbeat recall |
|---|---|---|---|---|---|---|
| `final0-v2.onnx` (accurate) | 0.814 | 0.867 | 0.813 | 0.695 | 0.658 | 0.747 |
| `small0-v2.onnx` (bundled fallback) | 0.764 | 0.836 | 0.752 | 0.679 | 0.654 | 0.721 |

Per track (tolerance 70 ms):

| Track | Meter | Model | Beats found/reference | Beat F | Beat P | Beat R | Bars found/reference | Downbeat F | Median BPM | Inference ms |
|---|---|---|---|---|---|---|---|---|---|---|
| classical.00058 | 3/4 | final0-v2 | 33/33 | 0.879 | 0.879 | 0.879 | 15/11 | 0.846 | 66.7 | 22225 |
| classical.00058 | 3/4 | small0-v2 | 34/33 | 0.776 | 0.765 | 0.788 | 11/11 | 0.818 | 66.7 | 11172 |
| country.00032 | 3/4 | final0-v2 | 49/49 | 1.000 | 1.000 | 1.000 | 17/17 | 1.000 | 96.8 | 21411 |
| country.00032 | 3/4 | small0-v2 | 49/49 | 1.000 | 1.000 | 1.000 | 17/17 | 1.000 | 96.8 | 12072 |
| classical.00064 | 3/4 | final0-v2 | 34/45 | 0.785 | 0.912 | 0.689 | 15/15 | 0.667 | 90.9 | 20434 |
| classical.00064 | 3/4 | small0-v2 | 33/45 | 0.769 | 0.909 | 0.667 | 12/15 | 0.519 | 88.2 | 10818 |
| jazz.00005 | 3/4 | final0-v2 | 112/54 | 0.614 | 0.455 | 0.944 | 28/18 | 0.217 | 214.3 | 22590 |
| jazz.00005 | 3/4 | small0-v2 | 108/54 | 0.605 | 0.454 | 0.907 | 28/18 | 0.217 | 214.3 | 10563 |
| classical.00051 | 4/4 | final0-v2 | 43/52 | 0.737 | 0.814 | 0.673 | 20/13 | 0.485 | 136.4 | 24188 |
| classical.00051 | 4/4 | small0-v2 | 49/52 | 0.693 | 0.714 | 0.673 | 21/13 | 0.412 | 130.4 | 11426 |
| classical.00063 | 4/4 | final0-v2 | 46/47 | 0.968 | 0.978 | 0.957 | 14/12 | 0.846 | 93.8 | 22483 |
| classical.00063 | 4/4 | small0-v2 | 29/47 | 0.763 | 1.000 | 0.617 | 14/12 | 0.846 | 49.2 | 11941 |
| classical.00077 | 4/4 | final0-v2 | 20/47 | 0.537 | 0.900 | 0.383 | 12/12 | 0.500 | 44.8 | 23983 |
| classical.00077 | 4/4 | small0-v2 | 20/47 | 0.507 | 0.850 | 0.362 | 17/12 | 0.621 | 46.9 | 12006 |
| hiphop.00038 | 4/4 | final0-v2 | 43/44 | 0.989 | 1.000 | 0.977 | 11/11 | 1.000 | 90.9 | 22307 |
| hiphop.00038 | 4/4 | small0-v2 | 44/44 | 1.000 | 1.000 | 1.000 | 11/11 | 1.000 | 90.9 | 12554 |

Inference times above are 30-second excerpts in single-threaded wasm, including the in-worker spectrogram. The accurate model takes about 20-24 s and the small model about 10-13 s per excerpt on the test machine.

The remaining failures are musically explainable: `jazz.00005` is tracked at double tempo (214 BPM, high recall but low precision), `classical.00077` at half tempo (44.8 BPM, low recall), and `classical.00051` and `classical.00063` switch tempo or feel. `classical.00058` has a quiet opening and still reaches 0.879 beat F.

## Post-processing decision

Measured on the accurate model (null maps score 0; eight tracks):

| Variant | Maps returned | Beat F | Beat P | Beat R | Downbeat F | Downbeat P | Downbeat R |
|---|---|---|---|---|---|---|---|
| Old production (plausibility filter) | 5/8 | 0.556 | 0.539 | 0.595 | 0.489 | 0.462 | 0.524 |
| New production (no plausibility filter) | 8/8 | 0.814 | 0.867 | 0.813 | 0.695 | 0.658 | 0.747 |
| Upstream Beat This! peak picking | 8/8 | 0.814 | 0.867 | 0.813 | 0.691 | 0.650 | 0.757 |
| Threshold +0.5 | 8/8 | 0.799 | 0.875 | 0.787 | 0.702 | 0.686 | 0.729 |
| Threshold +1.0 | 8/8 | 0.778 | 0.881 | 0.753 | 0.697 | 0.710 | 0.691 |
| Smooth 3 frames | 8/8 | 0.725 | 0.856 | 0.699 | 0.637 | 0.739 | 0.615 |
| Smooth 5 frames | 6/8 | 0.524 | 0.608 | 0.526 | 0.419 | 0.447 | 0.425 |

Decision: keep the upstream peak picking at threshold 0 with no smoothing, and turn off the plausibility rejection. The plausibility filter discarded `classical.00064`, `classical.00051` and `classical.00077`, whose beat F values without the filter are 0.785, 0.737 and 0.537. Raising the threshold slightly trades beat F for downbeat precision on this sample; smoothing noticeably hurts. Silence trimming has no effect on these excerpts but stays on for tracks with longer silent intros. A minimum of 8 beats and 200 frames still rejects empty or too-short audio.

## Tempo gate decision

The previous gate accepted the model map only when `model BPM / quick BPM` was within 8% of 1, 2, 0.5, 1.5 or 2/3; otherwise it used the quick onset grid. With the corrected post-processing the accurate model is accepted on 8/8 tracks and matches or beats the quick grid on all eight (mean beat F 0.814 vs 0.437; mean downbeat F 0.695 vs 0.245). The small fallback is accepted on 7/8; the one rejection (`classical.00051`, ratio 1.34) drops its beat F from 0.693 to the quick grid's 0.238 and lowers mean gated beat F from 0.764 to 0.707.

Decision: remove the tempo-ratio gate from the follow path and trust the model map whenever it returns beats and bars. Keep the quick onset grid (`detectGrid`) only as a fallback when the model returns no map (or is still unavailable), and keep the threshold gate logic in the evaluation script for comparison.

## Grid correctness

`gridFromModel` builds saved bars from the model's downbeats, infers 3, 4 or 6 beats per bar from the median bar/beat gap (falling back to the score's meter), and keeps explicit bar start times so tempo changes stay accurate. Tests in `src/beats.test.ts` cover:

- steady 3/4 at 96 BPM, 4/4 at 120 BPM, and 6/8 at 156 BPM, including inferred meter and bar times;
- an unsupported five-beat bar falling back to the song meter;
- two 4/4 bars at 120 BPM followed by four at 160 BPM: every bar start, bar position inside the bar, beat stepping at both tempos, extrapolation past the last bar, and `startHere` trimming earlier bars;
- six-beat stepping through a 6/8 bar, including `first` on beat 1;
- `detectGrid` finding 3/4, 4/4 and 6/8 loops at their tempo and start.

## Timing and memory on a four-minute track

A 240-second track was built by looping `country.00032.wav` (22050 Hz mono) and run through the evaluation harness in headless Chromium. `Total` is model load + JavaScript spectrogram + all chunk inferences in the single-threaded onnxruntime-web wasm session; peak memory is the summed working set of the Chromium process tree sampled once a second. Detailed JSON is in `models-local/beat-bench-output.json` (not committed).

Machine: 11th Gen Intel Core i5-11400H @ 2.70 GHz, 12 logical cores, 16 GB RAM. Track: 240 s, 22,050 Hz mono (9 chunks of up to 1,500 frames).

| Model | Total wall clock | Model load | Spectrogram | Inference | Chunks | Peak process memory | Memory after | JS heap before/after |
|---|---|---|---|---|---|---|---|---|
| accurate (final0-v2) | 89.6 s | 1.9 s | 1.1 s | 86.6 s | 9 | 1545 MB | 1484 MB | 42/22 MB |
| small (bundled small0-v2) | 45.8 s | 0.7 s | 0.9 s | 44.2 s | 9 | 1532 MB | 1508 MB | 22/22 MB |

Per chunk:

- Accurate: nine 1,500-frame chunks at 9.55-9.89 s each (first chunk 9.89 s, rest about 9.58 s).
- Small: nine 1,500-frame chunks at 4.89-4.94 s each.

The app's real worker path (`src/beatWorker.ts` through the harness) took 88.9 s for the accurate model (392 beats, 132 bars) and 46.0 s for the small model (392 beats, 132 bars). Those runs had higher process-tree peaks (2390 MB and 2239 MB) because the earlier evaluation worker still held its loaded ONNX session in the same browser process while the app worker loaded a second copy. The table above is the cleaner per-model measurement.

For scale, the 30-second excerpts in the accuracy table take about 20-24 s with the accurate model and 10-13 s with the small model because short tracks still split into two 1,500-frame chunks with the border overlap.

Caveats for these timings:

- Single-threaded wasm (`ort.env.wasm.numThreads = 1`); a desktop Chrome with threads enabled should be faster.
- The harness fetches the model over localhost to load the ONNX session; the app normally reads the cached copy from Cache Storage. Model download time over the network is separate and shown in the UI.
- Process memory includes Chromium browser, GPU and renderer processes, not only the model; it is a peak working-set measurement on Windows.
- The four-minute track is a looped excerpt, so its musical content is steady; inference cost depends on audio length and frame count, not musical complexity.

## Model download and fallback UI

The accurate model is downloaded once with a streamed progress bar, exact byte-size validation (83,106,058 bytes), and Cache Storage reuse. A damaged cached copy is discarded. `Stop` aborts the download or running inference; `Try again` retries from scratch; when the download fails or has the wrong size, the app quietly falls back to the bundled small model, shows what happened, and offers `Choose model file` for a local `final0-v2.onnx` selected from disk. Files of the wrong size are rejected. The row uses the existing muted text style, a thin progress bar, 40 px minimum buttons and no new visual weight.
