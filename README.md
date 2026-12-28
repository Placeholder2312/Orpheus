# Orpheus

Rehearsal backing tracks and set management for singers. Live at [orpheus-live.pages.dev](https://orpheus-live.pages.dev).

## Pages

| Path | What it's for |
| --- | --- |
| `/` | The set: every song with its key, length and singers. Save it for offline use. |
| `/song/<id>` | One song |
| `/practice` | Practise singing |
| `/pitch` | Pitch tool |
| `/chords` | Chord sheets |
| `/perform` | Performance mode |
| `/add` | Add a song |
| `/admin` | Manage the set (password required) |

## Offline

Once songs are saved, the app keeps working without a connection and shows that it is using your saved set. Saving changes needs a connection.

## Development

```sh
npm install
npm run dev     # Vite dev server (front end only, no API)
npm test
npm run build
```

Built with TypeScript and Vite, hosted on Cloudflare Pages with Pages Functions and Workers KV. See [SETUP.md](SETUP.md) for deployment and running the API locally.
