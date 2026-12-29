# Orpheus setup (Cloudflare Pages + Workers KV)

Orpheus is a static Vite app served by Cloudflare Pages, with Pages Functions under `functions/` and one Workers KV namespace bound as `STORE`.

The `STORE` namespace holds:

- `set.json` — the current set
- `set.prev.json` — the previous copy kept on every save
- `audio/<id>-<hash8>.mp3` — each uploaded MP3

Workers KV is included in the Cloudflare Workers Free plan; no payment details are required for the free tier.

## Free-plan limits

- **1,000 writes per day** (resets at 00:00 UTC). A set save writes `set.prev.json` and `set.json` (2 writes); an MP3 upload writes 1 value.
- **1 GB of stored data** total.
- **100,000 reads per day**.
- Each KV value can be up to 25 MiB; Orpheus caps MP3 uploads at **20 MB**.
- If a save or upload hits a KV limit, the Admin screen shows the error returned by the API.

## What you need

- A Cloudflare account.
- This repository pushed to GitHub (`main` branch).
- Node.js 20 or newer (for local build/tests; Cloudflare Pages also builds it).
- A password you will use for `/admin`.

## 1. Create the KV namespace

1. Sign in at <https://dash.cloudflare.com>.
2. In the left sidebar open **Storage & Databases** → **Workers KV**.
3. Click **Create instance** / **Create namespace**.
4. Name it `orpheus-store` and click **Add** / **Create**.
5. Copy the namespace **ID**; you will need it for the binding.

CLI alternative:

```sh
npx wrangler kv namespace create STORE
```

This prints the namespace ID. The repository's `wrangler.toml` already contains a `[[kv_namespaces]]` block with `binding = "STORE"`; replace its `id` with your namespace ID if you created a different namespace.

## 2. Create the Pages project

Dashboard method (connects GitHub so every push redeploys):

1. In the Cloudflare dashboard open **Workers & Pages**.
2. Click **Create** → **Pages** → **Connect to Git**.
3. Authorize GitHub if asked and pick the `Placeholder2312/Orpheus` repository.
4. Set the build settings:
   - **Project name**: `orpheus`
   - **Production branch**: `main`
   - **Framework preset**: `None` (or `Vite`)
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
   - **Root directory**: leave blank
5. Click **Save and Deploy**.

CLI direct-upload alternative (does not connect GitHub, so pushes will not auto-deploy until you connect the repository in the dashboard):

```sh
npx wrangler pages project create orpheus --production-branch main
npx wrangler pages deploy
```

## 3. Bind the KV namespace as `STORE`

The Functions expect the binding variable name to be exactly `STORE`.

- **Using the committed config:** `wrangler.toml` declares `pages_build_output_dir = "./dist"` and `[[kv_namespaces]]` with `binding = "STORE"` and the namespace `id`. CLI deployments read this file. If you use a different namespace, update `id` in `wrangler.toml`.
- **Dashboard binding:** open the Pages project → **Settings** → **Bindings** → **Add** → **KV namespace**:
  - **Variable name**: `STORE`
  - **KV namespace**: `orpheus-store`
  - **Environment**: **Production** (and **Preview** if you use preview deployments)

## 4. Add the `ADMIN_PASSWORD` secret

1. Open the Pages project → **Settings** → **Variables and Secrets**.
2. Click **Add** → **Secret** (encrypted/secret type, not plain text).
3. Set:
   - **Variable name**: `ADMIN_PASSWORD`
   - **Value**: a strong password for the Admin screen
   - **Environment**: **Production** (and **Preview** if you use preview URLs)
4. Save.

CLI alternative (from the repository root, after `npx wrangler login`):

```sh
npx wrangler pages secret put ADMIN_PASSWORD --project-name orpheus
```

## 5. Redeploy

Bindings and secrets apply to new deployments. After setting the binding and secret, trigger a fresh deployment:

- push a commit to `main` if the project is connected to GitHub, or
- run `npx wrangler pages deploy` for a direct upload.

## 6. YouTube links (optional)

The Add a song page can download a YouTube video as an MP3, then run the normal vocal/backing separation on the phone. Cloudflare Pages cannot run the `yt-dlp` and `ffmpeg` programs itself, so the Pages Function `functions/api/youtube.ts` forwards `/api/youtube` to a small helper server in `server/`.

Helper server requirements:

- Node.js 20 or newer (the same Node runtime is used by yt-dlp to solve YouTube's JavaScript challenge).
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) on `PATH` (or set `YTDLP_BIN` to its full path).
- `ffmpeg` and `ffprobe` on `PATH`; yt-dlp uses them to make the MP3.
- A place to run a long-lived Node process, reachable over HTTPS from Cloudflare Pages. Put it behind a reverse proxy (Caddy, nginx, etc.) with TLS; do not expose it without the token.

Start the helper:

```sh
YTDLP_TOKEN=<long-random-secret> HOST=127.0.0.1 PORT=8787 npm run ytdlp
```

It listens on `127.0.0.1:8787` by default. `GET /health` answers `{"ok":true}`; `POST /api/youtube` accepts `{"url":"https://www.youtube.com/watch?v=..."}` and returns the MP3 bytes with the video title in `x-song-title`. Set `YTDLP_TOKEN` whenever the helper can be reached from outside the machine; it is checked as `Authorization: Bearer <token>`. Up to 2 downloads run at once by default (`YTDLP_MAX_ACTIVE` changes this).

If YouTube asks the server to sign in or says it is blocking the download, export a Netscape-format `cookies.txt` from a signed-in browser session and point `YTDLP_COOKIES` at it (yt-dlp passes it with `--cookies`). Treat that file like a password and keep it outside the repository.

Then add these variables to the Pages project under **Settings** → **Variables and Secrets** for both Production and Preview:

- `YTDLP_URL`: the helper's base URL (for example `https://ytdlp.example.com`; a full `/api/youtube` URL also works).
- `YTDLP_TOKEN`: the same secret you gave the helper.

Redeploy after saving. Without `YTDLP_URL`, the Add a song page still works for files; YouTube links answer with "YouTube links are not set up on this server yet."

Limits and behaviour: one video per link (`--no-playlist`), up to 12 minutes, converted to MP3 at VBR quality 4, capped at 20 MB to match Workers KV. Playlists, live/upcoming streams, private, members-only and age-restricted videos are refused with a short message. Downloads run in a temporary folder that is removed afterwards, and the received MP3 goes through the same trim, key detection, separation and review flow as a picked file.

## 7. Check it works

1. Open `https://<your-project>.pages.dev/admin`.
2. Enter the `ADMIN_PASSWORD` you configured. The password is kept in this browser's `localStorage`.
3. Upload an MP3 (20 MB max) for a song and save. Saving writes `set.json` and keeps the previous copy in `set.prev.json`; changes go live immediately.
4. Open `https://<your-project>.pages.dev/` to see the set strip.
5. Optional API check: `GET https://<your-project>.pages.dev/api/set` returns JSON; `PUT /api/admin/set` and `POST /api/admin/upload` must return `401` without the password.

If admin requests return **500** with `ADMIN_PASSWORD is not configured on the server.`, the secret is missing for that environment or the deployment has not been redeployed since adding it. If requests return a **503** mentioning the Workers KV limit, the free daily write limit or 1 GB storage limit was reached; try again after 00:00 UTC or remove unused audio. If the binding is missing, check that the variable name is exactly `STORE` and is enabled for the environment you are visiting.

## Local development and tests

```sh
npm install
npm test          # unit tests for key/shift math, box widths, and storage config
npm run build     # type-check client + functions, then build dist/

# Serve dist/ with Pages Functions and a local KV binding
npx wrangler pages dev dist --kv=STORE --binding ADMIN_PASSWORD=test --persist-to .wrangler/state
```

Then open <http://localhost:8788>. Local data lives under `.wrangler/` (git-ignored). The app shell and downloaded audio use browser caches, so hard-reload or clear site data if you want a clean offline test.

YouTube links in local development:

- `npm run dev` (Vite) mounts the same `/api/youtube` handler directly in the dev server, so pasting a link works as long as `yt-dlp` and `ffmpeg` are installed on your machine. No separate helper is needed.
- With `wrangler pages dev`, start the helper in another terminal (`npm run ytdlp`) and pass its address to the Pages Function: `--binding YTDLP_URL=http://127.0.0.1:8787`. Add `YTDLP_TOKEN=...` to both sides if you set one.
- `npm run preview` also mounts the dev YouTube handler against the built `dist/`.
