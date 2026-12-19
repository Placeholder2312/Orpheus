# Orpheus setup (Cloudflare Pages + R2)

Orpheus is a static Vite app served by Cloudflare Pages, with Pages Functions under `functions/` and one R2 bucket bound as `BUCKET`.

## What you need

- A Cloudflare account.
- This repository pushed to GitHub (`main` branch).
- Node.js 20 or newer (for local build/tests; Cloudflare Pages also builds it).
- A password you will use for `/admin`.

## 1. Create the R2 bucket

1. Sign in at <https://dash.cloudflare.com>.
2. In the left sidebar open **Storage & Databases** (in some layouts **R2 Object Storage**) → **R2 Object Storage**.
3. If prompted, activate R2 for the account (Cloudflare asks for a payment method even if usage stays inside the free tier).
4. Click **Create bucket**.
5. Bucket name: `orpheus-audio` (any name works; remember it for step 3).
6. Location: **Automatic** (or the region closest to your singers).
7. Click **Create bucket**. Do not add public access or custom domains; the app reads audio only through `/api/audio/...`.

CLI alternative: `npx wrangler r2 bucket create orpheus-audio`.

## 2. Create the Pages project

1. In the Cloudflare dashboard open **Workers & Pages** (some layouts: **Compute → Workers & Pages**).
2. Click **Create** → **Pages** → **Connect to Git**.
3. Authorize GitHub if asked and pick the `Orpheus` repository.
4. Set the build settings:
   - **Project name**: `orpheus` (or anything; becomes `https://<name>.pages.dev`)
   - **Production branch**: `main`
   - **Framework preset**: `None` (or `Vite`)
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
   - **Root directory**: leave blank
5. Click **Save and Deploy**. The first deployment builds the static app and `functions/`.

## 3. Bind the R2 bucket as `BUCKET`

The API code expects the binding variable name to be exactly `BUCKET`.

1. Open the Pages project you just created.
2. Go to **Settings** → **Bindings** (some layouts: **Settings → Functions → R2 bucket bindings**).
3. Click **Add** → **R2 bucket**.
4. Set:
   - **Variable name**: `BUCKET`
   - **R2 bucket**: `orpheus-audio` (the bucket from step 1)
   - **Environment**: **Production** (add the same binding for **Preview** too if you want preview deployments to work)
5. Save.

## 4. Add the `ADMIN_PASSWORD` secret

1. In the same Pages project go to **Settings** → **Variables and Secrets**.
2. Click **Add** → **Secret** (choose the encrypted/secret type, not plain text).
3. Set:
   - **Variable name**: `ADMIN_PASSWORD`
   - **Value**: a strong password for the Admin screen
   - **Environment**: **Production** (and **Preview** if you use preview URLs)
4. Save.

CLI alternative (from the repository root, after `npx wrangler login` and `npx wrangler pages project create orpheus --production-branch main`):

```sh
npx wrangler pages secret put ADMIN_PASSWORD --project-name orpheus
```

## 5. Redeploy

Bindings and secrets are applied to new deployments only. After steps 3 and 4, trigger a fresh deployment:

- **Deployments** tab → open the latest deployment → **⋯** → **Retry deployment**, or
- push a commit to `main`.

## 6. Check it works

1. Open `https://<your-project>.pages.dev/admin`.
2. Enter the `ADMIN_PASSWORD` you configured. The password is kept in this browser's `localStorage`.
3. Upload an MP3 for a song and save. Saving writes `set.json` (and keeps the previous copy as `set.prev.json`) in the `BUCKET` R2 bucket and goes live immediately.
4. Open `https://<your-project>.pages.dev/` to see the set strip.
5. Optional API check: `curl https://<your-project>.pages.dev/api/set` should return JSON, and `curl -X PUT https://<your-project>.pages.dev/api/admin/set` must return `401` without the password.

If uploading/saving returns **500** with `ADMIN_PASSWORD is not configured on the server.`, the secret is missing for that environment or the deployment has not been redeployed since adding it. If it returns an R2 binding error, check that the binding name is exactly `BUCKET` and is enabled for the environment you are visiting.

## Local development and tests

```sh
npm install
npm test          # unit tests for key/shift math and box widths
npm run build     # type-check client + functions, then build dist/

# Serve dist/ with Pages Functions locally (R2 emulated on disk in .wrangler/)
npx wrangler pages dev dist --r2=BUCKET --binding ADMIN_PASSWORD=test --persist-to .wrangler/state
```

Then open <http://localhost:8788>. Local data lives under `.wrangler/` (git-ignored). The app shell and downloaded audio use browser caches, so hard-reload or clear site data if you want a clean offline test.
