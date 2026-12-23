# Impeccable pass, 23 Dec 2026

Checked at 360px width with made-up songs, not the live site or a real phone.
Critique was done in one context, without separate reviewers, to save credits.
Scores are a reviewer's judgement, not measurements.

## Critique: 28/40 (good)

Status 3, plain language 3, control 3, consistency 3, error prevention 3,
recognition 3, efficiency 3, minimalism 2, error recovery 3, help 2.

Works well: one lime primary action per screen, large Play button, deletes ask first,
the look belongs to this product.

1. P2: the mashup page shows too much at once (about a dozen controls before the lyrics).
2. P2: dashboard Singers tab, the song row has no inner padding and text touches the border.
   The dashboard and Home both use the class `community-item`, with clashing styles.
3. P3: the Settings password card's main button says "Reload set", which does not read as a password action.

## Audit

| Area | Score /4 | Note |
|---|---|---|
| Accessibility | 3 | faint "Add a song" and version line (kept on purpose) |
| Performance | 3 | improved below; offline audio download not measured |
| Theming | 3 | dark only; some colours written directly instead of as tokens |
| Phone layout | 4 | no sideways scroll on 11 screens |
| Code/design consistency | 3 | the class clash above |

## Optimize (done on this branch)

Admin, Add and Pitch now load only when opened. They are still saved for offline use.
Startup script: 239.6 kB to 173.2 kB (90.7 to 69.6 kB compressed).

## Distill ("strip"), suggestions only, nothing changed

Mashup page:
1. Remove "Now: <song>": the key strip already marks the current song.
2. Remove "Key changes at the line".
3. Drop "Jump to" buttons by making the key strip itself tappable (name the songs on it).
4. Show the "Vocals is the singer's voice" sentence only the first time, or remove it.
5. Fold the two volume sliders into one "Mix" section.

Elsewhere: remove "Unused MP3s." in the bin and the sentence under the Pitch heading.
