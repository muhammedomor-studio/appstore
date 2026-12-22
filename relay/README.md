# Direct APK Upload Relay (Zero Temporary Storage)

This single-file streaming relay receives a developer's `.apk` directly from `/appstore/console/` and **streams it straight into `muhammedomor-studio/appstore` GitHub Releases as a DRAFT** (no temporary storage, and your GitHub Classic PAT never touches the browser).

## 2-Minute Setup
1. Deploy `apk-upload-worker.js` to Cloudflare Workers (Free tier — supports streaming APKs up to 100 MB with no disk storage).
2. Add 4 environment secrets in the Worker settings:
   - `GH_TOKEN`: Your GitHub Classic PAT (`repo` scope)
   - `FIREBASE_WEB_API_KEY`: The `apiKey` value from `appstore/data/firebase-config.json`
   - `TARGET_REPO`: `muhammedomor-studio/appstore`
   - `ALLOWED_ORIGIN`: `https://omor.is-a.dev`
3. Copy your Worker URL (e.g. `https://apk-upload.yourname.workers.dev`) and paste it into **Admin Console → Settings & OG → Direct APK Upload Endpoint URL**.

## Lifecycle
- **On submit**: APK streams straight into a **Draft Release** (`<pkg>-v<version>`), invisible to the public.
- **After 5–7 minutes (clean apps) or Admin Approve**: `auto-approve-sync.yml` publishes the release (`draft: false`) and adds the app live.
- **On Reject / Ban**: `auto-approve-sync.yml` automatically **deletes the Release and Git tag** from the repository.
