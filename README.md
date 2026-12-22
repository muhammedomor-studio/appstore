# App Store — MiniAppStoreBD

Standalone Play Store–style Android APK storefront hosted at **`https://omor.is-a.dev/appstore/`** (auto-synced to `muhammedomor-studio/appstore`).

## Key Features
- **Zero Login to Browse & Download**: Anyone can browse, search, view Top Charts, visit developer profiles, and download APKs without an account.
- **No Cloudflare Worker Needed**: Uses browser `fetch()` + `ReadableStream` with a live 0–100% progress bar; records a deduplicated download count only when 100% of bytes complete (falls back smoothly to native download if external CORS blocks streaming).
- **Unified Google Login Console (`/appstore/console/`)**:
  - Normal Google users → **Developer Console** (unique `@developerId`, compressed avatar, bio, social links, submit new/update APKs with low-KB JPEG compression).
  - `muhammedomor.dev@gmail.com` → **Super Admin Console** (KPI analytics, approval queue, live app CRUD, abuse reports, verified developer badge, ban controls, branding/OG image upload, auto-approve delay, blocked keywords, Terms/Privacy editor, Maintenance Mode).
- **Automatic Review Flow (5–60 min)**: Clean submissions auto-publish after a random 5–60 minute delay via scheduled GitHub Action (`auto-approve-sync.yml`). Submissions matching blocked keywords (gambling/betting/adult/etc.) are held automatically for manual review.
- **Bilingual (EN default / বাংলা), Dark/Light Mode, Mobile-first PWA**.
- **WhatsApp & Facebook Static OG Previews** for `/appstore/`, `/appstore/publish/`, `/appstore/apk/<packageName>`, and `/appstore/dev/<username>`.

## One-Time Setup
1. **Enable Google Login on your custom domain**:
   - Open Firebase Console → Authentication → Settings → **Authorized domains** → add `omor.is-a.dev`.
2. **Optional — Unattended Auto-Approve & Static OG Rebuild**:
   - Create a Firebase Service Account JSON key in Google Cloud / Firebase Console → Project Settings → Service accounts.
   - Add it to `muhammedomor-studio/appstore` → Settings → Secrets and variables → Actions → **`FIREBASE_SERVICE_ACCOUNT_JSON`**.
   - Without this secret, the Admin Console still works live via Firestore!
