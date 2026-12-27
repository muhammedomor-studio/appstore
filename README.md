# App Store — MiniAppStoreBD

Standalone Play Store–style Android APK storefront hosted at **`https://omor.is-a.dev/appstore/`** (auto-synced to `muhammedomor-studio/appstore`, backend worker in `muhammedomor-studio/appstore-worker`).

## Architecture Overview
- **Static Storefront (`appstore/`)**: Zero-login catalog with Home, Top Charts, Saved Wishlist + Update alerts, App Details, Developer Profiles, Settings, Bilingual UI (EN / বাংলা), Dark/Light circular transition, PWA support, and static OG + JSON-LD SEO pages.
- **Worker Backend (`appstore-worker/`)**: Handles resumable chunked APK uploads up to **500 MB** (`45 MB` split parts via `GET /upload-apk/status` + `POST /upload-apk/init|chunk|complete|abort`), zero-RAM streaming multi-part downloads with RFC 9110 `Range`/`If-Range`/`ETag` + edge caching, exact server-side download counting, Telegram admin/developer bot, dynamic OG media serving (`/media/*`), and scheduled GitHub Pages rebuild triggers.
- **External Database Project**: Uses the dedicated Firebase project `miniappstorebd` (`(default)` database). Do **not** overwrite the root portfolio `firebase-applet-config.json`.

## Key Features & Policies
- **Automatic Featured Apps**: The Home Featured grid always highlights the **3 most recently published apps** (newest first; publishing a 4th drops the oldest off).
- **Manual Review by Default**: `autoApproveEnabled` defaults to **OFF**. New submissions enter `pending` and stay there until approved by Admin (or auto-approved only when explicitly turned ON in Admin Settings / Telegram). Blocked keywords are re-checked server-side.
- **Developer Access Controls**:
  - **Unique Handles**: Enforced atomically via `developer_handles/{developerId}`.
  - **Registration Toggle**: Admin can toggle `registrationOpen` ON/OFF in Admin Settings.
  - **Email-Based Invites**: When closed (invite-only), Admin creates invites by Google email + assigned `@developerId` (stored hashed in `developer_invites/{emailHash}`; zero passwords).
- **Security Hardening**:
  - App takeover protection across Firestore rules, Worker upload/publish, and sync scripts.
  - Release ownership lock (`upload_releases/{releaseId}`, server-only) preventing foreign release binding.
  - Public `data/developers.json` excludes private contact fields (`uid`, email, WhatsApp).
  - Strict JPEG `dataUrl` validation and HTML escaping on all admin/developer image previews.
- **Custom-Domain OG Previews**: Share links (`https://omor.is-a.dev/appstore/apk/<pkg>/`, `/dev/<id>/`, and `/`) serve static OpenGraph HTML and prerendered Home app links for crawlers.

## Deployment & Secrets
1. **Deploy Firestore Rules**:
   - Publish `/firestore.rules` (mirrored in `/appstore/firestore.rules`) to the **`miniappstorebd`** Firebase project.
2. **Push to Sync Repositories**:
   - Pushing to `main` auto-syncs `appstore/` → `muhammedomor-studio/appstore` and `appstore-worker/` → `muhammedomor-studio/appstore-worker`.
3. **GitHub Actions Secrets (`muhammedomor-studio/appstore`)**:
   - `FIREBASE_SERVICE_ACCOUNT_JSON`: Service account JSON for `auto-approve-sync.mjs` and `sync-live-seo.mjs` (falls back to public Firestore `:runQuery` for read-only SEO sync).
4. **Cloudflare Worker Secrets (`appstore-worker`)**:
   - `GITHUB_PAT` (fallback `GITHUB_TOKEN`), `GITHUB_REPO` (defaults to `muhammedomor-studio/appstore`), `FIREBASE_SERVICE_ACCOUNT_JSON`, and Telegram bot secrets.
5. **Pre-existing Data Backfill (One-Time)**:
   - For pre-existing developers created before `developer_handles/{developerId}`, create matching handle lock docs (`{ uid, developerId, createdAt }`) in `miniappstorebd`.
   - For pre-existing published apps missing `publishedAt`, set `publishedAt` to their original creation timestamp so latest-3 Featured ordering is exact.
6. **Local Checks**:
   - `node appstore/scripts/sync-live-seo.mjs`
   - `node appstore/scripts/build-static.mjs`
   - `node --test appstore/tests/firestore.rules.test.mjs` (requires `@firebase/rules-unit-testing` + Java/Firebase Emulator)
