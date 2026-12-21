# Omor App Store

Standalone Play Store–style Android APK catalog served at **https://omor.is-a.dev/appstore/**.

## Routes
- Store home: `https://omor.is-a.dev/appstore/`
- Shareable app page (with WhatsApp/Facebook OG preview): `https://omor.is-a.dev/appstore/apk/<packageName>`
- Admin panel: `https://omor.is-a.dev/appstore/admin/`

## Key Features
- Zero account required to browse or download APKs from GitHub Releases.
- Strictly one app per Android `packageName` (enforced in both Admin and `scripts/build-static.mjs`).
- Browser-side low-KB JPEG compression for app icons, 1200×630 OG preview banners, and screenshots.
- Direct APK upload to GitHub Releases with client-side SHA-256 calculation.
- 15-second delayed delete safety in Admin.
- Static per-package HTML generation for reliable WhatsApp & Facebook link previews.

## Local Verification
```bash
node scripts/build-static.mjs
```
